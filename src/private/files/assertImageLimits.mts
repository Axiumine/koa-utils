import type { IReEncodeLimits } from '../../files/IReEncodeLimits.mjs'
import { assertWholeNumber } from './assertWholeNumber.mjs'

/**
 * Reject a `maxPixels` or a `maxWaiting` that is not a whole number from 1: a `NaN` or a `0` would switch the limit off
 * (`sharp` reads `limitInputPixels: 0` as no limit).
 *
 * @param limits the caller-supplied limits
 * @throws TypeError `Invalid maxPixels: ...` or `Invalid maxWaiting: ...`
 */
export function assertImageLimits({ maxPixels, maxWaiting }: IReEncodeLimits) {
	if (maxPixels !== undefined) assertWholeNumber(maxPixels, 'maxPixels')
	if (maxWaiting !== undefined) assertWholeNumber(maxWaiting, 'maxWaiting')
}
