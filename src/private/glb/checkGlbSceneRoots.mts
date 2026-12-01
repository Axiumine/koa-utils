import type { IGlbReason } from '../../files/IGlbSanitiseResult.mjs'
import { field, type IJsonObject, itemOf, listOf } from './jsonAccess.mjs'

/** The position of the first entry of `roots` that repeats an earlier one, or `-1`. An object is never a repeat. */
function firstRepeat(roots: unknown[]): number {
	const seen = new Set<unknown>()
	return roots.findIndex((root) => {
		const repeated = seen.has(root)
		seen.add(root)
		return repeated
	})
}

/**
 * A scene may name a node once in its `nodes` list. The Khronos validator reports a repeat as `DUPLICATE_ELEMENTS`, but
 * it walks the whole subtree below the node again for every entry before it does: a scene that lists a root of 10 000
 * nodes 20 000 times is 119 KB of JSON, inside every default limit.
 *
 * This check is not optional. It is what keeps the 20 000-message limit of `validateKhronos` affordable: every repeat is
 * one message, so the validator stops after 22 ms when its limit is 100 messages and runs for about 9 seconds when it is
 * 20 000. The limit was raised so that a flood of harmless messages cannot hide an error behind it; without this check
 * the same raise would let one small file stall the event loop.
 *
 * The file is refused here, from the JSON alone, with the code the validator's own message has (`VALIDATOR_ERROR`), so the
 * answer does not change, only the cost. Only the first repeat is reported: one is enough to refuse the file and a
 * 4 MiB chunk could hold hundreds of thousands. A node that is the root of several scenes, and a node that several roots
 * or parents have as a child, are not repeats of this kind and are not checked here: the validator walks the subtree below
 * such a node once per root (5000 roots over one child with 4900 leaves, 163 KB, took 1.2 to 1.6 s; the same roots in 20
 * scenes, 617 KB, 23 to 29 s) and refuses the second parent only afterwards. See Mind the load under `sanitiseGlb`.
 */
export function checkGlbSceneRoots(json: IJsonObject): IGlbReason[] {
	const scenes = listOf(field(json, 'scenes'))
	for (const scene of scenes.keys()) {
		const index = firstRepeat(listOf(field(itemOf(scenes, scene), 'nodes')))
		if (index !== -1) {
			return [
				{
					code: 'VALIDATOR_ERROR',
					pointer: `/scenes/${scene}/nodes/${index}`,
					message: `scenes[${scene}].nodes[${index}] repeats an earlier entry (DUPLICATE_ELEMENTS)`
				}
			]
		}
	}
	return []
}
