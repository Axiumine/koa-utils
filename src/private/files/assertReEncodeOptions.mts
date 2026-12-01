import { assertImageLimits } from '@private/files/assertImageLimits.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'

import type { IReEncodeLimits } from '../../files/IReEncodeLimits.mjs'

/**
 * Check the options of `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp`, before any file is read. A misspelt key must
 * not pass in silence: the default limit would apply and the caller would believe its own is in force.
 *
 * @param options the caller-supplied options
 * @throws TypeError for an unknown key, a `maxPixels`, `maxWaiting` or `maxOutputBytes` that is not a whole number from 1,
 * a `timeout` that is not a whole number from 1 to 3 600 000
 */
export function assertReEncodeOptions(options: IReEncodeLimits) {
	assertKnownKeys(options, ['maxPixels', 'maxWaiting', 'timeout', 'maxOutputBytes'], 'options')
	assertImageLimits(options)
}
