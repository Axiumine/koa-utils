import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { abortOptions } from '@private/s3/abortOptions.mjs'
import { destroyQuietly } from '@private/s3/destroyQuietly.mjs'
import { sendArguments } from '@private/s3/sendArguments.mjs'
import { promises as fs } from 'fs'

import type { IHeadObjectResult } from './headObject.mjs'
import { S3ObjectTooLargeError } from './S3ObjectTooLargeError.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ signal: maybeSignal }` */
export interface IGetObjectToFileInput {
	bucket: string
	key: string
	/** file to write. It is replaced when it exists; its folder must exist */
	filePath: string
	/** biggest accepted object in bytes */
	maxBytes: number
	/** aborts the call when it aborts: the request, the retries of it and the read of the body */
	signal?: AbortSignal | undefined
	/**
	 * milliseconds the whole call may take, the transfer of the body included, counted from the moment it is made: a whole
	 * number from 1 to 2147483647. Not the same as the `socketTimeout` of the client, which counts silence
	 */
	timeoutMs?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

async function writeCapped(body: Readable, filePath: string, maxBytes: number) {
	// opened before the transfer starts, so that only a file this call has opened is ever removed
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is the caller's own, nothing here builds it from request data
	const file = await fs.open(filePath, 'w')
	let size = 0

	try {
		await pipeline(
			body,
			async function* (chunks: AsyncIterable<Buffer>) {
				for await (const chunk of chunks) {
					size += chunk.length
					if (size > maxBytes) throw new S3ObjectTooLargeError(maxBytes)
					yield chunk
				}
			},
			file.createWriteStream()
		)
	} catch (e) {
		await fs.rm(filePath, { force: true })
		throw e
	}

	return size
}

/**
 * Download an object to a file, never writing more than `maxBytes`. The size the service reports is checked first, then
 * every byte received. A download that fails or passes the limit leaves no file.
 *
 * An abort (`signal`, `timeoutMs`) before the answer arrives rejects with the `AbortError` of the SDK and opens no file. An
 * abort while the body is being read ends the transfer, and the call rejects with an `Error` (`aborted`, code
 * `ECONNRESET`), the one the SDK raises for a connection that is cut; the file is removed.
 *
 * @returns the number of bytes written and the content type of the object
 * @throws S3ObjectTooLargeError past `maxBytes`, `TypeError` for an invalid `maxBytes` or `timeoutMs`, and the errors of the
 * SDK and of `fs`
 */
export async function getObjectToFile(client: S3Client, input: IGetObjectToFileInput): Promise<IHeadObjectResult> {
	const { bucket, key, filePath, maxBytes } = input
	assertWholeNumber(maxBytes, 'maxBytes')

	const {
		Body,
		ContentLength = 0,
		ContentType
	} = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), ...sendArguments(abortOptions(input)))
	// in Node the SDK hands the body over as a readable stream
	const body = Body as Readable

	try {
		if (ContentLength > maxBytes) throw new S3ObjectTooLargeError(maxBytes)
		const size = await writeCapped(body, filePath, maxBytes)
		return { size, contentType: ContentType }
	} finally {
		// frees the connection when nothing has read the body to its end; does nothing to a body read in full. It keeps a
		// silent `error` listener, as every destroy of this package does: the pipeline above has taken its own off, and an
		// `error` event with no listener ends the process
		destroyQuietly(body)
	}
}
