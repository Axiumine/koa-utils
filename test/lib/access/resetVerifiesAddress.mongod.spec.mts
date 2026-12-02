/**
 * Password reset verifies the address, real mongod (mongodb-memory-server, standalone).
 *
 * Reset link prove inbox as activation link does → `updatePassword` set `paths.valid` (default `account.email.valid`) `true`
 * in same `$set` as the password. Stub-based specs decide doc shape → cannot show bytes in collection. Here row = real:
 * - pending row: valid true, password new, reset slot cleared; `account.email.hash`, `requestTimes`, `dateLastReq` byte-identical
 * - old activation link after reset → refused as already valid, row unchanged
 * - login: 403 before reset (unverified), ok after
 * - `valid: undefined` → password only, row stay pending
 * - own layout / model w/o the path: only `strict: true` schema drop it; `strict: 'throw'` + strict:false w/ db validator forbidding
 *   unknown fields refuse every reset until `valid: undefined` or own path passed (hazard documented in `lib-access.md`)
 * - disabled / deleted pending row, wrong token: refused, row not verified
 * - verified row w/ email change in flight: reset leave `newEmailTmp`, hash, `requestTimes` alone
 * Rows seeded via raw driver (exact stored values). Standalone mongod no transactions → `startSession` stubbed to real
 * session, `withTransaction` run callback once.
 */
import { createResetPwdFlow } from '../../../dist/lib/access/createResetPwdFlow.mjs'
import { createVerifyEmailFlow } from '../../../dist/lib/access/createVerifyEmailFlow.mjs'
import { login4Ever } from '../../../dist/graphQL/schema/mutations/login4Ever.mjs'
import { compareHashAsync } from '@lib/hash.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { hash as bcryptHash } from '@node-rs/bcrypt'
import mongoose, { Types } from 'mongoose'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../../helpers/assertGraphQLError.mjs'
import { fakeRedisStore } from '../../helpers/fakeRedisStore.mjs'
import { fakeVerifyEmailMailer } from '../../helpers/fakeVerifyEmailMailer.mjs'
import { STORED_A, STORED_B, TOKEN_A, TOKEN_B } from '../../helpers/tokenFixtures.mjs'

const PASSWORD = 'correct-horse-battery'
const NEW_PASSWORD = 'another-long-password'
const EMAIL = 'pending@reset-verifies.test'
const ACTIVATION_DATE = new Date('2026-11-01T10:00:00.000Z')

