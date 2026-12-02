/**
 * signUp + readSignUpState on a real mongod (mongodb-memory-server, standalone).
 *
 * Stub-based `signUp.spec.mts` decide doc shape → cannot prove "nothing written". Here row = bytes in collection:
 * - bad APP_DOMAIN → 500, collection empty, no session, no bcrypt, no mail
 * - taken address (any row) → 409, row byte-identical after, collection count same, right notice
 * - new address → row with digest of mailed token, valid false
 * - readSignUpState → raw stored values (string 'false' stays truthy string, never coerced), null for unknown
 * Rows seeded via raw driver (exact stored values). Standalone mongod no transactions → `startSession` stubbed to real
 * session, `withTransaction` run callback once. bcrypt stubbed (cost 14 slow), compare logic not under test here.
 */
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { readSignUpState } from '@private/graphQL/schema/mutations/readSignUpState.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose, { ClientSession, Types } from 'mongoose'
import sinon from 'sinon'

import { signUp } from '../../../../dist/graphQL/schema/mutations/signUp.mjs'
import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'

const DOMAIN = 'signup-mongod.test'
const PASSWORD = 'validpass12'

// stored shape of row signUp create, only fields asserted
interface IStoredRow {
	login: { password: string }
	account: { email: { valid: boolean; hash: string } }
}

