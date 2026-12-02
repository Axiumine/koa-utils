/**
 * Interleavings of per-user revoke vs session code. Drive REAL code over `fakeRedisStore`: guards, resolvers,
 * `ensureUserStamp`, `revokeUserSessions`, `applyPasswordReset`. Only Mongo faked (`FakeDoc`), mailer stubbed.
 *
 * Labels, local to this file. R = revoke called from outside. REV0 = 1st revoke, inside reset transaction
 * (`applyPasswordReset`). REV1 = 2nd revoke, after commit (`revokeAfterCommit`). Row N = 1 interleaving:
 * 1-2 resource req, 3-7 refresh, 8-9 package login, 10-12 old-password login vs reset (write conflict),
 * 13 consumer login that write nothing (+ WINDOW: recipe A ensure between REV0 and commit need REV1), 14-17 logout / revoke twice / SETNX vs SETEX, 18 mark expire or evict,
 * 19-20 Redis fail during reset. Each spec title carry its own property → no outside doc needed.
 *
 * Gate: `store.hold(label, skip)` park an actor BEFORE a command take effect → spec run R meanwhile → release.
 * Outcome read from final store state, not from stub calls: a session is live iff `isStampCurrent(stamp, mark)`.
 *
 * Mongo model (`FakeDoc` / `FakeTx`): write conflict when another tx hold an uncommitted write on the doc, or doc changed
 * since this tx snapshot. Snapshot taken at first read. Driver re-run callback on conflict, 3 runs max. This is the
 * documented MongoDB rule, NOT a proof of it. Rows 10, 11a, 11b also run vs a real replica set in
 * `revokeRealReplSet.replset.spec.mts` (`yarn test:replset`, opt in, docs/security.md L24). Rows 12a, 12b lean on the model only.
 *
 * Row 13 pin a HOLE on purpose: a consumer login that write nothing to user doc and read mark after creds keep a session
 * made with old password. Spec fail the day someone claim it closed → then docs change too.
 */
