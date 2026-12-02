import { DevStatsGraphQLCalls } from '@models/MongoDB/log/DevStatsGraphQLCalls.mjs'
import { expect } from 'chai'
import { Schema, Types } from 'mongoose'
import sinon from 'sinon'

describe('graphQL/models/MongoDB/log/DevStatsGraphQLCalls', () => {
	it('DevStatsGraphQLCalls -> collection "devStatsGraphQLCalls"', () => {
		expect(DevStatsGraphQLCalls.modelName).to.equal('DevStatsGraphQLCalls')
		expect(DevStatsGraphQLCalls.collection.collectionName).to.equal('devStatsGraphQLCalls')
		const paths = DevStatsGraphQLCalls.schema.paths
		expect(paths['list']).to.exist
		expect(paths['dataora']).to.exist
		const defaultFn = (paths['dataora'] as unknown as { defaultValue: () => Date }).defaultValue
		expect(defaultFn()).to.be.instanceOf(Date)
	})

	it('top-level field types + required flags are pinned', () => {
		const expected: Record<string, [string, boolean]> = {
			list: ['Array', true],
			dataora: ['Date', false],
			__v: ['Number', false]
		}
		for (const [k, [instance, required]] of Object.entries(expected)) {
			const p = DevStatsGraphQLCalls.schema.path(k)
			expect(p.instance, `type of ${k}`).to.equal(instance)
			expect(Boolean(p.isRequired), `required of ${k}`).to.equal(required)
		}
	})

	it('list element schema -> _id ObjectId auto + req, name String req, hit Boolean optional', () => {
		const sub = (DevStatsGraphQLCalls.schema.path('list') as unknown as { schema: Schema }).schema
		const expected: Record<string, [string, boolean]> = {
			_id: ['ObjectId', true],
			name: ['String', true],
			hit: ['Boolean', false]
		}
		for (const [k, [instance, required]] of Object.entries(expected)) {
			const p = sub.path(k)
			expect(p.instance, `type of list.${k}`).to.equal(instance)
			expect(Boolean(p.isRequired), `required of list.${k}`).to.equal(required)
		}
		expect((sub.path('_id') as unknown as { options: { auto?: boolean } }).options.auto).to.equal(true)
	})

	it('element missing name -> validation error on name only: _id is Mongo-assigned, hit optional', () => {
		const err = new DevStatsGraphQLCalls({ list: [{}] }).validateSync()
		expect(Object.keys(err?.errors ?? {})).to.deep.equal(['list.0.name'])
	})

	// Type IDevStatsGraphQLCallsSchema says _id?, docs say Mongo-assigned. Old schema: required, no default → validation error.
	it('element with a name only validates and gets an ObjectId _id', () => {
		const doc = new DevStatsGraphQLCalls({ list: [{ name: 'login' }] })
		expect(doc.validateSync()).to.equal(undefined)
		expect(doc.list[0]._id).to.be.instanceOf(Types.ObjectId)
	})

	it('each element without _id gets its own _id', () => {
		const doc = new DevStatsGraphQLCalls({ list: [{ name: 'a' }, { name: 'b' }] })
		const ids = doc.list.map((item) => item._id?.toHexString())
		expect(ids).to.have.length(2)
		expect(ids.every((id) => typeof id === 'string')).to.equal(true)
		expect(new Set(ids).size).to.equal(2)
	})

	// auto = default at construct → required still met when _id omitted. required kept → explicit null rejected as before.
	it('an explicit null _id is still rejected (required kept next to auto)', () => {
		const err = new DevStatsGraphQLCalls({ list: [{ _id: null, name: 'q' }] }).validateSync()
		expect(Object.keys(err?.errors ?? {})).to.deep.equal(['list.0._id'])
	})

	it('an explicit _id is accepted and kept', () => {
		const id = new Types.ObjectId()
		const doc = new DevStatsGraphQLCalls({ list: [{ _id: id, name: 'q' }] })
		expect(doc.validateSync()).to.equal(undefined)
		expect(doc.list[0]._id?.toHexString()).to.equal(id.toHexString())
	})

	it('complete doc validates', () => {
		const doc = new DevStatsGraphQLCalls({ list: [{ _id: new Types.ObjectId(), name: 'q' }] })
		expect(doc.validateSync()).to.equal(undefined)
	})

	describe('dataora default', () => {
		let clock: sinon.SinonFakeTimers
		beforeEach(() => {
			clock = sinon.useFakeTimers({ now: 1_700_000_000_000, toFake: ['Date'] })
		})
		afterEach(() => {
			clock.restore()
		})

		it('default → fresh Date at doc creation', () => {
			const a = new DevStatsGraphQLCalls({ list: [] })
			expect(a.dataora.getTime()).to.equal(1_700_000_000_000)
			clock.tick(5000)
			const b = new DevStatsGraphQLCalls({ list: [] })
			expect(b.dataora.getTime()).to.equal(1_700_000_005_000)
		})
	})
})
