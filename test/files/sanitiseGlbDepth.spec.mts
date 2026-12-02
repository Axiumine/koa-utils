import { WebIO } from '@gltf-transform/core'
import { expect } from 'chai'
import validator from 'gltf-validator'
import sinon from 'sinon'

import type { IGlbReason, IGlbSanitiseResult } from '../../dist/files/IGlbSanitiseResult.mjs'
import { sanitiseGlb } from '../helpers/sanitiseInProcess.mjs'
import {
	buildGlb,
	glbWithImage,
	indexedTriangleGlb,
	loopedNodes,
	makeKtx2,
	morphTargetGlb,
	nodeChainGlb,
	packGlb,
	patchGlbJson,
	splitGlb
} from '../helpers/glbFixtures.mjs'

const rejectedOf = (result: IGlbSanitiseResult): IGlbReason[] => {
	expect(result.accepted, JSON.stringify(result.reasons)).to.equal(false)
	expect(result).to.not.have.property('glb')
	return result.reasons
}

// n levels of arrays, root object = level 1 → `extras` holds levels - 1 of them
const nestedExtras = (levels: number): unknown => {
	let value: unknown[] = []
	for (let level = 2; level < levels; level++) value = [value]
	return value
}

describe('files/sanitiseGlb: nesting and hierarchy depth, write failures, asset block, KTX2 shape', function () {
	this.timeout(120_000)
	afterEach(() => sinon.restore())

	// validator + reader spied: refusal w/ both untouched → cheap stages stop file
	const watch = () => ({
		validate: sinon.spy(validator, 'validateBytes'),
		read: sinon.spy(WebIO.prototype, 'readBinary')
	})

	describe('SECURITY: the JSON chunk cannot be nested deep enough to crash the validator', () => {
		it('64 levels are accepted, extras gone from the output', async () => {
			const glb = patchGlbJson(await buildGlb(), (json) => {
				json['extras'] = nestedExtras(64)
			})
			const result = await sanitiseGlb(glb)
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
			if (result.accepted) expect(splitGlb(result.glb).json).to.not.have.property('extras')
		})

		for (const levels of [65, 5000, 8000, 20_000]) {
			it(`${levels} levels: JSON_INVALID, validator and reader never run, the process lives`, async () => {
				// text, not object: JSON.stringify recurses on Node 24 → RangeError near 4458 levels, fixture dies before sanitiseGlb runs
				const glb = packGlb(`{"asset":{"version":"2.0"},"extras":${'['.repeat(levels - 1)}${']'.repeat(levels - 1)}}`)
				const { validate, read } = watch()
				const reasons = rejectedOf(await sanitiseGlb(glb))
				expect(reasons).to.deep.equal([{ code: 'JSON_INVALID', message: 'the JSON chunk is nested deeper than 64 levels' }])
				expect(validate.called).to.equal(false)
				expect(read.called).to.equal(false)
			})
		}

		it('the largest JSON chunk the default limit takes, balanced brackets: refused at once as too deep', async () => {
			// 2 × 2_097_000 brackets + wrapper < 4 MiB = maxJsonBytes → JSON stage reached, text is valid JSON
			const open = 2_097_000
			const glb = packGlb(`{"asset":{"version":"2.0"},"extras":${'['.repeat(open)}${']'.repeat(open)}}`)
			const { validate, read } = watch()
			expect(rejectedOf(await sanitiseGlb(glb))).to.deep.equal([
				{ code: 'JSON_INVALID', message: 'the JSON chunk is nested deeper than 64 levels' }
			])
			expect(validate.called).to.equal(false)
			expect(read.called).to.equal(false)
		})

		it('nested objects are bounded the same way', async () => {
			const glb = packGlb(`{"asset":{"version":"2.0"},"extras":${'{"a":'.repeat(70)}1${'}'.repeat(70)}}`)
			expect(rejectedOf(await sanitiseGlb(glb))[0]?.message).to.equal('the JSON chunk is nested deeper than 64 levels')
		})
	})

	describe('SECURITY: a number outside the range of a double never reaches the validator', () => {
		// 1e400 → Infinity under JSON.parse → validator throws `Infinity.toInt()` from async callback outside any try → process exit 1
		const OUT_OF_RANGE = [{ code: 'JSON_INVALID', message: 'the JSON chunk holds a number outside the range of a double' }]
		const head = '{"asset":{"version":"2.0"},"scene":0,'
		const hostile: [string, string][] = [
			['a child index of 1e400', `${head}"scenes":[{"nodes":[0]}],"nodes":[{"children":[1e400]},{}]}`],
			['a scene node of -1e400', `${head}"scenes":[{"nodes":[-1e400]}],"nodes":[{}]}`],
			['a componentType of 1e400', `${head}"scenes":[{"nodes":[0]}],"nodes":[{}],"accessors":[{"componentType":1e400,"count":1,"type":"SCALAR"}]}`],
			[
				'an accessor bufferView of a 1 followed by 400 zeros',
				`${head}"scenes":[{"nodes":[0]}],"nodes":[{}],"accessors":[{"bufferView":1${'0'.repeat(400)},"count":1,"type":"SCALAR"}]}`
			],
			['a sampler wrapS of -1e400 and a texture source of 1e400', `${head}"scenes":[{"nodes":[0]}],"nodes":[{}],"samplers":[{"wrapS":-1e400}],"textures":[{"source":1e400}]}`],
			['a value in extras', `${head}"scenes":[{"nodes":[0]}],"nodes":[{"extras":{"a":[1,[2e999]]}}]}`]
		]

		for (const [label, text] of hostile) {
			it(`${label}: JSON_INVALID, validator and reader never run, the process lives`, async () => {
				const { validate, read } = watch()
				expect(rejectedOf(await sanitiseGlb(packGlb(text)))).to.deep.equal(OUT_OF_RANGE)
				expect(validate.called).to.equal(false)
				expect(read.called).to.equal(false)
			})
		}

		it('big numbers that are finite are no refusal of this kind: the validator answers', async () => {
			const result = await sanitiseGlb(packGlb(`${head}"scenes":[{"nodes":[1e300]}],"nodes":[{}]}`))
			expect(rejectedOf(result).map((reason) => reason.code)).to.deep.equal(['VALIDATOR_ERROR'])
		})
	})

	describe('SECURITY: the node hierarchy cannot be deep enough to crash or stall the validator', () => {
		it('a chain of 256 nodes (the default) is accepted, 257 is refused as LIMIT_EXCEEDED maxNodeDepth', async () => {
			expect((await sanitiseGlb(nodeChainGlb(256))).accepted).to.equal(true)
			const { validate, read } = watch()
			const reasons = rejectedOf(await sanitiseGlb(nodeChainGlb(257)))
			expect(reasons).to.deep.equal([
				{ code: 'LIMIT_EXCEEDED', limit: 'maxNodeDepth', message: 'the node depth: 257 is over the limit maxNodeDepth = 256' }
			])
			expect(validate.called).to.equal(false)
			expect(read.called).to.equal(false)
		})

		for (const length of [5000, 7000, 9999]) {
			it(`a chain of ${length} nodes, inside maxNodes: refused before the validator runs`, async () => {
				const { validate, read } = watch()
				const result = await sanitiseGlb(nodeChainGlb(length))
				expect(rejectedOf(result).map((reason) => reason.limit)).to.deep.equal(['maxNodeDepth'])
				expect(validate.called).to.equal(false)
				expect(read.called).to.equal(false)
			})
		}

		it('a chain of 100000 nodes with maxNodes and maxJsonObjects raised: refused as too deep, no stack overflow', async () => {
			// 100 000 nodes + 100 000 `children` lists = 200 000 arrays and objects, over the default count of 100 000
			const result = await sanitiseGlb(nodeChainGlb(100_000), { maxNodes: 200_000, maxJsonObjects: 1_000_000 })
			expect(rejectedOf(result).map((reason) => reason.limit)).to.deep.equal(['maxNodeDepth'])
		})

		it('the same chain with only maxNodes raised is refused by the count of arrays and objects, before any depth is measured', async () => {
			const result = await sanitiseGlb(nodeChainGlb(100_000), { maxNodes: 200_000 })
			expect(rejectedOf(result).map((reason) => reason.limit)).to.deep.equal(['maxJsonObjects'])
		})

		it('maxNodeDepth is the caller\'s to change: raised it takes a deeper file, lowered it refuses a shallower one', async () => {
			expect((await sanitiseGlb(nodeChainGlb(300), { maxNodeDepth: 300 })).accepted).to.equal(true)
			expect(rejectedOf(await sanitiseGlb(nodeChainGlb(6), { maxNodeDepth: 5 }))[0]?.limit).to.equal('maxNodeDepth')
			expect((await sanitiseGlb(nodeChainGlb(5), { maxNodeDepth: 5 })).accepted).to.equal(true)
		})

		it('flat nodes are never deep: 10000 of them at the default maxNodes are accepted', async () => {
			const glb = patchGlbJson(await buildGlb(), (json) => {
				for (let index = 0; index < 9999; index++) json['nodes'].push({})
			})
			expect((await sanitiseGlb(glb)).accepted).to.equal(true)
		})

		it('a loop with a long chain behind it (a node under two parents): refused as VALIDATOR_ERROR NODE_LOOP, not walked', async () => {
			// 0 → 1 → 2 → [1, 3] → … → 6999
			const nodes: { children?: number[] }[] = [{ children: [1] }, { children: [2] }, { children: [1, 3] }]
			for (let index = 3; index < 7000; index++) nodes.push(index + 1 < 7000 ? { children: [index + 1] } : {})
			const glb = packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes })
			const { validate } = watch()
			const reasons = rejectedOf(await sanitiseGlb(glb))
			expect(reasons).to.deep.equal([
				{ code: 'VALIDATOR_ERROR', pointer: '/nodes/1', message: 'nodes[1] is part of a node loop (NODE_LOOP)' }
			])
			expect(validate.called).to.equal(false)
		})

		it('SECURITY: a loop that is shallow with its loop edges skipped is still refused, the validator would overflow on it', async () => {
			// 90 spine nodes, each with a side chain of 100 that ends at the spine node above: 9090 nodes, depth 190 < 256 with loop
			// edges skipped. Scene lists last spine node → validator walk follows side chain, back up, down next side chain = 9090 deep
			// → Stack Overflow outside any try, process dies. Checked on gltf-validator 2.0.0-dev.3.10
			const glb = packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [89] }], nodes: loopedNodes(90, 100) })
			const { validate, read } = watch()
			const reasons = rejectedOf(await sanitiseGlb(glb))
			expect(reasons).to.have.length(1)
			expect(reasons[0]?.code).to.equal('VALIDATOR_ERROR')
			expect(reasons[0]?.message).to.match(/^nodes\[\d+\] is part of a node loop \(NODE_LOOP\)$/)
			expect(validate.called).to.equal(false)
			expect(read.called).to.equal(false)
		})

		it('a node that is its own child is refused as VALIDATOR_ERROR NODE_LOOP, and no maxNodeDepth makes it pass', async () => {
			const glb = packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ children: [0] }] })
			const expected = [{ code: 'VALIDATOR_ERROR', pointer: '/nodes/0', message: 'nodes[0] is part of a node loop (NODE_LOOP)' }]
			expect(rejectedOf(await sanitiseGlb(glb))).to.deep.equal(expected)
			expect(rejectedOf(await sanitiseGlb(glb, { maxNodeDepth: 100_000 }))).to.deep.equal(expected)
		})

		it('children written as strings are no edge for the depth, and the validator refuses them without a crash', async () => {
			const reasons = rejectedOf(await sanitiseGlb(nodeChainGlb(7000, true)))
			expect(new Set(reasons.map((reason) => reason.code))).to.deep.equal(new Set(['VALIDATOR_ERROR']))
			expect(reasons[0]?.message).to.match(/^INVALID_INDEX: /)
		})

		it('a tree that is wide and shallow is fine: 3 levels of 20 children each', async () => {
			const nodes: { children?: number[] }[] = [{ children: Array.from({ length: 20 }, (_, index) => index + 1) }]
			for (let first = 1; first <= 20; first++) {
				nodes.push({ children: Array.from({ length: 20 }, (_, index) => 21 + (first - 1) * 20 + index) })
			}
			for (let leaf = 0; leaf < 400; leaf++) nodes.push({})
			const glb = packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes })
			expect((await sanitiseGlb(glb)).accepted).to.equal(true)
		})
	})

	describe('SECURITY: a scene that lists a node many times is refused before the validator walks it', () => {
		// root 0 over 9999 leaves = 10000 nodes (default maxNodes). Validator walks whole subtree once per scene entry
		const treeNodes = (): { children?: number[] }[] => [
			{ children: Array.from({ length: 9999 }, (_, index) => index + 1) },
			...Array.from({ length: 9999 }, () => ({}))
		]
		const sceneOf = (nodes: number[]): Uint8Array =>
			packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes }], nodes: treeNodes() })

		it('the root of 10000 nodes listed 20000 times (119 KB): refused as VALIDATOR_ERROR, validator and reader never run', async () => {
			const { validate, read } = watch()
			const reasons = rejectedOf(await sanitiseGlb(sceneOf(Array.from({ length: 20_000 }, () => 0))))
			expect(reasons).to.deep.equal([
				{
					code: 'VALIDATOR_ERROR',
					pointer: '/scenes/0/nodes/1',
					message: 'scenes[0].nodes[1] repeats an earlier entry (DUPLICATE_ELEMENTS)'
				}
			])
			expect(validate.called).to.equal(false)
			expect(read.called).to.equal(false)
		})

		it('a repeat of one entry is refused too, as the validator would, and names the repeated position', async () => {
			const { validate } = watch()
			const reasons = rejectedOf(await sanitiseGlb(sceneOf([0, 5, 6, 5])))
			expect(reasons.map((reason) => reason.pointer)).to.deep.equal(['/scenes/0/nodes/3'])
			expect(validate.called).to.equal(false)
		})

		it('two scenes that name the same root, and a scene with two roots, are accepted', async () => {
			const glb = packGlb({
				asset: { version: '2.0' },
				scene: 0,
				scenes: [{ nodes: [0] }, { nodes: [0] }, { nodes: [2, 3] }],
				nodes: [{ children: [1] }, {}, {}, {}]
			})
			const result = await sanitiseGlb(glb)
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
		})
	})

	describe('SECURITY: infos in front of an out-of-range index never switch the validator off', () => {
		// 3 vertices, indices [0, 1, 9]: ACCESSOR_INDEX_OOB. Empty node → info. In scene `prune` keeps it. Outside scene →
		// 2 infos each (unused + empty), 9999 fill 20000 list → 2nd validator run
		const withEmptyNodes = (extra: number, inScene: boolean, values: number[] = [0, 1, 9]): Uint8Array =>
			patchGlbJson(indexedTriangleGlb(3, false, values), (json) => {
				for (let index = 0; index < extra; index++) {
					if (inScene) json['scenes'][0].nodes.push(json['nodes'].length)
					json['nodes'].push({})
				}
			})

		for (const [extra, inScene] of [
			[0, true],
			[99, true],
			[150, true],
			[400, true],
			[9999, true],
			[150, false],
			[9999, false]
		] as const) {
			it(`${extra} empty nodes ${inScene ? 'in' : 'outside'} the scene and an index of 9 on 3 vertices: refused as VALIDATOR_ERROR`, async () => {
				const reasons = rejectedOf(await sanitiseGlb(withEmptyNodes(extra, inScene)))
				expect(reasons.map((reason) => reason.code)).to.deep.equal(['VALIDATOR_ERROR'])
				expect(reasons[0]?.message).to.match(/^ACCESSOR_INDEX_OOB: /)
			})
		}

		it('the same model with indices in range is accepted, padded or not', async () => {
			for (const [extra, inScene] of [
				[0, true],
				[150, true],
				[150, false]
			] as const) {
				const result = await sanitiseGlb(withEmptyNodes(extra, inScene, [0, 1, 2]))
				expect(result.accepted, `${extra} ${inScene}`).to.equal(true)
			}
		})
	})

	describe('SECURITY: a write that fails refuses the file, it never throws', () => {
		it('EXT_meshopt_compression declared and a TRIANGLES index count of 4 or 7: REWRITE_FAILED', async () => {
			for (const count of [4, 7]) {
				const result = await sanitiseGlb(indexedTriangleGlb(count, true))
				expect(rejectedOf(result), String(count)).to.deep.equal([
					{ code: 'REWRITE_FAILED', message: 'the glTF writer could not write a clean copy of the file' }
				])
				expect(result.stats.outputBytes).to.equal(0)
			}
		})

		it('the same shapes that the writer can write are accepted', async () => {
			expect((await sanitiseGlb(indexedTriangleGlb(4, false))).accepted).to.equal(true)
			expect((await sanitiseGlb(indexedTriangleGlb(3, true))).accepted).to.equal(true)
			expect((await sanitiseGlb(indexedTriangleGlb(6, true))).accepted).to.equal(true)
		})
	})

	describe('SECURITY: an extension entry that is no string is refused, never thrown on', () => {
		const withEntry = (key: 'extensionsUsed' | 'extensionsRequired', entry: unknown): Uint8Array =>
			packGlb({ asset: { version: '2.0' }, [key]: [entry] })

		it('an object with a toString of its own, used or required', async () => {
			for (const key of ['extensionsUsed', 'extensionsRequired'] as const) {
				for (const entry of [{ toString: 0 }, { toString: 1 }, { toString: null }]) {
					const reasons = rejectedOf(await sanitiseGlb(withEntry(key, entry)))
					expect(reasons.map((reason) => reason.code), `${key} ${JSON.stringify(entry)}`).to.deep.equal(['EXTENSION_NOT_ALLOWED'])
				}
			}
		})

		it('an array of the name of an allowed extension is refused, an array nested 5000 deep is refused by the depth bound', async () => {
			const named = rejectedOf(await sanitiseGlb(withEntry('extensionsUsed', ['KHR_materials_unlit'])))
			expect(named.map((reason) => reason.code)).to.deep.equal(['EXTENSION_NOT_ALLOWED'])
			const glb = packGlb(`{"asset":{"version":"2.0"},"extensionsUsed":[${'['.repeat(5000)}${']'.repeat(5000)}]}`)
			expect(rejectedOf(await sanitiseGlb(glb)).map((reason) => reason.code)).to.deep.equal(['JSON_INVALID'])
		})
	})

	describe('SECURITY: asset.extras does not survive', () => {
		const withAsset = async (asset: Record<string, unknown>): Promise<Uint8Array> =>
			patchGlbJson(await buildGlb({ extras: true }), (json) => {
				Object.assign(json['asset'], asset)
			})

		it('the payload is not in the output, anywhere', async () => {
			const result = await sanitiseGlb(await withAsset({ extras: { leak: 'ATTACKER-PAYLOAD', nested: { a: [1, 2, 3] } } }))
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
			if (!result.accepted) return
			expect(splitGlb(result.glb).json['asset']).to.not.have.property('extras')
			expect(Buffer.from(result.glb).includes('ATTACKER-PAYLOAD')).to.equal(false)
		})

		it('asset.copyright is kept, version stays 2.0 (decision: attribution stays)', async () => {
			const result = await sanitiseGlb(await withAsset({ copyright: 'Jane Doe 2026', extras: { leak: 'x' } }))
			expect(result.accepted).to.equal(true)
			if (!result.accepted) return
			const { asset } = splitGlb(result.glb).json
			expect(asset.copyright).to.equal('Jane Doe 2026')
			expect(asset.version).to.equal('2.0')
		})
	})

	describe('SECURITY: extras.targetNames cannot carry JSON through the morph target names', () => {
		// validator skip `extras`; reader name targets from it, writer write it back from the names → last extras channel
		const outputExtras = async (targetNames: unknown, targets = 1): Promise<unknown> => {
			const result = await sanitiseGlb(morphTargetGlb(targetNames, targets))
			expect(result.accepted, JSON.stringify(result.reasons)).to.equal(true)
			if (!result.accepted) return undefined
			expect(Buffer.from(result.glb).includes('PAYLOAD')).to.equal(false)
			return splitGlb(result.glb).json['meshes'][0].extras
		}

		it('an object, an array and a number as a name are not in the output', async () => {
			const names = [{ leak: 'PAYLOAD', deep: [[1]] }, ['PAYLOAD'], 5]
			expect(await outputExtras(names, 3)).to.deep.equal({ targetNames: ['0', '1', '2'] })
		})

		it('a string name is kept, and sits next to the index of a bad one', async () => {
			expect(await outputExtras(['smile', { leak: 'PAYLOAD' }, 'blink'], 3)).to.deep.equal({
				targetNames: ['smile', '1', 'blink']
			})
		})

		it('no name and a falsy name give the index, as before', async () => {
			expect(await outputExtras([null, '', 0], 3)).to.deep.equal({ targetNames: ['0', '1', '2'] })
		})

		it('an object as the whole list is not in the output either', async () => {
			expect(await outputExtras({ leak: 'PAYLOAD' })).to.deep.equal({ targetNames: ['0'] })
		})
	})

	describe('SECURITY: a KTX2 header cannot declare depth, layers or cube faces', () => {
		const ktx2 = (shape: { depth?: number; layers?: number; faces?: number }): Uint8Array =>
			glbWithImage(makeKtx2(2048, 2048, 1, shape), 'image/ktx2')

		it('the bomb of the audit is refused as IMAGE_UNREADABLE, before the validator runs', async () => {
			const { validate } = watch()
			const result = await sanitiseGlb(ktx2({ depth: 4096, layers: 16_777_215, faces: 6 }))
			expect(rejectedOf(result).map((reason) => reason.code)).to.deep.equal(['IMAGE_UNREADABLE'])
			expect(validate.called).to.equal(false)
		})

		it('depth, layers and faces each refuse on their own', async () => {
			for (const shape of [{ depth: 1 }, { layers: 2 }, { faces: 6 }, { faces: 0 }]) {
				const reasons = rejectedOf(await sanitiseGlb(ktx2(shape)))
				expect(reasons.map((reason) => reason.code), JSON.stringify(shape)).to.deep.equal(['IMAGE_UNREADABLE'])
			}
		})

		it('a plain 2D KTX2 passes the texture check', async () => {
			const reasons = (await sanitiseGlb(ktx2({}))).reasons
			expect(reasons.map((reason) => reason.code)).to.not.include('IMAGE_UNREADABLE')
		})

		it('a level that declares 2^63 inflated bytes is refused as IMAGE_UNREADABLE, under Zstandard and under BasisLZ', async () => {
			// viewer sizes inflate buffer from this field. 32 levels of 2048 x 2048, bomb in level 5, bytes otherwise untouched
			const { validate } = watch()
			for (const scheme of [1, 2]) {
				const ktx = makeKtx2(2048, 2048, 32, { scheme })
				new DataView(ktx.buffer).setBigUint64(80 + 5 * 24 + 16, 1n << 63n, true)
				const reasons = rejectedOf(await sanitiseGlb(glbWithImage(ktx, 'image/ktx2')))
				expect(reasons.map((reason) => reason.code), `scheme ${scheme}`).to.deep.equal(['IMAGE_UNREADABLE'])
			}
			expect(validate.called).to.equal(false)
		})

		it('the same image with the inflated length the specification gives passes the texture check', async () => {
			for (const scheme of [1, 2]) {
				const reasons = (await sanitiseGlb(glbWithImage(makeKtx2(2048, 2048, 32, { scheme }), 'image/ktx2'))).reasons
				expect(reasons.map((reason) => reason.code), `scheme ${scheme}`).to.not.include('IMAGE_UNREADABLE')
			}
		})
	})
})
