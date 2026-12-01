import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import type { IGlbReason } from '../../files/IGlbSanitiseResult.mjs'
import { limitReasons } from './glbReason.mjs'
import { field, type IJsonObject, isCount, itemOf, listOf } from './jsonAccess.mjs'

/** A node being walked: the children still to visit, and the longest chain found below it so far, in nodes. */
interface IFrame {
	node: number
	pending: number[]
	below: number
}

/**
 * The `children` of one node that point at a node of the file. Anything else (a string, a fraction, a negative number, an
 * index past the last node) is no edge, and the validator reports it. A number outside the range of a double never gets
 * here: `parseGlbJson` refuses it, because the validator cannot read it and ends the host process.
 */
const childrenOf = (nodes: unknown[], node: number): number[] =>
	listOf(field(itemOf(nodes, node), 'children')).filter((child): child is number => isCount(child) && child < nodes.length)

const frameOf = (nodes: unknown[], node: number): IFrame => ({ node, pending: childrenOf(nodes, node), below: 0 })

/** A finished node counts as one more than its longest chain below, for the node that called it. */
function finish(stack: IFrame[], frame: IFrame, heights: Map<number, number>): void {
	const height = frame.below + 1
	heights.set(frame.node, height)
	const parent = stack.at(-1)
	if (parent !== undefined) {
		parent.below = Math.max(parent.below, height)
	}
}

/**
 * What the hierarchy of a file is: a `depth` in nodes, or a `loop`, the index of a node that is its own descendant. A
 * hierarchy with a loop has no depth.
 */
export type IHierarchy = { depth: number; loop: null } | { depth: null; loop: number }

/**
 * Walk the nodes below `root` and give every node that was not done yet its height in `heights`: the length of the longest
 * chain that starts at it, counted in nodes. Gives the index of a node on a loop, a node that is its own descendant, when
 * the walk meets one, and `-1` otherwise. An explicit stack stands in for recursion and a node that is done is never walked
 * again, so the cost is the number of nodes plus the number of edges, whatever the shape: a chain of a million nodes, or a
 * ladder of diamonds with 2^k paths.
 */
function findsLoop(nodes: unknown[], root: number, heights: Map<number, number>): number {
	const open = new Set([root])
	const stack = [frameOf(nodes, root)]
	for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
		const child = frame.pending.pop()
		if (child === undefined) {
			stack.pop()
			finish(stack, frame, heights)
			continue
		}
		const known = heights.get(child)
		if (known !== undefined) {
			frame.below = Math.max(frame.below, known)
		} else if (open.has(child)) {
			return child
		} else {
			open.add(child)
			stack.push(frameOf(nodes, child))
		}
	}
	return -1
}

/**
 * The depth of the node hierarchy: the number of nodes on its longest chain from a node down through `children`, `0`
 * for a file without nodes and `1` when no node has a child. A node that is its own descendant gives the `loop` instead.
 */
export function longestChain(nodes: unknown[]): IHierarchy {
	const heights = new Map<number, number>()
	for (let root = 0; root < nodes.length; root++) {
		const loop = heights.has(root) ? -1 : findsLoop(nodes, root, heights)
		if (loop !== -1) {
			return { depth: null, loop }
		}
	}
	return { depth: [...heights.values()].reduce((longest, height) => Math.max(longest, height), 0), loop: null }
}

/**
 * The node hierarchy against `maxNodeDepth`. The Khronos validator recurses once per level of the hierarchy: a chain of
 * 7000 nodes, well inside `maxNodes`, overflows its stack outside any `try` and ends the process, and a chain of 5000 keeps
 * it busy for seconds. The depth is measured here from the JSON alone, before the validator or the reader sees the file.
 *
 * A loop (a node that is its own descendant) is refused whatever the limit, as `VALIDATOR_ERROR`, the code of the
 * validator's own `NODE_LOOP`, so the answer is the one the validator would give and only the cost differs. It is refused
 * here and not left to the validator because no depth measured on a file with a loop bounds the validator's walk. The
 * validator follows `children` from a scene root with a visited set, so its recursion is as deep as the longest simple path
 * it finds through the loops, and a measure that skips the edges that close a loop under-counts that path. Measured: 90
 * nodes in a row, each with a side chain of 100 nodes that ends at the node above it (9090 nodes, a depth of 190 with the
 * loop edges skipped, under the default of 256), listed from the last of the 90, overflow the validator's stack and end the
 * process. A file with more nodes than `maxNodes` is already refused for that, so its depth is not measured: a 4 MiB chunk
 * of empty nodes would cost a million map entries for an answer nobody reads.
 */
export function checkGlbNodeDepth(json: IJsonObject, policy: IGlbPolicy): IGlbReason[] {
	const nodes = listOf(field(json, 'nodes'))
	if (nodes.length > policy.maxNodes) {
		return []
	}
	const { depth, loop } = longestChain(nodes)
	return depth === null
		? [{ code: 'VALIDATOR_ERROR', pointer: `/nodes/${loop}`, message: `nodes[${loop}] is part of a node loop (NODE_LOOP)` }]
		: limitReasons('maxNodeDepth', 'the node depth', depth, policy.maxNodeDepth)
}
