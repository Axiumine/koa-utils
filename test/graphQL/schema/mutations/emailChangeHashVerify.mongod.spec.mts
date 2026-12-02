/**
 * emailChangeHashVerify, address held by more rows than the cap, on a real mongod (mongodb-memory-server, standalone).
 *
 * Nothing keep `newEmailTmp` unique → squatters can hold 1 pending address on 100+ accounts. Read take 101 rows, examine 100.
 * Owner row inserted last → natural order put it past the cap → fake-model specs prove the branch, here real query + real index:
 * - premise pinned: owner row NOT among the 101 rows the plain read return
 * - owner's link (digest in slot) → `true`, address confirmed, squatter rows untouched; Sentry signal still sent
 * - owner's link, legacy raw 50-char token in slot → `true`
 * - SECURITY: nobody else wins: wrong token, stored digest of owner sent as token, digest of squatter sent as token,
 *   50-char `[0-9a-v]` text that is not any token → `false`, nothing struck, nobody mailed, address unchanged
 * - owner row past cap still goes through freshness / deleted / disabled / taken guards
 * - exactly 100 rows → no signal, normal path
 * Mailer = fake (in-memory throttle of default one would drop 2nd mail to same address). Rows seeded via raw driver.
 */
import { DEFAULT_VERIFY_EMAIL_PATHS } from '@lib/access/accessPaths.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import confirmNewEmail from '@private/lib/access/db/confirmNewEmail.mjs'
import { incReqTimes } from '@private/lib/access/db/incReqTimes.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose, { Types } from 'mongoose'
import sinon from 'sinon'

