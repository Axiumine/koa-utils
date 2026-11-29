import { assertFolder } from '@private/files/assertFolder.mjs'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { reEncode } from '@private/files/reEncode.mjs'
import { replaceExtension } from '@private/files/replaceExtension.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { promises as fs } from 'fs'

import { IFileUpload } from '../koa/IFileUpload.mjs'
import { IStoreFile } from './fileConst.mjs'
import { IUploadTemp } from './IUploadTemp.mjs'
import { scanVirus } from './scanVirus.mjs'
import { storeUploadAsTemp } from './storeUploadAsTemp.mjs'
import { validateJpgPngExtension } from './validateJpgPngExtension.mjs'
import { validateJpgPngMimeType } from './validateMimeTypeImages.mjs'
import { VirusScanError } from './VirusScanError.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ maxPixels: maybeLimit }` */
export interface IUploadTempImageOptions {
	/** folder of the temp files. It must exist and ClamAV must be able to read it. Default `/tmp` */
	tempDir?: string | undefined
	/** limit of the upload in bytes. Default 5 MiB */
	maxFileSize?: number | undefined
	/** limit of width × height of the image (sharp `limitInputPixels`). Default: the limit of sharp */
	maxPixels?: number | undefined
	/** WebP encoder of the result. Default `{ lossless: true, quality: 100 }`. A `quality` given without `lossless` makes the output lossy */
	webp?: { lossless?: boolean | undefined; quality?: number | undefined } | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// A wrong option is a programming error: it is thrown as it is, before the upload is read
function assertOptions(options: IUploadTempImageOptions) {
	assertKnownKeys(options, ['tempDir', 'maxFileSize', 'maxPixels', 'webp'], 'options')
	const { tempDir, maxFileSize, maxPixels, webp = {} } = options
	assertKnownKeys(webp, ['lossless', 'quality'], 'webp')
	if (tempDir !== undefined) assertFolder(tempDir, 'tempDir')
	if (maxFileSize !== undefined) assertWholeNumber(maxFileSize, 'maxFileSize')
	if (maxPixels !== undefined) assertWholeNumber(maxPixels, 'maxPixels')
	if (webp.quality !== undefined) assertWholeNumber(webp.quality, 'webp.quality', 100)
}

// Lossless unless the caller says otherwise, or asks for a quality: a quality is how lossy the output may be
const encoderOf = ({ lossless, quality }: NonNullable<IUploadTempImageOptions['webp']>) => ({
	quality,
	webpLossless: lossless ?? quality === undefined
})

// The upload and the WebP written beside it. Best effort: a failed clean-up must not hide why the upload was refused
async function removeTempFiles(filePath: string) {
	for (const file of [filePath, replaceExtension(filePath, 'webp')]) {
		await fs.rm(file, { force: true }).catch((e: unknown) => Sentry.captureException(e))
	}
}

// Everything done to the stored upload (steps as in Readme.md). Whatever refuses it, no temp file stays behind
async function checkAndReEncode({ fileName, filePath }: IStoreFile, { maxPixels, webp = {} }: IUploadTempImageOptions) {
	try {
		await validateJpgPngExtension(fileName, filePath)
		await validateJpgPngMimeType(filePath)
		// step 2
		await scanVirus(filePath, { failClosed: true })
		// step 3

		const { quality, webpLossless } = encoderOf(webp)
		return await reEncode(filePath, 'webp', quality, { webpLossless, maxPixels })
		// await checkForNSFW(filePath)
		// step 4 - safe file name (ok)
		// step 5 - rate limit (ok)
		// step 6 - ok
		// step 7 - ok
		// step8 - log
		// user's IP address, filename, and timestamp,
		// @todo await logUpload('team', uId, originalFilename, fileName)
	} catch (e) {
		await removeTempFiles(filePath)
		throw e
	}
}

/**
 * Validate file extension, Mime Type, scan with ClamAV, re encode to webp, rename final file
 *
 * Fails closed: the upload is refused unless ClamAV said it is clean. A refused upload leaves no file behind.
 * @todo log uploaded file
 * @param img
 * @param options
 * @throws VirusScanError when the file is infected or the scan did not complete, `Error('Error storing image')` for
 * any other refusal, `TypeError` for an invalid option
 */
export async function uploadTempImage(img: Promise<IFileUpload>, options: IUploadTempImageOptions = {}): Promise<IUploadTemp> {
	assertOptions(options)
	const { tempDir, maxFileSize } = options

	try {
		// Step 1 - Readme.md
		const stored = await storeUploadAsTemp(img, { dir: tempDir, maxFileSize })
		const tempFile = await checkAndReEncode(stored, options)
		return { ext: 'webp', tempFile }
	} catch (e) {
		// error for file handling
		console.error('Error storing image:', e)
		if (e instanceof VirusScanError) throw e
		throw new Error('Error storing image')
	}
}
