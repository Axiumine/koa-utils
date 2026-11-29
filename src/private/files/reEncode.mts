import { replaceExtension } from '@private/files/replaceExtension.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { promises as fs } from 'fs'
import sharp, { FormatEnum, Sharp } from 'sharp'

type AvailableFormatInf = 'jpeg' | 'png' | 'webp' | 'avif'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ maxPixels: maybeLimit }` */
export interface IReEncodeOptions {
	/** WebP output only. Default `true` */
	webpLossless?: boolean | undefined
	/** limit of width × height of the input (sharp `limitInputPixels`). Default: the limit of sharp */
	maxPixels?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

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

/**
 * Re-encode the image to a specific format and remove all metadata (EXIF, XMP, IPTC, ICC profile). The pixels are
 * turned the way the EXIF orientation says and converted to sRGB.
 * @param filePath
 * @param ext
 * @param quality
 * @param options
 */
export async function reEncode(
	filePath: string,
	ext: keyof FormatEnum | AvailableFormatInf,
	quality = 100,
	options: IReEncodeOptions = {}
) {
	const finalFilepath = replaceExtension(filePath, ext)
	const { webpLossless = true, maxPixels } = options

	try {
		// Read the bytes up front: sharp refuses to use one file as both input and output, which is
		// exactly what happens when the source already carries the target extension.
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is this helper's input by design: the caller names a file it stored itself, nothing here builds it from request data
		const input = await fs.readFile(filePath)

		// `rotate()` without an angle applies the EXIF orientation, whose tag is not written out. It is the same call as
		// `autoOrient()` and, unlike it, also exists in sharp releases older than 0.34.
		const image = sharp(input, { limitInputPixels: maxPixels }).rotate()

		await writeAs(image, ext, finalFilepath, { quality, webpLossless })
	} catch (err) {
		Sentry.captureException(err)
		throw new Error('Error processing the image')
	}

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
