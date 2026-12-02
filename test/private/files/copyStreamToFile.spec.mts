import { copyStreamToFile } from '@private/files/copyStreamToFile.mjs'
import { expect } from 'chai'
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync, type WriteStream } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'

// Spec = helper direct, no storeUploadAsTemp. Source = real streams, target = real fs write stream in own mkdtemp dir.
// Pin: single settle point (target 'close'), source released after failure, source dead before hand-over.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const failure = async (run: Promise<unknown>) => {
	try {
		await run
	} catch (e) {
		return e as NodeJS.ErrnoException
	}
	return expect.fail('expected a rejection')
}

// async source of `chunks` chunks, one per read() → `pulls` = how far consumer read. Finite: a drained mutant must not run for ever
function slowSource(chunkBytes: number, chunks: number) {
	const state = { pulls: 0 }
	let left = chunks
	const source = new Readable({
		highWaterMark: chunkBytes,
		read() {
			state.pulls++
			setImmediate(() => {
				if (left-- > 0) this.push(Buffer.alloc(chunkBytes))
				else this.push(null)
			})
		}
	})
	return { source, state }
}

describe('private/files/copyStreamToFile', () => {
	let dir: string
	let file: string
	let target: WriteStream

	const copy = (source: NodeJS.ReadableStream, maxFileSize = 1000) => copyStreamToFile(source, target, file, maxFileSize)

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'copy.stream.'))
		file = path.join(dir, 'out.bin')
		target = createWriteStream(file)
	})

	afterEach(() => {
		target.destroy()
		rmSync(dir, { recursive: true, force: true })
	})

	describe('complete upload', () => {
		it('resolves with the bytes of the source in the file', async () => {
			const source = new PassThrough()
			source.end(Buffer.from('abc'))

			await copy(source)

			expect(readFileSync(file, 'utf8')).to.equal('abc')
		})

		it('resolves for an empty source', async () => {
			const source = new PassThrough()
			source.end()

			await copy(source, 0)

			expect(readFileSync(file).length).to.equal(0)
		})

		it('accepts an upload of exactly maxFileSize bytes, refuses one byte more', async () => {
			// boundary: `>` not `>=`
			const exact = new PassThrough()
			exact.end(Buffer.alloc(10))
			await copy(exact, 10)
			expect(readFileSync(file).length).to.equal(10)

			target = createWriteStream(file)
			const over = new PassThrough()
			over.end(Buffer.alloc(11))
			const err = await failure(copy(over, 10))
			expect(err.message).to.equal('File size exceeds the limit of 10 bytes')
		})

		it('a source that ended and was destroyed before the hand-over is not a failure', async () => {
			// 'close' after 'end' = normal life of a stream (autoDestroy) → not "closed before the end"
			const source = new PassThrough()
			source.end()
			source.resume()
			await wait(50)
			expect(source.destroyed).to.equal(true)
			expect(source.readableEnded).to.equal(true)

			await copy(source)

			expect(readFileSync(file).length).to.equal(0)
		})
	})

	describe('size breach', () => {
		it('rejects, removes the file, destroys the source and takes its listener off', async function () {
			this.timeout(3000)
			const { source, state } = slowSource(1024, 2000)

			const err = await failure(copy(source, 3000))

			expect(err.message).to.equal('File size exceeds the limit of 3000 bytes')
			expect(existsSync(file)).to.equal(false)
			expect(source.destroyed).to.equal(true)
			expect(source.listenerCount('data')).to.equal(0)
			await wait(50)
			const settled = state.pulls
			await wait(100)
			expect(state.pulls, 'reads after the breach').to.equal(settled)
			expect(state.pulls, 'reads in total').to.be.lessThan(100)
		})

		it('a source that cannot be destroyed loses its listener and is left paused', async function () {
			// legacy stream w/o destroy() → only `off('data')` stop the read-to-the-end
			this.timeout(3000)
			const { source, state } = slowSource(1024, 2000)
			Object.defineProperty(source, 'destroy', { value: undefined, configurable: true })

			try {
				const err = await failure(copy(source, 3000))

				expect(err.message).to.equal('File size exceeds the limit of 3000 bytes')
				expect(source.destroyed).to.equal(false)
				expect(source.listenerCount('data')).to.equal(0)
				expect(source.isPaused()).to.equal(true)
				await wait(50)
				const settled = state.pulls
				await wait(100)
				expect(state.pulls, 'reads after the breach').to.equal(settled)
				expect(state.pulls, 'reads in total').to.be.lessThan(100)
			} finally {
				Reflect.deleteProperty(source, 'destroy')
				source.destroy()
			}
		})
	})

	describe('failure of the write stream', () => {
		it('rejects with its error, removes the file, destroys the source and takes its listener off', async function () {
			this.timeout(3000)
			const { source } = slowSource(1024, 2000)

			// no size limit → only the write error can fail the copy
			const run = copy(source, Number.POSITIVE_INFINITY)
			source.once('data', () => target.destroy(new Error('disk full')))
			const err = await failure(run)

			expect(err.message).to.equal('disk full')
			expect(existsSync(file)).to.equal(false)
			expect(source.destroyed).to.equal(true)
			expect(source.listenerCount('data')).to.equal(0)
		})
	})

	describe('failure of the source', () => {
		it('an error of the source rejects with that error and removes the file', async () => {
			const source = new PassThrough()
			source.write(Buffer.alloc(10))
			setImmediate(() => source.destroy(new Error('socket reset')))

			const err = await failure(copy(source))

			expect(err.message).to.equal('socket reset')
			expect(existsSync(file)).to.equal(false)
		})

		it('a source that closes without end and without error rejects, the file is removed', async function () {
			// before the fix: pipe ends target on 'end' only → pending for ever
			this.timeout(3000)
			const source = new PassThrough()
			source.write(Buffer.alloc(10))
			setImmediate(() => source.destroy())

			const err = await failure(copy(source))

			expect(err.message).to.equal('Upload stream closed before the end')
			expect(existsSync(file)).to.equal(false)
		})
	})

	describe('source destroyed before the hand-over', () => {
		// 'error' + 'close' emitted already → no listener added now hears them

		it('SECURITY: one destroyed without an error rejects at once and the file is removed', async function () {
			// before the fix: pending for ever, empty file + open write fd left
			this.timeout(3000)
			const source = new PassThrough()
			source.destroy()
			await wait(50)

			const err = await failure(copy(source))

			expect(err.message).to.equal('Upload stream closed before the end')
			expect(existsSync(file)).to.equal(false)
		})

		it('SECURITY: one destroyed with an error rejects with that error and the file is removed', async function () {
			this.timeout(3000)
			const source = new PassThrough()
			source.on('error', () => undefined) // error emitted before hand-over; listener only stops the uncaught throw
			source.destroy(new Error('socket reset'))
			await wait(50)

			const err = await failure(copy(source))

			expect(err.message).to.equal('socket reset')
			expect(existsSync(file)).to.equal(false)
		})

		it('a source that is not started takes no listener of the copy', async function () {
			this.timeout(3000)
			const source = new PassThrough()
			source.destroy()
			await wait(50)

			await failure(copy(source))

			expect(source.listenerCount('data')).to.equal(0)
		})

		it('a stream that shows no state is taken as alive', async () => {
			// legacy stream w/o `destroyed` → copy runs as for any source
			const source = new PassThrough()
			Object.defineProperty(source, 'destroyed', { value: undefined, configurable: true })
			source.end(Buffer.from('xyz'))

			await copy(source)

			expect(readFileSync(file, 'utf8')).to.equal('xyz')
		})
	})
})
