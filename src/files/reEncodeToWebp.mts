import { assertReEncodeOptions } from '@private/files/assertReEncodeOptions.mjs'
import { reEncode } from '@private/files/reEncode.mjs'

import type { IReEncodeLimits } from './IReEncodeLimits.mjs'

/**
 * Re-encode an image file to WebP (lossless by default), without metadata. See `docs/code/files.md`.
 *
 * @param filename
 * @param quality
 * @param options `maxPixels` (default 50 331 648), `maxWaiting` (default 100), `timeout` (milliseconds the work on one image may
 * take, default 120 000, a whole number from 1 to 3 600 000) and `maxOutputBytes` (largest result in bytes, no default)
 * @throws TypeError for an invalid option, before the file is read. `Error('Error processing the image')` for an image that
 * cannot be read, has more than `maxPixels` pixels, takes longer than `timeout`, or gives a result over `maxOutputBytes` (a new
 * output file is removed; when the output is the source file it is written back as it was; the cause is reported to Sentry
 * first); `Error('Too many images are waiting to be re-encoded')` for a line of waiting calls that is full
 */
export async function reEncodeToWebp(filename: string, quality = 100, options: IReEncodeLimits = {}) {
	assertReEncodeOptions(options)
	return await reEncode(filename, 'webp', quality, options)
}
