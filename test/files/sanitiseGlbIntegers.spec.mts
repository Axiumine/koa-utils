import { WebIO } from '@gltf-transform/core'
import { expect } from 'chai'
import validator from 'gltf-validator'
import sinon from 'sinon'

import type { IGlbReason, IGlbSanitiseResult } from '../../dist/files/IGlbSanitiseResult.mjs'
import { sanitiseGlb } from '../../dist/files/sanitiseGlb.mjs'
import { buildGlb, packGlb, patchGlbJson, skinnedGlb } from '../helpers/glbFixtures.mjs'

const MIB = 1024 * 1024

const rejectedOf = (result: IGlbSanitiseResult): IGlbReason[] => {
	expect(result.accepted, JSON.stringify(result.reasons)).to.equal(false)
	expect(result).to.not.have.property('glb')
	return result.reasons
}

const TRIANGLE = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)

// valid 1 triangle + `extra` accessors w/o bufferView, each `count` MAT4 floats = count * 64 bytes if read
const withMat4 = (count: unknown, extra = 3): Uint8Array =>
	packGlb(
		{
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
			buffers: [{ byteLength: 36 }],
			bufferViews: [{ buffer: 0, byteLength: 36 }],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
				...Array.from({ length: extra }, () => ({ componentType: 5126, count, type: 'MAT4' }))
			]
		},
		TRIANGLE
	)

// n extra top-level keys → n validator warnings
const padded = (glb: Uint8Array, keys: number, mutate: (json: Record<string, any>) => void = () => undefined): Uint8Array =>
	patchGlbJson(glb, (json) => {
		for (let index = 0; index < keys; index++) json[`x${index}`] = 0
		mutate(json)
	})

// valid file + `total` nodes in all, the extra ones empty and unused (2 infos each: unused, empty)
const emptyNodes = async (total: number): Promise<Uint8Array> =>
	patchGlbJson(await buildGlb(), (json) => {
		for (let index = json['nodes'].length; index < total; index++) json['nodes'].push({})
	})

const WRONG_MIN = (json: Record<string, any>): void => {
	json['accessors'][0].min = [5, 5, 5]
}

