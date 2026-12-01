import { ReadStream } from 'node:fs'
import type { Readable } from 'node:stream'

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ cacheControl: maybeValue }` */
export interface IPutObjectInput {
	bucket: string
	key: string
	/**
	 * the bytes, or a file stream (`fs.createReadStream`): the length of any other stream is unknown and refused. A file
	 * stream is destroyed when the upload fails, and left alone when it works
	 */
	body: Uint8Array | string | Readable
	contentType: string
	/** value of the `Cache-Control` header the object is served with */
	cacheControl?: string | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// The SDK sends a stream it cannot measure in chunks, which a service may refuse or store without a size check
const hasKnownLength = (body: unknown) => typeof body === 'string' || body instanceof Uint8Array || body instanceof ReadStream

/**
 * Store an object. An object already at that key is replaced.
 *
 * A file stream passed as `body` is destroyed when the upload fails, so its file descriptor is released and the stream cannot
 * be read again: the SDK only pipes the stream into the request and never destroys it, and it leaves it open after a
 * failure. Never pass a stream that was destroyed this way to `putObject` again: the call waits until the `socketTimeout`
 * and rejects with a `TimeoutError`, and nothing is stored. A retry needs a new `fs.createReadStream`, and it is the
 * caller's to make, because the SDK does not repeat an upload whose body is a file stream.
 *
 * The stream is left alone after a success, because what ends it is the request itself: on a connection that is
 * kept alive (the default client for a body under 2 MiB, or a client of your own whose `httpAgent` keeps connections
 * alive) it ends once the last read of the file has come back, even when the answer was in before, and a stream
 * destroyed before it has ended keeps its connection busy until the `socketTimeout`, so the next requests of the client
 * queue behind it and fail with a `TimeoutError`.
 *
 * A successful upload can still leave the stream open, when the connection is closed with the answer before the stream
 * has been read to its end: the pipe is then broken and the stream never ends. A body of 2 MiB or more sent by the client
 * of `createS3Client` is that case when a busy thread pool delays the last read of the file past the answer, and so is a
 * service that answers 2xx without reading the whole body. The stream then stays open until the caller destroys it, not at
 * once but after a grace period: docs/code/s3.md shows how.
 *
 * The call does not listen for the `error` event of the stream itself: keep a listener on it. A file that cannot be opened
 * makes the call reject only after the `socketTimeout` of the client, with a `TimeoutError`.
 *
 * @throws TypeError for a stream that is not a file stream, before anything is sent, and the errors of the SDK
 */
export async function putObject(client: S3Client, input: IPutObjectInput): Promise<void> {
	const { bucket, key, body, contentType, cacheControl } = input
	if (!hasKnownLength(body)) {
		throw new TypeError('Invalid body: expected bytes, a string or a file stream (fs.createReadStream)')
	}

	try {
		await client.send(
			new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl })
		)
	} catch (error) {
		// the SDK only pipes the stream into the request and never destroys it: after a failure the source and its descriptor
		// stay open. Not on success: there the stream ends with the request, and on a kept-alive connection destroying it
		// first leaves the request unfinished, so its socket stays busy until the socketTimeout
		if (body instanceof ReadStream) body.destroy()
		throw error
	}
}
