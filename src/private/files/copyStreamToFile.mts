import { unlink, type WriteStream } from 'node:fs'

import { destroySource } from './destroySource.mjs'

// The write stream failed: nothing reads this source any more. A source with a 'data' listener goes on flowing to its end
// once `pipe` lets go of it (the clean-up of `pipe` resumes it), and everything it still holds is read and thrown away.
function releaseSource(source: NodeJS.ReadableStream, onData: (chunk: Buffer) => void) {
	source.off('data', onData)
	destroySource(source)
}

// What a Readable shows of its own state; NodeJS.ReadableStream has none of it
type TSourceState = NodeJS.ReadableStream & { destroyed?: boolean; readableEnded?: boolean; errored?: Error | null }

// A source destroyed before the hand-over has emitted its 'error' and 'close' already: no listener added now hears them,
// and the copy would wait for ever. The error it was destroyed with, else a plain one; null for a source that is usable.
function failureBeforeStart(source: NodeJS.ReadableStream) {
	const state: TSourceState = source
	if (state.destroyed !== true || state.readableEnded === true) {
		return null
	}
	return state.errored ?? new Error('Upload stream closed before the end')
}

/**
 * Pipe an upload into a write stream and wait until the file is written. Resolves when the file is complete. Rejects, and
 * removes the file, when the upload is over `maxFileSize`, when the write fails, when the upload stream fails, when it
 * closes before its end, and when it was destroyed already before it was handed over (with the error it was destroyed with,
 * if any). After a failure the upload stream is destroyed, so nothing keeps reading it, and one that cannot be destroyed
 * loses its listener and is left paused.
 *
 * @param source      the stream of the upload
 * @param target      the write stream of the file
 * @param filePath    the file `target` writes, the one removed after a failure
 * @param maxFileSize limit of the upload in bytes
 */
export function copyStreamToFile(source: NodeJS.ReadableStream, target: WriteStream, filePath: string, maxFileSize: number) {
	return new Promise<void>((resolve, reject) => {
		let fileSize = 0 // Variable to track file size
		let sizeExceeded = false // Set once the limit is passed; read by the 'close' handler
		let writeFailure: Error | null = null // Set on a write/stream error; read by the 'close' handler
		let ended = false // Set when the source reached its end; read by the source's 'close' handler

		// Check file size during streaming.
		// Only flags and stops the streams — the rejection is issued from the 'close'
		// handler of the write stream below. Rejecting from inside unlink's callback here would lose the
		// race: target.destroy() emits 'close' synchronously ahead of the async
		// unlink, so 'close' resolved the promise first and the later reject() was a
		// no-op on an already-settled promise. An oversize upload therefore reported
		// SUCCESS while returning a path that had just been deleted.
		const onData = (chunk: Buffer) => {
			fileSize += chunk.length
			if (!sizeExceeded && fileSize > maxFileSize) {
				sizeExceeded = true
				target.destroy() // Stop the write stream
				releaseSource(source, onData) // and do not read the rest of the upload
			}
		}

		// Best-effort cleanup, then reject. Cleanup is fire-and-forget by design: the
		// upload has already failed, and an unlink error must not mask the real cause.
		const removeThenReject = (reason: Error) => {
			// eslint-disable-next-line security/detect-non-literal-fs-filename -- the server-built path of the write stream
			unlink(filePath, () => {
				reject(reason)
			})
		}

		// 'close' is the single settle point. Every failure path below only RECORDS what
		// went wrong and stops the streams; nothing settles the Promise itself. Rejecting
		// from inside an unlink callback instead would lose the race — destroy() emits
		// 'close' ahead of the async unlink, so 'close' settled the Promise first and the
		// later reject() was a no-op. That is why an oversize upload used to report
		// SUCCESS with a filePath that had just been deleted, and why a write error did
		// the same.
		target.on('close', () => {
			if (sizeExceeded) {
				removeThenReject(new Error(`File size exceeds the limit of ${maxFileSize} bytes`))
			} else if (writeFailure !== null) {
				removeThenReject(writeFailure)
			} else {
				resolve()
			}
		})

		// Record the write error; 'close' follows and does the rejecting. The previous
		// version rejected here with 'File size exceeds the limit.' regardless of the
		// actual cause, which was misleading for every non-size failure — the real error
		// is propagated now.
		target.on('error', (e: Error) => {
			writeFailure = e
			releaseSource(source, onData)
		})

		// In Node.js <= v13, errors are not automatically propagated between piped streams. If there is an error receiving the upload, destroy the write stream with the corresponding error.
		source.on('error', (error: Error) => target.destroy(error))

		// `pipe` ends the write stream on 'end' only: a source that closes without 'end' and without an error (destroyed with
		// no argument) would leave this promise pending for ever and the partial file on disk. A write stream that is
		// destroyed already (size, write error) ignores the call.
		source.on('end', () => {
			ended = true
		})
		source.on('close', () => {
			if (!ended) {
				target.destroy(new Error('Upload stream closed before the end'))
			}
		})

		// A source that is dead already is not started: the write stream is destroyed and its 'close' rejects.
		const failure = failureBeforeStart(source)
		if (failure !== null) {
			target.destroy(failure)
			return
		}

		source.on('data', onData)

		// Pipe the upload into the write stream.
		source.pipe(target)
	})
}
