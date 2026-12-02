/**
 * Indexes of the user models on a real mongod (mongodb-memory-server, standalone).
 *
 * Schema declare 2 on `UserBase` (unique `login.email`, sparse `account.email.newEmailTmp`), 1 on admin model (unique `login.email`).
 * Only a server say what build, what refuse, what plan use → run vs real mongod:
 * - clean collection → built, exact key + options, no log
 * - unique refuse 2nd row w/ same address (E11000)
 * - read by `newEmailTmp` use the sparse index (IXSCAN)
 * - duplicates → build refused (11000), 1 `console.error` line, app keeps running (3rd duplicate insert works), no address in log
 * - index w/ same key + same options under other name (85) or same name w/ other key or other options (86) → refused + logged, consumer's index stays
 * - 2 refusals → 2 lines (model `index` event carry first only)
 * - consumer's own index w/ same name + options → no-op, no log
 * `createIndexes()` called by hand: connect-time build run once per connect, spec wipe collections after it.
 */
import { isDuplicateKeyError } from '@private/lib/isDuplicateKeyError.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import UserAdminKoaUtils from '@private/graphQL/models/MongoDB/private/UserAdminKoaUtils.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose from 'mongoose'
import sinon from 'sinon'

const SECRET_ADDRESS = 'ann@indexes-spec.example'

