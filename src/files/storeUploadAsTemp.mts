import { randomUUID } from 'node:crypto'
import { createWriteStream, WriteStream } from 'node:fs'

import { assertAllowedExtensions, SAFE_EXTENSION } from '@private/files/assertAllowedExtensions.mjs'
import { assertFileMode } from '@private/files/assertFileMode.mjs'
import { assertFolder } from '@private/files/assertFolder.mjs'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { copyStreamToFile } from '@private/files/copyStreamToFile.mjs'
import { destroySource } from '@private/files/destroySource.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'
import path from 'path'

import { IFileUpload } from '../koa/IFileUpload.mjs'
import { IStoreFile, UPLOAD_TEMP_DIRECTORY_URL } from './fileConst.mjs'

// Simulating __dirname using process.cwd()
// const __dirname = process.cwd()
const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5 MiB size limit

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ dir: maybeDir }` */
export interface IStoreUploadOptions {
	/** folder the file is written to; it must exist. Default `/tmp` */
	dir?: string | undefined
	/** limit of the upload in bytes. Default 5 MiB */
	maxFileSize?: number | undefined
	/**
	 * mode of the file, a whole number from 1 to 0o777 (511), for example `0o600`. The `umask` of the process masks it, as it
	 * does the default. Default: the mode of Node.js, 0o666 minus the `umask`. A mode that shuts `clamd` out makes it refuse every
	 * upload when it reads the file by path (a unix socket), see `docs/code/files.md`
	 */
	mode?: number | undefined
	/**
	 * extensions the upload may have, in lower case with the dot: `['.jpg', '.png']`. A file whose name has any other extension
	 * (or none) is refused with `Error('Invalid file extension')` before the upload is opened: no byte is read and no file is
	 * written. A non-empty list. Default: no check
	 */
	allowedExtensions?: string[] | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// A number is the older form of the second argument, the byte limit: it is used as it is, as before, except NaN
function resolveStoreOptions(options: number | IStoreUploadOptions) {
	if (typeof options === 'number') {
		// NaN (an unset variable passed through `Number`) makes `size > limit` false for every size: no limit at all
		if (Number.isNaN(options)) {
			throw new TypeError('Invalid maxFileSize: expected a number, not NaN')
		}
		return { dir: UPLOAD_TEMP_DIRECTORY_URL, maxFileSize: options, mode: undefined, allowedExtensions: undefined }
	}

	assertKnownKeys(options, ['dir', 'maxFileSize', 'mode', 'allowedExtensions'], 'options')
	const { dir = UPLOAD_TEMP_DIRECTORY_URL, maxFileSize = MAX_FILE_SIZE, mode, allowedExtensions } = options
	assertFolder(dir, 'dir')
	assertWholeNumber(maxFileSize, 'maxFileSize')
	if (mode !== undefined) assertFileMode(mode, 'mode')
	if (allowedExtensions !== undefined) assertAllowedExtensions(allowedExtensions, 'allowedExtensions')
	return { dir, maxFileSize, mode, allowedExtensions }
}

// createWriteStream throws at once for a path it refuses (a NUL byte in `dir`; one in the client file name never gets here,
// its extension is left out of the stored name): the source was opened already and nothing else would ever release it. The
// caller passes the open itself, not a path, so the path of the file stays in the exported function, where its origin can be read.
function openTarget(open: () => WriteStream, source: NodeJS.ReadableStream) {
	try {
		return open()
	} catch (e) {
		// nothing listens to the source yet: one that emits 'error' (it was destroyed with one, or its own clean-up fails when it
		// is destroyed here) would raise an uncaught exception. The call rejects with the error of createWriteStream, so any
		// error of the source is dropped.
		source.on('error', () => undefined)
		destroySource(source)
		throw e
	}
}

/**
 * Write an upload to a temp file with a random name. An upload over the size limit, or one that fails, is removed.
 *
 * The stored name is a random UUID plus the extension of the client file name, lower-cased, and only when it is a dot and 1 to
 * 16 letters or digits (`.jpg`, `.pdf`, `.glb`); any other extension (a space, a control character, more than 16 characters)
 * is left out, so the name is the UUID alone.
 *
 * @param upload
 * @param options the folder, the byte limit, the file mode and the extensions allowed, or the byte limit alone
 * @throws Error `Invalid file extension` when `allowedExtensions` is given and the client file name has another extension; the
 * upload was not opened. TypeError for an invalid option, before the upload is awaited
 */
export async function storeUploadAsTemp(
	upload: Promise<IFileUpload>,
	options: number | IStoreUploadOptions = {}
): Promise<IStoreFile> {
	const { dir, maxFileSize, mode, allowedExtensions } = resolveStoreOptions(options)
	const { createReadStream, filename } = await upload
	const extension = path.extname(filename).toLowerCase()
	// refused before the upload is opened: no byte is read, no file is written
	if (allowedExtensions !== undefined && !allowedExtensions.includes(extension)) {
		throw new Error('Invalid file extension')
	}
	// the name is built before the upload is opened: nothing that can throw may run between the open and the listeners
	const storedFileName = randomUUID() + (SAFE_EXTENSION.test(extension) ? extension : '')
	const storedFileUrl = path.join(dir, storedFileName)

	const source = createReadStream()
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the folder is the caller's own, the name is a server-side UUID, and the only part that comes from the client is an extension of a dot and up to 16 letters or digits
	const target = openTarget(() => createWriteStream(storedFileUrl, { mode }), source)
	await copyStreamToFile(source, target, storedFileUrl, maxFileSize)

	return {
		originalFilename: filename,
		fileName: storedFileName,
		filePath: storedFileUrl
	}
}
