/**
 * Tests for lib/db/ensurePendingRegistrationTtl.mts, real mongod (mongodb-memory-server, standalone).
 *
 * Index options only a server show → run vs real mongod, `ttlMonitorSleepSecs=1` so TTL monitor pass each second:
 * - index built w/ exact key, name, `expireAfterSeconds`, `partialFilterExpression: { <valid>: false }`
 * - scope: pending old row deleted (flagged `disabled` / `deleted` pending rows too, doc say so); valid row, row w/o `valid`,
 *   recent pending row, row w/o date, row w/ non-date never touched
 * - idempotent 2nd call, any name; other options on same key or same name → Error naming index, nothing changed
 * - life refused: not whole number, over int32, 3 days or less (boundary both sides)
 * Rows seeded via raw driver (exact stored values).
 */
import { ensurePendingRegistrationTtl } from '../../../dist/lib/db/ensurePendingRegistrationTtl.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose from 'mongoose'

const DAY_SECONDS = 24 * 60 * 60
const THREE_DAYS = 3 * DAY_SECONDS
const FOUR_DAYS = 4 * DAY_SECONDS
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_SECONDS * 1000)

const NAME = 'pendingRegistrationTtl'
const DEFAULT_KEY = { 'account.email.dateLastReq': 1 }
const DEFAULT_FILTER = { 'account.email.valid': false }

