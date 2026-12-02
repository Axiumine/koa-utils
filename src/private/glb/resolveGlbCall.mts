import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'

import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import type { ISanitiseGlbOptions } from '../../files/sanitiseGlb.mjs'
import { resolveGlbPolicy } from './resolveGlbPolicy.mjs'

const DEFAULT_TIMEOUT = 30_000
// the longest delay a timer of Node takes
const MAX_TIMEOUT = 2_147_483_647
const DEFAULT_MAX_WAITING = 100

/**
 * Check the options of a `sanitiseGlb` or `sanitiseGlbFile` call and fill in the defaults. `timeout` and `maxWaiting` are
 * options of the call and not members of the policy: the policy goes to the worker thread, and the names of its limits are
 * what a refused file reports.
 *
 * @throws TypeError for an unknown key, a limit that is not a positive integer, a `textureQuality` out of range, an
 * `allowedExtensions` that is not a list, a `timeout` that is not a whole number of milliseconds or a `maxWaiting` that is
 * not a whole number of calls. RangeError for an extension the sanitiser cannot rewrite.
 */
export function resolveGlbCall(options: ISanitiseGlbOptions): { policy: IGlbPolicy; timeout: number; maxWaiting: number } {
	const { timeout = DEFAULT_TIMEOUT, maxWaiting = DEFAULT_MAX_WAITING, ...limits } = options
	const policy = resolveGlbPolicy(limits)
	assertWholeNumber(timeout, 'sanitiseGlb.timeout', MAX_TIMEOUT)
	assertWholeNumber(maxWaiting, 'sanitiseGlb.maxWaiting')
	return { policy, timeout, maxWaiting }
}
