import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { promises as fs } from 'fs'

import type { IHeadObjectResult } from './headObject.mjs'
import { S3ObjectTooLargeError } from './S3ObjectTooLargeError.mjs'

export interface IGetObjectToFileInput {
	bucket: string
	key: string
	/** file to write. It is replaced when it exists; its folder must exist */
	filePath: string
	/** biggest accepted object in bytes */
	maxBytes: number
}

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
 * @returns the number of bytes written and the content type of the object
 * @throws S3ObjectTooLargeError past `maxBytes`, `TypeError` for an invalid `maxBytes`, and the errors of the SDK and of
 * `fs`
 */
export async function getObjectToFile(client: S3Client, input: IGetObjectToFileInput): Promise<IHeadObjectResult> {
	const { bucket, key, filePath, maxBytes } = input
	assertWholeNumber(maxBytes, 'maxBytes')

	const { Body, ContentLength = 0, ContentType } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
	// in Node the SDK hands the body over as a readable stream
	const body = Body as Readable

	try {
		if (ContentLength > maxBytes) throw new S3ObjectTooLargeError(maxBytes)
		const size = await writeCapped(body, filePath, maxBytes)
		return { size, contentType: ContentType }
	} finally {
		// frees the connection when nothing has read the body to its end; does nothing to a body read in full
		body.destroy()
	}
}
