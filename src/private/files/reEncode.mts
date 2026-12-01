import { limitTime } from '@private/files/limitTime.mjs'
import { createOutput, refuseOversizeOutput } from '@private/files/outputFile.mjs'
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
	/** mode of the file written, applied the way `createWriteStream` applies it (the umask masks it). Default: the mode `sharp` gives a new file */
	mode?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// 8192 × 6144, the full-resolution file of most 50 MP sensors: the 48 MP ones (8064 × 6048) pass as well. The 51 MP
// medium-format files (8256 × 6192 = 51 121 152) are over it and need a maxPixels of at least their pixel count. The limit of
// sharp itself (268 402 689) lets a small upload take gigabytes: a solid 16383 × 16383 PNG of under 4 MB needed 2.6 GB of RAM
// to be re-encoded to lossless WebP. Even at this limit one image can take about 2 GB (see docs/code/files.md)
const DEFAULT_MAX_PIXELS = 50_331_648
const DEFAULT_MAX_WAITING = 100
// Above the slowest run measured: 71.5 s for the worst file at the default pixel limit (a 4.3 MB JPEG of noise, lossless WebP) on a
// host busy with other work, 30 s on a less busy one. See docs/code/files.md
const DEFAULT_TIMEOUT = 120_000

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

interface IEncodeFileOptions {
	quality: number
	webpLossless: boolean
	maxPixels: number
	timeout: number
	maxOutputBytes: number | undefined
	mode: number | undefined
	// the output is the source file: `sharp` writes over the caller's own file
	inPlace: boolean
}

// The read, the decode and the write of one image. Any failure, a pixel count over the limit included, ends here as one error.
// The caller passes the read itself, not a path, so the path of the source stays in the exported function.
async function encodeFile(
	read: () => Promise<Buffer>,
	ext: keyof FormatEnum | AvailableFormatInf,
	finalFilepath: string,
	encoder: IEncodeFileOptions
) {
	const { quality, webpLossless, maxPixels, timeout, maxOutputBytes, mode, inPlace } = encoder

	try {
		// Read the bytes up front: sharp refuses to use one file as both input and output, which is
		// exactly what happens when the source already carries the target extension.
		const input = await read()

		// `rotate()` without an angle applies the EXIF orientation, whose tag is not written out. It is the same call as
		// `autoOrient()` and, unlike it, also exists in sharp releases older than 0.34.
		const image = limitTime(sharp(input, { limitInputPixels: maxPixels }).rotate(), timeout)

		// after the read: the output may be the very file that was read
		if (mode !== undefined) await createOutput(finalFilepath, mode, inPlace)

		await writeAs(image, ext, finalFilepath, { quality, webpLossless })

		// in place, the refused call hands the caller's file back as it was: `input` is what it held
		if (maxOutputBytes !== undefined) await refuseOversizeOutput(finalFilepath, maxOutputBytes, inPlace ? input : undefined)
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
 * and a call that finds the line full is refused at once, with the source left as it was. The WebP encode of one image is
 * stopped after `timeout` milliseconds (default 120 000, see `limitTime`; a JPEG or a PNG output is not interrupted), and a result over
 * `maxOutputBytes` (no default) is refused and, when it is a new file, removed; when the output is the source file (its
 * extension already is `ext`) the source is written back as it was, so a refused call never costs the caller its file. With
 * `mode` a new output file is created with that mode before anything is written to it, and the call is refused when a file or a
 * link is already at that path (the source file itself excepted); a failed call can leave the empty file it created behind,
 * and the caller removes it.
 * @param filePath
 * @param ext
 * @param quality
 * @param options
 * @throws Error `Error processing the image` for an image that cannot be read, is over the pixel limit, for a WebP output that took
 * longer than `timeout`, or for a result that came out over `maxOutputBytes`, `Too many images are waiting to be re-encoded` for a line that is full
 */
export async function reEncode(
	filePath: string,
	ext: keyof FormatEnum | AvailableFormatInf,
	quality = 100,
	options: IReEncodeOptions = {}
) {
	const finalFilepath = replaceExtension(filePath, ext)
	// the output lands on the source file whenever the extension already is the target one
	const inPlace = finalFilepath === filePath
	const {
		webpLossless = true,
		maxPixels = DEFAULT_MAX_PIXELS,
		maxWaiting = DEFAULT_MAX_WAITING,
		timeout = DEFAULT_TIMEOUT,
		maxOutputBytes,
		mode
	} = options

	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is this function's input by design: the caller names a file it stored itself, nothing here builds it from request data
	const read = () => fs.readFile(filePath)
	await inTurn(
		() => encodeFile(read, ext, finalFilepath, { quality, webpLossless, maxPixels, timeout, maxOutputBytes, mode, inPlace }),
		maxWaiting
	)

	// unlink the original only when the re-encoded image landed on a different path — comparing
	// extensions instead would delete the file just written whenever the two paths coincide
	if (!inPlace) {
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