describe('user model indexes on a real mongod', function () {
	this.timeout(120000)

	let server: MongoMemoryServer
	let consoleError: sinon.SinonStub

	before(async function () {
		this.timeout(120000)
		server = await MongoMemoryServer.create()
		await mongoose.connect(server.getUri(), { dbName: 'userIndexesSpec' })
		// build started by the connect → wait, so it does not land in the middle of a spec
		await UserBase.init()
		await UserAdminKoaUtils.init()
	})

	after(async () => {
		await mongoose.disconnect()
		await server.stop()
	})

	// no index, no row, every spec: build is by hand (`createIndexes`)
	beforeEach(async () => {
		await UserBase.collection.drop().catch(() => undefined)
		await UserAdminKoaUtils.collection.drop().catch(() => undefined)
		consoleError = sinon.stub(console, 'error')
	})

	afterEach(() => sinon.restore())

	// listIndexes minus `v`, `_id_`
	const listed = async (model: { collection: { indexes: () => Promise<unknown> } }) =>
		((await model.collection.indexes()) as Array<Record<string, unknown>>)
			.filter((index) => index['name'] !== '_id_')
			.map((index) => Object.fromEntries(Object.entries(index).filter(([option]) => option !== 'v')))

	const rejection = async (run: () => Promise<unknown>): Promise<Error & { code?: number }> => {
		try {
			await run()
		} catch (e) {
			return e as Error
		}
		throw new Error('expected a rejection')
	}

	const logged = () => consoleError.args.map((args) => String(args[0]))

	// row via raw driver, exact stored values. only the fields the indexes read.
	const seedUser = async (email: string, newEmailTmp?: string) =>
		await UserBase.collection.insertOne({
			login: { email, password: 'x' },
			account: { email: { valid: true, ...(newEmailTmp === undefined ? {} : { newEmailTmp }) }, registrationDate: new Date() }
		})

	describe('on a clean collection', () => {
		it('UserBase builds a unique index on login.email and a sparse one on account.email.newEmailTmp, and says nothing', async () => {
			await UserBase.createIndexes()

			expect(await listed(UserBase)).to.deep.equal([
				{ key: { 'login.email': 1 }, name: 'login.email_1', unique: true },
				{ key: { 'account.email.newEmailTmp': 1 }, name: 'account.email.newEmailTmp_1', sparse: true }
			])
			expect(logged()).to.deep.equal([])
		})

		it('the admin model builds a unique index on login.email, and says nothing', async () => {
			await UserAdminKoaUtils.createIndexes()

			expect(await listed(UserAdminKoaUtils)).to.deep.equal([{ key: { 'login.email': 1 }, name: 'login.email_1', unique: true }])
			expect(logged()).to.deep.equal([])
		})

		it('a second row with the same login address is refused with a duplicate key, in both collections', async () => {
			await UserBase.createIndexes()
			await UserAdminKoaUtils.createIndexes()
			await seedUser(SECRET_ADDRESS)

			const e = await rejection(() => seedUser(SECRET_ADDRESS))
			expect(isDuplicateKeyError(e)).to.equal(true)
			expect(await UserBase.collection.countDocuments({ 'login.email': SECRET_ADDRESS })).to.equal(1)

			const admin = { login: { email: 'root@indexes-spec.example', password: 'x' }, account: { email: { valid: true } } }
			await UserAdminKoaUtils.collection.insertOne({ ...admin })
			expect(isDuplicateKeyError(await rejection(() => UserAdminKoaUtils.collection.insertOne({ ...admin })))).to.equal(true)
		})

		it('the read by newEmailTmp uses the sparse index, not a scan of the collection', async () => {
			await UserBase.createIndexes()
			for (let i = 0; i < 20; i++) await seedUser(`plain${i}@indexes-spec.example`)
			await seedUser('owner@indexes-spec.example', 'new@indexes-spec.example')

			const plan = JSON.stringify(await UserBase.find({ 'account.email.newEmailTmp': 'new@indexes-spec.example' }).explain('queryPlanner'))

			expect(plan).to.contain('IXSCAN')
			expect(plan).to.contain('account.email.newEmailTmp_1')
			expect(plan).to.not.contain('COLLSCAN')
		})

		it('building them again is a no-op: no error, no line', async () => {
			await UserBase.createIndexes()
			await UserBase.createIndexes()

			expect(await listed(UserBase)).to.have.length(2)
			expect(logged()).to.deep.equal([])
		})
	})

	describe('on a collection that holds duplicate login addresses', () => {
		it('the unique index is refused (11000), reported once with its key and no address, and the other index is still built', async () => {
			await seedUser(SECRET_ADDRESS)
			await seedUser(SECRET_ADDRESS)

			const e = await rejection(() => UserBase.createIndexes())

			expect(e.code).to.equal(11000)
			expect(await listed(UserBase)).to.deep.equal([
				{ key: { 'account.email.newEmailTmp': 1 }, name: 'account.email.newEmailTmp_1', sparse: true }
			])
			expect(logged()).to.have.length(1)
			expect(logged()[0]).to.contain('[koa-utils] UserBase: the index {"login.email":1} {"unique":true')
			expect(logged()[0]).to.contain('was not built (DuplicateKey 11000): rows already hold the same value for this key: remove the duplicates, then restart.')
			expect(logged()[0]).to.not.contain(SECRET_ADDRESS)
		})

		it('the application keeps running unprotected: reads work, a third duplicate is written, nothing throws', async () => {
			await seedUser(SECRET_ADDRESS)
			await seedUser(SECRET_ADDRESS)
			await rejection(() => UserBase.createIndexes())

			await seedUser(SECRET_ADDRESS)

			expect(await UserBase.collection.countDocuments({ 'login.email': SECRET_ADDRESS })).to.equal(3)
		})

		it('once the duplicates are removed the next build succeeds, with no new line', async () => {
			const first = await seedUser(SECRET_ADDRESS)
			await seedUser(SECRET_ADDRESS)
			await rejection(() => UserBase.createIndexes())
			consoleError.resetHistory()

			await UserBase.collection.deleteOne({ _id: first.insertedId })
			await UserBase.createIndexes()

			expect((await listed(UserBase)).map((index) => index['name'])).to.deep.equal(['account.email.newEmailTmp_1', 'login.email_1'])
			expect(logged()).to.deep.equal([])
		})

		it('the admin model reports its own refusal under its own name', async () => {
			const admin = { login: { email: SECRET_ADDRESS, password: 'x' }, account: { email: { valid: true } } }
			await UserAdminKoaUtils.collection.insertOne({ ...admin })
			await UserAdminKoaUtils.collection.insertOne({ ...admin })

			await rejection(() => UserAdminKoaUtils.createIndexes())

			expect(logged()).to.have.length(1)
			expect(logged()[0]).to.contain('[koa-utils] UserAdminKoaUtils: the index {"login.email":1}')
			expect(logged()[0]).to.not.contain(SECRET_ADDRESS)
		})

		it('the find that finds the duplicates, the one the docs give, answers', async () => {
			await seedUser(SECRET_ADDRESS)
			await seedUser(SECRET_ADDRESS)
			await seedUser('single@indexes-spec.example')

			const duplicates = await UserBase.aggregate([
				{ $group: { _id: '$login.email', n: { $sum: 1 } } },
				{ $match: { n: { $gt: 1 } } }
			])

			expect(duplicates).to.deep.equal([{ _id: SECRET_ADDRESS, n: 2 }])
		})
	})

	describe('beside an index the consumer already built', () => {
		it('the same key, the same options, the default name: nothing to do, no error, no line', async () => {
			// the docs of 11.x told consumers to run exactly this
			await UserBase.collection.createIndex({ 'login.email': 1 }, { unique: true })

			await UserBase.createIndexes()

			expect(await listed(UserBase)).to.have.length(2)
			expect(logged()).to.deep.equal([])
		})

		it('the same key and options under another name (85): refused and reported, the consumer index stays, the other is built', async () => {
			await UserBase.collection.createIndex({ 'login.email': 1 }, { unique: true, name: 'by_email' })

			const e = await rejection(() => UserBase.createIndexes())

			expect(e.code).to.equal(85)
			expect((await listed(UserBase)).map((index) => index['name'])).to.deep.equal(['by_email', 'account.email.newEmailTmp_1'])
			expect(logged()).to.have.length(1)
			expect(logged()[0]).to.contain('was not built (IndexOptionsConflict 85): an index with this key and these options already exists under another name: drop it, then restart.')
		})

		it('a plain index with the default name on newEmailTmp, as the 11.x docs told (86): refused and reported, the plain one stays and serves the read', async () => {
			await UserBase.collection.createIndex({ 'account.email.newEmailTmp': 1 })
			await seedUser('owner@indexes-spec.example', 'new@indexes-spec.example')

			const e = await rejection(() => UserBase.createIndexes())

			expect(e.code).to.equal(86)
			expect(await listed(UserBase)).to.deep.equal([
				{ key: { 'account.email.newEmailTmp': 1 }, name: 'account.email.newEmailTmp_1' },
				{ key: { 'login.email': 1 }, name: 'login.email_1', unique: true }
			])
			expect(logged()).to.have.length(1)
			expect(logged()[0]).to.contain('the index {"account.email.newEmailTmp":1} {"sparse":true')
			expect(logged()[0]).to.contain(
				'was not built (IndexKeySpecsConflict 86): an index with this name already exists with another key or other options: drop it, then restart.'
			)
			const plan = JSON.stringify(await UserBase.find({ 'account.email.newEmailTmp': 'new@indexes-spec.example' }).explain('queryPlanner'))
			expect(plan).to.contain('IXSCAN')
		})

		it('dropping that plain index and building again gives the sparse one, with no new line', async () => {
			await UserBase.collection.createIndex({ 'account.email.newEmailTmp': 1 })
			await rejection(() => UserBase.createIndexes())
			consoleError.resetHistory()

			await UserBase.collection.dropIndex('account.email.newEmailTmp_1')
			await UserBase.createIndexes()

			expect(await listed(UserBase)).to.deep.equal([
				{ key: { 'login.email': 1 }, name: 'login.email_1', unique: true },
				{ key: { 'account.email.newEmailTmp': 1 }, name: 'account.email.newEmailTmp_1', sparse: true }
			])
			expect(logged()).to.deep.equal([])
		})

		it('both refused at once: two lines, one per index (the model index event would carry the first only)', async () => {
			await seedUser(SECRET_ADDRESS)
			await seedUser(SECRET_ADDRESS)
			await UserBase.collection.createIndex({ 'account.email.newEmailTmp': 1 })

			await rejection(() => UserBase.createIndexes())

			expect(logged()).to.have.length(2)
			expect(logged()[0]).to.contain('(DuplicateKey 11000)')
			expect(logged()[1]).to.contain('(IndexKeySpecsConflict 86)')
			expect(logged().join('\n')).to.not.contain(SECRET_ADDRESS)
		})
	})
})
