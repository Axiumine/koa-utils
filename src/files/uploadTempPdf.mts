import * as Sentry from '@private/lib/sentry.mjs'
import { promises as fs } from 'fs'

import { IFileUpload } from '../koa/IFileUpload.mjs'
import { IStoreFile } from './fileConst.mjs'
import { IUploadTemp } from './IUploadTemp.mjs'
import { scanVirus } from './scanVirus.mjs'
import { storeUploadAsTemp } from './storeUploadAsTemp.mjs'
import { validateMimeTypePdf } from './validateMimeTypePdf.mjs'
import { validatePdfExtension } from './validatePdfExtension.mjs'
import { VirusScanError } from './VirusScanError.mjs'

// Everything done to the stored upload (steps as in Readme.md). Whatever refuses it, the temp file does not stay behind
async function checkStoredPdf({ fileName, filePath }: IStoreFile) {
	try {
		await validatePdfExtension(fileName, filePath)
		await validateMimeTypePdf(filePath)
		// step 2
		await scanVirus(filePath, { failClosed: true })
		// step 3

		// @todo reencode with dangerzone https://github.com/freedomofpress/dangerzone/tree/main
		return filePath
		// await checkForNSFW(filePath)
		// step 4 - safe file name (ok)
		// step 5 - rate limit (ok)
		// step 6 - ok
		// step 7 - ok
		// step8 - log
		// user's IP address, filename, and timestamp,
		// @todo await logUpload('team', uId, originalFilename, fileName)
	} catch (e) {
		// best effort: a failed clean-up must not hide why the upload was refused
		await fs.rm(filePath, { force: true }).catch((error: unknown) => Sentry.captureException(error))
		throw e
	}
}

/**
 * Validate file extension, Mime Type, scan with ClamAV. The PDF is not re-encoded: the file returned holds the bytes that
 * were uploaded
 *
 * Fails closed: the upload is refused unless ClamAV said it is clean. A refused upload leaves no file behind.
 * @todo log uploaded file, reencode pdf
 * @param pdf
 * @throws VirusScanError when the file is infected or the scan did not complete, `Error('Error storing pdf')` for any
 * other refusal
 */
export async function uploadTempPdf(pdf: Promise<IFileUpload>): Promise<IUploadTemp> {
	try {
		// Step 1 - Readme.md
		const stored = await storeUploadAsTemp(pdf)
		const tempFile = await checkStoredPdf(stored)
		return { ext: 'pdf', tempFile }
	} catch (e) {
		// error for file handling
		console.error('Error storing pdf:', e)
		if (e instanceof VirusScanError) throw e
		throw new Error('Error storing pdf')
	}
}
