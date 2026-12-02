import { expect } from 'chai'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'

import { storeUploadAsTemp } from '../../dist/files/storeUploadAsTemp.mjs'

// Spec = life of the SOURCE stream: closed early, destroyed after failure, never started when write stream cannot open.
// Source = real streams. Dest = own mkdtemp dir → "dir empty" = no file left.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const failure = async (run: Promise<unknown>) => {
	try {
		await run
	} catch (e) {
		return e as NodeJS.ErrnoException
	}
	return expect.fail('expected a rejection')
}

// source producing `chunks` chunks async, one per read() → `pulls` = how far consumer read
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

describe('storeUploadAsTemp — source stream', () => {
	let dir: string
	let reads: number

	const upload = (source: NodeJS.ReadableStream, filename = 'a.png') =>
		Promise.resolve({
			createReadStream: () => {
				reads++
				return source
			},
			filename,
			mimetype: 'image/png',
			encoding: '7bit'
		})

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'store.source.'))
		reads = 0
	})

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true })
	})

	// NUL byte in dir → createWriteStream refuses the path, sync (ERR_INVALID_ARG_VALUE). Client ext can no longer do it: stored name drops any ext that is not dot + [a-z0-9]{1,16}
	const nulDir = () => `${dir}\0`

	// no new bytes after the call settled → source released, not drained
	const expectNoFurtherReads = async (state: { pulls: number }) => {
		await wait(50)
		const settled = state.pulls
		await wait(200)
		expect(state.pulls, 'reads after the call settled').to.equal(settled)
	}

	describe('closed before the end', () => {
		it('a source destroyed without an error rejects the call and leaves no file', async function () {
			// before the fix: only the write stream's 'close' settled → promise pending for ever + partial file left
			this.timeout(3000)
			const source = new PassThrough()
			source.write(Buffer.alloc(1000))
			setImmediate(() => source.destroy())

			const err = await failure(storeUploadAsTemp(upload(source), { dir }))

			expect(err.message).to.equal('Upload stream closed before the end')
			expect(readdirSync(dir)).to.deep.equal([])
		})

		it('a source destroyed before it gave any byte rejects the same way', async function () {
			this.timeout(3000)
			const source = new PassThrough()
			setImmediate(() => source.destroy())

			const err = await failure(storeUploadAsTemp(upload(source), { dir }))

			expect(err.message).to.equal('Upload stream closed before the end')
			expect(readdirSync(dir)).to.deep.equal([])
		})

		it('SECURITY: a source destroyed before it is handed over rejects the call and leaves no file', async function () {
			// 'close' emitted already when createReadStream returns → no listener hears it → before the fix: pending for ever, empty file + open fd
			this.timeout(3000)
			const source = new PassThrough()
			source.destroy()
			await wait(50)

			const err = await failure(storeUploadAsTemp(upload(source), { dir }))

			expect(err.message).to.equal('Upload stream closed before the end')
			expect(readdirSync(dir)).to.deep.equal([])
		})

		it('SECURITY: a source destroyed with an error before it is handed over rejects with that error', async function () {
			this.timeout(3000)
			const source = new PassThrough()
			source.on('error', () => undefined) // error emitted before hand-over; listener only stops the uncaught throw
			source.destroy(new Error('socket reset'))
			await wait(50)

			const err = await failure(storeUploadAsTemp(upload(source), { dir }))

			expect(err.message).to.equal('socket reset')
			expect(readdirSync(dir)).to.deep.equal([])
		})

		it('a source that ends normally still resolves, close after end is not a failure', async function () {
			this.timeout(3000)
			const source = new PassThrough()
			source.end(Buffer.from('abc'))

			const result = await storeUploadAsTemp(upload(source), { dir })

			expect(readFileSync(result.filePath, 'utf8')).to.equal('abc')
		})

		it('a source that fails with an error keeps that error, not the close message', async function () {
			this.timeout(3000)
			const source = new PassThrough()
			source.write(Buffer.alloc(10))
			setImmediate(() => source.destroy(new Error('socket reset')))

			const err = await failure(storeUploadAsTemp(upload(source), { dir }))

			expect(err.message).to.equal('socket reset')
			expect(readdirSync(dir)).to.deep.equal([])
		})
	})

	describe('released after a failure', () => {
		it('an oversize upload destroys the source and stops reading it', async function () {
			// before the fix: source kept flowing to its end after the rejection (counter 'data' listener resumed it)
			this.timeout(5000)
			const { source, state } = slowSource(16 * 1024, 2000)

			const err = await failure(storeUploadAsTemp(upload(source), { dir, maxFileSize: 100_000 }))

			expect(err.message).to.equal('File size exceeds the limit of 100000 bytes')
			expect(source.destroyed).to.equal(true)
			await expectNoFurtherReads(state)
			expect(state.pulls).to.be.lessThan(100)
			expect(readdirSync(dir)).to.deep.equal([])
		})

		it('a write error destroys the source and stops reading it', async function () {
			this.timeout(5000)
			const { source, state } = slowSource(16 * 1024, 2000)

			const err = await failure(storeUploadAsTemp(upload(source), { dir: path.join(dir, 'missing') }))

			expect(err.code).to.equal('ENOENT')
			expect(source.destroyed).to.equal(true)
			await expectNoFurtherReads(state)
			expect(state.pulls).to.be.lessThan(100)
		})

		it('a source that cannot be destroyed is left paused, not drained', async function () {
			// legacy stream w/o destroy(): only dropping the counter 'data' listener keeps it from being read to the end
			this.timeout(5000)
			const { source, state } = slowSource(16 * 1024, 2000)
			Object.defineProperty(source, 'destroy', { value: undefined, configurable: true })

			try {
				const err = await failure(storeUploadAsTemp(upload(source), { dir, maxFileSize: 100_000 }))

				expect(err.message).to.equal('File size exceeds the limit of 100000 bytes')
				expect(source.destroyed).to.equal(false)
				expect(source.isPaused()).to.equal(true)
				await expectNoFurtherReads(state)
				expect(state.pulls).to.be.lessThan(100)
			} finally {
				Reflect.deleteProperty(source, 'destroy')
				source.destroy()
			}
		})
	})

	describe('write stream that cannot be created', () => {
		it('SECURITY: a path createWriteStream refuses (NUL byte in dir) rejects the call and destroys the source', async () => {
			// createWriteStream throws sync (ERR_INVALID_ARG_VALUE) → before the fix source stayed paused + undestroyed
			const source = new PassThrough()

			const err = await failure(storeUploadAsTemp(upload(source), { dir: nulDir() }))

			expect(err.code).to.equal('ERR_INVALID_ARG_VALUE')
			expect(reads).to.equal(1)
			expect(source.destroyed).to.equal(true)
			expect(readdirSync(dir)).to.deep.equal([])
		})

		it('a path createWriteStream refuses, with a source that cannot be destroyed, rejects the same way', async () => {
			const source = new PassThrough()
			Object.defineProperty(source, 'destroy', { value: undefined, configurable: true })

			try {
				const err = await failure(storeUploadAsTemp(upload(source), { dir: nulDir() }))

				expect(err.code).to.equal('ERR_INVALID_ARG_VALUE')
				expect(source.readableFlowing, 'source never started').to.equal(null)
			} finally {
				Reflect.deleteProperty(source, 'destroy')
				source.destroy()
			}
		})

		describe('a source that emits an error while it is destroyed here', () => {
			// uncaught → process crash. Mocha own handler also hear it → collect here, give back after. Error of source emitted
			// on nextTick or after destroy → wait before reading list.
			const collectUncaught = async (run: () => Promise<unknown>, afterReject: () => void = () => undefined) => {
				const uncaught: Error[] = []
				const saved = process.listeners('uncaughtException')
				process.removeAllListeners('uncaughtException')
				process.on('uncaughtException', (e) => uncaught.push(e))
				try {
					const err = await failure(run())
					afterReject()
					await wait(100)
					return { err, uncaught }
				} finally {
					process.removeAllListeners('uncaughtException')
					for (const listener of saved) process.on('uncaughtException', listener)
				}
			}

			it('SECURITY: a source destroyed with an error raises no uncaught exception and the call rejects with the path error', async () => {
				// destroy(err) in createReadStream → 'error' on nextTick, no listener yet at catch → before the fix: uncaught 'aborted-upstream'
				const source = new Readable({ read() {} })
				const opened = () => {
					source.destroy(new Error('aborted-upstream'))
					return source
				}

				const { err, uncaught } = await collectUncaught(() =>
					storeUploadAsTemp(
						Promise.resolve({ createReadStream: opened, filename: 'a.pdf', mimetype: 'x', encoding: '7bit' }),
						{ dir: nulDir() }
					)
				)

				expect(err.code).to.equal('ERR_INVALID_ARG_VALUE')
				expect(uncaught.map((e) => e.message)).to.deep.equal([])
				expect(readdirSync(dir)).to.deep.equal([])
			})

			it('SECURITY: a source whose own destroy reports an error raises no uncaught exception', async () => {
				// _destroy cb(err) → 'error' emitted by the destroy this code calls → before the fix: uncaught 'cleanup failed'. Old code never destroyed here
				const source = new Readable({
					read() {},
					destroy(_error, callback) {
						callback(new Error('cleanup failed'))
					}
				})

				const { err, uncaught } = await collectUncaught(() => storeUploadAsTemp(upload(source), { dir: nulDir() }))

				expect(err.code).to.equal('ERR_INVALID_ARG_VALUE')
				expect(source.destroyed).to.equal(true)
				expect(uncaught.map((e) => e.message)).to.deep.equal([])
			})

			it('keeps hearing the source after the call rejected', async () => {
				// listener stays on source → error emitted much later still no crash
				const source = new PassThrough()

				const { err, uncaught } = await collectUncaught(
					() => storeUploadAsTemp(upload(source), { dir: nulDir() }),
					() => source.emit('error', new Error('late'))
				)

				expect(err.code).to.equal('ERR_INVALID_ARG_VALUE')
				expect(uncaught.map((e) => e.message)).to.deep.equal([])
			})
		})

		it('a filename that is no string rejects before the upload is opened', async () => {
			// name built first → nothing opened, nothing to release. null not undefined: undefined hit the default param
			const source = new PassThrough()

			const err = await failure(storeUploadAsTemp(upload(source, null as never), { dir }))

			expect(err).to.be.instanceOf(TypeError)
			expect(reads).to.equal(0)
			source.destroy()
		})
	})
})
