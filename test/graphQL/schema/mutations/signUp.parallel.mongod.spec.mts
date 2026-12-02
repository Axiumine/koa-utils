/**
 * signUp, 2 parallel calls for 1 address, on a real replica set (MongoMemoryReplSet: real transactions, real `withTransaction`).
 *
 * Before the unique index on `login.email` (12.0.0) → 2 transactions both read "no user", both insert → 2 rows, 2 activation
 * mails, later lookup by address return whichever first. Now index refuse 2nd insert:
 * - 2nd transaction hit WriteConflict (driver retry callback → read now see 1st row → 409) or DuplicateKey (→ `throwIfMongoErr` 409)
 * - either path: exactly 1 call answer `true`, other 409 Conflict, 1 row, 1 activation mail
 * Several addresses, each raced by 2 calls → both paths likely hit. Assertion same for both → no flake.
 * bcrypt stubbed (cost 14 slow), mails stubbed.
 */
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import { GraphQLError } from 'graphql'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import mongoose from 'mongoose'
import sinon from 'sinon'

import { signUp } from '../../../../dist/graphQL/schema/mutations/signUp.mjs'

const PASSWORD = 'validpass12'
const ADDRESSES = Array.from({ length: 8 }, (_, i) => `race${i}@signup-parallel.example`)

describe('signUp, two parallel calls for one address, on a real replica set', function () {
	this.timeout(180000)

	let replSet: MongoMemoryReplSet
	let savedDomain: string | undefined
	let sendEmailVerify: sinon.SinonStub

	before(async function () {
		this.timeout(180000)
		replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
		await mongoose.connect(replSet.getUri(), { dbName: 'signUpParallelSpec' })
		// collection + the unique index on login.email are built by the connect → wait for them
		await UserBase.init()
	})

	after(async () => {
		await mongoose.disconnect()
		await replSet.stop()
	})

	beforeEach(async () => {
		await UserBase.deleteMany({})
		savedDomain = process.env['APP_DOMAIN']
		process.env['APP_DOMAIN'] = 'https://signup-parallel.example.com'
		const bcrypt = (await import('@node-rs/bcrypt')).default
		sinon.stub(bcrypt, 'hash').resolves('$hashed$')
		sendEmailVerify = sinon.stub(SocketLabsLib.prototype, 'sendEmailVerify').resolves(true)
		sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves(true)
		sinon.stub(SocketLabsLib.prototype, 'registrationPending').resolves(true)
	})

	afterEach(() => {
		sinon.restore()
		if (savedDomain === undefined) delete process.env['APP_DOMAIN']
		else process.env['APP_DOMAIN'] = savedDomain
	})

	it('the index is there: unique login.email', async () => {
		const index = (await UserBase.collection.indexes()).find((i) => i['name'] === 'login.email_1')

		expect(index).to.deep.include({ key: { 'login.email': 1 }, unique: true })
	})

	it('one call answers true, the other 409 Conflict, one row and one activation mail per address', async () => {
		for (const address of ADDRESSES) {
			sendEmailVerify.resetHistory()

			const settled = await Promise.allSettled([
				signUp.resolve(null, { email: address, password: PASSWORD }),
				signUp.resolve(null, { email: address, password: PASSWORD })
			])

			const won = settled.filter((s) => s.status === 'fulfilled')
			const lost = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
			expect(won.map((s) => s.value), address).to.deep.equal([true])
			expect(lost, address).to.have.length(1)
			expect(lost[0]?.reason, address).to.be.instanceOf(GraphQLError)
			expect((lost[0]?.reason as GraphQLError).message).to.equal('Conflict')
			expect(((lost[0]?.reason as GraphQLError).extensions as { http?: { status?: number } }).http?.status).to.equal(409)
			expect(await UserBase.collection.countDocuments({ 'login.email': address }), address).to.equal(1)
			expect(sendEmailVerify.callCount, address).to.equal(1)
		}
	})

	it('the winner row is a normal pending registration: valid false, a digest in the hash slot', async () => {
		const address = 'single@signup-parallel.example'

		await Promise.allSettled([
			signUp.resolve(null, { email: address, password: PASSWORD }),
			signUp.resolve(null, { email: address, password: PASSWORD })
		])

		const rows = await UserBase.collection.find({ 'login.email': address }).toArray()
		expect(rows).to.have.length(1)
		const email = (rows[0] as unknown as { account: { email: { valid: boolean; hash: string } } }).account.email
		expect(email.valid).to.equal(false)
		expect(email.hash).to.match(/^[A-Za-z0-9_-]{43}$/)
	})
})
