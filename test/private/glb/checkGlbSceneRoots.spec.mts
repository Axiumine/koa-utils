import { checkGlbSceneRoots } from '@private/glb/checkGlbSceneRoots.mjs'
import { expect } from 'chai'

const repeated = (scene: number, index: number) => ({
	code: 'VALIDATOR_ERROR',
	pointer: `/scenes/${scene}/nodes/${index}`,
	message: `scenes[${scene}].nodes[${index}] repeats an earlier entry (DUPLICATE_ELEMENTS)`
})

describe('private/glb/checkGlbSceneRoots', () => {
	it('no scenes, scenes that are no list, scenes without a list of nodes: no reason', () => {
		expect(checkGlbSceneRoots({})).to.deep.equal([])
		expect(checkGlbSceneRoots({ scenes: 'x' })).to.deep.equal([])
		expect(checkGlbSceneRoots({ scenes: {} })).to.deep.equal([])
		expect(checkGlbSceneRoots({ scenes: [{}, null, 7, 'x', [], { nodes: 'x' }, { nodes: {} }, { nodes: null }] })).to.deep.equal([])
	})

	it('scene with distinct nodes, empty list, one node: no reason', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [] }, { nodes: [0] }, { nodes: [0, 1, 2, 3] }] })).to.deep.equal([])
	})

	it('same node in two different scenes is no repeat: validator allows it', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [0] }, { nodes: [0] }, { nodes: [0, 1] }] })).to.deep.equal([])
	})

	it('second entry equal to first: VALIDATOR_ERROR, pointer to the 2nd entry', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [3, 3] }] })).to.deep.equal([repeated(0, 1)])
	})

	it('pointer names the first entry that repeats an earlier one, not the earlier one', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [4, 5, 6, 5, 4] }] })).to.deep.equal([repeated(0, 3)])
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [0, 1, 2, 3, 4, 5, 0] }] })).to.deep.equal([repeated(0, 6)])
	})

	it('pointer names the scene: a clean scene before does not hide a repeat, and the scene index is the real one', () => {
		const scenes = [{ nodes: [0] }, { nodes: [1, 2] }, { nodes: [7, 8, 7] }]
		expect(checkGlbSceneRoots({ scenes })).to.deep.equal([repeated(2, 2)])
	})

	it('only the first repeat of the file is reported, however many scenes repeat', () => {
		const scenes = [{ nodes: [1, 1] }, { nodes: [2, 2] }, { nodes: [3, 3, 3] }]
		expect(checkGlbSceneRoots({ scenes })).to.deep.equal([repeated(0, 1)])
	})

	it('a repeat of the root of a big tree, 20000 times: found at once, no walk of the tree', () => {
		const nodes = Array.from({ length: 20_000 }, () => 0)
		expect(checkGlbSceneRoots({ scenes: [{ nodes }] })).to.deep.equal([repeated(0, 1)])
	})

	it('a scene that lists a repeat after 100000 distinct entries is found', () => {
		const nodes = Array.from({ length: 100_000 }, (_, index) => index)
		nodes.push(99_999)
		expect(checkGlbSceneRoots({ scenes: [{ nodes }] })).to.deep.equal([repeated(0, 100_000)])
	})

	it('repeats of values that are no index count too: the file is refused, validator refuses it as well', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: ['1', '1'] }] })).to.deep.equal([repeated(0, 1)])
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [null, null] }] })).to.deep.equal([repeated(0, 1)])
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [0.5, 0.5] }] })).to.deep.equal([repeated(0, 1)])
	})

	it('objects and arrays are never a repeat of each other, a string and a number are different values', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [{}, {}, [], [], '1', 1] }] })).to.deep.equal([])
	})

	it('a repeat inside children is not a scene root repeat: validator reports it and does not walk it twice', () => {
		expect(checkGlbSceneRoots({ scenes: [{ nodes: [0] }], nodes: [{ children: [1, 1] }, {}] })).to.deep.equal([])
	})

	it('a `nodes` key of the scene that is inherited, not own: ignored', () => {
		const scene = Object.create({ nodes: [1, 1] }) as Record<string, unknown>
		expect(checkGlbSceneRoots({ scenes: [scene] })).to.deep.equal([])
	})
})
