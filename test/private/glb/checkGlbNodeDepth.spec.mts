import { checkGlbNodeDepth, longestChain } from '@private/glb/checkGlbNodeDepth.mjs'
import { expect } from 'chai'

import { GLB_POLICY_DEFAULTS } from '../../../dist/files/GLB_POLICY_DEFAULTS.mjs'
import { loopedNodes } from '../../helpers/glbFixtures.mjs'

// chain 0 → 1 → … → n-1
const chain = (length: number): { children?: number[] }[] =>
	Array.from({ length }, (_, index) => (index + 1 < length ? { children: [index + 1] } : {}))

// depth in nodes, null when loop. Loop = index of a node on it, null when none
const depthOf = (nodes: unknown[]): number | null => longestChain(nodes).depth
const loopOf = (nodes: unknown[]): number | null => longestChain(nodes).loop

const policy = (maxNodeDepth: number) => ({ ...GLB_POLICY_DEFAULTS, maxNodeDepth })

describe('private/glb/checkGlbNodeDepth', () => {
	describe('longestChain', () => {
		it('no nodes: 0. Nodes without children: 1', () => {
			expect(depthOf([])).to.equal(0)
			expect(depthOf([{}])).to.equal(1)
			expect(depthOf([{}, {}, {}])).to.equal(1)
		})

		it('counts nodes on the longest chain, not edges', () => {
			expect(depthOf(chain(2))).to.equal(2)
			expect(depthOf(chain(5))).to.equal(5)
		})

		it('takes the longest branch of a tree, whatever the order of the nodes', () => {
			// 0 → [1, 2], 1 → 3, 3 → 4, 2 leaf : longest 0,1,3,4 = 4
			const nodes = [{ children: [1, 2] }, { children: [3] }, {}, { children: [4] }, {}]
			expect(depthOf(nodes)).to.equal(4)
			// root last, short child first: 2 → 1 → 0 = 3
			const rootLast = [{}, { children: [0] }, { children: [3, 1] }, { children: [] }]
			expect(depthOf(rootLast)).to.equal(3)
		})

		it('a deeper node later in the list wins over a shallow one before it', () => {
			expect(depthOf([{}, { children: [2] }, { children: [3] }, {}])).to.equal(3)
			expect(depthOf([{ children: [1] }, { children: [2] }, {}, {}])).to.equal(3)
		})

		it('the first child decides nothing: the deeper child may be the second or the first', () => {
			const deepSecond = [{ children: [1, 2] }, {}, { children: [3] }, {}]
			const deepFirst = [{ children: [2, 1] }, {}, { children: [3] }, {}]
			expect(depthOf(deepSecond)).to.equal(3)
			expect(depthOf(deepFirst)).to.equal(3)
		})

		it('a node under two parents (a diamond) is measured once and by its longest way', () => {
			// 0 → 1 → 3, 0 → 2 → 3, 3 → 4
			const diamond = [{ children: [1, 2] }, { children: [3] }, { children: [3] }, { children: [4] }, {}]
			expect(depthOf(diamond)).to.equal(4)
		})

		it('a node reached by a short way first and a long way later gets its longest height', () => {
			// 0 → [3, 1], 1 → 2, 2 → 3, 3 → 4 : 3 child of 0 (short) + of 2 (long) → 0,1,2,3,4 = 5
			const nodes = [{ children: [3, 1] }, { children: [2] }, { children: [3] }, { children: [4] }, {}]
			expect(depthOf(nodes)).to.equal(5)
		})

		it('a ladder of 60 diamonds (2^60 paths) takes no time: a done node is never walked again', () => {
			// rung k: node 3k → [3k+1, 3k+2] → 3k+3
			const nodes: { children?: number[] }[] = []
			for (let rung = 0; rung < 60; rung++) {
				nodes.push({ children: [3 * rung + 1, 3 * rung + 2] }, { children: [3 * rung + 3] }, { children: [3 * rung + 3] })
			}
			nodes.push({})
			expect(depthOf(nodes)).to.equal(121)
		})

		it('100000 nodes in one chain: no stack overflow', () => {
			expect(depthOf(chain(100_000))).to.equal(100_000)
		})

		it('a chain that runs towards the start of the array is the same depth', () => {
			const downwards = Array.from({ length: 1000 }, (_, index) => (index > 0 ? { children: [index - 1] } : {}))
			expect(depthOf(downwards)).to.equal(1000)
		})

		it('a loop (no depth) when a node is its own child, the index is that node', () => {
			expect(loopOf([{ children: [0] }])).to.equal(0)
			expect(loopOf([{}, { children: [1] }])).to.equal(1)
		})

		it('a loop for a loop of two, of three, and for a loop that only the end of a chain reaches', () => {
			expect(loopOf([{ children: [1] }, { children: [0] }])).to.equal(0)
			expect(loopOf([{ children: [1] }, { children: [2] }, { children: [0] }])).to.equal(0)
			// 0 → 1 → 2 → 3 → 1: node 0 not on loop, node 1 is
			expect(loopOf([{ children: [1] }, { children: [2] }, { children: [3] }, { children: [1] }])).to.equal(1)
		})

		it('a loop for a loop in a node no other node reaches, also when the first nodes are fine', () => {
			expect(loopOf([{}, {}, { children: [3] }, { children: [2] }])).to.equal(2)
		})

		it('a loop behind a long chain is found', () => {
			const looped = chain(50_000)
			looped[49_999] = { children: [0] }
			expect(loopOf(looped)).to.equal(0)
		})

		it('a loop through a node under two parents is found, whatever the chain behind it', () => {
			// 0 → 1, 1 → 2, 2 → [1, 3], 3 → 4 → … → 99. Nodes 1, 2 loop. Node 1 parents: 0, 2
			const nodes: { children?: number[] }[] = [{ children: [1] }, { children: [2] }, { children: [1, 3] }]
			for (let index = 3; index < 100; index++) nodes.push(index + 1 < 100 ? { children: [index + 1] } : {})
			expect(loopOf(nodes)).to.equal(1)
		})

		it('a loop is not a depth: a hierarchy that closes on itself is {loop}, never a number, however short', () => {
			// side chain end → spine node above. Edges that close loop skipped: depth 190 = under 256. Validator walk deeper, see sanitiseGlbDepth.spec
			expect(depthOf(loopedNodes(90, 100))).to.equal(null)
			expect(loopOf(loopedNodes(90, 100))).to.be.a('number')
		})

		it('a child that is no edge is ignored: out of range, negative, a fraction, a string, null, an object', () => {
			const children = [5, -1, 0.5, '1', null, {}, [1], 1e300, true]
			expect(depthOf([{ children }, {}])).to.equal(1)
			expect(depthOf([{ children: [...children, 1] }, {}])).to.equal(2)
		})

		it('the index of the last node is an edge, one past it is not', () => {
			expect(depthOf([{ children: [1] }, {}])).to.equal(2)
			expect(depthOf([{ children: [2] }, {}])).to.equal(1)
		})

		it('children that is not an array, and a node that is not an object, have no children', () => {
			expect(depthOf([{ children: 1 }, { children: { 0: 1 } }, null, 7, 'x', []])).to.equal(1)
		})

		it('a child list that names the same node twice is one edge', () => {
			expect(depthOf([{ children: [1, 1, 1] }, {}])).to.equal(2)
		})
	})

	describe('checkGlbNodeDepth', () => {
		it('a file without nodes passes', () => {
			expect(checkGlbNodeDepth({}, policy(1))).to.deep.equal([])
			expect(checkGlbNodeDepth({ nodes: 'x' }, policy(1))).to.deep.equal([])
		})

		it('boundary exact: depth equal to the limit passes, one over is LIMIT_EXCEEDED with the limit name', () => {
			expect(checkGlbNodeDepth({ nodes: chain(256) }, policy(256))).to.deep.equal([])
			expect(checkGlbNodeDepth({ nodes: chain(257) }, policy(256))).to.deep.equal([
				{ code: 'LIMIT_EXCEEDED', limit: 'maxNodeDepth', message: 'the node depth: 257 is over the limit maxNodeDepth = 256' }
			])
		})

		it('flat nodes are depth 1, so a limit of 1 passes them and refuses any child', () => {
			expect(checkGlbNodeDepth({ nodes: [{}, {}] }, policy(1))).to.deep.equal([])
			expect(checkGlbNodeDepth({ nodes: chain(2) }, policy(1))[0]?.limit).to.equal('maxNodeDepth')
		})

		it('the default limit is 256', () => {
			expect(checkGlbNodeDepth({ nodes: chain(256) }, GLB_POLICY_DEFAULTS)).to.deep.equal([])
			expect(checkGlbNodeDepth({ nodes: chain(257) }, GLB_POLICY_DEFAULTS)).to.have.length(1)
		})

		it('more nodes than maxNodes: not measured, checkGlbCounts already refuses the file for the count', () => {
			// 4 nodes chain, maxNodes 3, maxNodeDepth 2 → depth 4 over, but maxNodes hit first
			const tight = { ...GLB_POLICY_DEFAULTS, maxNodes: 3, maxNodeDepth: 2 }
			expect(checkGlbNodeDepth({ nodes: chain(4) }, tight)).to.deep.equal([])
			expect(checkGlbNodeDepth({ nodes: [{ children: [1] }, { children: [0] }, {}, {}] }, tight)).to.deep.equal([])
		})

		it('exactly maxNodes nodes are measured, loop and depth alike', () => {
			const tight = { ...GLB_POLICY_DEFAULTS, maxNodes: 3, maxNodeDepth: 2 }
			expect(checkGlbNodeDepth({ nodes: chain(3) }, tight)).to.have.length(1)
			expect(checkGlbNodeDepth({ nodes: [{ children: [1] }, { children: [0] }, {}] }, tight)).to.have.length(1)
			expect(checkGlbNodeDepth({ nodes: chain(2) }, tight)).to.deep.equal([])
		})

		it('a loop is refused whatever the limit, as VALIDATOR_ERROR with the node and NODE_LOOP, not as a limit', () => {
			const nodes = [{ children: [1] }, { children: [0] }]
			expect(checkGlbNodeDepth({ nodes }, policy(1_000_000))).to.deep.equal([
				{ code: 'VALIDATOR_ERROR', pointer: '/nodes/0', message: 'nodes[0] is part of a node loop (NODE_LOOP)' }
			])
			expect(checkGlbNodeDepth({ nodes: [{}, { children: [1] }] }, policy(1))).to.deep.equal([
				{ code: 'VALIDATOR_ERROR', pointer: '/nodes/1', message: 'nodes[1] is part of a node loop (NODE_LOOP)' }
			])
		})

		it('SECURITY: a loop whose depth with the loop edges skipped is under the limit is still refused', () => {
			// 9090 nodes, depth 190 skipping loop edges. Validator overflow its stack on this one, so loop must not pass as shallow
			const reasons = checkGlbNodeDepth({ nodes: loopedNodes(90, 100) }, GLB_POLICY_DEFAULTS)
			expect(reasons.map((reason) => reason.code)).to.deep.equal(['VALIDATOR_ERROR'])
			expect(reasons[0]?.message).to.match(/NODE_LOOP/)
		})
	})
})