describe('signUp on a real mongod', function () {
	this.timeout(120000)

	let server: MongoMemoryServer
	let savedDomain: string | undefined
	let startSessionSpy: sinon.SinonStub
	let bcryptHash: sinon.SinonStub
	let sendEmailVerify: sinon.SinonStub
	let emailAlreadyValid: sinon.SinonStub
	let registrationPending: sinon.SinonStub

	before(async function () {
		this.timeout(120000)
		server = await MongoMemoryServer.create()
		await mongoose.connect(server.getUri(), { dbName: 'signUpSpec' })
	})

	after(async () => {
		await mongoose.disconnect()
		await server.stop()
	})

	beforeEach(async () => {
		await UserBase.collection.deleteMany({})
		savedDomain = process.env['APP_DOMAIN']
		process.env['APP_DOMAIN'] = 'https://signup-mongod.example.com'

		// standalone mongod: real session (queries carry it), `withTransaction` run callback once
		const realStart = mongoose.startSession.bind(mongoose)
		startSessionSpy = sinon.stub(mongoose, 'startSession').callsFake((async (...args: Parameters<typeof mongoose.startSession>) => {
			const session = await realStart(...args)
			Object.assign(session, {
				withTransaction: async (fn: () => Promise<unknown>) => {
					await fn()
				}
			})
			return session
		}) as never)
		const bcrypt = (await import('@node-rs/bcrypt')).default
		bcryptHash = sinon.stub(bcrypt, 'hash').resolves('$hashed$')
		sendEmailVerify = sinon.stub(SocketLabsLib.prototype, 'sendEmailVerify').resolves(true)
		emailAlreadyValid = sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves(true)
		registrationPending = sinon.stub(SocketLabsLib.prototype, 'registrationPending').resolves(true)
	})

	afterEach(() => {
		sinon.restore()
		if (savedDomain === undefined) delete process.env['APP_DOMAIN']
		else process.env['APP_DOMAIN'] = savedDomain
	})

	// row via raw driver → exact stored values, no schema cast. `account` pieces given as is.
	async function seed(email: string, account: Record<string, unknown> | undefined) {
		const _id = new Types.ObjectId()
		await UserBase.collection.insertOne({
			_id,
			login: { email, password: '$2b$14$already-stored-hash' },
			...(account === undefined ? {} : { account }),
			personalData: { name: 'Ann' }
		})
		return _id
	}

	const emailBlock = (over: Record<string, unknown> = {}) => ({
		valid: false,
		dateLastReq: new Date('2026-01-01T00:00:00Z'),
		requestTimes: 2,
		hash: tokenDigest('0123456789abcdefghijklmnopqrstuv0123456789abcdefgh'),
		...over
	})

	async function withSession<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
		const session = await mongoose.startSession()
		try {
			return await fn(session)
		} finally {
			await session.endSession()
		}
	}

	// -------------------------------------------------------------------------
	// APP_DOMAIN: nothing written
	// -------------------------------------------------------------------------

	describe('an APP_DOMAIN that cannot make a link', () => {
		for (const [label, domain] of [
			['unset', undefined],
			['no scheme', 'example.com'],
			['javascript: scheme', 'javascript:alert(1)'],
			['credentials in the URL', 'https://user:hunter2@example.com']
		] as const) {
			it(`${label}: 500, the collection stays empty, no session, no bcrypt, no mail`, async () => {
				if (domain === undefined) delete process.env['APP_DOMAIN']
				else process.env['APP_DOMAIN'] = domain

				const events = await probeSentry(async () => {
					await expectGraphQLErrorAsync(
						() => signUp.resolve(null, { email: `bad-${label.replace(/\W+/g, '-')}@${DOMAIN}`, password: PASSWORD }),
						500,
						'Internal Server Error'
					)
				})

				expect(await UserBase.collection.countDocuments({})).to.equal(0)
				expect(startSessionSpy.called).to.equal(false)
				expect(bcryptHash.called).to.equal(false)
				expect(sendEmailVerify.called).to.equal(false)
				expect(JSON.stringify(events)).to.not.contain('hunter2')
				expect(events).to.have.length(1)
			})
		}
	})

	// -------------------------------------------------------------------------
	// taken address: row untouched
	// -------------------------------------------------------------------------

	describe('an address that is already registered', () => {
		const CASES: Array<[string, Record<string, unknown> | undefined, 'confirmed' | 'pending']> = [
			['confirmed', { email: emailBlock({ valid: true }) }, 'confirmed'],
			['confirmed and disabled', { email: emailBlock({ valid: true }), disabled: true }, 'confirmed'],
			['unconfirmed and disabled', { email: emailBlock(), disabled: true }, 'confirmed'],
			['unconfirmed and deleted (true)', { email: emailBlock(), deleted: true }, 'confirmed'],
			['unconfirmed and deleted (a Date tombstone)', { email: emailBlock(), deleted: new Date('2026-02-02T00:00:00Z') }, 'confirmed'],
			['unconfirmed, the legacy string "false" in disabled (truthy, read raw)', { email: emailBlock(), disabled: 'false' }, 'confirmed'],
			['unconfirmed, no flags', { email: emailBlock() }, 'pending'],
			['unconfirmed, flags false', { email: emailBlock(), disabled: false, deleted: false }, 'pending'],
			['unconfirmed, requestTimes past 5 (the old disposal count)', { email: emailBlock({ requestTimes: 9 }) }, 'pending'],
			['unconfirmed, link older than 3 days', { email: emailBlock({ dateLastReq: new Date('2020-01-01T00:00:00Z') }) }, 'pending'],
			['no valid field', { email: { hash: 'x' } }, 'pending'],
			['no account at all', undefined, 'pending']
		]

		for (const [label, account, kind] of CASES) {
			it(`${label}: 409, row byte for byte the same, the ${kind === 'confirmed' ? '"already valid"' : '"not confirmed yet"'} notice, no bcrypt, no activation mail`, async () => {
				const email = `${kind}-${label.replace(/\W+/g, '-').toLowerCase()}@${DOMAIN}`
				const _id = await seed(email, account)
				const before = await UserBase.collection.findOne({ _id })

				await expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: PASSWORD }), 409, 'Conflict')

				expect(await UserBase.collection.findOne({ _id })).to.deep.equal(before)
				expect(await UserBase.collection.countDocuments({})).to.equal(1)
				expect(emailAlreadyValid.args).to.deep.equal(kind === 'confirmed' ? [[email]] : [])
				expect(registrationPending.args).to.deep.equal(kind === 'pending' ? [[email]] : [])
				expect(bcryptHash.called).to.equal(false)
				expect(sendEmailVerify.called).to.equal(false)
			})
		}

		it('a second sign-up for the same address still answers 409 and still changes nothing', async () => {
			const email = `again@${DOMAIN}`
			const _id = await seed(email, { email: emailBlock() })
			const before = await UserBase.collection.findOne({ _id })

			for (let i = 0; i < 3; i++) {
				await expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: PASSWORD }), 409, 'Conflict')
			}

			expect(await UserBase.collection.findOne({ _id })).to.deep.equal(before)
			// debounce: one notice for the window, 409 on every call
			expect(registrationPending.args).to.deep.equal([[email]])
		})

		it('the address is judged lower-cased and trimmed, like the row it matches', async () => {
			const _id = await seed(`mixed@${DOMAIN}`, { email: emailBlock() })
			const before = await UserBase.collection.findOne({ _id })

			await expectGraphQLErrorAsync(() => signUp.resolve(null, { email: `  Mixed@${DOMAIN.toUpperCase()} `, password: PASSWORD }), 409, 'Conflict')

			expect(await UserBase.collection.findOne({ _id })).to.deep.equal(before)
			expect(await UserBase.collection.countDocuments({})).to.equal(1)
		})
	})

	// -------------------------------------------------------------------------
	// new address
	// -------------------------------------------------------------------------

	it('a new address: one row, valid false, the digest of the mailed token, true', async () => {
		const email = `fresh@${DOMAIN}`

		expect(await signUp.resolve(null, { email, password: PASSWORD })).to.equal(true)

		// null row → cast throw TypeError below → test fail, no optional chain needed
		const row = (await UserBase.collection.findOne({ 'login.email': email })) as unknown as IStoredRow
		expect(row.account.email.valid).to.equal(false)
		expect(row.login.password).to.equal('$hashed$')
		expect(sendEmailVerify.calledOnce).to.equal(true)
		const [to, token] = sendEmailVerify.firstCall.args as [string, string]
		expect(to).to.equal(email)
		expect(row.account.email.hash).to.equal(tokenDigest(token))
		expect(row.account.email.hash).to.not.equal(token)
		expect(await UserBase.collection.countDocuments({})).to.equal(1)
		expect(emailAlreadyValid.called).to.equal(false)
		expect(registrationPending.called).to.equal(false)
	})

	// -------------------------------------------------------------------------
	// the reader
	// -------------------------------------------------------------------------

	describe('readSignUpState', () => {
		it('null when no row holds the address', async () => {
			await seed(`other@${DOMAIN}`, { email: emailBlock() })

			expect(await withSession((session) => readSignUpState(`nobody@${DOMAIN}`, session))).to.equal(null)
		})

		it('the three values exactly as stored: booleans, a string, a Date, and nothing for what is not there', async () => {
			const cases: Array<[string, Record<string, unknown> | undefined, unknown]> = [
				['a', { email: { valid: true }, disabled: true, deleted: false }, { valid: true, disabled: true, deleted: false }],
				['b', { email: { valid: false }, disabled: 'false' }, { valid: false, disabled: 'false', deleted: undefined }],
				['c', { email: { valid: false }, deleted: new Date('2026-03-03T00:00:00Z') }, { valid: false, disabled: undefined, deleted: new Date('2026-03-03T00:00:00Z') }],
				['d', { email: {} }, { valid: undefined, disabled: undefined, deleted: undefined }],
				['e', {}, { valid: undefined, disabled: undefined, deleted: undefined }],
				['f', undefined, { valid: undefined, disabled: undefined, deleted: undefined }]
			]
			for (const [tag, account, expected] of cases) {
				await seed(`reader-${tag}@${DOMAIN}`, account)

				const state = await withSession((session) => readSignUpState(`reader-${tag}@${DOMAIN}`, session))

				expect(state, tag).to.deep.equal(expected)
			}
		})

		it('reads no secret and writes nothing: the row is the same afterwards', async () => {
			const email = `quiet@${DOMAIN}`
			const _id = await seed(email, { email: emailBlock(), resetHash: tokenDigest('x') })
			const before = await UserBase.collection.findOne({ _id })

			await withSession((session) => readSignUpState(email, session))

			expect(await UserBase.collection.findOne({ _id })).to.deep.equal(before)
		})
	})
})