describe('a password reset verifies the address, on a real mongod', function () {
	this.timeout(120000)

	let server: MongoMemoryServer
	let pwdHash: string
	let savedRedisKey: string | undefined

	before(async function () {
		this.timeout(120000)
		server = await MongoMemoryServer.create()
		await mongoose.connect(server.getUri(), { dbName: 'resetVerifiesSpec' })
		// cost 4 → fast, compare still real
		pwdHash = await bcryptHash(PASSWORD, 4)
	})

	after(async () => {
		await mongoose.disconnect()
		await server.stop()
	})

	beforeEach(async () => {
		await UserBase.collection.deleteMany({})
		savedRedisKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = 'resetverifies:'
		fakeRedisStore()
		// standalone mongod: real session (queries carry it), `withTransaction` run callback once
		const realStart = mongoose.startSession.bind(mongoose)
		sinon.stub(mongoose, 'startSession').callsFake((async (...args: Parameters<typeof mongoose.startSession>) => {
			const session = await realStart(...args)
			Object.assign(session, {
				withTransaction: async (fn: () => Promise<unknown>) => {
					await fn()
				}
			})
			return session
		}) as never)
		sinon.stub(SocketLabsLib.prototype, 'sendResetPwdConfirmation').resolves(true)
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	interface ISeed {
		valid?: boolean
		disabled?: boolean
		deleted?: boolean
		newEmailTmp?: string
	}

	// pending registration (or verified row), activation slot + reset slot both live, raw driver → exact stored values
	async function seedUser(over: ISeed = {}) {
		const _id = new Types.ObjectId()
		await UserBase.collection.insertOne({
			_id,
			login: { email: EMAIL, password: pwdHash },
			account: {
				email: {
					valid: over.valid ?? false,
					dateLastReq: ACTIVATION_DATE,
					requestTimes: 3,
					hash: STORED_A,
					...(over.newEmailTmp === undefined ? {} : { newEmailTmp: over.newEmailTmp })
				},
				registrationDate: ACTIVATION_DATE,
				resetHash: STORED_B,
				resetDateReq: new Date(),
				...(over.disabled === undefined ? {} : { disabled: over.disabled }),
				...(over.deleted === undefined ? {} : { deleted: over.deleted })
			},
			personalData: { name: 'Pending' }
		})
		return _id
	}

	const rawRow = async (_id: Types.ObjectId) => await UserBase.collection.findOne({ _id })

	interface IRawAccount {
		email: { valid: boolean; hash?: string; requestTimes?: number; dateLastReq?: Date; newEmailTmp?: string }
		resetHash?: string
		resetDateReq?: Date
	}
	const accountOf = (row: Record<string, unknown> | null) => (row as { account: IRawAccount }).account
	const passwordOf = (row: Record<string, unknown> | null) => (row as { login: { password: string } }).login.password

	const flow = (extra: { paths?: NonNullable<Parameters<typeof createResetPwdFlow>[0]['paths']> } = {}) =>
		createResetPwdFlow({
			model: UserBase,
			mailer: { sendEmailReset: sinon.stub().resolves() },
			revokeSessions: false,
			...extra
		})

	const reset = (extra?: Parameters<typeof flow>[0]) =>
		flow(extra).updatePassword.resolve(null, { email: EMAIL, hash: TOKEN_B, password: NEW_PASSWORD })

	const ctx = () => ({ cookies: { set: sinon.stub() } }) as never

	it('a reset on a pending registration sets account.email.valid and leaves the activation slot byte-identical', async () => {
		const _id = await seedUser()
		const before = accountOf(await rawRow(_id))

		expect(await reset()).to.equal(true)

		const row = await rawRow(_id)
		const account = accountOf(row)
		expect(account.email.valid).to.equal(true)
		// 2-hash invariant: reset write only `valid` of the activation block
		expect(account.email.hash).to.equal(STORED_A)
		expect(account.email.requestTimes).to.equal(3)
		expect(account.email.dateLastReq).to.deep.equal(ACTIVATION_DATE)
		expect({ ...account.email, valid: false }).to.deep.equal(before.email)
		// reset slot consumed, password replaced
		expect(account.resetHash).to.equal(undefined)
		expect(account.resetDateReq).to.equal(undefined)
		expect(await compareHashAsync(NEW_PASSWORD, passwordOf(row))).to.equal(true)
	})

	it('the old activation link is refused as already valid after the reset, and changes nothing', async () => {
		const _id = await seedUser()
		await reset()
		const afterReset = await rawRow(_id)
		const mailer = fakeVerifyEmailMailer()
		const redirects: string[] = []

		await createVerifyEmailFlow({ model: UserBase, mailer }).routerVerifyEmail()({
			params: { email: EMAIL, hash: TOKEN_A },
			redirect: (url: string) => redirects.push(url)
		} as never)

		expect(redirects).to.deep.equal(['/x/email-check'])
		expect(mailer.emailAlreadyValid.calledOnceWithExactly(EMAIL)).to.equal(true)
		expect(mailer.sendWelcome.called).to.equal(false)
		expect(await rawRow(_id)).to.deep.equal(afterReset)
	})

	it('the account that answered 403 on login (unverified) logs in with the new password after the reset', async () => {
		await seedUser()
		await expectGraphQLErrorAsync(() => login4Ever.resolve(null, { email: EMAIL, password: PASSWORD }, ctx()), 403, 'Forbidden')

		await reset()

		const out = await login4Ever.resolve(null, { email: EMAIL, password: NEW_PASSWORD }, ctx())
		expect(out.accessToken).to.be.a('string').and.not.equal('')
	})

	it('valid: undefined writes the password only: the row stays pending', async () => {
		const _id = await seedUser()

		expect(await reset({ paths: { valid: undefined } })).to.equal(true)

		const row = await rawRow(_id)
		expect(accountOf(row).email.valid).to.equal(false)
		expect(await compareHashAsync(NEW_PASSWORD, passwordOf(row))).to.equal(true)
	})

	it('a verified row with an email change in flight: the reset leaves newEmailTmp, hash and requestTimes alone', async () => {
		const _id = await seedUser({ valid: true, newEmailTmp: 'new@reset-verifies.test' })
		const before = accountOf(await rawRow(_id))

		await reset()

		const account = accountOf(await rawRow(_id))
		expect(account.email).to.deep.equal(before.email)
		expect(account.email.newEmailTmp).to.equal('new@reset-verifies.test')
	})

	it('SECURITY: a wrong token is refused, nothing is verified, nothing changes', async () => {
		const _id = await seedUser()
		const before = await rawRow(_id)

		await expectGraphQLErrorAsync(
			() => flow().updatePassword.resolve(null, { email: EMAIL, hash: TOKEN_A, password: NEW_PASSWORD }),
			403,
			'Forbidden'
		)

		expect(await rawRow(_id)).to.deep.equal(before)
	})

	it('SECURITY: the stored digest as the token is refused, the row stays pending', async () => {
		const _id = await seedUser()
		const before = await rawRow(_id)

		await expectGraphQLErrorAsync(
			() => flow().updatePassword.resolve(null, { email: EMAIL, hash: STORED_B, password: NEW_PASSWORD }),
			403,
			'Forbidden'
		)

		expect(await rawRow(_id)).to.deep.equal(before)
	})

	for (const flag of ['disabled', 'deleted'] as const) {
		it(`SECURITY: a ${flag} pending row is refused like an unknown address: a reset never activates it`, async () => {
			const _id = await seedUser({ [flag]: true })
			const before = await rawRow(_id)

			await expectGraphQLErrorAsync(() => reset(), 403, 'Forbidden')

			const account = accountOf(await rawRow(_id))
			expect(account.email.valid).to.equal(false)
			expect(await rawRow(_id)).to.deep.equal(before)
		})
	}

	// -------------------------------------------------------------------------
	// own layout: a flow that does not pass `valid` inherits the default path
	// -------------------------------------------------------------------------

	describe('a flow with its own layout and model', () => {
		const COLLECTION = 'ownLayoutAccounts'
		// layout w/ no field in common w/ UserBase; `resetClear` = container (strict-subdocument layout)
		const OWN_PATHS = {
			email: 'mail',
			password: 'pwd',
			name: 'profile.fullName',
			resetDateReq: 'resetPwd.resetDateReq',
			resetHash: 'resetPwd.resetHash',
			deleted: 'state.gone',
			disabled: 'state.locked',
			resetClear: ['resetPwd']
		}

		const ownRow = (_id: Types.ObjectId) => ({
			_id,
			mail: EMAIL,
			pwd: pwdHash,
			profile: { fullName: 'Own' },
			resetPwd: { resetDateReq: new Date(), resetHash: STORED_B }
		})

		// strict schema (default) holding none of the `account` tree
		const strictModel = () =>
			mongoose.models['OwnLayoutStrict'] ??
			mongoose.model(
				'OwnLayoutStrict',
				new mongoose.Schema(
					{
						mail: String,
						pwd: String,
						profile: { fullName: String },
						resetPwd: { resetDateReq: Date, resetHash: String },
						verified: Boolean
					},
					{ collection: COLLECTION }
				)
			)

		// non-strict schema + collection validator that forbids unknown fields: nothing filters the write client side
		const looseModel = () =>
			mongoose.models['OwnLayoutLoose'] ??
			mongoose.model('OwnLayoutLoose', new mongoose.Schema({}, { strict: false, collection: COLLECTION }))

		const resetOn = async (model: ReturnType<typeof strictModel>, paths: Record<string, unknown>) =>
			await createResetPwdFlow({
				model,
				paths: paths as never,
				mailer: { sendEmailReset: sinon.stub().resolves() },
				revokeSessions: false
			}).updatePassword.resolve(null, { email: EMAIL, hash: TOKEN_B, password: NEW_PASSWORD })

		beforeEach(async () => {
			await mongoose.connection.collection(COLLECTION).drop().catch(() => undefined)
		})

		it('own valid path: set true next to the new password', async () => {
			const _id = new Types.ObjectId()
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(_id))

			expect(await resetOn(strictModel(), { ...OWN_PATHS, valid: 'verified' })).to.equal(true)

			const row = await mongoose.connection.collection(COLLECTION).findOne({ _id })
			expect(row?.['verified']).to.equal(true)
			expect(await compareHashAsync(NEW_PASSWORD, row?.['pwd'] as string)).to.equal(true)
		})

		it('a strict schema without the default path drops it: the reset works and no account tree appears', async () => {
			const _id = new Types.ObjectId()
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(_id))

			expect(await resetOn(strictModel(), OWN_PATHS)).to.equal(true)

			const row = await mongoose.connection.collection(COLLECTION).findOne({ _id })
			expect(row).to.not.have.property('account')
			expect(await compareHashAsync(NEW_PASSWORD, row?.['pwd'] as string)).to.equal(true)
		})

		it("a schema with strict: 'throw' refuses the default path: every reset fails and the password stays, until valid is passed or switched off", async () => {
			const throwing = () =>
				mongoose.models['OwnLayoutThrow'] ??
				mongoose.model(
					'OwnLayoutThrow',
					new mongoose.Schema(
						{ mail: String, pwd: String, profile: { fullName: String }, resetPwd: { resetDateReq: Date, resetHash: String }, verified: Boolean },
						{ collection: COLLECTION, strict: 'throw' }
					)
				)
			const _id = new Types.ObjectId()
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(_id))

			let refused: unknown
			try {
				await resetOn(throwing() as never, OWN_PATHS)
			} catch (e) {
				refused = e
			}
			expect(refused).to.not.equal(undefined)
			expect((await mongoose.connection.collection(COLLECTION).findOne({ _id }))?.['pwd']).to.equal(pwdHash)

			expect(await resetOn(throwing() as never, { ...OWN_PATHS, valid: undefined })).to.equal(true)
			expect(await compareHashAsync(NEW_PASSWORD, (await mongoose.connection.collection(COLLECTION).findOne({ _id }))?.['pwd'] as string)).to.equal(
				true
			)
		})

		it('a non-strict schema stores the default path as a stray field; valid: undefined stores none', async () => {
			const stray = new Types.ObjectId()
			const clean = new Types.ObjectId()
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(stray))
			expect(await resetOn(looseModel(), OWN_PATHS)).to.equal(true)
			expect(await mongoose.connection.collection(COLLECTION).findOne({ _id: stray })).to.have.nested.property(
				'account.email.valid',
				true
			)

			await mongoose.connection.collection(COLLECTION).deleteMany({})
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(clean))
			expect(await resetOn(looseModel(), { ...OWN_PATHS, valid: undefined })).to.equal(true)
			expect(await mongoose.connection.collection(COLLECTION).findOne({ _id: clean })).to.not.have.property('account')
		})

		it('a database validator that forbids unknown fields refuses every reset until valid is passed or switched off', async () => {
			await mongoose.connection.createCollection(COLLECTION, {
				validator: {
					$jsonSchema: {
						bsonType: 'object',
						additionalProperties: false,
						properties: {
							_id: {},
							mail: {},
							pwd: {},
							profile: {},
							resetPwd: {},
							verified: {}
						}
					}
				},
				validationLevel: 'strict',
				validationAction: 'error'
			})
			const _id = new Types.ObjectId()
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(_id))

			// default `valid` inherited → write of `account.email.valid` refused → whole reset fails, password stays
			let refused: unknown
			try {
				await resetOn(looseModel(), OWN_PATHS)
			} catch (e) {
				refused = e
			}
			expect(refused).to.not.equal(undefined)
			expect((await mongoose.connection.collection(COLLECTION).findOne({ _id }))?.['pwd']).to.equal(pwdHash)

			expect(await resetOn(looseModel(), { ...OWN_PATHS, valid: undefined })).to.equal(true)
			expect(await compareHashAsync(NEW_PASSWORD, (await mongoose.connection.collection(COLLECTION).findOne({ _id }))?.['pwd'] as string)).to.equal(
				true
			)
		})

		it('the same validator accepts the reset with its own valid path', async () => {
			await mongoose.connection.createCollection(COLLECTION, {
				validator: {
					$jsonSchema: {
						bsonType: 'object',
						additionalProperties: false,
						properties: { _id: {}, mail: {}, pwd: {}, profile: {}, resetPwd: {}, verified: {} }
					}
				}
			})
			const _id = new Types.ObjectId()
			await mongoose.connection.collection(COLLECTION).insertOne(ownRow(_id))

			expect(await resetOn(looseModel(), { ...OWN_PATHS, valid: 'verified' })).to.equal(true)
			expect((await mongoose.connection.collection(COLLECTION).findOne({ _id }))?.['verified']).to.equal(true)
		})
	})
})
