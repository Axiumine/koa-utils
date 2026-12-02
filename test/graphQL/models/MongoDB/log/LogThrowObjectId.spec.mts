import { LogThrow } from '@models/MongoDB/log/LogThrow.mjs'
import { LogThrowObjectId } from '@models/MongoDB/log/LogThrowObjectId.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

describe('graphQL/models/MongoDB/log/LogThrowObjectId', () => {
	it('LogThrowObjectId -> collection "logThrowObjectId" with u,m,el,i fields', () => {
		expect(LogThrowObjectId.modelName).to.equal('LogThrowObjectId')
		expect(LogThrowObjectId.collection.collectionName).to.equal('logThrowObjectId')
		for (const k of ['u', 'm', 'el', 'i']) {
			expect(LogThrowObjectId.schema.paths[k], `missing path ${k}`).to.exist
		}
	})

	it('own model name + own collection → never the ones of the Number model', () => {
		// same collection → each model read other's docs with u undefined. Same model name → OverwriteModelError
		expect(LogThrowObjectId.modelName).to.not.equal(LogThrow.modelName)
		expect(LogThrowObjectId.collection.collectionName).to.not.equal(LogThrow.collection.collectionName)
	})

	it('field types + required flags are pinned', () => {
		// instance → mongoose type; isRequired → required opt
		const expected: Record<string, [string, boolean]> = {
			u: ['ObjectId', true],
			m: ['String', true],
			el: ['Number', true],
			i: ['Date', false],
			__v: ['Number', false]
		}
		for (const [k, [instance, required]] of Object.entries(expected)) {
			const p = LogThrowObjectId.schema.path(k)
			expect(p.instance, `type of ${k}`).to.equal(instance)
			expect(Boolean(p.isRequired), `required of ${k}`).to.equal(required)
		}
	})

	it('empty doc → validation error on u, m, el only', () => {
		const err = new LogThrowObjectId({}).validateSync()
		expect(Object.keys(err?.errors ?? {}).sort()).to.deep.equal(['el', 'm', 'u'])
	})

	it('complete doc with an ObjectId user validates and keeps the ObjectId', () => {
		const u = new Types.ObjectId()
		const doc = new LogThrowObjectId({ u, m: 'x', el: 2 })
		expect(doc.validateSync()).to.equal(undefined)
		expect(doc.u).to.be.instanceOf(Types.ObjectId)
		expect(doc.u.equals(u)).to.equal(true)
	})

	it('a 24-hex string of the id is cast to the same ObjectId', () => {
		const u = new Types.ObjectId()
		const doc = new LogThrowObjectId({ u: u.toHexString(), m: 'x', el: 2 })
		expect(doc.validateSync()).to.equal(undefined)
		expect(doc.u).to.be.instanceOf(Types.ObjectId)
		expect(doc.u.equals(u)).to.equal(true)
	})

	it('a number is refused: that id belongs to the Number model', () => {
		const err = new LogThrowObjectId({ u: 12, m: 'x', el: 2 }).validateSync()
		expect(Object.keys(err?.errors ?? {})).to.deep.equal(['u'])
		expect(err?.errors['u']?.message).to.contain('Cast to ObjectId failed')
	})

	it('a query on u casts the hex string of an id to an ObjectId', () => {
		const u = new Types.ObjectId()
		const filter = LogThrowObjectId.find({ u: u.toHexString() }).cast(LogThrowObjectId)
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
			const a = new LogThrowObjectId({ u, m: 'x', el: 2 })
			expect(a.i).to.be.instanceOf(Date)
			expect(a.i.getTime()).to.equal(1_700_000_000_000)
			clock.tick(5000)
			const b = new LogThrowObjectId({ u, m: 'x', el: 2 })
			expect(b.i.getTime()).to.equal(1_700_000_005_000)
		})
	})
})
