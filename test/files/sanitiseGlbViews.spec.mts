import { WebIO } from '@gltf-transform/core'
import { expect } from 'chai'

import type { IGlbAccepted, IGlbSanitiseResult } from '../../dist/files/IGlbSanitiseResult.mjs'
import { sanitiseGlb } from '../helpers/sanitiseInProcess.mjs'
import { packGlb } from '../helpers/glbFixtures.mjs'

const acceptedOf = (result: IGlbSanitiseResult): IGlbAccepted => {
	expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
	if (!result.accepted) throw new Error('rejected')
	return result
}

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0]
const NORMALS = [0, 0, 1, 0, 0, 1, 0, 0, 1]

const floats = (values: number[]): Uint8Array => new Uint8Array(new Float32Array(values).buffer)

const FLOAT = 5126
const ARRAY_BUFFER = 34962

const scene = (primitive: Record<string, unknown>): Record<string, unknown> => ({
	asset: { version: '2.0' },
	scene: 0,
	scenes: [{ nodes: [0] }],
	nodes: [{ mesh: 0 }],
	meshes: [{ primitives: [primitive] }]
})

async function readBack(glb: Uint8Array): Promise<{ position: number[]; normal: number[] }> {
	const primitive = (await new WebIO().readBinary(glb)).getRoot().listMeshes()[0]?.listPrimitives()[0]
	const array = (name: string): number[] => Array.from(primitive?.getAttribute(name)?.getArray() ?? [])
	return { position: array('POSITION'), normal: array('NORMAL') }
}

// shared / interleaved view must pass size checks like plain ones
describe('files/sanitiseGlb: valid models whose accessors share a buffer view', function () {
	this.timeout(60_000)

	// vertex attrs can't share tight view (validator: MESH_PRIMITIVE_ACCESSOR_WITHOUT_BYTESTRIDE), animation data can:
	// 1 view, 3 accessors, 2 samplers, 3rd accessor re-reads 1st
	const sharedByAnimations = (): Uint8Array => {
		const bin = floats([0, 1, 0, 0, 0, 1, 2, 3])
		const time = (): Record<string, unknown> => ({
			bufferView: 0,
			byteOffset: 0,
			componentType: FLOAT,
			count: 2,
			type: 'SCALAR',
			min: [0],
			max: [1]
		})
		return packGlb(
			{
				asset: { version: '2.0' },
				scene: 0,
				scenes: [{ nodes: [0, 1] }],
				nodes: [{}, {}],
				buffers: [{ byteLength: bin.length }],
				bufferViews: [{ buffer: 0, byteLength: bin.length }],
				accessors: [time(), { bufferView: 0, byteOffset: 8, componentType: FLOAT, count: 2, type: 'VEC3' }, time()],
				animations: [
					{
						samplers: [
							{ input: 0, output: 1 },
							{ input: 2, output: 1 }
						],
						channels: [
							{ sampler: 0, target: { node: 0, path: 'translation' } },
							{ sampler: 1, target: { node: 1, path: 'translation' } }
						]
					}
				]
			},
			bin
		)
	}

	it('two samplers read ranges of ONE view, one range twice: accepted, data kept', async () => {
		const result = acceptedOf(await sanitiseGlb(sharedByAnimations()))
		expect(result.stats.accessors).to.equal(3)
		expect(result.stats.animations).to.equal(1)
		const animation = (await new WebIO().readBinary(result.glb)).getRoot().listAnimations()[0]
		const samplers = animation?.listSamplers() ?? []
		expect(samplers).to.have.length(2)
		for (const sampler of samplers) {
			expect(Array.from(sampler.getInput()?.getArray() ?? [])).to.deep.equal([0, 1])
			expect(Array.from(sampler.getOutput()?.getArray() ?? [])).to.deep.equal([0, 0, 0, 1, 2, 3])
		}
	})

	it('the bytes of accessors over one shared view are summed, and the sum is checked exactly', async () => {
		const glb = sharedByAnimations()
		// 2 x (2 elements x 1 component x 4 bytes) + 2 elements x 3 components x 4 bytes
		expect(acceptedOf(await sanitiseGlb(glb, { maxAccessorBytes: 40 })).accepted).to.equal(true)
		const over = await sanitiseGlb(glb, { maxAccessorBytes: 39 })
		expect(over.accepted).to.equal(false)
		expect(over.reasons.map((reason) => reason.limit)).to.deep.equal(['maxAccessorBytes'])
	})

	it('one INTERLEAVED view (byteStride 24: position, then normal): accepted, data kept', async () => {
		const interleaved: number[] = []
		for (let vertex = 0; vertex < 3; vertex++) {
			interleaved.push(...POSITIONS.slice(vertex * 3, vertex * 3 + 3), ...NORMALS.slice(vertex * 3, vertex * 3 + 3))
		}
		const bin = floats(interleaved)
		const glb = packGlb(
			{
				...scene({ attributes: { POSITION: 0, NORMAL: 1 } }),
				buffers: [{ byteLength: bin.length }],
				bufferViews: [{ buffer: 0, byteLength: bin.length, byteStride: 24, target: ARRAY_BUFFER }],
				accessors: [
					{ bufferView: 0, byteOffset: 0, componentType: FLOAT, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
					{ bufferView: 0, byteOffset: 12, componentType: FLOAT, count: 3, type: 'VEC3' }
				]
			},
			bin
		)
		const result = acceptedOf(await sanitiseGlb(glb))
		expect(result.stats.accessors).to.equal(2)
		const back = await readBack(result.glb)
		expect(back.position).to.deep.equal(POSITIONS)
		expect(back.normal).to.deep.equal(NORMALS)
	})
})
