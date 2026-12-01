import { randomUUID } from 'node:crypto'
import { createWriteStream, WriteStream } from 'node:fs'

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
const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5MB size limit

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ dir: maybeDir }` */
export interface IStoreUploadOptions {
	/** folder the file is written to; it must exist. Default `/tmp` */
	dir?: string | undefined
	/** limit of the upload in bytes. Default 5 MiB */
	maxFileSize?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// A number is the older form of the second argument, the byte limit: it is used as it is, as before, except NaN
function resolveStoreOptions(options: number | IStoreUploadOptions) {
	if (typeof options === 'number') {
		// NaN (an unset variable passed through `Number`) makes `size > limit` false for every size: no limit at all
		if (Number.isNaN(options)) {
			throw new TypeError('Invalid maxFileSize: expected a number, not NaN')
		}
		return { dir: UPLOAD_TEMP_DIRECTORY_URL, maxFileSize: options }
	}

	assertKnownKeys(options, ['dir', 'maxFileSize'], 'options')
	const { dir = UPLOAD_TEMP_DIRECTORY_URL, maxFileSize = MAX_FILE_SIZE } = options
	assertFolder(dir, 'dir')
	assertWholeNumber(maxFileSize, 'maxFileSize')
	return { dir, maxFileSize }
}

// createWriteStream throws at once for a path it refuses (a NUL byte in the extension of the client filename): the
// source was opened already and nothing else would ever release it. The caller passes the open itself, not a path, so
// the path of the file stays in the exported function, where its origin can be read.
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
 * @param upload
 * @param options the folder and the byte limit, or the byte limit alone
 */
export async function storeUploadAsTemp(
	upload: Promise<IFileUpload>,
	options: number | IStoreUploadOptions = {}
): Promise<IStoreFile> {
	const { dir, maxFileSize } = resolveStoreOptions(options)
	const { createReadStream, filename } = await upload
	// the name is built before the upload is opened: nothing that can throw may run between the open and the listeners
	const storedFileName = randomUUID() + path.extname(filename).toLowerCase()
	const storedFileUrl = path.join(dir, storedFileName)

	const source = createReadStream()
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the folder is the caller's own, the name is a server-side UUID; only the extension comes from the client, and path.extname never returns a path separator
	const target = openTarget(() => createWriteStream(storedFileUrl), source)
	await copyStreamToFile(source, target, storedFileUrl, maxFileSize)

	return {
		originalFilename: filename,
		fileName: storedFileName,
		filePath: storedFileUrl
	}
}
