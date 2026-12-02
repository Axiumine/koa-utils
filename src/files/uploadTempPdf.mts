import { assertFolder } from '@private/files/assertFolder.mjs'
import { assertTempMode } from '@private/files/assertTempMode.mjs'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { promises as fs } from 'fs'

import { IFileUpload } from '../koa/IFileUpload.mjs'
import { IStoreFile } from './fileConst.mjs'
import { IUploadTemp } from './IUploadTemp.mjs'
import { type IReEncodePdfOptions, reEncodePdf } from './reEncodePdf.mjs'
import { scanVirus } from './scanVirus.mjs'
import { storeUploadAsTemp } from './storeUploadAsTemp.mjs'
import { validateMimeTypePdf } from './validateMimeTypePdf.mjs'
import { validatePdfExtension } from './validatePdfExtension.mjs'
import { VirusScanError } from './VirusScanError.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ reEncode: maybeValue }` */
export interface IUploadTempPdfOptions {
	/** folder of the temp file. It must exist and ClamAV must be able to read it. Default `/tmp` */
	tempDir?: string | undefined
	/** limit of the upload in bytes. Default 5 MiB. With `reEncode`, a limit of 50 MB or more can let in files that the re-encode refuses for their memory */
	maxFileSize?: number | undefined
	/**
	 * mode of the temp file, a whole number from 1 to 0o777 (511) that includes `0o600` (a `TypeError` otherwise: one rule for
	 * both uploaders. `reEncode` writes the file in place, while a PDF stored without it is only read and would work with fewer
	 * bits, but the mode is refused all the same), for example `0o640`. The `umask` of the process masks it. Default: the mode of Node.js,
	 * 0o666 minus the `umask`. With `reEncode` the file is rewritten in place and keeps its mode. A mode that shuts `clamd` out
	 * makes it refuse every upload when it reads the file by path
	 */
	tempMode?: number | undefined
	/** write the PDF again without its scripts and actions (addresses of the web and mail stay by default, see `strip` and `linkSchemes` of `reEncodePdf`): `true`, or the options of `reEncodePdf`. Default `false` */
	reEncode?: boolean | IReEncodePdfOptions | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// A wrong option is a programming error: it is thrown as it is, before the upload is read. Answers the options of the
// re-encode, undefined when none is asked for
function checkOptions(options: IUploadTempPdfOptions) {
	assertKnownKeys(options, ['tempDir', 'maxFileSize', 'tempMode', 'reEncode'], 'options')
	const { tempDir, maxFileSize, tempMode, reEncode = false } = options
	if (tempDir !== undefined) assertFolder(tempDir, 'tempDir')
	if (maxFileSize !== undefined) assertWholeNumber(maxFileSize, 'maxFileSize')
	if (tempMode !== undefined) assertTempMode(tempMode, 'tempMode')
	if (reEncode === false) return undefined
	const wanted = reEncode === true ? {} : reEncode
	resolvePdfOptions(wanted)
	return wanted
}

// Everything done to the stored upload (steps as in Readme.md). Whatever refuses it, the temp file does not stay behind
async function checkStoredPdf({ fileName, filePath }: IStoreFile, reEncode: IReEncodePdfOptions | undefined) {
	try {
		await validatePdfExtension(fileName, filePath)
		await validateMimeTypePdf(filePath)
		// step 2
		await scanVirus(filePath, { failClosed: true })
		// step 3
		if (reEncode !== undefined) {
			await reEncodePdf(filePath, reEncode)
			// the scanner may not see inside an encrypted file: what the re-encode opened is scanned too
			await scanVirus(filePath, { failClosed: true })
		}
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
 * Validate file extension, Mime Type, scan with ClamAV, and re encode when asked to. Without `reEncode` the file returned
 * holds the bytes that were uploaded
 *
 * Fails closed: the upload is refused unless ClamAV said it is clean. A refused upload leaves no file behind.
 * @todo log uploaded file
 * @param pdf
 * @param options
 * @throws VirusScanError when the file is infected or the scan did not complete, `Error('Error storing pdf')` for any
 * other refusal, `TypeError` for an invalid option
 */
export async function uploadTempPdf(pdf: Promise<IFileUpload>, options: IUploadTempPdfOptions = {}): Promise<IUploadTemp> {
	const reEncode = checkOptions(options)
	const { tempDir, maxFileSize, tempMode } = options

	try {
		// Step 1 - Readme.md
		const stored = await storeUploadAsTemp(pdf, { dir: tempDir, maxFileSize, mode: tempMode })
		const tempFile = await checkStoredPdf(stored, reEncode)
		return { ext: 'pdf', tempFile }
	} catch (e) {
		// error for file handling
		console.error('Error storing pdf:', e)
		if (e instanceof VirusScanError) throw e
		throw new Error('Error storing pdf')
	}
}
