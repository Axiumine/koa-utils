import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import type { IGlbReason, IGlbStats } from '../../files/IGlbSanitiseResult.mjs'
import { checkGlbAccessors, checkGlbBuffers, checkGlbCounts } from './checkGlbCounts.mjs'
import { checkGlbExtensions } from './checkGlbExtensions.mjs'
import { checkGlbGeometry } from './checkGlbGeometry.mjs'
import { checkGlbImages } from './checkGlbImages.mjs'
import { checkGlbIntegers } from './checkGlbIntegers.mjs'
import { checkGlbNodeDepth } from './checkGlbNodeDepth.mjs'
import { checkGlbSceneRoots } from './checkGlbSceneRoots.mjs'
import { checkGlbUris } from './checkGlbUris.mjs'
import type { IJsonObject } from './jsonAccess.mjs'

/**
 * Every policy check that needs only the parsed JSON and the BIN chunk, run together so the caller sees all the
 * reasons at once. None of them allocates in proportion to a number the file declares, and the first one refuses every
 * size, offset and index that is not an integer, so the others never meet a value the glTF reader would read differently.
 * `checkGlbSceneRoots` is not optional: it keeps the 20 000-message limit of the validator affordable (see its comment).
 * Fills the counts in `stats`.
 */
export function inspectGlbJson(json: IJsonObject, bin: Uint8Array | null, policy: IGlbPolicy, stats: IGlbStats): IGlbReason[] {
	return [
		...checkGlbIntegers(json),
		...checkGlbUris(json),
		...checkGlbExtensions(json, policy.allowedExtensions),
		...checkGlbCounts(json, policy, stats),
		...checkGlbNodeDepth(json, policy),
		...checkGlbSceneRoots(json),
		...checkGlbAccessors(json, policy),
		...checkGlbBuffers(json, policy, stats),
		...checkGlbGeometry(json, policy, stats),
		...checkGlbImages(json, bin, policy, stats)
	]
}
