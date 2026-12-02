/**
 * Login vs password reset on a REAL one-node replica set (`MongoMemoryReplSet`: real transactions, real `withTransaction`,
 * real write conflict). Opt in: `yarn test:replset` sets `REPLSET_TEST=1`. Unset → whole suite skipped, `yarn test` pay nothing.
 * Only MongoDB real. Redis = in-memory fake.
 *
 * TIMING: rows 10, 11a + both controls park the login inside `ensureLoginStamp`, under `SESSION_STAMP_DEADLINE_MS` (3000 ms),
 * while the whole reset run (bcrypt cost 14, ~0.6 to 0.7 s measured). Slow host → deadline fire → login answer 500. That is
 * a slow host, not a broken write-conflict rule: the assertions say so (`DEADLINE_NOTE`).
 *
 * `revokeInterleavings.spec.mts` model the MongoDB rule with a fake doc (rows 10, 11a, 11b). This spec run the same rows vs
 * the server. Real: models, resolvers (3 package logins + `updatePassword`), `applyPasswordReset`, driver, mongod. Fake: Redis
 * (`fakeRedisStore`, so `hold` park an actor at a Redis command), mailer, one gate in front of the real password writer (11b).
 *
 * Labels as in `revokeInterleavings.spec.mts`: REV0 = 1st revoke, inside the reset transaction. REV1 = 2nd revoke, after the
 * commit. Row 10 = login read creds before the reset commit, ensure after REV1. Row 11a = ensure between REV0 and REV1.
 * Row 11b = login commit FIRST, reset write after.
 *
 * Proof read off the SERVER, not off the code: driver command monitoring (`monitorCommands`). Per actor session, the `update`
 * that failed with code 112 `WriteConflict` + label `TransientTransactionError`, and the count of transactions the callback ran
 * in (`startTransaction`). Outcome: stored password, live sessions (`isStampCurrent`), answer of the login, later logins.
 *
 * Controls: conflict come from the SAME document. Other doc, same collection → no conflict. Same `_id` in another collection
 * → no conflict (docs/security.md L24: reset flow and login must write the same collection).
 *
 * Row 13 (a consumer login that write nothing) stay modelled in `revokeInterleavings.spec.mts`: no write → nothing to conflict.
 */
import { createResetPwdFlow } from '../../../../dist/lib/access/createResetPwdFlow.mjs'
import { login4Ever } from '../../../../dist/graphQL/schema/mutations/login4Ever.mjs'
import { loginAdmin } from '../../../../dist/graphQL/schema/mutations/loginAdmin.mjs'
import { loginRememberme } from '../../../../dist/graphQL/schema/mutations/loginRememberme.mjs'
import { createUpdatePasswordMutation, updatePassword } from '../../../../dist/graphQL/schema/mutations/updatePassword.mjs'
import { isStampCurrent } from '../../../../dist/lib/access/isStampCurrent.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { DEFAULT_RESET_PWD_PATHS, TAccessModel } from '@lib/access/accessPaths.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { compareHashAsync } from '@lib/hash.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { hash as bcryptHash } from '@node-rs/bcrypt'
import UserAdminKoaUtils from '@private/graphQL/models/MongoDB/private/UserAdminKoaUtils.mjs'
import { createGetResetPwd } from '@private/lib/access/db/getResetPwd.mjs'
import { createRemoveResetReq } from '@private/lib/access/db/removeResetReq.mjs'
import { createUpdatePasswordDb } from '@private/lib/access/db/updatePasswordDb.mjs'
import { expect } from 'chai'
import { GraphQLError } from 'graphql'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import mongoose, { ClientSession, Types } from 'mongoose'
import sinon from 'sinon'

import { fakeRedisStore, type IFakeRedisStore } from '../../../helpers/fakeRedisStore.mjs'
import '../../../helpers/refreshCookieEnv.mjs'
import { TOKEN_A } from '../../../helpers/tokenFixtures.mjs'

const ENABLED = process.env['REPLSET_TEST'] === '1'

const DB = 'replsetSpec'
const PREFIX = 'rs:'
const OLD_PWD = 'oldpassword12'
const NEW_PWD = 'newpassword12'
const EMAIL = 'ann@replset.example'
const EMAIL_B = 'bob@replset.example'
const ADMIN_EMAIL = 'root@replset.example'
// label of the ensure exec. Login parked here → under 3000 ms deadline of `ensureLoginStamp` (see header)
const ENSURE = 'multi:setNX,expire,get'
const DEADLINE_NOTE = 'a 500 here = the 3000 ms deadline of ensureLoginStamp fired (slow host), not a broken write-conflict rule'
const OTHER_COLLECTION = 'replset_other_admins'

