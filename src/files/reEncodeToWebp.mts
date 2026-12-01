import { assertReEncodeOptions } from '@private/files/assertReEncodeOptions.mjs'
import { reEncode } from '@private/files/reEncode.mjs'

import type { IReEncodeLimits } from './IReEncodeLimits.mjs'

/**
 * Re-encode an image file to WebP (lossless by default), without metadata. See `docs/code/files.md`.
 *
 * @param filename
 * @param quality
 * @param options `maxPixels` (default 50 331 648) and `maxWaiting` (default 100)
 * @throws TypeError for an invalid option, before the file is read. `Error('Error processing the image')` for an image that
 * cannot be read or has more than `maxPixels` pixels; `Error('Too many images are waiting to be re-encoded')` for a line of
 * waiting calls that is full
 */
export async function reEncodeToWebp(filename: string, quality = 100, options: IReEncodeLimits = {}) {
	assertReEncodeOptions(options)
	return await reEncode(filename, 'webp', quality, options)
}
