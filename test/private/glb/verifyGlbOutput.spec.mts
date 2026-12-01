import { verifyGlbOutput } from '@private/glb/verifyGlbOutput.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { buildGlb, makeIo, patchGlbJson, skinnedGlb, splitGlb } from '../../helpers/glbFixtures.mjs'

describe('private/glb/verifyGlbOutput', () => {
	afterEach(() => sinon.restore())

	it('a valid file passes, meshopt included', async () => {
		const io = await makeIo()
		expect(await verifyGlbOutput(io, await buildGlb())).to.deep.equal([])
		expect(await verifyGlbOutput(io, await buildGlb({ compress: true, triangles: 100 }))).to.deep.equal([])
	})

	it('a validator error is reported as OUTPUT_INVALID, pointer and text kept', async () => {
		const io = await makeIo()
		const glb = patchGlbJson(await buildGlb(), (json) => {
			json['accessors'][0].count = 2_000_000_000
		})
		const reasons = await verifyGlbOutput(io, glb)
		expect(reasons.length).to.be.greaterThan(0)
		expect(reasons.every((reason) => reason.code === 'OUTPUT_INVALID')).to.equal(true)
		expect(reasons[0]?.pointer).to.equal('/accessors/0')
		expect(reasons[0]?.message).to.match(/^ACCESSOR_TOO_LONG: /)
	})

	it('a file the validator passes but meshopt cannot decode is OUTPUT_INVALID', async () => {
		const io = await makeIo()
		const glb = await buildGlb({ compress: true, triangles: 300 })
		const { json, bin } = splitGlb(glb)
		const view = json['bufferViews'].find((candidate: Record<string, any>) => candidate['extensions']?.EXT_meshopt_compression)
		const { byteOffset, byteLength } = view.extensions.EXT_meshopt_compression
		const broken = new Uint8Array(glb)
		broken.fill(0xff, glb.length - (bin?.length ?? 0) + byteOffset, glb.length - (bin?.length ?? 0) + byteOffset + byteLength)
		expect(await verifyGlbOutput(io, broken)).to.deep.equal([
			{ code: 'OUTPUT_INVALID', message: 'the sanitised file does not decode' }
		])
	})

	it('reads the file back with the reader it was given', async () => {
		const io = await makeIo()
		const read = sinon.stub(io, 'readBinary').rejects(new Error('no'))
		expect(await verifyGlbOutput(io, await buildGlb())).to.have.length(1)
		expect(read.calledOnce).to.equal(true)
	})

	describe('SECURITY: warnings never hide an error from the check of the output', () => {
		// n extra top-level keys → n validator warnings
		const padded = async (keys: number, wrongMin: boolean): Promise<Uint8Array> =>
			patchGlbJson(await buildGlb(), (json) => {
				for (let index = 0; index < keys; index++) json[`x${index}`] = 0
				if (wrongMin) json['accessors'][0].min = [5, 5, 5]
			})

		it('an error behind 120 warnings is OUTPUT_INVALID', async () => {
			const reasons = await verifyGlbOutput(await makeIo(), await padded(120, true))
			expect(reasons.length).to.be.greaterThan(0)
			expect(reasons.every((reason) => reason.code === 'OUTPUT_INVALID')).to.equal(true)
			expect(reasons[0]?.message).to.match(/^ACCESSOR_MIN_MISMATCH: /)
		})

		it('a report still cut short on the second run (kinds the first list did not hold reach 20000 together) is OUTPUT_INVALID', async () => {
			// 20100 unknown keys, then 10100 empty unused nodes (2 infos each) → 2nd run: 10100 + 10100 msgs of kinds not in 1st list
			const glb = patchGlbJson(await padded(20_100, false), (json) => {
				for (let index = 0; index < 10_100; index++) json['nodes'].push({})
			})
			const reasons = await verifyGlbOutput(await makeIo(), glb)
			expect(reasons).to.deep.equal([
				{ code: 'OUTPUT_INVALID', message: 'the glTF Validator stopped at 20000 issues and did not check the whole file' }
			])
		})

		it('an error behind 90000 zero-weight warnings is OUTPUT_INVALID, the same file without it passes', async () => {
			const io = await makeIo()
			const reasons = await verifyGlbOutput(io, skinnedGlb(30_000, true))
			expect(reasons.map((reason) => reason.code)).to.deep.equal(['OUTPUT_INVALID'])
			expect(reasons[0]?.message).to.match(/^ACCESSOR_WEIGHTS_NON_NORMALIZED: /)
			expect(await verifyGlbOutput(io, skinnedGlb(30_000))).to.deep.equal([])
		})

		it('20100 harmless warnings of one kind and no error pass', async () => {
			expect(await verifyGlbOutput(await makeIo(), await padded(20_100, false))).to.deep.equal([])
		})

		it('150 harmless warnings and no error still pass', async () => {
			expect(await verifyGlbOutput(await makeIo(), await padded(150, false))).to.deep.equal([])
		})
	})
})