describe('ensurePendingRegistrationTtl', function () {
	this.timeout(120000)

	let server: MongoMemoryServer

	before(async function () {
		this.timeout(120000)
		server = await MongoMemoryServer.create({ instance: { args: ['--setParameter', 'ttlMonitorSleepSecs=1'] } })
		await mongoose.connect(server.getUri(), { dbName: 'pendingTtlSpec' })
	})

	after(async () => {
		await mongoose.disconnect()
		await server.stop()
	})

	// UserBase layout: own collection `user`, wiped each spec incl. indexes → each spec start from none
	beforeEach(async () => {
		await UserBase.collection.drop().catch(() => undefined)
	})

	// listIndexes minus `v`, `_id_`: what the spec compare
	const listed = async (model: { collection: { indexes: () => Promise<unknown> } }) =>
		((await model.collection.indexes()) as Array<Record<string, unknown>>)
			.filter((index) => index['name'] !== '_id_')
			.map((index) => Object.fromEntries(Object.entries(index).filter(([option]) => option !== 'v')))

	const rejection = async (run: () => Promise<unknown>): Promise<Error> => {
		try {
			await run()
		} catch (e) {
			return e as Error
		}
		throw new Error('expected a rejection')
	}

	// -------------------------------------------------------------------------
	// the life
	// -------------------------------------------------------------------------

	describe('the life it refuses', () => {
		// refused before any call on the model → plain object stand in, never touched
		const never = {} as never

		const bad: Array<[string, number]> = [
			['NaN', Number.NaN],
			['Infinity', Number.POSITIVE_INFINITY],
			['a fraction', 604800.5],
			['over the largest 32-bit integer', 2147483648]
		]
		for (const [label, life] of bad) {
			it(`${label} is not a whole number of seconds MongoDB takes: RangeError, nothing touched`, async () => {
				const e = await rejection(() => ensurePendingRegistrationTtl(never, { expireAfterSeconds: life }))

				expect(e).to.be.instanceOf(RangeError)
				expect(e.message).to.equal(
					`ensurePendingRegistrationTtl: expireAfterSeconds must be a whole number of seconds, at most 2147483647, got ${String(life)}`
				)
			})
		}

		it('a string is refused too: the option is a number', async () => {
			const e = await rejection(() => ensurePendingRegistrationTtl(never, { expireAfterSeconds: '604800' as never }))

			expect(e).to.be.instanceOf(RangeError)
			expect(e.message).to.contain('got 604800')
		})

		for (const life of [0, -1, 3600, THREE_DAYS - 1, THREE_DAYS]) {
			it(`${life} seconds is 3 days or less, the life of the activation link: RangeError, nothing touched`, async () => {
				const e = await rejection(() => ensurePendingRegistrationTtl(never, { expireAfterSeconds: life }))

				expect(e).to.be.instanceOf(RangeError)
				expect(e.message).to.equal(
					`ensurePendingRegistrationTtl: expireAfterSeconds must be longer than 3 days (259200 seconds), the life of the activation link, got ${life}`
				)
			})
		}
	})

	// -------------------------------------------------------------------------
	// the index
	// -------------------------------------------------------------------------

	describe('on a real server', () => {
		it('builds the partial TTL index on dateLastReq for valid: false, on a collection that does not exist yet', async () => {
			expect(await mongoose.connection.db?.listCollections({ name: 'user' }).toArray()).to.have.length(0)

			const result = await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })

			expect(result).to.deep.equal({ name: NAME, created: true })
			expect(await listed(UserBase)).to.deep.equal([
				{ key: DEFAULT_KEY, name: NAME, expireAfterSeconds: FOUR_DAYS, partialFilterExpression: DEFAULT_FILTER }
			])
		})

		it('the largest life MongoDB takes (2147483647) is accepted, 259201 too', async () => {
			expect((await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: 2147483647 })).created).to.equal(true)
			expect((await listed(UserBase))[0]).to.include({ expireAfterSeconds: 2147483647 })

			await UserBase.collection.dropIndex(NAME)
			expect((await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: THREE_DAYS + 1 })).created).to.equal(true)
			expect((await listed(UserBase))[0]).to.include({ expireAfterSeconds: THREE_DAYS + 1 })
		})

		it('takes the paths of the flow: its own collection layout gets its own key and filter', async () => {
			const Own = mongoose.model('PendingTtlOwn', new mongoose.Schema({}, { strict: false, collection: 'pendingTtlOwn' }))
			await Own.collection.drop().catch(() => undefined)

			const result = await ensurePendingRegistrationTtl(Own, {
				expireAfterSeconds: FOUR_DAYS,
				paths: { valid: 'state.verified', dateLastReq: 'state.linkAt' }
			})

			expect(result).to.deep.equal({ name: NAME, created: true })
			expect(await listed(Own)).to.deep.equal([
				{
					key: { 'state.linkAt': 1 },
					name: NAME,
					expireAfterSeconds: FOUR_DAYS,
					partialFilterExpression: { 'state.verified': false }
				}
			])
			await Own.collection.drop()
		})

		it('a second call with the same options changes nothing and says so', async () => {
			await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })
			const before = await listed(UserBase)

			const again = await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })

			expect(again).to.deep.equal({ name: NAME, created: false })
			expect(await listed(UserBase)).to.deep.equal(before)
		})

		it('an index with the wanted options under another name is left alone and reported by its name', async () => {
			await UserBase.collection.createIndex(DEFAULT_KEY, {
				name: 'myOwnTtl',
				expireAfterSeconds: FOUR_DAYS,
				partialFilterExpression: DEFAULT_FILTER
			})

			const result = await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })

			expect(result).to.deep.equal({ name: 'myOwnTtl', created: false })
			expect((await listed(UserBase)).map((index) => index['name'])).to.deep.equal(['myOwnTtl'])
		})

		it('another life on the existing index is reported with the existing options, and nothing is changed', async () => {
			await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })

			const e = await rejection(() => ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: 2 * FOUR_DAYS }))

			expect(e.message).to.equal(
				'ensurePendingRegistrationTtl: the index "pendingRegistrationTtl" on {"account.email.dateLastReq":1} already exists with other options ' +
					'{"key":{"account.email.dateLastReq":1},"expireAfterSeconds":345600,"partialFilterExpression":{"account.email.valid":false}}; ' +
					'wanted {"key":{"account.email.dateLastReq":1},"expireAfterSeconds":691200,"partialFilterExpression":{"account.email.valid":false}}. ' +
					'Nothing was changed. Drop it with model.collection.dropIndex("pendingRegistrationTtl") and call again.'
			)
			expect(await listed(UserBase)).to.deep.equal([
				{ key: DEFAULT_KEY, name: NAME, expireAfterSeconds: FOUR_DAYS, partialFilterExpression: DEFAULT_FILTER }
			])
		})

		it('dropping the index, as the message says, lets the new life in', async () => {
			await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })
			await rejection(() => ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: 2 * FOUR_DAYS }))

			await UserBase.collection.dropIndex(NAME)
			const result = await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: 2 * FOUR_DAYS })

			expect(result).to.deep.equal({ name: NAME, created: true })
			expect((await listed(UserBase))[0]).to.include({ expireAfterSeconds: 2 * FOUR_DAYS })
		})

		it('a plain index on the same key under another name is reported by its name, not replaced', async () => {
			await UserBase.collection.createIndex(DEFAULT_KEY, { name: 'plainLastReq' })

			const e = await rejection(() => ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS }))

			expect(e.message).to.contain('the index "plainLastReq" on {"account.email.dateLastReq":1} already exists with other options {"key":{"account.email.dateLastReq":1}}')
			expect((await listed(UserBase)).map((index) => index['name'])).to.deep.equal(['plainLastReq'])
		})

		it('an index of another key under the same name is reported, not replaced', async () => {
			await UserBase.collection.createIndex({ 'login.email': 1 }, { name: NAME })

			const e = await rejection(() => ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS }))

			expect(e.message).to.contain('the index "pendingRegistrationTtl" on {"login.email":1} already exists with other options')
			expect(await listed(UserBase)).to.deep.equal([{ key: { 'login.email': 1 }, name: NAME }])
		})

		it('an index with the right life but a wider filter is other options', async () => {
			await UserBase.collection.createIndex(DEFAULT_KEY, { name: NAME, expireAfterSeconds: FOUR_DAYS })

			const e = await rejection(() => ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS }))

			expect(e.message).to.contain('already exists with other options {"key":{"account.email.dateLastReq":1},"expireAfterSeconds":345600}')
		})

		it('an extra option on the existing index (hidden) is other options', async () => {
			await UserBase.collection.createIndex(DEFAULT_KEY, {
				name: NAME,
				expireAfterSeconds: FOUR_DAYS,
				partialFilterExpression: DEFAULT_FILTER,
				hidden: true
			})

			const e = await rejection(() => ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS }))

			expect(e.message).to.contain('"hidden":true')
		})
	})

	// -------------------------------------------------------------------------
	// what the index deletes
	// -------------------------------------------------------------------------

	describe('what the server deletes', () => {
		const pending = (email: string, over: Record<string, unknown> = {}) => ({
			login: { email },
			account: { email: { valid: false, dateLastReq: daysAgo(10) }, ...over }
		})

		it('deletes an old pending row, flagged ones included; never a valid row, a row without valid, a recent or dateless row', async () => {
			await UserBase.collection.insertMany([
				pending('old@ttl.test'),
				// flagged pending rows are in scope: the index tests `valid` only (doc says so)
				{ ...pending('disabled@ttl.test'), account: { ...pending('x').account, disabled: true } },
				{ ...pending('deleted@ttl.test'), account: { ...pending('x').account, deleted: true } },
				// never touched
				{ login: { email: 'valid@ttl.test' }, account: { email: { valid: true, dateLastReq: daysAgo(10) } } },
				{ login: { email: 'novalid@ttl.test' }, account: { email: { dateLastReq: daysAgo(10) } } },
				{ login: { email: 'recent@ttl.test' }, account: { email: { valid: false, dateLastReq: daysAgo(1) } } },
				{ login: { email: 'justunder@ttl.test' }, account: { email: { valid: false, dateLastReq: daysAgo(3.5) } } },
				{ login: { email: 'nodate@ttl.test' }, account: { email: { valid: false } } },
				{ login: { email: 'strdate@ttl.test' }, account: { email: { valid: false, dateLastReq: '2020-01-01T00:00:00.000Z' } } },
				{ login: { email: 'strvalid@ttl.test' }, account: { email: { valid: 'false', dateLastReq: daysAgo(10) } } }
			])

			await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })

			const emails = async () => (await UserBase.collection.find({}).toArray()).map((row) => (row['login'] as { email: string }).email).sort()
			const deadline = Date.now() + 30000
			while ((await emails()).includes('old@ttl.test') && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 250))
			}
			// two more passes of the monitor: nothing else goes
			await new Promise((resolve) => setTimeout(resolve, 2500))

			expect(await emails()).to.deep.equal(
				[
					'justunder@ttl.test',
					'nodate@ttl.test',
					'novalid@ttl.test',
					'recent@ttl.test',
					'strdate@ttl.test',
					'strvalid@ttl.test',
					'valid@ttl.test'
				]
			)
		})

		it('a row taken out of scope before the monitor runs survives: activation or a reset sets valid to true', async () => {
			await UserBase.collection.insertMany([pending('activated@ttl.test'), pending('stays-pending@ttl.test')])
			// built later than the seed, as on an existing collection: rows old enough are in scope at once. Flip before build.
			await UserBase.collection.updateOne({ 'login.email': 'activated@ttl.test' }, { $set: { 'account.email.valid': true } })

			await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: FOUR_DAYS })

			const emails = async () => (await UserBase.collection.find({}).toArray()).map((row) => (row['login'] as { email: string }).email)
			const deadline = Date.now() + 30000
			while ((await emails()).includes('stays-pending@ttl.test') && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 250))
			}
			await new Promise((resolve) => setTimeout(resolve, 2500))

			expect(await emails()).to.deep.equal(['activated@ttl.test'])
		})
	})
})
