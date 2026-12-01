// sanitiseGlb stages in THIS thread. Public sanitiseGlb run in worker → no coverage, no active mutant there.
// Pipeline specs call this. Real thread: test/files/sanitiseGlb.spec.mts
import { resolveGlbCall } from '@private/glb/resolveGlbCall.mjs'
import { sanitiseGlbPipeline } from '@private/glb/sanitiseGlbPipeline.mjs'

import type { IGlbSanitiseResult } from '../../dist/files/IGlbSanitiseResult.mjs'
import type { ISanitiseGlbOptions } from '../../dist/files/sanitiseGlb.mjs'

// same steps as public fn before worker: resolve options, private copy. Pipeline need own buffer from offset 0
export function sanitiseGlb(input: Uint8Array, options: ISanitiseGlbOptions = {}): Promise<IGlbSanitiseResult> {
	const { policy } = resolveGlbCall(options)
	return sanitiseGlbPipeline(new Uint8Array(input), policy)
}
