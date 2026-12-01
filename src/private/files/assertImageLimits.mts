import type { IReEncodeLimits } from '../../files/IReEncodeLimits.mjs'
import { assertWholeNumber } from './assertWholeNumber.mjs'

/** `sharp` takes the time limit in whole seconds up to 3600 and throws on anything else: 3600 seconds in milliseconds */
const MAX_TIMEOUT = 3_600_000

/**
 * Reject a limit that is not a whole number from 1: a `NaN` or a `0` would switch the limit off (`sharp` reads
 * `limitInputPixels: 0` and a time limit of 0 seconds as no limit). `timeout` also stops at 3 600 000 milliseconds, the most
 * `sharp` accepts.
 *
 * @param limits the caller-supplied limits
 * @throws TypeError `Invalid maxPixels: ...`, `Invalid maxWaiting: ...`, `Invalid timeout: ...` or `Invalid maxOutputBytes: ...`
 */
export function assertImageLimits({ maxPixels, maxWaiting, timeout, maxOutputBytes }: IReEncodeLimits) {
	if (maxPixels !== undefined) assertWholeNumber(maxPixels, 'maxPixels')
	if (maxWaiting !== undefined) assertWholeNumber(maxWaiting, 'maxWaiting')
	if (timeout !== undefined) assertWholeNumber(timeout, 'timeout', MAX_TIMEOUT)
	if (maxOutputBytes !== undefined) assertWholeNumber(maxOutputBytes, 'maxOutputBytes')
}
