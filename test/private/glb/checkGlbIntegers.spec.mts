import { checkGlbIntegers } from '@private/glb/checkGlbIntegers.mjs'
import { expect } from 'chai'

import type { IGlbReason } from '../../../dist/files/IGlbSanitiseResult.mjs'

// '/a/0/b' + value → { a: [{ b: value }] }. Numeric step → array, else object
const build = (pointer: string, value: unknown): Record<string, unknown> => {
	const wrap = (steps: string[]): unknown => {
		const [step, ...rest] = steps
		if (step === undefined) return value
		const inner = wrap(rest)
		return /^\d+$/.test(step) ? Array.from({ length: Number(step) }, () => ({})).concat([inner as object]) : { [step]: inner }
	}
	return wrap(pointer.slice(1).split('/')) as Record<string, unknown>
}

const reasonAt = (pointer: string): IGlbReason => ({
	code: 'JSON_INVALID',
	pointer,
	message: `${pointer} is present and is not a non-negative integer`
})

// 1 row per field the check owns. Row dropped from src → spec fail
const POINTERS = [
	'/accessors/0/count',
	'/accessors/0/byteOffset',
	'/accessors/0/sparse/count',
	'/accessors/0/sparse/indices/byteOffset',
	'/accessors/0/sparse/values/byteOffset',
	'/buffers/0/byteLength',
	'/bufferViews/0/buffer',
	'/bufferViews/0/byteOffset',
	'/bufferViews/0/byteLength',
	'/bufferViews/0/byteStride',
	'/bufferViews/0/extensions/EXT_meshopt_compression/buffer',
	'/bufferViews/0/extensions/EXT_meshopt_compression/byteOffset',
	'/bufferViews/0/extensions/EXT_meshopt_compression/byteLength',
	'/bufferViews/0/extensions/EXT_meshopt_compression/byteStride',
	'/bufferViews/0/extensions/EXT_meshopt_compression/count',
	'/images/0/bufferView',
	'/nodes/0/mesh',
	'/meshes/0/primitives/0/mode',
	'/meshes/0/primitives/0/indices',
	'/meshes/0/primitives/0/attributes/POSITION'
]

// what JSON can carry that reader coerce to number, or that is no integer at all
const BAD_VALUES: unknown[] = [
	'100000',
	'0',
	'',
	'1e5',
	' 7 ',
	[100000],
	[],
	{},
	null,
	true,
	false,
	100000.5,
	0.1,
	-1,
	-0.5,
	2 ** 53,
	1e300,
	-1e300,
	// JSON.parse('1e999')
	Infinity,
	-Infinity
]

describe('private/glb/checkGlbIntegers', () => {
	for (const pointer of POINTERS) {
		it(`${pointer}: a string, array, fraction, null, boolean, negative or unsafe number is JSON_INVALID, exactly there`, () => {
			for (const value of BAD_VALUES) {
				expect(checkGlbIntegers(build(pointer, value)), JSON.stringify(value)).to.deep.equal([reasonAt(pointer)])
			}
		})

		it(`${pointer}: 0, a small integer and the biggest safe integer pass`, () => {
			for (const value of [0, 1, 524_288, Number.MAX_SAFE_INTEGER]) {
				expect(checkGlbIntegers(build(pointer, value)), String(value)).to.deep.equal([])
			}
		})
	}

	it('the pointer carries the real index, also for the second mesh and the third primitive', () => {
		const json = {
			meshes: [{ primitives: [{}] }, { primitives: [{}, {}, { attributes: { POSITION: '0' }, mode: 4 }] }]
		}
		expect(checkGlbIntegers(json)).to.deep.equal([reasonAt('/meshes/1/primitives/2/attributes/POSITION')])
	})

	it('a missing field is fine: only a value that is present can be wrong', () => {
		const json = {
			accessors: [{}, { sparse: {} }, { sparse: { indices: {}, values: {} } }],
			buffers: [{}],
			bufferViews: [{}, { extensions: {} }, { extensions: { EXT_meshopt_compression: {} } }],
			images: [{}],
			nodes: [{}],
			meshes: [{}, { primitives: [{}, { attributes: {} }] }]
		}
		expect(checkGlbIntegers(json)).to.deep.equal([])
		expect(checkGlbIntegers({})).to.deep.equal([])
	})

	it('a step that is no object leaves nothing to read, so nothing is reported', () => {
		const json = {
			accessors: [{ sparse: 'x' }, { sparse: [1] }, { sparse: { indices: 5, values: null } }],
			bufferViews: [{ extensions: 'x' }, { extensions: { EXT_meshopt_compression: [1] } }, { extensions: [7] }],
			meshes: [{ primitives: [{ attributes: 'x' }, { attributes: [1] }] }]
		}
		expect(checkGlbIntegers(json)).to.deep.equal([])
	})

	it('an item that is no object, and a collection that is no array, are skipped', () => {
		const json = {
			accessors: 'x',
			buffers: [5, null, 'a', [1], { byteLength: '9' }],
			bufferViews: { count: '9' },
			meshes: [7, null, 'a', [1], { primitives: 'x' }, { primitives: [3, null, { mode: 'x' }] }],
			nodes: [null, { mesh: 1 }]
		}
		expect(checkGlbIntegers(json)).to.deep.equal([reasonAt('/buffers/4/byteLength'), reasonAt('/meshes/5/primitives/2/mode')])
	})

	it('reports every bad field of one object, then the next object, in file order', () => {
		const json = {
			accessors: [{ count: '1', byteOffset: 2.5, sparse: { count: -3 } }, { count: 8, byteOffset: 'x' }],
			bufferViews: [{ byteLength: null }]
		}
		expect(checkGlbIntegers(json)).to.deep.equal([
			reasonAt('/accessors/0/count'),
			reasonAt('/accessors/0/byteOffset'),
			reasonAt('/accessors/0/sparse/count'),
			reasonAt('/accessors/1/byteOffset'),
			reasonAt('/bufferViews/0/byteLength')
		])
	})

	it('makes at most 20 reasons, the first 20, so a hostile file cannot make a report as big as itself', () => {
		const accessors = Array.from({ length: 5000 }, () => ({ count: 'x' }))
		const reasons = checkGlbIntegers({ accessors })
		expect(reasons).to.have.length(20)
		expect(reasons[0]).to.deep.equal(reasonAt('/accessors/0/count'))
		expect(reasons[19]).to.deep.equal(reasonAt('/accessors/19/count'))
		// 20 bad of 20 → all kept. 19 → 19
		expect(checkGlbIntegers({ accessors: accessors.slice(0, 20) })).to.have.length(20)
		expect(checkGlbIntegers({ accessors: accessors.slice(0, 19) })).to.have.length(19)
	})

	it('a number a JSON text spells as 1e999 is Infinity, no integer', () => {
		const parsed = JSON.parse('{"accessors":[{"count":1e999}]}') as Record<string, unknown>
		expect(checkGlbIntegers(parsed)).to.deep.equal([reasonAt('/accessors/0/count')])
	})

	it('reads own properties only: __proto__ from JSON is a plain key, a prototype value is not read', () => {
		const hostile = JSON.parse('{"accessors":[{"__proto__":{"count":"9"}}]}') as Record<string, unknown>
		expect(checkGlbIntegers(hostile)).to.deep.equal([])
		const inherited = { accessors: [Object.create({ count: '9' }) as object] }
		expect(checkGlbIntegers(inherited)).to.deep.equal([])
	})
})
