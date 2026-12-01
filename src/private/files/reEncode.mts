import { replaceExtension } from '@private/files/replaceExtension.mjs'
import { createLimiter } from '@private/lib/createLimiter.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { promises as fs } from 'fs'
import { availableParallelism } from 'os'
import sharp, { FormatEnum, Sharp } from 'sharp'

import type { IReEncodeLimits } from '../../files/IReEncodeLimits.mjs'

type AvailableFormatInf = 'jpeg' | 'png' | 'webp' | 'avif'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ webpLossless: maybeFlag }` */
export interface IReEncodeOptions extends IReEncodeLimits {
	/** WebP output only. Default `true` */
	webpLossless?: boolean | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// 8192 × 6144, the full-resolution file of most 50 MP sensors: the 48 MP ones (8064 × 6048) pass as well. The 51 MP
// medium-format files (8256 × 6192 = 51 121 152) are over it and need a maxPixels of at least their pixel count. The limit of
// sharp itself (268 402 689) lets a small upload take gigabytes: a solid 16383 × 16383 PNG of under 4 MB needed 2.6 GB of RAM
// to be re-encoded to lossless WebP. Even at this limit one image can take about 2 GB (see docs/code/files.md)
const DEFAULT_MAX_PIXELS = 50_331_648
const DEFAULT_MAX_WAITING = 100

// The memory of a decode grows with the pixels: further calls wait for their turn instead of adding up
const inTurn = createLimiter(Math.min(4, availableParallelism()), 'Too many images are waiting to be re-encoded')

// sharp writes no metadata unless it is asked to, so no call below asks for it
async function writeAs(
	image: Sharp,
	ext: keyof FormatEnum | AvailableFormatInf,
	finalFilepath: string,
	encoder: { quality: number; webpLossless: boolean }
) {
	const { quality, webpLossless } = encoder

	if (ext === 'jpeg') {
		await image.jpeg({ quality, progressive: true }).toFile(finalFilepath)
	} else if (ext === 'png') {
		await image.png({ quality, progressive: true }).toFile(finalFilepath)
	} else if (ext === 'webp') {
		await image.webp({ quality, lossless: webpLossless }).toFile(finalFilepath)
	} else if (ext === 'avif') {
		await image.avif({ quality, lossless: true }).toFile(finalFilepath)
	}
}

// The read, the decode and the write of one image. Any failure, a pixel count over the limit included, ends here as one error.
// The caller passes the read itself, not a path, so the path of the source stays in the exported function.
async function encodeFile(
	read: () => Promise<Buffer>,
	ext: keyof FormatEnum | AvailableFormatInf,
	finalFilepath: string,
	encoder: { quality: number; webpLossless: boolean; maxPixels: number }
) {
	const { quality, webpLossless, maxPixels } = encoder

	try {
		// Read the bytes up front: sharp refuses to use one file as both input and output, which is
		// exactly what happens when the source already carries the target extension.
		const input = await read()

		// `rotate()` without an angle applies the EXIF orientation, whose tag is not written out. It is the same call as
		// `autoOrient()` and, unlike it, also exists in sharp releases older than 0.34.
		const image = sharp(input, { limitInputPixels: maxPixels }).rotate()

		await writeAs(image, ext, finalFilepath, { quality, webpLossless })
	} catch (err) {
		Sentry.captureException(err)
		throw new Error('Error processing the image')
	}
}

/**
 * Re-encode the image to a specific format and remove all metadata (EXIF, XMP, IPTC, ICC profile). The pixels are
 * turned the way the EXIF orientation says and converted to sRGB.
 *
 * An image of more than `maxPixels` (default 50 331 648) is refused before it is decoded. At most four images (one per core
 * on a smaller machine) are decoded at once in a process; the other calls wait, `maxWaiting` of them at most (default 100),
 * and a call that finds the line full is refused at once, with the source left as it was.
 * @param filePath
 * @param ext
 * @param quality
 * @param options
 * @throws Error `Error processing the image` for an image that cannot be read or is over the pixel limit, `Too many images
 * are waiting to be re-encoded` for a line that is full
 */
export async function reEncode(
	filePath: string,
	ext: keyof FormatEnum | AvailableFormatInf,
	quality = 100,
	options: IReEncodeOptions = {}
) {
	const finalFilepath = replaceExtension(filePath, ext)
	const { webpLossless = true, maxPixels = DEFAULT_MAX_PIXELS, maxWaiting = DEFAULT_MAX_WAITING } = options

	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is this function's input by design: the caller names a file it stored itself, nothing here builds it from request data
	const read = () => fs.readFile(filePath)
	await inTurn(() => encodeFile(read, ext, finalFilepath, { quality, webpLossless, maxPixels }), maxWaiting)

	// unlink the original only when the re-encoded image landed on a different path — comparing
	// extensions instead would delete the file just written whenever the two paths coincide
	if (finalFilepath !== filePath) {
		try {
			// eslint-disable-next-line security/detect-non-literal-fs-filename -- same caller-supplied path as the read above
			await fs.unlink(filePath)
		} catch (e) {
			Sentry.captureException(e)
			throw throwInternalError()
		}
	}

	return finalFilepath
}