import { authenticatedAuthorizationHandler } from '../../../../dist/koa/middleware/authenticatedAuthorizationHandler/index.mjs'
import { authenticatedLogoutHandler } from '../../../../dist/koa/middleware/authenticatedLogoutHandler/index.mjs'
import { authenticatedResourceHandler } from '../../../../dist/koa/middleware/authenticatedResourceHandler/index.mjs'
import { login4Ever } from '../../../../dist/graphQL/schema/mutations/login4Ever.mjs'
import { logout } from '../../../../dist/graphQL/schema/mutations/logout.mjs'
import { refresh } from '../../../../dist/graphQL/schema/mutations/refresh.mjs'
import { createUpdatePasswordMutation } from '../../../../dist/graphQL/schema/mutations/updatePassword.mjs'
import { ensureUserStamp } from '../../../../dist/lib/Redis/ensureUserStamp.mjs'
import { readUserStamp } from '../../../../dist/lib/Redis/readUserStamp.mjs'
import { revokeUserSessions } from '../../../../dist/lib/Redis/revokeUserSessions.mjs'
import { isStampCurrent } from '../../../../dist/lib/access/isStampCurrent.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { storeRedisSessionKey } from '@private/graphQL/schema/mutations/storeRedisSessionKey.mjs'
import { expect } from 'chai'
import { GraphQLError } from 'graphql'
import Keygrip from 'keygrip'
import mongoose, { Types } from 'mongoose'
import { ClientClosedError } from 'redis'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { fakeRedisStore, type IFakeRedisStore } from '../../../helpers/fakeRedisStore.mjs'
import '../../../helpers/refreshCookieEnv.mjs'
import { ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'
import { STORED_A, TOKEN_A } from '../../../helpers/tokenFixtures.mjs'

// ---------------------------------------------------------------------------
// world: ids, keys, fake Mongo

const USER = new Types.ObjectId()
const HEX = USER.toHexString()
const ACCESS = '11111111-1111-4111-8111-111111111111'
const REFRESH = '22222222-2222-4222-8222-222222222222'
const EMAIL = 'u@test.com'
const OLD_PWD = 'oldpassword12'
const NEW_PWD = 'newpassword12'
// RESET_HASH = row value (digest of token). TOKEN_A = raw token submitted from mail.
const RESET_HASH = STORED_A
const OLD_STAMP = `s${'ab'.repeat(16)}`
const PREFIX = 'ilv:'
const MARK_KEY = `${PREFIX}stamp:${HEX}`
const accessKey = (uuid: string) => `${PREFIX}access:${uuid}`
const refreshKey = (uuid: string) => `${PREFIX}refresh:${uuid}`
const keygrip = new Keygrip(['k1'])

// transient: driver re-run the callback
class WriteConflict extends Error {
	readonly errorLabels = ['TransientTransactionError']
}

class FakeDoc {
	version = 0
	password = `h:${OLD_PWD}`
	resetHash: string | null = RESET_HASH
	lastLogin: Date | null = null
	lockedBy: FakeTx | null = null
	commits = 0
}

type TChange = Partial<Pick<FakeDoc, 'password' | 'resetHash' | 'lastLogin'>>

class FakeTx {
	private snapshot: { version: number; password: string; resetHash: string | null; lastLogin: Date | null } | null = null
	private pending: TChange = {}

	constructor(private readonly doc: FakeDoc) {}

	// snapshot taken at the first read, or at the first write when there was none
	private snap() {
		this.snapshot ??= { version: this.doc.version, password: this.doc.password, resetHash: this.doc.resetHash, lastLogin: this.doc.lastLogin }
		return this.snapshot
	}

	read() {
		return { ...this.snap(), ...this.pending }
	}

	write(change: TChange) {
		const { version } = this.snap()
		// the rule: another tx hold an uncommitted write, or the doc changed since our snapshot
		if ((this.doc.lockedBy !== null && this.doc.lockedBy !== this) || this.doc.version !== version) {
			throw new WriteConflict('write conflict')
		}
		this.doc.lockedBy = this
		Object.assign(this.pending, change)
	}

	commit() {
		if (this.doc.lockedBy === this) {
			Object.assign(this.doc, this.pending)
			this.doc.version++
			this.doc.commits++
			this.doc.lockedBy = null
		}
	}

	abort() {
		if (this.doc.lockedBy === this) {
			this.doc.lockedBy = null
		}
		this.pending = {}
	}
}

interface IFakeSession {
	tx: FakeTx | null
	withTransaction(fn: () => Promise<void>): Promise<void>
	endSession(): Promise<void>
}

function fakeSession(doc: FakeDoc): IFakeSession {
	const session: IFakeSession = {
		tx: null,
		async withTransaction(fn) {
			for (let attempt = 0; ; attempt++) {
				session.tx = new FakeTx(doc)
				try {
					await fn()
					session.tx.commit()
					return
				} catch (e) {
					session.tx.abort()
					if (!(e instanceof WriteConflict) || attempt >= 2) {
						throw e
					}
				}
			}
		},
		endSession: () => Promise.resolve()
	}
	return session
}

const txOf = (session: unknown) => (session as IFakeSession).tx as FakeTx

// deps of the reset flow over the fake doc. `gate` (optional) park the password write → login can run before it.
function resetDeps(doc: FakeDoc, gate?: Promise<void>) {
	return {
		getResetPwd: (session: unknown) => {
			const r = txOf(session).read()
			return Promise.resolve(
				r.resetHash === null ? null : { _id: USER, resetDateReq: new Date(), resetHash: r.resetHash, name: 'Ann' }
			)
		},
		updatePasswordDb: async (session: unknown, _id: unknown, pwd: string) => {
			await gate
			txOf(session).write({ password: `h:${pwd}` })
			return { modifiedCount: 1 }
		},
		removeResetReq: (session: unknown) => {
			txOf(session).write({ resetHash: null })
			return Promise.resolve()
		},
		doc
	}
}

// ---------------------------------------------------------------------------
// actors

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

const signedCookie = (token: string) => `refresh_token=${token}; refresh_token.sig=${keygrip.sign(`refresh_token=${token}`)}`

// refresh call as koa run it: guard, then resolver as the guard `next`
function refreshActor(token: string = REFRESH) {
	const cookies = { set: sinon.stub() }
	const ctx = { request: { header: { cookie: signedCookie(token) } }, state: {}, cookies } as never
	return {
		cookies,
		run: () => authenticatedAuthorizationHandler(keygrip)(ctx, () => refresh.resolve(null, {}, ctx) as Promise<unknown>),
		// token the client got in the Set-Cookie of the last successful call
		newToken: () => cookies.set.lastCall?.args[1] as string
	}
}

function resourceActor(next: () => Promise<unknown> = () => Promise.resolve(), uuid: string = ACCESS) {
	const ctx = { request: { header: { authorization: `Bearer access:${uuid}` } }, state: {} } as never
	return { run: () => authenticatedResourceHandler()(ctx, next as never) }
}

function loginActor(password: string = OLD_PWD) {
	const cookies = { set: sinon.stub() }
	return {
		cookies,
		run: () => login4Ever.resolve(null, { email: EMAIL, password }, { cookies } as never)
	}
}

function logoutActor() {
	const cookies = { set: sinon.stub(), get: sinon.stub() }
	const ctx = {
		request: { header: { cookie: signedCookie(REFRESH), authorization: `Bearer access:${ACCESS}` } },
		state: {},
		cookies
	} as never
	return { run: () => authenticatedLogoutHandler(keygrip)(ctx, () => logout.resolve(null, {}, ctx) as Promise<unknown>) }
}

// ---------------------------------------------------------------------------
// the spec

describe('revoke interleavings', () => {
	let store: IFakeRedisStore
	let doc: FakeDoc
	let confirmStub: sinon.SinonStub
	let savedRedisKey: string | undefined

	// every stub rebuilt from scratch: the enumeration below call it once per case. `withRedis` false → real client, never connected.
	async function world(withRedis = true) {
		sinon.restore()
		if (withRedis) {
			store = fakeRedisStore()
		}
		doc = new FakeDoc()
		confirmStub = sinon.stub(SocketLabsLib.prototype, 'sendResetPwdConfirmation').resolves()
		sinon.stub(mongoose, 'startSession').callsFake((async () => fakeSession(doc)) as never)
		sinon.stub(UserBase, 'findOne').callsFake((() => {
			let session: unknown
			const query = {
				select: () => query,
				session: (s: unknown) => {
					session = s
					return query
				},
				exec: () => {
					const r = txOf(session).read()
					return Promise.resolve({
						_id: USER,
						login: { password: r.password, lastLogin: r.lastLogin },
						account: { email: { valid: true }, deleted: false, disabled: false }
					})
				}
			}
			return query
		}) as never)
		sinon.stub(UserBase, 'updateOne').callsFake(((_filter: unknown, _update: unknown, options: { session: unknown }) => {
			txOf(options.session).write({ lastLogin: new Date() })
			return Promise.resolve({ modifiedCount: 1 })
		}) as never)
		const bcryptMod = (await import('@node-rs/bcrypt')).default
		sinon.stub(bcryptMod, 'compare').callsFake((async (clear: string, hash: string) => hash === `h:${clear}`) as never)
	}

	beforeEach(async () => {
		savedRedisKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = PREFIX
		await world()
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	// a session of USER as an earlier login left it. `stamp` undefined → legacy hash. `mark` null → no mark key.
	function seed(stamp: string | undefined, mark: string | null) {
		if (mark !== null) {
			store.seedString(MARK_KEY, mark, 7862400)
		}
		const stampField = stamp === undefined ? {} : { stamp }
		store.seedHash(accessKey(ACCESS), { id: HEX, ...stampField }, 3600)
		store.seedHash(refreshKey(REFRESH), { id: HEX, access: ACCESS, ...stampField }, 7776000)
	}

	const mark = () => store.strings.get(MARK_KEY) ?? null

	// session hashes still usable under the mark now in the store
	const live = () =>
		[...store.hashes]
			.filter(([key, hash]) => /(access|refresh):/.test(key) && isStampCurrent(hash['stamp'], mark()))
			.map(([key]) => key)

	// reset flow as the package builds it, over the fake doc; `revokeSessions` default = the real one over the fake store
	const reset = (deps = resetDeps(doc), revokeSessions?: Parameters<typeof createUpdatePasswordMutation>[0]['revokeSessions']) =>
		createUpdatePasswordMutation({
			getResetPwd: deps.getResetPwd as never,
			updatePasswordDb: deps.updatePasswordDb as never,
			removeResetReq: deps.removeResetReq as never,
			...(revokeSessions === undefined ? {} : { revokeSessions })
		}).resolve(null, { email: EMAIL, hash: TOKEN_A, password: NEW_PWD })

	// park `actor` before its (skip+1)-th command that matches, run `whileParked`, release; the actor outcome comes back
	async function parked(actor: () => Promise<unknown>, match: string, skip: number, whileParked: () => Promise<unknown>) {
		const gate = store.hold(match, skip)
		const done = settle(actor())
		await Promise.race([gate.reached, done])
		await whileParked()
		gate.release()
		return done
	}

	// ----- rows 1, 2: resource request against the revoke

	describe('rows 1 and 2: resource request', () => {
		it('row 1: R lands before the GET of the mark → 498', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			let served = false

			const outcome = await parked(resourceActor(async () => void (served = true)).run, 'get', 0, () => revokeUserSessions(HEX))

			expect(outcome).to.equal('498')
			expect(served).to.equal(false)
		})

		it('row 2: R lands after the GET → this request is served, the next one gets 498', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			let reachedNext!: () => void
			const inNext = new Promise<void>((resolve) => (reachedNext = resolve))
			let leaveNext!: () => void
			const stayInNext = new Promise<void>((resolve) => (leaveNext = resolve))
			const first = settle(
				resourceActor(async () => {
					reachedNext()
					await stayInNext
				}).run()
			)

			await inNext
			await revokeUserSessions(HEX)
			leaveNext()

			expect(await first, 'passed its GET before R returned: it is in flight, not "again"').to.equal('ok')
			expect(await settle(resourceActor().run())).to.equal('498')
		})
	})

	// ----- rows 3 to 7: refresh against the revoke

	describe('rows 3 to 7: refresh', () => {
		it('row 3: R lands before the guard ensure → 498, nothing written, nothing deleted', async () => {
			seed(OLD_STAMP, OLD_STAMP)

			const outcome = await parked(refreshActor().run, 'multi:setNX,expire,get', 0, () => revokeUserSessions(HEX))

			expect(outcome).to.equal('498')
			expect(store.log.filter((c) => c.name === 'multi:hSet,expire' || c.name === 'del')).to.deep.equal([])
			expect([...store.hashes.keys()].sort()).to.deep.equal([accessKey(ACCESS), refreshKey(REFRESH)].sort())
		})

		// where R land = command refresh parked at; each run BEFORE that command take effect
		const PARKS: Array<[string, string, number]> = [
			['row 4: after the ensure, before the first successor write', 'multi:hSet,expire', 0],
			['row 5a: between the two successor writes', 'multi:hSet,expire', 1],
			['row 5b: after both successor writes, before the delete of the old key', 'del', 0]
		]
		for (const [title, label, skip] of PARKS) {
			it(`${title} → 200 and a cookie, but the successor is dead at its first use`, async () => {
				seed(OLD_STAMP, OLD_STAMP)
				const actor = refreshActor()

				const outcome = await parked(actor.run, label, skip, () => revokeUserSessions(HEX))

				expect(outcome, 'the client got its 200').to.equal('ok')
				expect(actor.newToken()).to.be.a('string')
				expect(live(), 'no live session, successor included').to.deep.equal([])
				const written = [...store.hashes].filter(([key]) => key !== accessKey(ACCESS) && key !== refreshKey(REFRESH))
				expect(written, 'successor was written').to.have.lengthOf(2)
				for (const [, hash] of written) {
					expect(hash['stamp'], 'successor inherits the stamp of the old session').to.equal(OLD_STAMP)
				}
				expect(await settle(refreshActor(actor.newToken()).run()), 'first use of the successor').to.equal('498')
			})
		}

		it('row 5c: R lands after the cookie (the whole refresh is done) → successor dead', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			const actor = refreshActor()

			expect(await settle(actor.run())).to.equal('ok')
			await revokeUserSessions(HEX)

			expect(live()).to.deep.equal([])
			expect(await settle(refreshActor(actor.newToken()).run())).to.equal('498')
		})

		it('row 6: a loop of refresh calls with the latest cookie never wins: every call is 498 or yields a dead successor', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			const victim = refreshActor()
			// thief hold cookie victim just got, R land mid victim refresh
			await parked(victim.run, 'multi:hSet,expire', 0, () => revokeUserSessions(HEX))
			let token = victim.newToken()

			for (let i = 0; i < 3; i++) {
				const thief = refreshActor(token)
				const outcome = await settle(thief.run())
				expect(outcome, `call ${i + 1}`).to.equal('498')
			}

			expect(live()).to.deep.equal([])
		})

		it('row 6b (control): without a revoke the same loop keeps working, so the 498 above come from the stamp and nothing else', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			let token = REFRESH
			for (let i = 0; i < 3; i++) {
				const actor = refreshActor(token)
				expect(await settle(actor.run()), `call ${i + 1}`).to.equal('ok')
				token = actor.newToken()
			}

			expect(live(), 'the last refresh hash is live').to.include(refreshKey(token))

			await revokeUserSessions(HEX)

			expect(live()).to.deep.equal([])
		})

		it('row 7: two refreshes with one cookie against R: the second gets 498 and no successor, the first lineage is dead', async () => {
			// B-07 closed: refresh token single use. 2nd refresh pass its guard before the 1st deleted the old key → its DEL answer 0
			seed(OLD_STAMP, OLD_STAMP)
			const second = refreshActor()
			const first = refreshActor()

			const secondOutcome = await parked(second.run, 'multi:hSet,expire', 0, async () => {
				expect(await settle(first.run()), 'first refresh runs while the second is parked after its guard').to.equal('ok')
				await revokeUserSessions(HEX)
			})

			expect(secondOutcome).to.equal('498')
			expect(second.cookies.set.called, 'the loser sets no cookie').to.equal(false)
			expect(live()).to.deep.equal([])
			// left: seed access hash + the two of the first. The loser wrote two more and deleted them again
			const firstAccess = store.hashes.get(refreshKey(first.newToken()))?.['access'] as string
			expect([...store.hashes.keys()].sort()).to.deep.equal(
				[accessKey(ACCESS), accessKey(firstAccess), refreshKey(first.newToken())].sort()
			)
			const stamps = [...store.hashes.values()].map((h) => h['stamp'])
			expect(new Set(stamps)).to.deep.equal(new Set([OLD_STAMP]))
		})

		it('row 7b (no revoke): two refreshes with one cookie → exactly one live lineage, the second gets 498', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			const second = refreshActor()
			const first = refreshActor()

			const secondOutcome = await parked(second.run, 'multi:hSet,expire', 0, async () => {
				expect(await settle(first.run())).to.equal('ok')
			})

			expect(secondOutcome).to.equal('498')
			expect(second.cookies.set.called).to.equal(false)
			// the first lineage: its refresh hash is live and no other refresh hash is. Loser keys deleted, old refresh key gone.
			const refreshKeys = [...store.hashes.keys()].filter((key) => key.startsWith(`${PREFIX}refresh:`))
			expect(refreshKeys).to.deep.equal([refreshKey(first.newToken())])
			expect(store.hashes.has(refreshKey(REFRESH)), 'the redeemed key is gone').to.equal(false)
			expect([...store.hashes.keys()].filter((key) => key.startsWith(`${PREFIX}access:`))).to.have.lengthOf(2)
		})
	})

	// ----- rows 8, 9: package login against the revoke

	describe('rows 8 and 9: package login', () => {
		it('row 8: the ensure read the mark before R → session stamped with the old mark, dead', async () => {
			const actor = loginActor()

			const outcome = await parked(actor.run, 'multi:hSet,expire', 0, () => revokeUserSessions(HEX))

			expect(outcome).to.equal('ok')
			expect(live()).to.deep.equal([])
			expect([...store.hashes.values()].map((h) => h['stamp']).every((s) => typeof s === 'string' && s !== mark())).to.equal(true)
		})

		it('row 9: the ensure runs after R (a revoke for a disable, the account is not blocked) → a legitimate live session', async () => {
			const actor = loginActor()

			const outcome = await parked(actor.run, 'multi:setNX,expire,get', 0, () => revokeUserSessions(HEX))

			expect(outcome).to.equal('ok')
			expect(live()).to.have.lengthOf(2)
			expect(mark()?.startsWith('r')).to.equal(true)
			expect([...store.hashes.values()].map((h) => h['stamp'])).to.deep.equal([mark(), mark()])
		})
	})

	// ----- rows 10 to 12: login with the OLD password against a reset (write conflict)

	describe('rows 10 to 12: login with the old password against a reset', () => {
		// no session made with old password live; login answer 403 (re-run vs new hash)
		const expectNoOldPasswordSession = async (loginOutcome: string) => {
			expect(loginOutcome).to.equal('403')
			expect(live()).to.deep.equal([])
			expect(doc.password).to.equal(`h:${NEW_PWD}`)
		}

		it('row 10: credential read before the reset commit, ensure after REV1 → the lastLogin write conflicts, the re-run answers 403', async () => {
			const login = loginActor()

			const outcome = await parked(login.run, 'multi:setNX,expire,get', 0, async () => {
				expect(await settle(reset())).to.equal('ok')
			})

			await expectNoOldPasswordSession(outcome)
			expect(store.log.filter((c) => c.name === 'setEx'), 'REV0 and REV1 ran').to.have.lengthOf(2)
		})

		it('row 11a: credentials read before the commit, ensure between REV0 and REV1 (REV1 parked) → the same conflict, no session', async () => {
			const login = loginActor()
			const ensure = store.hold('multi:setNX,expire,get')
			const loginOutcome = settle(login.run())
			await ensure.reached
			const rev1 = store.hold('setEx', 1)
			const resetOutcome = settle(reset())
			await rev1.reached

			ensure.release()
			const outcome = await loginOutcome
			rev1.release()

			expect(await resetOutcome).to.equal('ok')
			await expectNoOldPasswordSession(outcome)
		})

		it('row 11b: the login commits FIRST (reset parked before its password write) → its stamp is REV0, REV1 replaces it: dead', async () => {
			// reset snapshot is older than the login commit → its write conflicts, reset re-runs: REV0 and REV1 end the
			// session the login made meanwhile
			let openWrite!: () => void
			const writeGate = new Promise<void>((resolve) => (openWrite = resolve))
			const resetOutcome = settle(reset(resetDeps(doc, writeGate)))
			await new Promise((resolve) => setImmediate(resolve))

			const loginOutcome = await settle(loginActor().run())
			expect(loginOutcome, 'old password still valid: login committed first').to.equal('ok')
			expect(live(), 'login session is live until the reset ends it').to.have.lengthOf(2)
			openWrite()

			expect(await resetOutcome).to.equal('ok')
			expect(live()).to.deep.equal([])
			expect(doc.password).to.equal(`h:${NEW_PWD}`)
		})

		it('row 12a: REV1 fails (Sentry only) after a good REV0 → the conflict still protects the package login', async () => {
			const probe: ISentryProbe = await startSentryProbe()
			try {
				store.failNext('setEx', new Error('redis down at REV1'), 1)
				const login = loginActor()

				const outcome = await parked(login.run, 'multi:setNX,expire,get', 0, async () => {
					expect(await settle(reset()), 'reset still answers true').to.equal('ok')
				})
				await probe.flush()

				await expectNoOldPasswordSession(outcome)
				expect(probe.texts()).to.include('redis down at REV1')
			} finally {
				await probe.stop()
			}
		})

		it('row 12b: REV0 skipped (REV1 only) → the conflict protects the package login, REV1 alone ends the older sessions', async () => {
			seed(OLD_STAMP, OLD_STAMP)
			let calls = 0
			const revokeOnlySecond = async (id: Types.ObjectId) => {
				calls++
				if (calls > 1) {
					await revokeUserSessions(id)
				}
			}
			const login = loginActor()

			const outcome = await parked(login.run, 'multi:setNX,expire,get', 0, async () => {
				expect(await settle(reset(resetDeps(doc), revokeOnlySecond))).to.equal('ok')
			})

			await expectNoOldPasswordSession(outcome)
			expect(calls).to.equal(2)
		})
	})

	// ----- row 13: consumer login that writes nothing, and recipe A (ensure before creds) of docs/code/lib-utilities.md

	describe('row 13: a consumer login that writes nothing to the user document', () => {
		const consumerSessionWrites = (stamp: string) => {
			const access = '33333333-3333-4333-8333-333333333333'
			const refreshUuid = '44444444-4444-4444-8444-444444444444'
			return Promise.all([
				storeRedisSessionKey(accessKey(access), { id: HEX, stamp }, 3600),
				storeRedisSessionKey(refreshKey(refreshUuid), { id: HEX, access, stamp }, 7776000)
			])
		}

		// the credentials as the consumer code reads them: no transaction, no write
		const readCredentialsOk = (password: string) => Promise.resolve(doc.password === `h:${password}`)

		it('THE HOLE: creds read, reset runs (REV0 + commit + REV1), then the mark is read → the session made with the OLD password survives', async () => {
			// documented limit (docs/security.md L24). Spec red → someone closed the hole:
			// then update docs/security.md and the recipe text, not this spec's expectation by itself.
			const credentialsOk = await readCredentialsOk(OLD_PWD)
			expect(await settle(reset())).to.equal('ok')
			const stamp = await ensureUserStamp(HEX)
			if (credentialsOk) {
				await consumerSessionWrites(stamp)
			}

			expect(credentialsOk).to.equal(true)
			expect(live(), 'both hashes of a session born from the old password are live').to.have.lengthOf(2)
		})

		// recipe A: read only _id, ensure, THEN read and verify the credentials, then write the hashes
		const recipeA = async (reachReset: Array<() => Promise<unknown>>) => {
			const stamp = await ensureUserStamp(HEX)
			await reachReset[0]?.()
			const credentialsOk = await readCredentialsOk(OLD_PWD)
			await reachReset[1]?.()
			if (credentialsOk) {
				await consumerSessionWrites(stamp)
			}
			await reachReset[2]?.()
		}

		for (const position of [0, 1, 2]) {
			it(`recipe A: the reset lands at step ${position} of the login (ensure, read creds, write hashes) → no live session from the old password`, async () => {
				const slots: Array<() => Promise<unknown>> = [async () => undefined, async () => undefined, async () => undefined]
				slots[position] = () => reset()
				const before = doc.password

				await recipeA(slots)

				expect(before).to.equal(`h:${OLD_PWD}`)
				expect(doc.password).to.equal(`h:${NEW_PWD}`)
				expect(live(), 'REV0 replaced the mark after the stamp was read, or the creds no longer verify').to.deep.equal([])
			})
		}

		it('recipe A with the reset done BEFORE the ensure: the old password no longer verifies, nothing is written', async () => {
			await reset()

			await recipeA([])

			expect(live()).to.deep.equal([])
			expect([...store.hashes.keys()].filter((k) => /(access|refresh):/.test(k))).to.deep.equal([])
		})

		// window: whole recipe A run INSIDE the 1st revoke call, after REV0 wrote mark r1, before commit. Old pwd still verify.
		// `rev1` = what 2nd call (REV1, after commit) do. Return: login ran, reset answer.
		const resetWithRecipeAInWindow = async (rev1: 'works' | 'fails') => {
			let calls = 0
			let loginRan = false
			const revokeSessions = async (id: Types.ObjectId) => {
				calls++
				if (calls === 1) {
					await revokeUserSessions(id)
					await recipeA([])
					loginRan = true
				} else if (rev1 === 'fails') {
					throw new Error('redis down at REV1')
				} else {
					await revokeUserSessions(id)
				}
			}

			const answer = await settle(reset(resetDeps(doc), revokeSessions))

			return { answer, loginRan, calls }
		}

		it('WINDOW: ensure between REV0 and the commit, REV1 fails (Sentry only) → the session made with the OLD password survives: recipe A needs REV1', async () => {
			// documented limit (docs/security.md L22, L24, recipe A text). Spec red → someone closed the window:
			// then update those docs, not this expectation by itself. recipe B not hit: its write conflict does not need REV1 (row 12a).
			const probe: ISentryProbe = await startSentryProbe()
			try {
				const { answer, loginRan, calls } = await resetWithRecipeAInWindow('fails')
				await probe.flush()

				expect(answer, 'reset still answers true').to.equal('ok')
				expect(loginRan).to.equal(true)
				expect(calls, 'REV0 and REV1').to.equal(2)
				expect(doc.password).to.equal(`h:${NEW_PWD}`)
				expect(probe.texts()).to.include('redis down at REV1')
				expect(mark()?.startsWith('r'), 'mark still the one REV0 wrote').to.equal(true)
				expect(live(), 'both hashes of a session born from the old password are live').to.have.lengthOf(2)
			} finally {
				await probe.stop()
			}
		})

		it('WINDOW control: same interleaving, REV1 works → REV1 replaces the mark, the session made with the old password dies', async () => {
			const { answer, loginRan, calls } = await resetWithRecipeAInWindow('works')

			expect(answer).to.equal('ok')
			expect(loginRan).to.equal(true)
			expect(calls).to.equal(2)
			expect(doc.password).to.equal(`h:${NEW_PWD}`)
			expect([...store.hashes.keys()].filter((k) => /(access|refresh):/.test(k)), 'the login did write both hashes').to.have.lengthOf(2)
			expect(live()).to.deep.equal([])
		})
	})

	// ----- rows 14 to 17

	describe('rows 14 to 17: logout, revoke twice, SETNX against SETEX', () => {
		it('row 14: logout and revoke commute: both orders leave no session and no key', async () => {
			for (const revokeFirst of [true, false]) {
				await world()
				seed(OLD_STAMP, OLD_STAMP)
				if (revokeFirst) {
					await revokeUserSessions(HEX)
				}

				expect(await settle(logoutActor().run()), `revokeFirst=${revokeFirst}`).to.equal('ok')
				if (!revokeFirst) {
					await revokeUserSessions(HEX)
				}

				expect(live()).to.deep.equal([])
				expect([...store.hashes.keys()], 'a revoked session is still deleted by its logout').to.deep.equal([])
			}
		})

		it('row 15: a refresh parked after its guard is refused (498) when a logout that completes meanwhile deleted its refresh key', async () => {
			// B-07 closed: the refresh DEL of the old key answer 0 → loser delete its 2 successors, no cookie. Logout still win.
			seed(OLD_STAMP, OLD_STAMP)
			const actor = refreshActor()

			const outcome = await parked(actor.run, 'multi:hSet,expire', 0, async () => {
				expect(await settle(logoutActor().run())).to.equal('ok')
			})

			expect(outcome).to.equal('498')
			expect(actor.cookies.set.called, 'no cookie for a session the logout ended').to.equal(false)
			expect(live(), 'no live successor after the logout').to.deep.equal([])
			expect([...store.hashes.keys()], 'the loser left no key behind').to.deep.equal([])
		})

		it('row 15b (not closed): a logout with the old cookie AFTER a finished refresh answers 204 and the successor stays alive', async () => {
			// Reverse order of row 15, documented limit (docs/security.md R2, L26). Old refresh key already deleted by the
			// refresh → logout find nothing, clear the cookie, delete nothing. Successor session never named by that cookie.
			// Spec fail the day a fix lands → then update docs too.
			seed(OLD_STAMP, OLD_STAMP)
			const actor = refreshActor()
			expect(await settle(actor.run())).to.equal('ok')
			const successor = actor.newToken()

			expect(await settle(logoutActor().run()), 'logout with the old cookie: already done').to.equal('204')

			expect(live(), 'the successor refresh hash is still live').to.include(refreshKey(successor))
			const successorAccess = store.hashes.get(refreshKey(successor))?.['access'] as string
			expect(live(), 'and so is its access hash').to.include(accessKey(successorAccess))
			// the successor works: it refreshes again
			expect(await settle(refreshActor(successor).run())).to.equal('ok')
		})

		it('row 15c (not closed): a logout that passed its guard before the refresh DEL, and deletes after it, answers true and the successor stays alive', async () => {
			// Wider than 15b: logout already past its guard (hGet found the old key) when the refresh run. Its own delete of the
			// old key then find nothing → no way to name the successor. Documented limit (docs/security.md R2, L26).
			// Spec fail the day a fix lands → then update docs too.
			seed(OLD_STAMP, OLD_STAMP)
			const actor = refreshActor()

			const outcome = await parked(logoutActor().run, 'multi:hGet,del', 0, async () => {
				expect(await settle(actor.run()), 'refresh finishes while the logout is parked').to.equal('ok')
			})

			expect(outcome, 'the logout answers true').to.equal('ok')
			const successor = actor.newToken()
			expect(live(), 'the successor refresh hash is still live').to.include(refreshKey(successor))
			const successorAccess = store.hashes.get(refreshKey(successor))?.['access'] as string
			expect(live(), 'and so is its access hash').to.include(accessKey(successorAccess))
		})

		it('row 16: revoke against revoke: last write wins, a session made between them dies at the second', async () => {
			await revokeUserSessions(HEX)
			const first = mark()
			const stamp = await ensureUserStamp(HEX)
			expect(stamp, 'a session made between them reads the first mark').to.equal(first)
			store.seedHash(accessKey(ACCESS), { id: HEX, stamp }, 3600)
			expect(live()).to.have.lengthOf(1)

			await revokeUserSessions(HEX)

			expect(mark()).to.not.equal(first)
			expect(mark()?.startsWith('r')).to.equal(true)
			expect(live()).to.deep.equal([])
		})

		it('row 17: SETNX loses to an existing mark, SETEX overwrites a seed: a session stamped with the seed dies', async () => {
			// SETNX after R: keeps R
			await revokeUserSessions(HEX)
			const revoked = mark()
			expect(await ensureUserStamp(HEX)).to.equal(revoked)
			expect(mark()).to.equal(revoked)

			// SETEX after a seed: replaces it
			await world()
			const seedStamp = await ensureUserStamp(HEX)
			expect(seedStamp.startsWith('s')).to.equal(true)
			store.seedHash(accessKey(ACCESS), { id: HEX, stamp: seedStamp }, 3600)
			expect(live()).to.have.lengthOf(1)
			await revokeUserSessions(HEX)
			expect(live()).to.deep.equal([])
		})
	})

	// ----- row 18

	describe('row 18: the mark expires or is evicted', () => {
		const STAMPED = { id: HEX, stamp: OLD_STAMP }

		for (const [title, lose] of [
			['expires: 91 days pass', () => store.advance((7862400 + 1) * 1000)],
			['is evicted', () => void store.strings.delete(MARK_KEY)]
		] as Array<[string, () => void]>) {
			it(`${title} → a stamped session fails closed (498), a legacy one stays valid (the one fail-open case)`, async () => {
				store.seedString(MARK_KEY, OLD_STAMP, 7862400)
				// hashes outlive mark here: consumer-written or long-lived session
				store.seedHash(accessKey(ACCESS), STAMPED, 100 * 86400)
				const legacy = '55555555-5555-4555-8555-555555555555'
				store.seedHash(accessKey(legacy), { id: HEX }, 100 * 86400)
				expect(await settle(resourceActor().run()), 'before the loss').to.equal('ok')

				lose()

				expect(await settle(resourceActor().run()), 'stamped').to.equal('498')
				expect(await settle(resourceActor(undefined, legacy).run()), 'legacy: absent mark is not a revoke').to.equal('ok')
			})
		}

		it('a legacy session dies once a revoke mark exists, and a lost revoke mark brings it back (documented fail-open)', async () => {
			const legacy = '66666666-6666-4666-8666-666666666666'
			store.seedHash(accessKey(legacy), { id: HEX }, 3600)
			await revokeUserSessions(HEX)
			expect(await settle(resourceActor(undefined, legacy).run())).to.equal('498')

			store.strings.delete(MARK_KEY)

			expect(await settle(resourceActor(undefined, legacy).run()), 'lost r-mark, legacy valid again (docs/security.md L23)').to.equal('ok')
		})

		it('a revoke mark that EXPIRES brings back a stamp-less hash that outlives it; a stamped one stays dead (docs/security.md L23)', async () => {
			// 1y remember-me hashes written by consumer code. User revoked at day 0, then nobody touch the mark for 91 days.
			const legacy = '77777777-7777-4777-8777-777777777777'
			store.seedHash(accessKey(legacy), { id: HEX }, 365 * 86400)
			store.seedHash(accessKey(ACCESS), { id: HEX, stamp: OLD_STAMP }, 365 * 86400)
			await revokeUserSessions(HEX)
			expect(await settle(resourceActor(undefined, legacy).run()), 'legacy, before expiry').to.equal('498')
			expect(await settle(resourceActor().run()), 'stamped, before expiry').to.equal('498')

			store.advance((7862400 + 1) * 1000)

			expect(await settle(resourceActor(undefined, legacy).run()), 'legacy, mark expired: valid again').to.equal('ok')
			expect(await settle(resourceActor().run()), 'stamped, mark expired: fail closed').to.equal('498')
		})
	})

	// ----- rows 19, 20

	describe('rows 19 and 20: Redis fails during a reset', () => {
		const intact = () => {
			expect(doc.password, 'password unchanged').to.equal(`h:${OLD_PWD}`)
			expect(doc.resetHash, 'link still valid').to.equal(RESET_HASH)
			expect(doc.commits, 'commit never reached').to.equal(0)
			expect(confirmStub.called, 'no mail').to.equal(false)
		}

		it('row 19a: Redis rejects at REV0 → 500, the transaction aborts, password and link intact', async () => {
			store.failNext('setEx', new Error('redis down'))

			await expectGraphQLErrorAsync(() => reset(), 500, 'Internal Server Error')

			intact()
			expect(store.strings.has(MARK_KEY)).to.equal(false)
		})

		it('row 19b: Redis never answers at REV0 → cut at 3000 ms, 500, intact; a late SETEX only ends sessions (safe direction)', async () => {
			const gate = store.hold('setEx')
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			let outcome: Promise<TOutcome>
			try {
				outcome = settle(reset())
				await gate.reached
				await clock.tickAsync(2999)
				expect(doc.commits, 'still waiting').to.equal(0)
				await clock.tickAsync(1)
			} finally {
				clock.restore()
			}

			expect(await outcome).to.equal('500')
			intact()
			gate.release()
			await new Promise((resolve) => setImmediate(resolve))
			expect(mark()?.startsWith('r'), 'the queued SETEX applied late').to.equal(true)
		})

		it('row 20a: Redis rejects at REV1 → true, mail sent, password changed, the failure goes to Sentry', async () => {
			const probe: ISentryProbe = await startSentryProbe()
			try {
				store.failNext('setEx', new Error('redis down at REV1'), 1)

				expect(await settle(reset())).to.equal('ok')
				await probe.flush()

				expect(doc.password).to.equal(`h:${NEW_PWD}`)
				expect(confirmStub.calledOnce).to.equal(true)
				expect(probe.texts()).to.deep.equal(['redis down at REV1'])
				expect(mark()?.startsWith('r'), 'REV0 already ended every older session').to.equal(true)
			} finally {
				await probe.stop()
			}
		})

		it('row 20b: Redis never answers at REV1 → cut at 3000 ms, still true, the timeout goes to Sentry', async () => {
			const probe: ISentryProbe = await startSentryProbe()
			const gate = store.hold('setEx', 1)
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			let outcome: Promise<TOutcome>
			try {
				outcome = settle(reset())
				await gate.reached
				await clock.tickAsync(3000)
			} finally {
				clock.restore()
			}
			try {
				expect(await outcome).to.equal('ok')
				await probe.flush()

				expect(probe.texts()).to.deep.equal(['revokeSessions timed out'])
				expect(confirmStub.calledOnce, 'the mail follows the timed-out REV1').to.equal(true)
				expect(doc.password).to.equal(`h:${NEW_PWD}`)
			} finally {
				gate.release()
				await probe.stop()
			}
		})

		it('client closed (RedisConnect() never called in this process): the revoke rejects with ClientClosedError, reset answers 500 and changes nothing', async () => {
			// no store here: the real client, never connected
			await world(false)
			let caught: unknown
			try {
				await redisClient.setEx(MARK_KEY, 1, 'x')
			} catch (e) {
				caught = e
			}
			expect(caught).to.be.instanceOf(ClientClosedError)

			await expectGraphQLErrorAsync(() => reset(), 500, 'Internal Server Error')

			intact()
		})
	})

	// ----- exhaustive enumeration: one actor against the revoke at every position of its Redis commands

	// scope: 1 stamped refresh, 1 legacy refresh, 1 login. 2 refreshes with 1 cookie = row 7. Reset vs login = rows 10 to 12. Hand-picked.
	describe('exhaustive: R at every position of the command stream of a stamped refresh, a legacy refresh and a login', () => {
		interface IActor {
			run(): Promise<unknown>
		}

		// run `make` once with no revoke to count its Redis commands, then once per position k: park before the (k+1)-th
		// command, R, release. k = N is "R after the actor is done" (no hold: it would never fire and park R itself).
		// `check` get the actor outcome ('ok' or http status, see settle).
		async function everyPosition(
			prepare: () => void,
			make: () => IActor,
			check: (k: number, order: string[], outcome: TOutcome) => void
		) {
			await world()
			prepare()
			await make().run()
			const total = store.log.length
			expect(total).to.be.greaterThan(2)

			for (let k = 0; k <= total; k++) {
				await world()
				prepare()
				const actor = make()
				let outcome: TOutcome
				if (k === total) {
					outcome = await settle(actor.run())
					await revokeUserSessions(HEX)
				} else {
					const gate = store.hold(() => true, k)
					const done = settle(actor.run())
					const reached = await Promise.race([gate.reached.then(() => true), done.then(() => false)])
					expect(reached, `the actor has a command at position ${k}`).to.equal(true)
					await revokeUserSessions(HEX)
					gate.release()
					outcome = await done
				}
				check(
					k,
					store.log.map((c) => c.name),
					outcome
				)
			}
		}

		it('stamped refresh: whatever the position of R, no session is live afterwards and the call answered 200 or 498', async () => {
			await everyPosition(
				() => seed(OLD_STAMP, OLD_STAMP),
				() => refreshActor(),
				(k, _order, outcome) => {
					expect(live(), `R at position ${k}`).to.deep.equal([])
					expect(['ok', '498'], `R at position ${k}: outcome ${outcome}`).to.include(outcome)
				}
			)
		})

		it('legacy refresh (no stamp, no mark yet): whatever the position of R, no session is live afterwards and the call answered 200 or 498', async () => {
			await everyPosition(
				() => seed(undefined, null),
				() => refreshActor(),
				(k, _order, outcome) => {
					expect(live(), `R at position ${k}`).to.deep.equal([])
					expect(['ok', '498'], `R at position ${k}: outcome ${outcome}`).to.include(outcome)
				}
			)
		})

		it('login: a live session exists iff the ensure ran after R, and then it carries the R mark', async () => {
			await everyPosition(
				() => undefined,
				() => loginActor(),
				(k, order, outcome) => {
					expect(outcome, `R at position ${k}: login never fails, R only decides if its session lives`).to.equal('ok')
					const ensureAt = order.indexOf('multi:setNX,expire,get')
					const revokeAt = order.indexOf('setEx')
					const ensureAfterRevoke = revokeAt !== -1 && ensureAt > revokeAt
					if (ensureAfterRevoke) {
						expect(live(), `R at position ${k}: ensure after R is a legitimate new login`).to.have.lengthOf(2)
						expect([...store.hashes.values()].map((h) => h['stamp'])).to.deep.equal([mark(), mark()])
					} else {
						expect(live(), `R at position ${k}: ensure before R`).to.deep.equal([])
					}
				}
			)
		})
	})

	it('readUserStamp sees the mark a revoke wrote (the consumer guard recipe)', async () => {
		expect(await readUserStamp(HEX)).to.equal(null)

		await revokeUserSessions(HEX)

		expect(await readUserStamp(HEX)).to.equal(mark())
	})
})
