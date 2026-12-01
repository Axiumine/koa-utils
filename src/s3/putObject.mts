import { ReadStream } from 'node:fs'
import type { Readable } from 'node:stream'

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { abortOptions } from '@private/s3/abortOptions.mjs'
import { destroyQuietly } from '@private/s3/destroyQuietly.mjs'
import { sendArguments } from '@private/s3/sendArguments.mjs'
import { sendFileStream } from '@private/s3/sendFileStream.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ cacheControl: maybeValue }` */
export interface IPutObjectInput {
	bucket: string
	key: string
	/**
	 * the bytes, or a file stream (`fs.createReadStream`): the length of any other stream is unknown and refused. The call
	 * owns a file stream it is given: it destroys it when the upload fails, and after a grace period when it is still open
	 * after the upload worked
	 */
	body: Uint8Array | string | Readable
	contentType: string
	/** value of the `Cache-Control` header the object is served with */
	cacheControl?: string | undefined
	/** aborts the call when it aborts: the request, the retries of it, and the file stream is destroyed */
	signal?: AbortSignal | undefined
	/**
	 * milliseconds the whole call may take, counted from the moment it is made: a whole number from 1 to 2147483647. After
	 * that the call rejects with an `AbortError` and the file stream is destroyed. Not the same as the `socketTimeout` of the
	 * client, which counts silence
	 */
	timeoutMs?: number | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

// How long a file stream that is still open after a worked upload gets before it is destroyed. A stream destroyed before it
// has ended keeps a kept-alive connection busy until the socketTimeout, so not at once; below the 60 s default of that
const CLOSE_GRACE_MS = 5_000

// The SDK sends a stream it cannot measure in chunks, which a service may refuse or store without a size check
const hasKnownLength = (body: unknown) => typeof body === 'string' || body instanceof Uint8Array || body instanceof ReadStream

/**
 * Store an object. An object already at that key is replaced.
 *
 * `putObject` owns a file stream it is given as `body`. It destroys it when the upload fails, so its file descriptor is
 * released and the stream cannot be read again: the SDK only pipes the stream into the request and never destroys it, and
 * it leaves it open after a failure. A stream that was destroyed this way, or by anyone else, or that was read to its end
 * already, is refused at once and nothing is sent: with the error it was destroyed with, or an `Error` when it has none. A
 * retry needs a new `fs.createReadStream`, and it is the caller's to make, because the SDK does not repeat an upload whose
 * body is a file stream.
 * After a failure the call also keeps a silent `error` listener on the stream it destroyed, so that an error the stream
 * emits while it is being destroyed (a file that was still opening, and turns out missing) is dropped and does not end the
 * process.
 *
 * While the call runs it listens for the `error` and the `close` event of the stream. A stream that fails (a file that
 * cannot be opened, a directory, a read error, a destroy) makes the call reject at once, with the error of the stream
 * itself (`ENOENT`, `EISDIR`, `EACCES`, ...; for a stream destroyed without an error, an `Error`), and the request is
 * aborted: no `socketTimeout` is waited out, and no `error` listener of your own is needed for the length of the call.
 * Nothing listens before the call or once it has returned: create the stream in the step that calls `putObject`, because an
 * `error` it emits earlier with no listener is an uncaught exception.
 *
 * That guarantee (the error of the stream, and no uncaught exception from a stream that fails after the call has
 * rejected) holds for the client of `createS3Client`, and for a client of your own built with
 * `requestChecksumCalculation: 'WHEN_REQUIRED'`. A client left on the SDK default (`'WHEN_SUPPORTED'`) wraps a file
 * stream in a stream of its own before it sends it, and `putObject` cannot listen to that one. Any failure of the file
 * stream (a missing file, a directory, an unreadable file, a read error) is forwarded to the wrapper, where nothing
 * listens, so it is an uncaught exception once the call has rejected, and it ends the process unless the application
 * handles it. Measured with `@aws-sdk/client-s3` 3.1179.0: for a missing file the call rejects with a `TypeError`
 * (`ERR_HTTP_INVALID_HEADER_VALUE`, for the header `x-amz-decoded-content-length`) and not with the `ENOENT`, and the
 * `ENOENT` is uncaught; for a directory or a file that cannot be read the call rejects with the error of the stream
 * (`EISDIR`, `EACCES`) and that error is uncaught too. An abort or a `timeoutMs` on an existing file rejects with an
 * `AbortError` and raised nothing uncaught; on a missing file the `ENOENT` is still uncaught, whatever the call rejects
 * with. For any upload of a file stream use `createS3Client`, or set `requestChecksumCalculation: 'WHEN_REQUIRED'` on a
 * client of your own.
 *
 * The stream is not destroyed at once after a success, because what ends it is the request itself: on a connection that is
 * kept alive (the default client for a body under 2 MiB, or a client of your own whose `httpAgent` keeps connections
 * alive) it ends once the last read of the file has come back, even when the answer was in before, and a stream destroyed
 * before it has ended keeps its connection busy until the `socketTimeout`, so the next requests of the client queue behind
 * it and fail with a `TimeoutError`.
 *
 * A successful upload can still leave the stream open, when the connection is closed with the answer before the stream has
 * been read to its end: the pipe is then broken and the stream never ends. A body of 2 MiB or more sent by the client of
 * `createS3Client` is that case when a busy thread pool delays the last read of the file past the answer, and so is a
 * service that answers 2xx without reading the whole body. A stream still open 5 seconds after the upload worked is
 * destroyed, on a timer that does not keep the process alive. Do not hand the stream to anything else.
 *
 * With `signal` or `timeoutMs` the call rejects when either one aborts, with an error whose `name` is `AbortError`, and
 * destroys the stream. When the reason of the abort is an `Error` (it always is for `timeoutMs`, a `TimeoutError`, and for
 * `abort()` with no argument, a `DOMException`) the message is `Request aborted` and `cause` is that reason. For any other
 * reason, such as `abort('stop')`, the message is the reason as text and there is no `cause`. That is the behaviour of the
 * SDK: match on `err.name` and read `signal.reason`.
 *
 * The SDK writes `An error was encountered in a non-retryable streaming request.` to `console.warn` when an upload with a
 * file stream fails during the call (a missing file, a directory, a refusal by the service, a cut connection), possibly a
 * moment after the call has rejected. It writes nothing for a stream that is refused before the call (already destroyed or
 * read to its end), because nothing is sent. A missing file also makes the SDK write `Are you using a Stream of unknown
 * length as the Body of a PutObject request?`. These lines are the SDK's own.
 *
 * @throws TypeError for a stream that is not a file stream, before anything is sent, and for a `timeoutMs` that is not a
 * whole number from 1 to 2147483647; the error of a file stream that failed; the errors of the SDK
 */
export async function putObject(client: S3Client, input: IPutObjectInput): Promise<void> {
	const { bucket, key, body, contentType, cacheControl } = input
	if (!hasKnownLength(body)) {
		throw new TypeError('Invalid body: expected bytes, a string or a file stream (fs.createReadStream)')
	}

	const command = new PutObjectCommand({
		Bucket: bucket,
		Key: key,
		Body: body,
		ContentType: contentType,
		CacheControl: cacheControl
	})
	const send = (options: ReturnType<typeof abortOptions>) => client.send(command, ...sendArguments(options))
	const file = body instanceof ReadStream ? body : undefined

	try {
		await (file === undefined ? send(abortOptions(input)) : sendFileStream(send, input, file))
	} catch (error) {
		// the SDK only pipes the stream into the request and never destroys it: after a failure the source and its descriptor
		// stay open. Not at once on success: there the stream ends with the request, and on a kept-alive connection destroying
		// it first leaves the request unfinished, so its socket stays busy until the socketTimeout. The destroy keeps a silent
		// `error` listener on the stream: a file that is still opening fails after the call has rejected, and that error
		// would be an uncaught exception
		if (file !== undefined) destroyQuietly(file)
		throw error
	}

	if (file !== undefined && !file.closed) {
		setTimeout(() => {
			destroyQuietly(file)
		}, CLOSE_GRACE_MS).unref()
	}
}