// ---------------------------------------------------------------------------
// server-side trace: driver command monitoring, one list per session

interface IStarted {
	requestId: number
	commandName: string
	command: Record<string, unknown>
}

interface IFinished {
	requestId: number
	failure?: unknown
}

interface IServerFailure {
	code?: number
	codeName?: string
	errorLabels?: string[]
}

interface ICommand {
	// session of the actor, hex of the lsid
	lsid: string
	name: string
	// `startTransaction: true` → first command of one run of the callback
	starts: boolean
	// what the `update` wrote: 'lastLogin' | 'password' | 'other'
	kind: string
	ok: boolean
	failure: IServerFailure | undefined
}

const lsidOf = (command: Record<string, unknown>) => {
	const id = (command['lsid'] as { id?: { toString(enc: string): string } } | undefined)?.id
	return id === undefined ? '' : id.toString('hex')
}

const kindOf = (command: Record<string, unknown>) => {
	const first = (command['updates'] as Array<{ u?: { $set?: Record<string, unknown> } }> | undefined)?.[0]
	const set = first?.u?.$set ?? {}
	if ('login.lastLogin' in set) return 'lastLogin'
	if ('login.password' in set) return 'password'
	return 'other'
}

const WATCHED = new Set(['find', 'update', 'commitTransaction', 'abortTransaction'])

function startMonitor() {
	const commands: ICommand[] = []
	const started = new Map<number, IStarted>()
	const client = mongoose.connection.getClient()
	const onStarted = (ev: IStarted) => {
		if (WATCHED.has(ev.commandName)) started.set(ev.requestId, ev)
	}
	const onDone = (ev: IFinished, ok: boolean) => {
		const begin = started.get(ev.requestId)
		if (begin === undefined) return
		started.delete(ev.requestId)
		commands.push({
			lsid: lsidOf(begin.command),
			name: begin.commandName,
			starts: begin.command['startTransaction'] === true,
			kind: begin.commandName === 'update' ? kindOf(begin.command) : '',
			ok,
			failure: ok ? undefined : (ev.failure as IServerFailure)
		})
	}
	const onSucceeded = (ev: IFinished) => onDone(ev, true)
	const onFailed = (ev: IFinished) => onDone(ev, false)
	client.on('commandStarted', onStarted)
	client.on('commandSucceeded', onSucceeded)
	client.on('commandFailed', onFailed)
	return {
		commands,
		stop() {
			client.off('commandStarted', onStarted)
			client.off('commandSucceeded', onSucceeded)
			client.off('commandFailed', onFailed)
		}
	}
}

// ---------------------------------------------------------------------------
// the spec

type TOutcome = string

// 'ok', or the http status of a GraphQLError, or 'error:<message>'
async function settle(p: Promise<unknown>): Promise<TOutcome> {
	try {
		await p
		return 'ok'
	} catch (e) {
		if (e instanceof GraphQLError) {
			return String((e.extensions as { http?: { status?: number } }).http?.status)
		}
		return `error:${(e as Error).message}`
	}
}

interface IActorSession {
	actor: string
	session: ClientSession
}

