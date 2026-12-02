import { LogStatsGraphql } from '@models/MongoDB/log/LogStatsGraphql.mjs'
import { LogStatsGraphqlObjectId } from '@models/MongoDB/log/LogStatsGraphqlObjectId.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

describe('graphQL/models/MongoDB/log/LogStatsGraphqlObjectId', () => {
	it('LogStatsGraphqlObjectId -> collection "logStatsGraphqlObjectId" with u,n,s,m,i fields', () => {
		expect(LogStatsGraphqlObjectId.modelName).to.equal('LogStatsGraphqlObjectId')
		expect(LogStatsGraphqlObjectId.collection.collectionName).to.equal('logStatsGraphqlObjectId')
		for (const k of ['u', 'n', 's', 'm', 'i']) {
			expect(LogStatsGraphqlObjectId.schema.paths[k], `missing path ${k}`).to.exist
		}
	})

	it('own model name + own collection → never the ones of the Number model', () => {
		// same collection → each model read other's docs with u undefined. Same model name → OverwriteModelError
		expect(LogStatsGraphqlObjectId.modelName).to.not.equal(LogStatsGraphql.modelName)
		expect(LogStatsGraphqlObjectId.collection.collectionName).to.not.equal(LogStatsGraphql.collection.collectionName)
	})

	it('field types + required flags are pinned', () => {
		// instance → mongoose type; isRequired → required opt
		const expected: Record<string, [string, boolean]> = {
			u: ['ObjectId', true],
			n: ['String', true],
			s: ['Number', true],
			m: ['Number', true],
			i: ['Date', false],
			__v: ['Number', false]
		}
		for (const [k, [instance, required]] of Object.entries(expected)) {
			const p = LogStatsGraphqlObjectId.schema.path(k)
			expect(p.instance, `type of ${k}`).to.equal(instance)
			expect(Boolean(p.isRequired), `required of ${k}`).to.equal(required)
		}
	})

	it('empty doc → validation error on u, n, s, m only', () => {
		const err = new LogStatsGraphqlObjectId({}).validateSync()
		expect(Object.keys(err?.errors ?? {}).sort()).to.deep.equal(['m', 'n', 's', 'u'])
	})

	it('complete doc with an ObjectId user validates and keeps the ObjectId', () => {
		const u = new Types.ObjectId()
		const doc = new LogStatsGraphqlObjectId({ u, n: 'x', s: 200, m: 5 })
		expect(doc.validateSync()).to.equal(undefined)
		expect(doc.u).to.be.instanceOf(Types.ObjectId)
		expect(doc.u.equals(u)).to.equal(true)
	})

	it('a 24-hex string of the id is cast to the same ObjectId', () => {
		const u = new Types.ObjectId()
		const doc = new LogStatsGraphqlObjectId({ u: u.toHexString(), n: 'x', s: 200, m: 5 })
		expect(doc.validateSync()).to.equal(undefined)
		expect(doc.u).to.be.instanceOf(Types.ObjectId)
		expect(doc.u.equals(u)).to.equal(true)
	})

	it('a number is refused: that id belongs to the Number model', () => {
		const err = new LogStatsGraphqlObjectId({ u: 12, n: 'x', s: 200, m: 5 }).validateSync()
		expect(Object.keys(err?.errors ?? {})).to.deep.equal(['u'])
		expect(err?.errors['u']?.message).to.contain('Cast to ObjectId failed')
	})

	it('a query on u casts the hex string of an id to an ObjectId', () => {
		const u = new Types.ObjectId()
		const filter = LogStatsGraphqlObjectId.find({ u: u.toHexString() }).cast(LogStatsGraphqlObjectId)
		expect(filter['u']).to.be.instanceOf(Types.ObjectId)
		expect((filter['u'] as Types.ObjectId).equals(u)).to.equal(true)
	})

	describe('i default', () => {
		let clock: sinon.SinonFakeTimers
		beforeEach(() => {
			clock = sinon.useFakeTimers({ now: 1_700_000_000_000, toFake: ['Date'] })
		})
		afterEach(() => {
			clock.restore()
		})

		it('default → fresh Date at doc creation', () => {
			const u = new Types.ObjectId()
			const a = new LogStatsGraphqlObjectId({ u, n: 'x', s: 200, m: 5 })
			expect(a.i).to.be.instanceOf(Date)
			expect(a.i.getTime()).to.equal(1_700_000_000_000)
			clock.tick(5000)
			const b = new LogStatsGraphqlObjectId({ u, n: 'x', s: 200, m: 5 })
			expect(b.i.getTime()).to.equal(1_700_000_005_000)
		})
	})
})
