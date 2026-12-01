// Stages + order are pinned by test/files/sanitiseGlb*.spec.mts, via helper that call this fn. Here: output limit only
import { resolveGlbPolicy } from '@private/glb/resolveGlbPolicy.mjs'
import { sanitiseGlbPipeline } from '@private/glb/sanitiseGlbPipeline.mjs'
import { WebIO } from '@gltf-transform/core'
import { expect } from 'chai'
import sinon from 'sinon'

import { buildGlb, packGlb } from '../../helpers/glbFixtures.mjs'

// A-47: 30 morph targets, each its own accessor over same bytes. Reader copy each, writer write each → 27 KB in, 750 KB out
function amplifiedGlb(targets = 30, vertices = 2000): Uint8Array {
	const positions = new Float32Array(vertices * 3)
	positions.set([1, 1, 1])
	const bin = new Uint8Array(positions.buffer)
	const accessor = { bufferView: 0, componentType: 5126, count: vertices, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }
	return packGlb(
		{
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			meshes: [
				{ primitives: [{ attributes: { POSITION: 0 }, targets: Array.from({ length: targets }, (_, t) => ({ POSITION: t + 1 })) }] }
			],
			accessors: Array.from({ length: targets + 1 }, () => accessor),
			bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length, byteStride: 12, target: 34962 }],
			buffers: [{ byteLength: bin.length }]
		},
		bin
	)
}

describe('private/glb/sanitiseGlbPipeline: output limit', () => {
	afterEach(() => sinon.restore())

	it('a file whose output is exactly maxOutputBytes passes, one byte less refuses', async () => {
		const input = await buildGlb({ triangles: 20, extras: true })
		const free = await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({}))
		if (!free.accepted) return expect.fail(JSON.stringify(free.reasons))
		const size = free.glb.length

		const equal = await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({ maxOutputBytes: size }))
		const below = await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({ maxOutputBytes: size - 1 }))

		expect(equal.accepted).to.equal(true)
		expect(below.accepted).to.equal(false)
		expect(below.reasons).to.deep.equal([
			{
				code: 'LIMIT_EXCEEDED',
				limit: 'maxOutputBytes',
				message: `the sanitised file: ${size} is over the limit maxOutputBytes = ${size - 1}`
			}
		])
		// stats of refusal: nothing written → outputBytes 0, input measured
		expect(below.stats.outputBytes).to.equal(0)
		expect(below.stats.inputBytes).to.equal(input.length)
	})

	it('A-47: a small file that grows many times over is refused by the default, twice maxBytes', async () => {
		const input = amplifiedGlb()
		expect(input.length).to.be.lessThan(100_000)

		const result = await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({ maxBytes: 100_000 }))

		expect(result.accepted).to.equal(false)
		expect(result.reasons).to.have.length(1)
		expect(result.reasons[0]).to.include({ code: 'LIMIT_EXCEEDED', limit: 'maxOutputBytes' })
		expect(result.reasons[0]?.message).to.match(/^the sanitised file: \d+ is over the limit maxOutputBytes = 200000$/)
		// same file, limit raised → the growth is what it said, 20 times or more
		const grown = await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({ maxOutputBytes: 10_000_000 }))
		expect(grown.accepted && grown.glb.length > 20 * input.length).to.equal(true)
	})

	// verify = 2nd read of output by glTF Transform + validator run. Over limit → not worth it
	it('refuses before the check of the output, which reads the new file once more', async () => {
		const input = await buildGlb({ triangles: 20 })
		const read = sinon.spy(WebIO.prototype, 'readBinary')

		await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({}))
		const reads = read.callCount
		read.resetHistory()
		await sanitiseGlbPipeline(new Uint8Array(input), resolveGlbPolicy({ maxOutputBytes: 1 }))

		expect(reads).to.equal(2)
		expect(read.callCount).to.equal(1)
	})
})