describe('replset login vs password reset, real one-node replica set', function () {
	this.timeout(120000)

	let replSet: MongoMemoryReplSet | undefined
	let serverVersion = ''
	let oldHash = ''
	let store: IFakeRedisStore
	let savedRedisKey: string | undefined
	let monitor: ReturnType<typeof startMonitor>
	let sessions: IActorSession[]
	let currentActor = ''
	let otherAdmins: TAccessModel

	before(async function () {
		if (!ENABLED) {
			this.skip()
		}
		this.timeout(180000)
		replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
		await mongoose.connect(replSet.getUri(), { dbName: DB, monitorCommands: true })
		await UserBase.init()
		await UserAdminKoaUtils.init()
		const info = await mongoose.connection.getClient().db('admin').command({ buildInfo: 1 })
		serverVersion = String((info as { version: string }).version)
		console.info(`replset spec: MongoDB ${serverVersion}, replica set of 1 node`)
		oldHash = await bcryptHash(OLD_PWD, 4)
		// cast: flows take `Model<any>`, schema of admin model typed narrower
		otherAdmins = mongoose.connection.model('ReplsetOtherAdmin', UserAdminKoaUtils.schema, OTHER_COLLECTION) as TAccessModel
		await otherAdmins.init()
	})

	after(async () => {
		if (replSet === undefined) return
		await mongoose.disconnect()
		await replSet.stop()
	})

	beforeEach(async () => {
		await UserBase.collection.deleteMany({})
		await UserAdminKoaUtils.collection.deleteMany({})
		await otherAdmins.collection.deleteMany({})
		savedRedisKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = PREFIX
		store = fakeRedisStore()
		sinon.stub(SocketLabsLib.prototype, 'sendResetPwdConfirmation').resolves()
		// every session an actor opens is kept → no `endSession` leak check, and the trace is told apart by actor
		sessions = []
		const realStart = mongoose.startSession.bind(mongoose)
		sinon.stub(mongoose, 'startSession').callsFake((async (...args: Parameters<typeof mongoose.startSession>) => {
			const session = await realStart(...args)
			sessions.push({ actor: currentActor, session })
			return session
		}) as never)
		monitor = startMonitor()
	})

	afterEach(() => {
		monitor.stop()
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	// ----- world

	// raw driver: exact stored values, no schema cast. A reset is pending (digest of TOKEN_A, requested now)
	async function seed(collection: 'user' | 'admin' | 'other', email: string, _id = new Types.ObjectId()) {
		const row = {
			_id,
			login: { email, password: oldHash },
			account: {
				email: { valid: true },
				registrationDate: new Date(),
				resetHash: tokenDigest(TOKEN_A),
				resetDateReq: new Date()
			},
			personalData: { name: 'Ann', surname: 'Admin' }
		}
		const target = { user: UserBase, admin: UserAdminKoaUtils, other: otherAdmins }[collection]
		await target.collection.insertOne(row)
		return _id
	}

	const modelOf = (kind: 'user' | 'admin') => (kind === 'user' ? UserBase : UserAdminKoaUtils)

	// the three package logins, each on its own model. `kind` = which model + reset flow it races
	const LOGINS = [
		{
			name: 'login4Ever',
			kind: 'user' as const,
			email: EMAIL,
			run: (password: string, cookies: unknown) => login4Ever.resolve(null, { email: EMAIL, password }, { cookies } as never)
		},
		{
			name: 'loginRememberme',
			kind: 'user' as const,
			email: EMAIL,
			run: (password: string, cookies: unknown) =>
				loginRememberme.resolve(null, { email: EMAIL, password, rememberMe: true }, { cookies } as never)
		},
		{
			name: 'loginAdmin',
			kind: 'admin' as const,
			email: ADMIN_EMAIL,
			run: (password: string, cookies: unknown) =>
				loginAdmin.resolve(null, { email: ADMIN_EMAIL, password, rememberMe: false }, { cookies } as never)
		}
	]
	type TLogin = (typeof LOGINS)[number]

	// reset flow of the package for the model of the login: the exported `updatePassword` (user), the factory over the admin model
	const resetOf = (kind: 'user' | 'admin') =>
		kind === 'user' ? updatePassword : createResetPwdFlow({ model: UserAdminKoaUtils }).updatePassword

	const resetCall = (kind: 'user' | 'admin', email: string, mutation = resetOf(kind)) => {
		currentActor = 'reset'
		return mutation.resolve(null, { email, hash: TOKEN_A, password: NEW_PWD })
	}

	const loginCall = (login: TLogin, password: string = OLD_PWD) => {
		currentActor = 'login'
		return login.run(password, { set: sinon.stub() })
	}

	// 11b only: the real writer of the password behind a gate. `reached` = the reset read the doc (its snapshot is taken).
	function gatedReset(kind: 'user' | 'admin') {
		const model = modelOf(kind) as TAccessModel
		const real = createUpdatePasswordDb(model, DEFAULT_RESET_PWD_PATHS)
		let open!: () => void
		const opened = new Promise<void>((resolve) => (open = resolve))
		let reach!: () => void
		const reached = new Promise<void>((resolve) => (reach = resolve))
		const mutation = createUpdatePasswordMutation({
			getResetPwd: createGetResetPwd(model, DEFAULT_RESET_PWD_PATHS),
			updatePasswordDb: async (...args: Parameters<typeof real>) => {
				reach()
				await opened
				return real(...args)
			},
			removeResetReq: createRemoveResetReq(model, DEFAULT_RESET_PWD_PATHS)
		})
		return { mutation, reached, open }
	}

	// park `actor` before its (skip+1)-th command that match, run `whileParked`, release; the actor outcome comes back
	async function parked(actor: () => Promise<unknown>, match: string, skip: number, whileParked: () => Promise<unknown>) {
		const gate = store.hold(match, skip)
		const done = settle(actor())
		await Promise.race([gate.reached, done])
		await whileParked()
		gate.release()
		return done
	}

	// ----- what to read off

	const mark = (id: Types.ObjectId) => store.strings.get(`${PREFIX}stamp:${id.toHexString()}`) ?? null

	// session hashes still usable under the mark now in the store
	const live = (id: Types.ObjectId) =>
		[...store.hashes]
			.filter(([key, hash]) => /(access|refresh):/.test(key) && isStampCurrent(hash['stamp'], mark(id)))
			.map(([key]) => key)

	const storedPassword = async (collection: 'user' | 'admin', id: Types.ObjectId) => {
		const row = await modelOf(collection).collection.findOne({ _id: id })
		return (row as unknown as { login: { password: string } }).login.password
	}

	// commands of the sessions one actor opened, in the order the server answered
	const traceOf = (actor: string) => {
		const ids = new Set(sessions.filter((s) => s.actor === actor).map((s) => (s.session.id?.id as { toString(e: string): string }).toString('hex')))
		return monitor.commands.filter((c) => ids.has(c.lsid))
	}
	const conflictsOf = (actor: string) => traceOf(actor).filter((c) => !c.ok && c.failure?.code === 112)
	// runs of the transaction callback = commands that opened a transaction
	const runsOf = (actor: string) => traceOf(actor).filter((c) => c.starts).length
	const commitsOf = (actor: string) => traceOf(actor).filter((c) => c.name === 'commitTransaction' && c.ok).length

	const expectWriteConflict = (actor: string, kind: string) => {
		const conflicts = conflictsOf(actor)
		expect(conflicts, `${actor}: failed commands with code 112`).to.have.lengthOf(1)
		expect(conflicts[0]?.name).to.equal('update')
		expect(conflicts[0]?.kind, 'the write that conflicted').to.equal(kind)
		expect(conflicts[0]?.failure?.codeName).to.equal('WriteConflict')
		expect(conflicts[0]?.failure?.errorLabels).to.include('TransientTransactionError')
	}

	const expectNoConflict = (actor: string) => {
		expect(
			traceOf(actor).filter((c) => !c.ok && c.name === 'update'),
			`${actor}: no failed write`
		).to.deep.equal([])
	}

	// every session an actor opened was ended
	const expectSessionsEnded = () => {
		expect(sessions.length).to.be.greaterThan(0)
		for (const { actor, session } of sessions) {
			expect(session.hasEnded, `session of ${actor}`).to.equal(true)
		}
	}

	// old password dead, new password the stored one, a later login with the old password answers 403
	async function expectOldPasswordRefused(login: TLogin, id: Types.ObjectId) {
		const stored = await storedPassword(login.kind, id)
		expect(await compareHashAsync(NEW_PWD, stored), 'stored hash verifies the new password').to.equal(true)
		expect(await compareHashAsync(OLD_PWD, stored), 'stored hash no longer verifies the old password').to.equal(false)
		expect(await settle(loginCall(login, OLD_PWD)), 'later login, old password').to.equal('403')
	}

	// ----- rows 10, 11a, 11b, for each package login

	for (const login of LOGINS) {
		describe(`${login.name}`, () => {
			let id: Types.ObjectId

			beforeEach(async () => {
				id = await seed(login.kind, login.email)
			})

			it('row 10: creds read before the reset commit, ensure after REV1 → the write of lastLogin conflicts (112), the re-run answers 403, no session', async () => {
				const outcome = await parked(() => loginCall(login), ENSURE, 0, async () => {
					expect(await settle(resetCall(login.kind, login.email)), 'reset answers true').to.equal('ok')
				})

				expect(outcome, DEADLINE_NOTE).to.equal('403')
				expectWriteConflict('login', 'lastLogin')
				expect(runsOf('login'), 'callback ran twice: conflict, then re-read of the new hash').to.equal(2)
				expect(commitsOf('login'), 'the login never committed').to.equal(0)
				expectNoConflict('reset')
				expect(commitsOf('reset')).to.equal(1)
				expect(live(id), 'no session made with the old password').to.deep.equal([])
				expect(store.log.filter((c) => c.name === 'setEx'), 'REV0 and REV1 ran').to.have.lengthOf(2)
				await expectOldPasswordRefused(login, id)
				expectSessionsEnded()
			})

			it('row 11a: creds read before the commit, ensure between REV0 and REV1 (REV1 parked) → the same conflict, no session', async () => {
				const ensure = store.hold(ENSURE)
				const loginOutcome = settle(loginCall(login))
				await ensure.reached
				const rev1 = store.hold('setEx', 1)
				const resetOutcome = settle(resetCall(login.kind, login.email))
				await rev1.reached

				ensure.release()
				const outcome = await loginOutcome
				rev1.release()

				expect(await resetOutcome).to.equal('ok')
				expect(outcome, DEADLINE_NOTE).to.equal('403')
				expectWriteConflict('login', 'lastLogin')
				expect(runsOf('login')).to.equal(2)
				expect(commitsOf('login')).to.equal(0)
				expect(live(id)).to.deep.equal([])
				await expectOldPasswordRefused(login, id)
				expectSessionsEnded()
			})

			it('row 11b: the login commits FIRST (reset parked before its password write) → the reset write conflicts, the re-run ends the session the login made', async () => {
				const reset = gatedReset(login.kind)
				const resetOutcome = settle(resetCall(login.kind, login.email, reset.mutation))
				await reset.reached

				const loginOutcome = await settle(loginCall(login))
				expect(loginOutcome, 'old password still valid: the login committed first').to.equal('ok')
				expect(live(id), 'the login session is live until the reset ends it').to.have.lengthOf(2)
				reset.open()

				expect(await resetOutcome).to.equal('ok')
				expectWriteConflict('reset', 'password')
				expect(runsOf('reset'), 'callback ran twice: conflict, then re-read of the row').to.equal(2)
				expect(commitsOf('reset')).to.equal(1)
				expectNoConflict('login')
				expect(runsOf('login')).to.equal(1)
				expect(commitsOf('login')).to.equal(1)
				expect(live(id), 'REV0 of the re-run and REV1 ended the login session').to.deep.equal([])
				await expectOldPasswordRefused(login, id)
				expectSessionsEnded()
			})
		})
	}

	// ----- controls: the conflict is the SAME document

	describe('controls: no shared document, no conflict', () => {
		it('another document of the same collection: login of Ann and reset of Bob both commit, no conflict, one run each', async () => {
			const ann = await seed('user', EMAIL)
			const bob = await seed('user', EMAIL_B)

			const outcome = await parked(() => loginCall(LOGINS[0] as TLogin), ENSURE, 0, async () => {
				expect(await settle(resetCall('user', EMAIL_B))).to.equal('ok')
			})

			expect(outcome, DEADLINE_NOTE).to.equal('ok')
			expectNoConflict('login')
			expectNoConflict('reset')
			expect(runsOf('login')).to.equal(1)
			expect(runsOf('reset')).to.equal(1)
			expect(commitsOf('login')).to.equal(1)
			expect(commitsOf('reset')).to.equal(1)
			expect(live(ann), 'Ann has her session').to.have.lengthOf(2)
			expect(mark(bob), 'the reset revoked Bob, not Ann').to.not.equal(mark(ann))
			expect(await compareHashAsync(NEW_PWD, await storedPassword('user', bob))).to.equal(true)
		})

		it('same _id in another collection: loginAdmin vs a reset flow over a model of its own collection → no conflict, the login keeps the old password', async () => {
			// L24: `loginAdmin` writes `UserAdminKoaUtils`; a reset flow over another collection shares no document with it
			const id = await seed('admin', ADMIN_EMAIL)
			await seed('other', ADMIN_EMAIL, id)
			const resetOther = createResetPwdFlow({ model: otherAdmins }).updatePassword
			const admin = LOGINS[2] as TLogin

			const outcome = await parked(() => loginCall(admin), ENSURE, 0, async () => {
				expect(await settle(resetCall('admin', ADMIN_EMAIL, resetOther))).to.equal('ok')
			})

			expect(outcome, `nothing stops the login: no document in common. ${DEADLINE_NOTE}`).to.equal('ok')
			expectNoConflict('login')
			expect(runsOf('login')).to.equal(1)
			expect(commitsOf('login')).to.equal(1)
			expect(await compareHashAsync(OLD_PWD, await storedPassword('admin', id)), 'its own collection kept the old password').to.equal(true)
			expect(await compareHashAsync(NEW_PWD, (await otherAdmins.collection.findOne({ _id: id }) as unknown as { login: { password: string } }).login.password)).to.equal(true)
		})
	})
})
