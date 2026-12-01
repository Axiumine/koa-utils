/**
 * Secret paths of user models, real mongod (mongodb-memory-server, standalone).
 *
 * `login.password`, `account.email.hash`, `account.resetHash` (admin model: first two) → `select: false`. Query w/o projection
 * no longer return them → every package read needing one must name it. `findOne` stub cannot prove that (return whatever doc
 * spec built) → every reader below run vs real server:
 * - 2 user logins + admin login: `infoUserForLogin`, `infoUserAdminForLogin`, `checkUser*LoginAuthorization`, 3 mutations
 * - reset: `getResetPwd`, `resetPwd` (write digest), `updatePassword` (compare, write, clear)
 * - activation: `userData4VerifyEmail`, guard chain, `enableEmailAccess`, via router
 * - email change: `loadVerifyContext`, `setEmailHash`, `confirmNewEmail`, via `emailChangeHashVerify`
 * - sign-up: `registerNewUser` → router round trip
 * Rows seeded via raw driver (exact stored values). Standalone mongod no transactions → `startSession` stubbed to real
 * session, `withTransaction` run callback once.
 */
import { createResetPwdFlow } from '../../../../dist/lib/access/createResetPwdFlow.mjs'
import { createVerifyEmailFlow } from '../../../../dist/lib/access/createVerifyEmailFlow.mjs'
import { login4Ever } from '../../../../dist/graphQL/schema/mutations/login4Ever.mjs'
import { loginAdmin } from '../../../../dist/graphQL/schema/mutations/loginAdmin.mjs'
import { loginRememberme } from '../../../../dist/graphQL/schema/mutations/loginRememberme.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { registerNewUser } from '@lib/db/registerNewUser.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { checkUserAdminLoginAuthorization } from '@private/graphQL/schema/mutations/checkUserAdminLoginAuthorization.mjs'
import { checkUserLoginAuthorization } from '@private/graphQL/schema/mutations/checkUserLoginAuthorization.mjs'
import { infoUserAdminForLogin } from '@private/graphQL/schema/mutations/infoUserAdminForLogin.mjs'
import { infoUserForLogin } from '@private/graphQL/schema/mutations/infoUserForLogin.mjs'
import UserAdminKoaUtils from '@private/graphQL/models/MongoDB/private/UserAdminKoaUtils.mjs'
import { compareHashAsync } from '@lib/hash.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { hash as bcryptHash } from '@node-rs/bcrypt'
import mongoose, { ClientSession, Types } from 'mongoose'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { fakeRedisStore } from '../../../helpers/fakeRedisStore.mjs'
import { fakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../helpers/flushDetached.mjs'
import { STORED_A, TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'

const PASSWORD = 'correct-horse-battery'
const NEW_PASSWORD = 'another-long-password'
const EMAIL = 'ann@secret-paths.test'
const ADMIN_EMAIL = 'root@secret-paths.test'

describe('secret paths on a real mongod', function () {
	this.timeout(120000)

	let server: MongoMemoryServer
	let pwdHash: string

	before(async function () {
		this.timeout(120000)
		server = await MongoMemoryServer.create()
		await mongoose.connect(server.getUri(), { dbName: 'secretPathsSpec' })
		// cost 4 → fast, compare still real
		pwdHash = await bcryptHash(PASSWORD, 4)
	})

	after(async () => {
		await mongoose.disconnect()
		await server.stop()
	})

	beforeEach(async () => {
		await UserBase.collection.deleteMany({})
		await UserAdminKoaUtils.collection.deleteMany({})
	})

	afterEach(() => {
		sinon.restore()
	})

	interface ISeed {
		_id?: Types.ObjectId
		email?: string
		valid?: boolean
		hash?: string
		resetHash?: string
		resetDateReq?: Date
		newEmailTmp?: string
		dateLastReq?: Date
		requestTimes?: number
	}

	// drop undefined keys → field absent in stored row, not null
	const defined = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))

	// row via raw driver → exact stored values, no schema cast
	async function seedUser(over: ISeed = {}) {
		const _id = over._id ?? new Types.ObjectId()
		const emailBlock = defined({
			valid: over.valid ?? true,
			dateLastReq: over.dateLastReq ?? new Date(),
			requestTimes: over.requestTimes ?? 1,
			hash: over.hash,
			newEmailTmp: over.newEmailTmp
		})
		await UserBase.collection.insertOne({
			_id,
			login: { email: over.email ?? EMAIL, password: pwdHash },
			account: {
				email: emailBlock,
				registrationDate: new Date(),
				...defined({ resetHash: over.resetHash, resetDateReq: over.resetDateReq })
			},
			personalData: { name: 'Ann' }
		})
		return _id
	}

	async function seedAdmin() {
		const _id = new Types.ObjectId()
		await UserAdminKoaUtils.collection.insertOne({
			_id,
			login: { email: ADMIN_EMAIL, password: pwdHash },
			account: { email: { valid: true, hash: STORED_A }, registrationDate: new Date() },
			personalData: { name: 'Root', surname: 'Admin' }
		})
		return _id
	}

	const rawRow = async (_id: Types.ObjectId) => await UserBase.collection.findOne({ _id })

	// standalone mongod: real session (queries carry it), `withTransaction` run callback once
	function useRealSessions() {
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
	}

	async function withSession<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
		const session = await mongoose.startSession()
		try {
			return await fn(session)
		} finally {
			await session.endSession()
		}
	}

	// -------------------------------------------------------------------------
	// the models
	// -------------------------------------------------------------------------

	describe('the two models', () => {
		const SECRET_USER = ['login.password', 'account.email.hash', 'account.resetHash']

		beforeEach(async () => {
			await seedUser({ hash: STORED_A, resetHash: tokenDigest(TOKEN_B), resetDateReq: new Date(), newEmailTmp: 'new@secret-paths.test' })
			await seedAdmin()
		})

		const has = (doc: unknown, path: string) => {
			let cur: unknown = doc
			for (const key of path.split('.')) {
				if (cur === null || typeof cur !== 'object' || !(key in cur)) return false
				cur = (cur as Record<string, unknown>)[key]
			}
			return cur !== undefined
		}

		it('a query with no projection returns none of the three paths: hydrated and lean, find and findOne', async () => {
			const hydrated = await UserBase.findOne({ 'login.email': EMAIL })
			const lean = await UserBase.findOne({ 'login.email': EMAIL }).lean()
			const many = await UserBase.find({}).lean()

			for (const path of SECRET_USER) {
				expect(has(hydrated?.toObject(), path), `hydrated ${path}`).to.equal(false)
				expect(has(lean, path), `lean ${path}`).to.equal(false)
				expect(has(many[0], path), `find ${path}`).to.equal(false)
			}
			// rest of row present, only 3 paths hidden
			expect(hydrated?.login.email).to.equal(EMAIL)
			expect(hydrated?.account.email.valid).to.equal(true)
			expect(hydrated?.account.email.newEmailTmp).to.equal('new@secret-paths.test')
		})

		it('the admin model hides its two paths the same way', async () => {
			const hydrated = await UserAdminKoaUtils.findOne({ 'login.email': ADMIN_EMAIL })
			const lean = await UserAdminKoaUtils.findOne({ 'login.email': ADMIN_EMAIL }).lean()

			for (const path of ['login.password', 'account.email.hash']) {
				expect(has(hydrated?.toObject(), path), `hydrated ${path}`).to.equal(false)
				expect(has(lean, path), `lean ${path}`).to.equal(false)
			}
			expect(hydrated?.login.email).to.equal(ADMIN_EMAIL)
			expect(hydrated?.personalData.surname).to.equal('Admin')
		})

		it('"+path" brings a path back, and an inclusive projection that names it does too, and only it', async () => {
			const plus = await UserBase.findOne({ 'login.email': EMAIL }).select('+login.password +account.email.hash +account.resetHash').lean()
			expect(plus?.login.password).to.equal(pwdHash)
			expect(plus?.account.email.hash).to.equal(STORED_A)
			expect(plus?.account.resetHash).to.equal(tokenDigest(TOKEN_B))

			const only = await UserBase.findOne({ 'login.email': EMAIL }).select('_id login.password').lean()
			expect(only?.login.password).to.equal(pwdHash)
			expect(has(only, 'account.email.hash')).to.equal(false)
			expect(has(only, 'account.resetHash')).to.equal(false)

			const admin = await UserAdminKoaUtils.findOne({ 'login.email': ADMIN_EMAIL }).select('+login.password +account.email.hash').lean()
			expect(admin?.login.password).to.equal(pwdHash)
			expect(admin?.account.email.hash).to.equal(STORED_A)
		})

		// hole, docs say so: parent select not covered
		it('a select of the parent object returns the secret: project what you return', async () => {
			const parent = await UserBase.findOne({ 'login.email': EMAIL }).select('login').lean()

			expect(parent?.login.password).to.equal(pwdHash)
		})

		it('a document loaded without the paths can be modified and saved: the stored secrets stay as they were', async () => {
			const doc = await UserBase.findOne({ 'login.email': EMAIL })
			expect(doc).to.not.equal(null)
			if (doc === null) return
			doc.account.newsletter = true
			await doc.save()

			const raw = await UserBase.collection.findOne({ 'login.email': EMAIL })
			expect(raw?.['login']).to.deep.include({ password: pwdHash })
			expect(raw?.['account']).to.deep.include({ newsletter: true })
			expect((raw?.['account'] as { email: { hash: string } }).email.hash).to.equal(STORED_A)
			expect((raw?.['account'] as { resetHash: string }).resetHash).to.equal(tokenDigest(TOKEN_B))
		})

		it('toJSON leaves the three paths out of a document that holds them; toObject keeps them', async () => {
			const doc = await UserBase.findOne({ 'login.email': EMAIL }).select('+login.password +account.email.hash +account.resetHash')

			const json = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>
			for (const path of SECRET_USER) {
				expect(has(json, path), `toJSON ${path}`).to.equal(false)
				expect(has(doc?.toObject(), path), `toObject ${path}`).to.equal(true)
			}
			expect(has(json, 'login.email')).to.equal(true)
			expect(has(json, 'account.email.newEmailTmp')).to.equal(true)
		})
	})

	// -------------------------------------------------------------------------
	// logins
	// -------------------------------------------------------------------------

	describe('the two user logins and the admin login', () => {
		let savedRedisKey: string | undefined

		beforeEach(() => {
			savedRedisKey = process.env['REDIS_KEY']
			process.env['REDIS_KEY'] = 'secretpaths:'
			fakeRedisStore()
			useRealSessions()
		})

		afterEach(() => {
			if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
			else process.env['REDIS_KEY'] = savedRedisKey
		})

		const ctx = () => ({ cookies: { set: sinon.stub() } }) as never

		it('infoUserForLogin reads the password hash and the flags', async () => {
			const _id = await seedUser()

			const user = await withSession((session) => infoUserForLogin(EMAIL, session))

			expect(user.login.password).to.equal(pwdHash)
			expect(String(user._id)).to.equal(String(_id))
			expect(user.account.email.valid).to.equal(true)
		})

		it('infoUserAdminForLogin reads the password hash and the flags', async () => {
			await seedAdmin()

			const user = await withSession((session) => infoUserAdminForLogin(ADMIN_EMAIL, session))

			expect(user.login.password).to.equal(pwdHash)
			expect(user.account.email.valid).to.equal(true)
		})

		it('checkUserLoginAuthorization verifies the right password and refuses a wrong one', async () => {
			const _id = await seedUser()

			const ok = await withSession((session) => checkUserLoginAuthorization(EMAIL, PASSWORD, session))
			expect(String(ok.userId)).to.equal(String(_id))

			await expectGraphQLErrorAsync(
				() => withSession((session) => checkUserLoginAuthorization(EMAIL, 'wrong-password-123', session)),
				403,
				'Forbidden'
			)
		})

		it('checkUserAdminLoginAuthorization verifies the right password and refuses a wrong one', async () => {
			const _id = await seedAdmin()

			const ok = await withSession((session) => checkUserAdminLoginAuthorization(ADMIN_EMAIL, PASSWORD, session))
			expect(String(ok.userId)).to.equal(String(_id))

			await expectGraphQLErrorAsync(
				() => withSession((session) => checkUserAdminLoginAuthorization(ADMIN_EMAIL, 'wrong-password-123', session)),
				403,
				'Forbidden'
			)
		})

		it('login4Ever logs in with the right password, writes lastLogin, and refuses a wrong password', async () => {
			const _id = await seedUser()

			const out = await login4Ever.resolve(null, { email: EMAIL, password: PASSWORD }, ctx())

			expect(out.accessToken).to.be.a('string').and.not.equal('')
			expect((await rawRow(_id))?.['login']).to.have.property('lastLogin')
			await expectGraphQLErrorAsync(
				() => login4Ever.resolve(null, { email: EMAIL, password: 'wrong-password-123' }, ctx()),
				403,
				'Forbidden'
			)
		})

		it('loginRememberme logs in with the right password and refuses a wrong password', async () => {
			await seedUser()

			const out = await loginRememberme.resolve(null, { email: EMAIL, password: PASSWORD, rememberMe: true }, ctx())

			expect(out.accessToken).to.be.a('string').and.not.equal('')
			await expectGraphQLErrorAsync(
				() => loginRememberme.resolve(null, { email: EMAIL, password: 'wrong-password-123', rememberMe: true }, ctx()),
				403,
				'Forbidden'
			)
		})

		it('loginAdmin logs in with the right password and refuses a wrong password', async () => {
			await seedAdmin()

			const out = await loginAdmin.resolve(null, { email: ADMIN_EMAIL, password: PASSWORD, rememberMe: false }, ctx())

			expect(out.accessToken).to.be.a('string').and.not.equal('')
			await expectGraphQLErrorAsync(
				() => loginAdmin.resolve(null, { email: ADMIN_EMAIL, password: 'wrong-password-123', rememberMe: false }, ctx()),
				403,
				'Forbidden'
			)
		})

		it('a read with no projection could never verify: the hash is not in the row it gets (why every reader names the path)', async () => {
			await seedUser()

			const unprojected = await UserBase.findOne({ 'login.email': EMAIL })

			expect(unprojected?.login.password).to.equal(undefined)
			expect(await compareHashAsync(PASSWORD, pwdHash)).to.equal(true)
		})
	})

	// -------------------------------------------------------------------------
	// reset + password update
	// -------------------------------------------------------------------------

	describe('password reset and password update', () => {
		const RESET_EMAIL = EMAIL

		beforeEach(() => {
			useRealSessions()
			sinon.stub(SocketLabsLib.prototype, 'sendResetPwdConfirmation').resolves()
		})

		function flowWith(sendEmailReset: sinon.SinonStub) {
			return createResetPwdFlow({ model: UserBase, mailer: { sendEmailReset }, revokeSessions: false })
		}

		it('resetPwd mails the raw token and stores only its digest in account.resetHash', async () => {
			const _id = await seedUser()
			const sendEmailReset = sinon.stub().resolves()

			expect(await flowWith(sendEmailReset).resetPwd.resolve(null, { email: RESET_EMAIL })).to.equal(true)
			await flushDetached()

			const mailed = sendEmailReset.firstCall.args[1] as string
			expect(mailed).to.match(/^[0-9a-v]{50}$/)
			const stored = ((await rawRow(_id))?.['account'] as { resetHash: string }).resetHash
			expect(stored).to.equal(tokenDigest(mailed))
			expect(stored).to.not.equal(mailed)
		})

		it('updatePassword reads the stored digest, accepts the mailed token, writes the new password and clears the request', async () => {
			const _id = await seedUser({ resetHash: STORED_A, resetDateReq: new Date() })

			const out = await flowWith(sinon.stub().resolves()).updatePassword.resolve(null, {
				email: RESET_EMAIL,
				hash: TOKEN_A,
				password: NEW_PASSWORD
			})

			expect(out).to.equal(true)
			const row = await UserBase.findOne({ _id }).select('+login.password +account.resetHash').lean()
			expect(await compareHashAsync(NEW_PASSWORD, row?.login.password ?? '')).to.equal(true)
			expect(row?.account.resetHash).to.equal(undefined)
			expect(row?.account.resetDateReq).to.equal(undefined)
		})

		it('SECURITY: the stored digest submitted as the hash is refused, the password stays', async () => {
			const _id = await seedUser({ resetHash: STORED_A, resetDateReq: new Date() })

			await expectGraphQLErrorAsync(
				() => flowWith(sinon.stub().resolves()).updatePassword.resolve(null, { email: RESET_EMAIL, hash: STORED_A, password: NEW_PASSWORD }),
				403,
				'Forbidden'
			)

			const row = await UserBase.findOne({ _id }).select('+login.password +account.resetHash').lean()
			expect(row?.login.password).to.equal(pwdHash)
			expect(row?.account.resetHash).to.equal(STORED_A)
		})

		it('a reset pending from before the upgrade (raw 50-char token stored) still works with that token', async () => {
			await seedUser({ resetHash: TOKEN_A, resetDateReq: new Date() })

			const out = await flowWith(sinon.stub().resolves()).updatePassword.resolve(null, {
				email: RESET_EMAIL,
				hash: TOKEN_A,
				password: NEW_PASSWORD
			})

			expect(out).to.equal(true)
		})

		it('a wrong token is refused and nothing changes', async () => {
			const _id = await seedUser({ resetHash: STORED_A, resetDateReq: new Date() })

			await expectGraphQLErrorAsync(
				() => flowWith(sinon.stub().resolves()).updatePassword.resolve(null, { email: RESET_EMAIL, hash: TOKEN_B, password: NEW_PASSWORD }),
				403,
				'Forbidden'
			)

			expect((await UserBase.findOne({ _id }).select('+login.password').lean())?.login.password).to.equal(pwdHash)
		})
	})

	// -------------------------------------------------------------------------
	// activation
	// -------------------------------------------------------------------------

	describe('activation through the verify-email router', () => {
		const flow = () => createVerifyEmailFlow({ model: UserBase, mailer: fakeVerifyEmailMailer() })

		async function click(email: string, hash: string) {
			const redirects: string[] = []
			await flow().routerVerifyEmail()({ params: { email, hash }, redirect: (url: string) => redirects.push(url) } as never)
			return redirects
		}

		it('the token in the mailed link activates a row that stores its digest, and the stored hash is cleared', async () => {
			const _id = await seedUser({ valid: false, hash: STORED_A })

			expect(await click(EMAIL, TOKEN_A)).to.deep.equal(['/x/registration-done'])

			const account = (await rawRow(_id))?.['account'] as { email: { valid: boolean; hash?: string } }
			expect(account.email.valid).to.equal(true)
			expect(account.email.hash).to.equal(undefined)
		})

		it('SECURITY: the stored digest in the link is a wrong hash: not activated, one strike counted', async () => {
			const _id = await seedUser({ valid: false, hash: STORED_A })

			expect(await click(EMAIL, STORED_A)).to.deep.equal(['/x/email-check'])

			const account = (await rawRow(_id))?.['account'] as { email: { valid: boolean; requestTimes: number } }
			expect(account.email.valid).to.equal(false)
			expect(account.email.requestTimes).to.equal(2)
		})

		it('a pending row from before the upgrade (raw 50-char token stored) activates with that token', async () => {
			const _id = await seedUser({ valid: false, hash: TOKEN_A })

			expect(await click(EMAIL, TOKEN_A)).to.deep.equal(['/x/registration-done'])

			expect(((await rawRow(_id))?.['account'] as { email: { valid: boolean } }).email.valid).to.equal(true)
		})

		it('sign-up round trip: registerNewUser stores the digest of the mailed token, and that token activates the row', async function () {
			this.timeout(60000)
			const created = await withSession((session) => registerNewUser('new@secret-paths.test', PASSWORD, session))

			const row = await UserBase.collection.findOne({ 'login.email': 'new@secret-paths.test' })
			const stored = (row?.['account'] as { email: { hash: string } }).email.hash
			expect(stored).to.equal(tokenDigest(created))
			expect(stored).to.not.equal(created)

			expect(await click('new@secret-paths.test', created)).to.deep.equal(['/x/registration-done'])
		})
	})

	// -------------------------------------------------------------------------
	// email change
	// -------------------------------------------------------------------------

	describe('email change', () => {
		const NEW_EMAIL = 'new-address@secret-paths.test'
		const flow = () => createVerifyEmailFlow({ model: UserBase, mailer: fakeVerifyEmailMailer() })

		it('setEmailHash stores the digest and returns the raw token; emailChangeHashVerify confirms with that token', async () => {
			const _id = await seedUser({ newEmailTmp: NEW_EMAIL })
			const token = await withSession((session) => flow().setEmailHash(session, _id))

			const storedHash = ((await rawRow(_id))?.['account'] as { email: { hash: string } }).email.hash
			expect(storedHash).to.equal(tokenDigest(token))
			expect(storedHash).to.not.equal(token)

			expect(await flow().emailChangeHashVerify.resolve(null, { email: NEW_EMAIL, hash: token })).to.equal(true)
			expect((await rawRow(_id))?.['login']).to.deep.include({ email: NEW_EMAIL })
		})

		it('SECURITY: the stored digest as the hash is refused: the address does not change, a strike is counted', async () => {
			const _id = await seedUser({ newEmailTmp: NEW_EMAIL, hash: STORED_A, requestTimes: 1 })

			expect(await flow().emailChangeHashVerify.resolve(null, { email: NEW_EMAIL, hash: STORED_A })).to.equal(false)

			const row = await rawRow(_id)
			expect(row?.['login']).to.deep.include({ email: EMAIL })
			expect((row?.['account'] as { email: { requestTimes: number } }).email.requestTimes).to.equal(2)
		})

		it('a pending change from before the upgrade (raw 50-char token stored) confirms with that token', async () => {
			const _id = await seedUser({ newEmailTmp: NEW_EMAIL, hash: TOKEN_A })

			expect(await flow().emailChangeHashVerify.resolve(null, { email: NEW_EMAIL, hash: TOKEN_A })).to.equal(true)
			expect((await rawRow(_id))?.['login']).to.deep.include({ email: NEW_EMAIL })
		})
	})
})