import { createEmailChangeHashVerifyMutation } from '../../../../dist/graphQL/schema/mutations/emailChangeHashVerify.mjs'
import { fakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../helpers/flushDetached.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'
import { TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'

const PENDING = 'pending@beyond-cap.example'
const POLLUTED = '[emailChangeHashVerify] one pending address is held by more rows than the cap'
const SQUATTERS = 140
// a 50-char [0-9a-v] text: has the shape of a legacy raw token, is the token of nobody
const LEGACY_SHAPED = 'vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv'
const DAY = 24 * 60 * 60 * 1000

describe('emailChangeHashVerify, the pending address held by more rows than the cap, on a real mongod', function () {
	this.timeout(120000)

	let server: MongoMemoryServer
	let mailer: ReturnType<typeof fakeVerifyEmailMailer>

	const mutation = () =>
		createEmailChangeHashVerifyMutation({
			model: UserBase,
			paths: DEFAULT_VERIFY_EMAIL_PATHS,
			confirmNewEmail,
			incReqTimes,
			mailer
		})

	before(async function () {
		this.timeout(120000)
		server = await MongoMemoryServer.create()
		await mongoose.connect(server.getUri(), { dbName: 'beyondCapSpec' })
		// both schema indexes built (unique login.email, sparse newEmailTmp) → the read is an index read, as in production
		await UserBase.init()
	})

	after(async () => {
		await mongoose.disconnect()
		await server.stop()
	})

	beforeEach(async () => {
		await UserBase.collection.deleteMany({})
		mailer = fakeVerifyEmailMailer()
	})

	afterEach(() => sinon.restore())

	// one row that holds PENDING; `stored` = what sits in the hash slot
	const row = (login: string, stored: string, over: { dateLastReq?: Date; account?: Record<string, unknown> } = {}) => ({
		_id: new Types.ObjectId(),
		login: { email: login, password: '$2b$14$not-a-real-hash' },
		account: {
			email: {
				valid: true,
				newEmailTmp: PENDING,
				hash: stored,
				dateLastReq: over.dateLastReq ?? new Date(),
				requestTimes: 0
			},
			registrationDate: new Date(),
			...over.account
		},
		personalData: { name: 'n' }
	})

	const squatterRows = (count: number) =>
		Array.from({ length: count }, (_, i) => row(`squatter${i}@beyond-cap.example`, tokenDigest(`squatter-token-${i}`)))

	/** Squatters first, the owner last: the owner's row sits past the cap in natural order. */
	async function seed(owner: ReturnType<typeof row>, squatters = SQUATTERS) {
		await UserBase.collection.insertMany(squatterRows(squatters))
		await UserBase.collection.insertOne(owner)
		return owner._id
	}

	const ownerRow = (stored = tokenDigest(TOKEN_A), over: Parameters<typeof row>[2] = {}) => row('owner@beyond-cap.example', stored, over)

	const call = async (hash: string) => {
		const answer = await mutation().resolve(null, { email: PENDING, hash })
		await flushDetached()
		return answer
	}

	const snapshotOthers = async (ownerId: Types.ObjectId) =>
		await UserBase.collection.find({ _id: { $ne: ownerId } }).sort({ _id: 1 }).toArray()

	const mailsSent = () =>
		[mailer.wrongHash, mailer.wrongHashNotice, mailer.hashReqTooOld, mailer.emailChangeRequestTooOld, mailer.accountDisabled].reduce(
			(sum, stub) => sum + stub.callCount,
			0
		)

	it('premise: the owner row is not among the 101 rows the plain read returns', async () => {
		const ownerId = await seed(ownerRow())

		const read = (await UserBase.find({ 'account.email.newEmailTmp': PENDING }).select('_id').limit(101).lean()) as Array<{ _id: Types.ObjectId }>

		expect(read).to.have.length(101)
		expect(read.some((r) => r._id.equals(ownerId))).to.equal(false)
		expect(await UserBase.collection.countDocuments({ 'account.email.newEmailTmp': PENDING })).to.equal(SQUATTERS + 1)
	})

	describe('the owner of the link', () => {
		it('digest in the slot: confirmed, the squatters untouched, the pollution still reported', async () => {
			const ownerId = await seed(ownerRow())
			const others = await snapshotOthers(ownerId)

			let answer: unknown
			const events = await probeSentry(async () => {
				answer = await call(TOKEN_A)
			})

			expect(answer).to.equal(true)
			const confirmed = await UserBase.collection.findOne({ _id: ownerId })
			expect((confirmed as unknown as { login: { email: string } }).login.email).to.equal(PENDING)
			expect(confirmed).to.not.have.nested.property('account.email.newEmailTmp')
			expect(confirmed).to.not.have.nested.property('account.email.hash')
			expect(await snapshotOthers(ownerId)).to.deep.equal(others)
			expect(mailsSent()).to.equal(0)
			expect(events.map((e) => e.message)).to.deep.equal([POLLUTED])
		})

		it('a raw 50-character token from before the upgrade in the slot: confirmed too', async () => {
			const ownerId = await seed(ownerRow(TOKEN_A))

			expect(await call(TOKEN_A)).to.equal(true)

			expect(((await UserBase.collection.findOne({ _id: ownerId })) as unknown as { login: { email: string } }).login.email).to.equal(PENDING)
		})

		it('the same link twice: the second finds the address confirmed and answers false', async () => {
			await seed(ownerRow())

			expect(await call(TOKEN_A)).to.equal(true)
			expect(await call(TOKEN_A)).to.equal(false)
		})
	})

	describe('SECURITY: nobody else wins', () => {
		const NOT_THE_OWNER: Array<[string, () => string]> = [
			['a token nobody holds', () => TOKEN_B],
			['the stored digest of the owner sent as the token', () => tokenDigest(TOKEN_A)],
			['the stored digest of a squatter sent as the token', () => tokenDigest('squatter-token-3')],
			['a text of the legacy shape that is nobody\'s token', () => LEGACY_SHAPED],
			['the empty string', () => '']
		]

		for (const [label, hash] of NOT_THE_OWNER) {
			it(`${label}: false, nothing struck, nobody mailed, no address changed, the signal sent`, async () => {
				const ownerId = await seed(ownerRow())
				const before = await UserBase.collection.find({}).sort({ _id: 1 }).toArray()

				let answer: unknown
				const events = await probeSentry(async () => {
					answer = await call(hash())
				})

				expect(answer).to.equal(false)
				expect(await UserBase.collection.find({}).sort({ _id: 1 }).toArray()).to.deep.equal(before)
				expect(mailsSent()).to.equal(0)
				expect(events.map((e) => e.message)).to.deep.equal([POLLUTED])
				expect(await UserBase.collection.countDocuments({ 'login.email': PENDING })).to.equal(0)
				expect(ownerId).to.exist
			})
		}

		it('a squatter who knows his own token confirms his own row, as before the cap existed', async () => {
			// the 7th squatter sits inside the examined 100: not the owner, but his own valid link
			await seed(ownerRow())

			expect(await call('squatter-token-7')).to.equal(true)

			expect(await UserBase.collection.countDocuments({ 'login.email': PENDING })).to.equal(1)
			expect(((await UserBase.collection.findOne({ 'login.email': PENDING })) as unknown as { login: { email: string } }).login.email).to.equal(PENDING)
		})

		it('the owner link submitted for another address finds nothing', async () => {
			await seed(ownerRow())

			const answer = await mutation().resolve(null, { email: 'other@beyond-cap.example', hash: TOKEN_A })
			await flushDetached()

			expect(answer).to.equal(false)
			expect(mailsSent()).to.equal(0)
		})
	})

	describe('the owner row past the cap still meets every guard', () => {
		it('a link older than 3 days: false, the email-change notice, nothing confirmed', async () => {
			const ownerId = await seed(ownerRow(tokenDigest(TOKEN_A), { dateLastReq: new Date(Date.now() - 4 * DAY) }))

			expect(await call(TOKEN_A)).to.equal(false)

			expect(mailer.emailChangeRequestTooOld.calledOnceWithExactly(PENDING)).to.equal(true)
			expect(mailer.hashReqTooOld.called).to.equal(false)
			expect(await UserBase.collection.countDocuments({ 'login.email': PENDING })).to.equal(0)
			expect(ownerId).to.exist
		})

		it('a deleted account: false, nothing confirmed, nobody mailed', async () => {
			await seed(ownerRow(tokenDigest(TOKEN_A), { account: { deleted: true } }))

			expect(await call(TOKEN_A)).to.equal(false)

			expect(mailsSent()).to.equal(0)
			expect(await UserBase.collection.countDocuments({ 'login.email': PENDING })).to.equal(0)
		})

		it('a disabled account: false, the disabled notice, nothing confirmed', async () => {
			await seed(ownerRow(tokenDigest(TOKEN_A), { account: { disabled: true } }))

			expect(await call(TOKEN_A)).to.equal(false)

			expect(mailer.accountDisabled.calledOnceWithExactly(PENDING)).to.equal(true)
			expect(await UserBase.collection.countDocuments({ 'login.email': PENDING })).to.equal(0)
		})

		it('the address already is a login: false, nothing confirmed', async () => {
			await seed(ownerRow())
			await UserBase.collection.insertOne(row(PENDING, tokenDigest('x'), { account: { email: { valid: true } } }))

			expect(await call(TOKEN_A)).to.equal(false)

			expect(await UserBase.collection.countDocuments({ 'login.email': PENDING })).to.equal(1)
		})
	})

	describe('exactly at the cap', () => {
		it('100 rows: every one examined, no signal, the owner confirmed through the normal path', async () => {
			const ownerId = await seed(ownerRow(), 99)

			let answer: unknown
			const events = await probeSentry(async () => {
				answer = await call(TOKEN_A)
			})

			expect(answer).to.equal(true)
			expect(events).to.deep.equal([])
			expect(((await UserBase.collection.findOne({ _id: ownerId })) as unknown as { login: { email: string } }).login.email).to.equal(PENDING)
		})

		it('101 rows: past the cap, the owner still wins and the signal is sent', async () => {
			const ownerId = await seed(ownerRow(), 100)

			let answer: unknown
			const events = await probeSentry(async () => {
				answer = await call(TOKEN_A)
			})

			expect(answer).to.equal(true)
			expect(events.map((e) => e.message)).to.deep.equal([POLLUTED])
			expect(((await UserBase.collection.findOne({ _id: ownerId })) as unknown as { login: { email: string } }).login.email).to.equal(PENDING)
		})
	})
})