describe('files/sanitiseGlb: padded validator reports and sizes that are no integers', function () {
	this.timeout(60_000)
	afterEach(() => sinon.restore())

	// validator that finds nothing, reader spied: a refusal that still holds proves the policy stage stands alone
	const neutralise = () => ({
		validate: sinon.stub(validator, 'validateBytes').resolves({ issues: { numErrors: 0, messages: [], truncated: false } }),
		read: sinon.spy(WebIO.prototype, 'readBinary')
	})

	describe('SECURITY: warnings in front of an error never get a file through the validator', () => {
		it('a wrong accessor min behind 99, 120 and 20100 warnings is refused as VALIDATOR_ERROR', async () => {
			for (const keys of [0, 99, 120, 20_100]) {
				const result = await sanitiseGlb(padded(await buildGlb(), keys, WRONG_MIN))
				const codes = new Set(rejectedOf(result).map((reason) => reason.code))
				expect([...codes], `${keys} keys`).to.deep.equal(['VALIDATOR_ERROR'])
				expect(result.stats.texturesReencoded).to.equal(0)
			}
		})

		it('20100 harmless warnings of one kind and no error: accepted, the validator reads the file to its end', async () => {
			const result = await sanitiseGlb(padded(await buildGlb(), 20_100))
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
		})

		it('harmless messages of kinds the first list did not hold still fill the second list: refused, the validator never finished', async () => {
			// 20100 unknown keys, then 10100 empty unused nodes (2 infos each)
			const glb = padded(
				patchGlbJson(await buildGlb(), (json) => {
					for (let index = 0; index < 10_100; index++) json['nodes'].push({})
				}),
				20_100
			)
			expect(rejectedOf(await sanitiseGlb(glb, { maxNodes: 20_000 }))).to.deep.equal([
				{ code: 'VALIDATOR_ERROR', message: 'the glTF Validator stopped at 20000 issues and did not check the whole file' }
			])
		})

		it('a skinned mesh of 30000 vertices with a joint index at zero weight (90000 warnings): accepted', async () => {
			const result = await sanitiseGlb(skinnedGlb(30_000))
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
		})

		it('the same mesh with one real error behind the warnings: refused as VALIDATOR_ERROR', async () => {
			const result = await sanitiseGlb(skinnedGlb(30_000, true))
			const reasons = rejectedOf(result)
			expect(reasons.map((reason) => reason.code)).to.deep.equal(['VALIDATOR_ERROR'])
			expect(reasons[0]?.message).to.match(/^ACCESSOR_WEIGHTS_NON_NORMALIZED: /)
		})

		it('150 harmless warnings and no error: accepted, and the unknown keys are gone from the output', async () => {
			const result = await sanitiseGlb(padded(await buildGlb({ triangles: 20 }), 150))
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
			if (result.accepted) {
				const json = JSON.parse(new TextDecoder().decode(result.glb.subarray(20, 20 + new DataView(result.glb.buffer, result.glb.byteOffset).getUint32(12, true))))
				expect(Object.keys(json).some((key) => /^x\d+$/.test(key))).to.equal(false)
			}
		})

		it('the node limit itself: 10000 empty unused nodes (20000 infos, the first list is full) are accepted, the 2nd run reads the file to its end', async () => {
			const result = await sanitiseGlb(await emptyNodes(10_000))
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
		})

		it('one node over the default limit is LIMIT_EXCEEDED, the boundary of the same promise', async () => {
			const reasons = rejectedOf(await sanitiseGlb(await emptyNodes(10_001)))
			expect(reasons.map((reason) => reason.limit)).to.deep.equal(['maxNodes'])
		})

		it('150 unused nodes (infos and hints, no error): accepted', async () => {
			const glb = patchGlbJson(await buildGlb(), (json) => {
				for (let index = 0; index < 150; index++) json['nodes'].push({})
			})
			expect((await sanitiseGlb(glb)).accepted).to.equal(true)
		})
	})

	describe('SECURITY: a size that is no integer is refused before the validator and the reader', () => {
		// reader coerce each one into a number: '100000' * 16, [100000] * 16, 1e5 + .5 → 1.6 MB per accessor
		const BAD_COUNTS: unknown[] = ['100000', '1e5', [100000], 100_000.5, true, null, {}, 1e300, -5]

		for (const [index, value] of BAD_COUNTS.entries()) {
			it(`accessor count ${JSON.stringify(value)} (${index}): JSON_INVALID, validator and reader untouched`, async () => {
				const { validate, read } = neutralise()
				const result = await sanitiseGlb(withMat4(value), { maxAccessorBytes: MIB })
				const reasons = rejectedOf(result)
				expect(reasons[0]).to.deep.equal({
					code: 'JSON_INVALID',
					pointer: '/accessors/1/count',
					message: '/accessors/1/count is present and is not a non-negative integer'
				})
				expect(new Set(reasons.map((reason) => reason.code))).to.deep.equal(new Set(['JSON_INVALID']))
				expect(validate.called).to.equal(false)
				expect(read.called).to.equal(false)
			})
		}

		it('the same count as an integer is a plain LIMIT_EXCEEDED, so the refusal above is about the type', async () => {
			const { validate, read } = neutralise()
			const reasons = rejectedOf(await sanitiseGlb(withMat4(100_000), { maxAccessorBytes: MIB }))
			expect(reasons.map((reason) => `${reason.code}:${reason.limit}`)).to.deep.equal(['LIMIT_EXCEEDED:maxAccessorBytes'])
			expect(validate.called).to.equal(false)
			expect(read.called).to.equal(false)
		})

		const FIELDS: [string, (json: Record<string, any>) => void][] = [
			['/accessors/0/sparse/count', (json) => (json['accessors'][0].sparse = { count: '1000000000', indices: {}, values: {} })],
			['/accessors/0/byteOffset', (json) => (json['accessors'][0].byteOffset = '4')],
			['/buffers/0/byteLength', (json) => (json['buffers'][0].byteLength = '4000000000')],
			['/bufferViews/0/byteLength', (json) => (json['bufferViews'][0].byteLength = '36')],
			['/bufferViews/0/byteOffset', (json) => (json['bufferViews'][0].byteOffset = '0')],
			['/bufferViews/0/byteStride', (json) => (json['bufferViews'][0].byteStride = '12')],
			[
				'/bufferViews/0/extensions/EXT_meshopt_compression/count',
				(json) => (json['bufferViews'][0].extensions = { EXT_meshopt_compression: { buffer: 0, byteLength: 4, count: '1000000000', byteStride: 16 } })
			],
			[
				'/bufferViews/0/extensions/EXT_meshopt_compression/byteStride',
				(json) => (json['bufferViews'][0].extensions = { EXT_meshopt_compression: { buffer: 0, byteLength: 4, count: 1000, byteStride: '1000000' } })
			]
		]

		for (const [pointer, mutate] of FIELDS) {
			it(`${pointer} as a string: JSON_INVALID there, validator and reader untouched`, async () => {
				const { validate, read } = neutralise()
				const glb = patchGlbJson(await buildGlb(), mutate)
				const reasons = rejectedOf(await sanitiseGlb(glb))
				expect(reasons.map((reason) => `${reason.code} ${reason.pointer ?? ''}`)).to.include(`JSON_INVALID ${pointer}`)
				expect(validate.called).to.equal(false)
				expect(read.called).to.equal(false)
			})
		}

		it('an image whose view has a string offset is refused, not decoded from another offset than the one checked', async () => {
			const { validate, read } = neutralise()
			const glb = patchGlbJson(await buildGlb({ textures: [{ format: 'png' }] }), (json) => {
				json['bufferViews'][json['images'][0].bufferView].byteOffset = '0'
			})
			const reasons = rejectedOf(await sanitiseGlb(glb))
			expect(reasons.map((reason) => reason.code)).to.include('JSON_INVALID')
			expect(validate.called).to.equal(false)
			expect(read.called).to.equal(false)
		})
	})

	describe('SECURITY: a reference that is no integer cannot hide a mesh from the triangle and vertex limits', () => {
		// 1 node, 1 mesh, 1 indexed primitive of 3 000 vertices and 30 000 indices = 10 000 triangles
		const base = (): Record<string, any> => ({
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
			buffers: [{ byteLength: 4 }],
			accessors: [
				{ componentType: 5126, count: 3000, type: 'VEC3' },
				{ componentType: 5125, count: 30_000, type: 'SCALAR' }
			]
		})
		const limits = { maxTriangles: 100, maxVertices: 100 }

		it('integer references: the limits fire', async () => {
			const reasons = rejectedOf(await sanitiseGlb(packGlb(base(), new Uint8Array(4)), limits))
			expect(reasons.map((reason) => reason.limit)).to.deep.equal(['maxTriangles', 'maxVertices'])
		})

		const CASES: [string, string, (json: Record<string, any>) => void][] = [
			['/nodes/0/mesh', '"0"', (json) => (json['nodes'][0].mesh = '0')],
			['/nodes/0/mesh', '[0]', (json) => (json['nodes'][0].mesh = [0])],
			['/nodes/0/mesh', '0.5', (json) => (json['nodes'][0].mesh = 0.5)],
			['/meshes/0/primitives/0/attributes/POSITION', '"0"', (json) => (json['meshes'][0].primitives[0].attributes.POSITION = '0')],
			['/meshes/0/primitives/0/indices', '"1"', (json) => (json['meshes'][0].primitives[0].indices = '1')],
			['/meshes/0/primitives/0/mode', '"5"', (json) => (json['meshes'][0].primitives[0].mode = '5')]
		]

		for (const [pointer, written, mutate] of CASES) {
			it(`${pointer} written as ${written}: JSON_INVALID, not a mesh with 0 triangles`, async () => {
				const { validate, read } = neutralise()
				const json = base()
				mutate(json)
				const result = await sanitiseGlb(packGlb(json, new Uint8Array(4)), limits)
				const reasons = rejectedOf(result)
				// first reason = the type. Others, if any, are limits the valid references still hit
				expect(`${reasons[0]?.code} ${reasons[0]?.pointer}`).to.equal(`JSON_INVALID ${pointer}`)
				expect(validate.called).to.equal(false)
				expect(read.called).to.equal(false)
			})
		}
	})
})
