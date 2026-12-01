// putObject, headObject, deleteObject: wire details + error paths a real server cannot be forced into.
import { S3Client } from '@aws-sdk/client-s3'
import { expect } from 'chai'
import { once } from 'node:events'
import fs, { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import sinon from 'sinon'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { deleteObject } from '../../dist/s3/deleteObject.mjs'
import { headObject } from '../../dist/s3/headObject.mjs'
import { putObject } from '../../dist/s3/putObject.mjs'
import { captureUncaught } from '../helpers/captureUncaught.mjs'
import { IFakeObject, IFakeS3, startFakeS3 } from '../helpers/fakeS3.mjs'

type TReadArgs = [
	fd: number,
	buffer: NodeJS.ArrayBufferView,
	offset: number,
	length: number,
	position: number | null,
	callback: (err: NodeJS.ErrnoException | null, bytesRead: number, buffer: NodeJS.ArrayBufferView) => void
]

const untyped = (body: string): IFakeObject => ({ body: Buffer.from(body), contentType: undefined, cacheControl: undefined })

// SDK own text, via console.warn, on every failed upload of a file stream. Spec pin it → drift check on SDK upgrade
const STREAM_WARNING = 'An error was encountered in a non-retryable streaming request.'
// 1 macrotask → every microtask of the SDK after our rejection has run
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('s3 objects', () => {
	let fake: IFakeS3
	let client: ReturnType<typeof createS3Client>

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error & { $metadata?: { httpStatusCode?: number } }
		}
		return expect.fail('expected a rejection')
	}

	beforeEach(async () => {
		fake = await startFakeS3()
		client = createS3Client({ endpoint: fake.endpoint, region: 'auto', accessKeyId: 'test', secretAccessKey: 'test' })
	})

	afterEach(async () => {
		client.destroy()
		await fake.stop()
	})

	const refuseAll = () => {
		fake.override = (_req, res) => res.writeHead(403).end()
	}

	// unknown length → refused before any req
	for (const [name, body] of [
		['a PassThrough', () => new PassThrough()],
		['Readable.from', () => Readable.from(['abc'])]
	] as const) {
		it(`putObject refuses ${name} as a body and sends nothing`, async () => {
			const err = await failure(putObject(client, { bucket: 'media', key: 'a', body: body(), contentType: 'text/plain' }))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal('Invalid body: expected bytes, a string or a file stream (fs.createReadStream)')
			expect(fake.requests).to.deep.equal([])
		})
	}

	it('putObject takes a string body', async () => {
		await putObject(client, { bucket: 'media', key: 's.txt', body: 'text', contentType: 'text/plain' })

		expect(fake.objects.get('media/s.txt')?.body.toString()).to.equal('text')
	})

	it('putObject sends bytes, content type and cache control to bucket/key', async () => {
		await putObject(client, {
			bucket: 'media',
			key: 'logo/a.webp',
			body: Buffer.from('bytes'),
			contentType: 'image/webp',
			cacheControl: 'public, max-age=31536000'
		})

		expect([...fake.objects.keys()]).to.deep.equal(['media/logo/a.webp'])
		const stored = fake.objects.get('media/logo/a.webp')
		expect(stored?.body.toString()).to.equal('bytes')
		expect(stored?.contentType).to.equal('image/webp')
		expect(stored?.cacheControl).to.equal('public, max-age=31536000')
	})

	it('putObject takes a string body and sends no Cache-Control when none is given', async () => {
		await putObject(client, { bucket: 'media', key: 'a.txt', body: 'text', contentType: 'text/plain' })

		const stored = fake.objects.get('media/a.txt')
		expect(stored?.body.toString()).to.equal('text')
		expect(stored?.cacheControl).to.equal(undefined)
	})

	it('putObject passes a refusal on', async () => {
		refuseAll()

		const err = await failure(putObject(client, { bucket: 'media', key: 'a', body: 'x', contentType: 'text/plain' }))

		expect(err.$metadata?.httpStatusCode).to.equal(403)
	})

	describe('putObject with a file stream', () => {
		const SMALL = Buffer.alloc(300_000, 2)
		const BIG = Buffer.alloc(5 * 1024 * 1024, 1)
		let dir: string
		let file: string
		let small: string
		let warn: sinon.SinonStub

		// BIG > stream buffer (64 KiB) → stream not read to end on failure, fd stay open unless destroyed.
		// BIG >= 2 MiB → SDK send Expect: 100-continue + own agent not kept alive → conn closed with answer.
		// SMALL < 2 MiB → default client keep conn alive
		beforeEach(() => {
			dir = mkdtempSync(path.join(os.tmpdir(), 's3-put-'))
			file = path.join(dir, 'big.bin')
			small = path.join(dir, 'small.bin')
			writeFileSync(file, BIG)
			writeFileSync(small, SMALL)
			// SDK warn on failed stream upload → quiet output, assert where it matter
			warn = sinon.stub(console, 'warn')
		})

		afterEach(() => {
			sinon.restore()
			rmSync(dir, { recursive: true, force: true })
		})

		// timers of 5000 ms only, others (SDK, server) pass through. Callback kept → run by hand, no 5 s wait
		const graceTimers = () => {
			const real = globalThis.setTimeout
			const made: { run: () => void; timer: NodeJS.Timeout }[] = []
			sinon.stub(globalThis, 'setTimeout').callsFake(((run: () => void, ms?: number) => {
				const timer = real(run, ms)
				if (ms === 5_000) made.push({ run, timer })
				return timer
			}) as typeof setTimeout)
			return made
		}

		const listeners = (body: NodeJS.EventEmitter) => [body.listenerCount('error'), body.listenerCount('close')]
		// stream the call destroyed: own listeners gone, ONE silent 'error' absorber stays on purpose (destroyQuietly).
		// Was [0, 0] → destroyed stream still opening fail later (ENOENT), no listener → uncaught exception kill process
		const ABSORBER_ONLY = [1, 0]

		// destroyed stream still opening → fd closes later. Dir removed meanwhile → ENOENT, no listener → uncaught
		const closed = async (body: ReturnType<typeof createReadStream>) => {
			if (!body.closed) await once(body, 'close')
		}

		// service that take req, never answer, never read
		const hang = () => {
			fake.override = () => {}
		}

		// last read (0 bytes, EOF) held until release → fake answer comes before stream emit 'end'
		const holdEof = () => {
			let release = () => {}
			const held = new Promise<void>((resolve) => {
				release = resolve
			})
			// 1 rest param, tuple of the 6 args of fs.read → eslint max-params
			const heldFs = {
				open: fs.open,
				close: fs.close,
				read: (...[fd, buffer, offset, length, position, callback]: TReadArgs) =>
					fs.read(fd, buffer, offset, length, position, (err, bytesRead, filled) => {
						if (bytesRead === 0) void held.then(() => callback(err, bytesRead, filled))
						else callback(err, bytesRead, filled)
					})
			}
			return { fs: heldFs, release }
		}

		it('destroys the file stream it was given and rethrows the error of the SDK', async () => {
			refuseAll()
			const body = createReadStream(file)

			const err = await failure(
				putObject(client, { bucket: 'media', key: 'big', body, contentType: 'application/octet-stream' })
			)

			expect(err.$metadata?.httpStatusCode).to.equal(403)
			expect(body.destroyed).to.equal(true)
			await settled()
			expect(warn.calledWith(STREAM_WARNING)).to.equal(true)
		})

		it('destroys the file stream when the connection is cut', async () => {
			fake.override = (req) => req.socket.destroy()
			const body = createReadStream(file)

			const err = await failure(
				putObject(client, { bucket: 'media', key: 'big', body, contentType: 'application/octet-stream' })
			)

			expect(err).to.be.instanceOf(Error)
			expect(body.destroyed).to.equal(true)
			await settled()
			expect(warn.calledWith(STREAM_WARNING)).to.equal(true)
		})

		it('SECURITY: closes the descriptor of the file after each failed upload', async () => {
			refuseAll()
			const bodies = Array.from({ length: 5 }, () => createReadStream(file))

			for (const body of bodies) {
				await failure(putObject(client, { bucket: 'media', key: 'big', body, contentType: 'application/octet-stream' }))
				// destroy close fd async → 'close' emitted after fd closed
				if (!body.closed) await once(body, 'close')
			}

			expect(bodies.map((body) => body.closed)).to.deep.equal([true, true, true, true, true])
			await settled()
			expect(warn.withArgs(STREAM_WARNING).callCount).to.equal(5)
		})

		it('SECURITY: does not destroy the stream of an upload that worked before it has ended', async () => {
			// kept-alive conn: answer in, EOF read still held. Destroy now → stream never emit 'end' → pipe never call
			// req.end() → req unfinished → socket busy till socketTimeout (PoC: 4 of 24 uploads ok, 20 TimeoutError)
			const { fs: heldFs, release } = holdEof()
			const body = createReadStream(small, { fs: heldFs })

			await putObject(client, { bucket: 'media', key: 'held', body, contentType: 'application/octet-stream' })

			expect(body.destroyed).to.equal(false)
			release()
			if (!body.closed) await once(body, 'close')
			expect(body.readableEnded).to.equal(true)
			expect(fake.objects.get('media/held')?.body.equals(SMALL)).to.equal(true)
		})

		it('SECURITY: an upload that worked leaves no socket busy on a client with its own keep-alive agent', async () => {
			// 1 socket → 2nd req wait for it. Stream destroyed before end → req never finished → socket busy till
			// socketTimeout → 2nd req fail TimeoutError after connectionTimeout 500
			const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
			const own = new S3Client({
				endpoint: fake.endpoint,
				region: 'auto',
				forcePathStyle: true,
				credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
				requestChecksumCalculation: 'WHEN_REQUIRED',
				responseChecksumValidation: 'WHEN_REQUIRED',
				requestHandler: { httpAgent: agent, connectionTimeout: 500, socketTimeout: 10_000 }
			})
			const { fs: heldFs, release } = holdEof()
			const body = createReadStream(small, { fs: heldFs })

			try {
				await putObject(own, { bucket: 'media', key: 'first', body, contentType: 'application/octet-stream' })
				release()
				await putObject(own, { bucket: 'media', key: 'second', body: 'text', contentType: 'text/plain' })
			} finally {
				own.destroy()
			}

			expect(fake.objects.get('media/second')?.body.toString()).to.equal('text')
			if (!body.closed) await once(body, 'close')
			expect(body.readableEnded).to.equal(true)
			expect(fake.objects.get('media/first')?.body.equals(SMALL)).to.equal(true)
		})

		it('a successful upload stores the whole file and the stream ends by itself', async () => {
			const body = createReadStream(small)

			await putObject(client, { bucket: 'media', key: 'small', body, contentType: 'application/octet-stream' })

			expect(fake.objects.get('media/small')?.body.equals(SMALL)).to.equal(true)
			// 'close' timing varies → await it, never assert it already fired
			if (!body.closed) await once(body, 'close')
			expect(body.readableEnded).to.equal(true)
		})

		it('does not destroy the stream of a worked upload at once when the connection closes with the answer', async () => {
			// BIG → conn closed with answer, EOF read held → pipe broken → stream never end. Residual → call destroy it 5 s
			// later (specs below). Not at once: kept-alive conn need the stream end (test above)
			const { fs: heldFs, release } = holdEof()
			const body = createReadStream(file, { fs: heldFs })

			await putObject(client, { bucket: 'media', key: 'held-big', body, contentType: 'application/octet-stream' })

			expect(body.destroyed).to.equal(false)
			release()
			body.destroy()
			if (!body.closed) await once(body, 'close')
			expect(fake.objects.get('media/held-big')?.body.equals(BIG)).to.equal(true)
		})

		it('does not destroy the stream at once when a service answers 2xx before it read the body', async () => {
			// BIG → Expect: 100-continue. 200 in place of 100 Continue → call succeed. Success → not destroyed at once, grace
			// first (specs below). Read state of stream = SDK detail, never assert it
			fake.override = (_req, res) => res.writeHead(200).end()
			const body = createReadStream(file)

			await putObject(client, { bucket: 'media', key: 'early', body, contentType: 'application/octet-stream' })

			expect(body.destroyed).to.equal(false)
			body.destroy()
			if (!body.closed) await once(body, 'close')
		})

		describe('a stream still open after the upload worked', () => {
			it('is destroyed after 5 seconds, on a timer that does not keep the process alive', async () => {
				// EOF read held → answer in, stream open. Timer callback run by hand, 5 s not waited
				const made = graceTimers()
				const { fs: heldFs, release } = holdEof()
				const body = createReadStream(small, { fs: heldFs })

				await putObject(client, { bucket: 'media', key: 'grace', body, contentType: 'application/octet-stream' })

				expect(made).to.have.length(1)
				expect(made[0]?.timer.hasRef()).to.equal(false)
				expect(body.destroyed).to.equal(false)
				made[0]?.run()
				expect(body.destroyed).to.equal(true)
				// timer destroy keep the silent absorber too: pending read of a destroyed stream can still fail later
				expect(() => body.emit('error', new Error('late'))).to.not.throw()
				clearTimeout(made[0]?.timer)
				release()
				if (!body.closed) await once(body, 'close')
			})

			it('has no listener of the call left on it', async () => {
				const { fs: heldFs, release } = holdEof()
				const body = createReadStream(small, { fs: heldFs })
				const before = listeners(body)

				await putObject(client, { bucket: 'media', key: 'quiet', body, contentType: 'application/octet-stream' })

				expect(listeners(body)).to.deep.equal(before)
				release()
				if (!body.closed) await once(body, 'close')
			})
		})

		it('sets no timer for a stream that has closed by the time the upload worked', async () => {
			// answer 100 ms after the body ended → client stream ended + closed long before
			const made = graceTimers()
			fake.override = (req, res) => {
				req.resume()
				req.on('end', () => {
					setTimeout(() => res.writeHead(200).end(), 100)
				})
			}
			const body = createReadStream(small)

			await putObject(client, { bucket: 'media', key: 'closed', body, contentType: 'application/octet-stream' })

			expect(body.closed).to.equal(true)
			expect(made).to.have.length(0)
		})

		it('sets no timer after a failed upload, the stream is destroyed at once', async () => {
			const made = graceTimers()
			refuseAll()
			const body = createReadStream(file)

			await failure(putObject(client, { bucket: 'media', key: 'refused', body, contentType: 'application/octet-stream' }))

			expect(body.destroyed).to.equal(true)
			expect(made).to.have.length(0)
			await closed(body)
		})

		it('sets no timer for a string or bytes body', async () => {
			const made = graceTimers()

			await putObject(client, { bucket: 'media', key: 's', body: 'text', contentType: 'text/plain' })
			await putObject(client, { bucket: 'media', key: 'b', body: new Uint8Array([1]), contentType: 'text/plain' })

			expect(made).to.have.length(0)
		})

		describe('a stream that fails while the request runs', () => {
			// err of stream itself, quick. Default socketTimeout 60 s → only the race can end it
			const quick = async (body: ReturnType<typeof createReadStream>) => {
				const started = Date.now()
				const err = await failure(
					putObject(client, { bucket: 'media', key: 'x', body, contentType: 'application/octet-stream' })
				)
				expect(Date.now() - started).to.be.lessThan(5_000)
				expect(body.destroyed).to.equal(true)
				expect(listeners(body)).to.deep.equal(ABSORBER_ONLY)
				await closed(body)
				return err as Error & { code?: string }
			}

			it('a file that does not exist: ENOENT of the stream, not a TimeoutError', async () => {
				const err = await quick(createReadStream(path.join(dir, 'missing.bin')))

				expect(err.code).to.equal('ENOENT')
				expect(err.name).to.not.equal('TimeoutError')
			})

			it('a directory: EISDIR of the stream, and the SDK warns about the failed streaming request', async () => {
				expect((await quick(createReadStream(dir))).code).to.equal('EISDIR')

				// SDK warn when the stream fail during the call. Directory = deterministic. Missing file + abort specs leave it
				// out: warn can land after the call rejected, timing not fixed
				await settled()
				expect(warn.calledWith(STREAM_WARNING)).to.equal(true)
			})

			it('a read error in the middle of the file: the very error the stream raised', async () => {
				hang()
				const injected = Object.assign(new Error('EIO: injected read error'), { code: 'EIO' })
				let reads = 0
				const brokenFs = {
					open: fs.open,
					close: fs.close,
					read: (...[fd, buffer, offset, length, position, callback]: TReadArgs) => {
						if (++reads === 2) callback(injected, 0, buffer)
						else fs.read(fd, buffer, offset, length, position, callback)
					}
				}

				// SMALL → 5 reads of 64 KiB, the 2nd one fails. BIG → Expect: 100-continue, no read for ~1 s
				const err = await quick(createReadStream(small, { fs: brokenFs }))

				expect(err).to.equal(injected)
			})

			it('a stream destroyed in the middle of the upload without an error: an Error that says so', async () => {
				hang()
				// 2nd read of SMALL held 300 ms → stream mid-file at 50 ms. BIG fit the socket buffers → stream ended already, race
				// has nothing to catch. destroy during a pending read → 'close' only when the read is back
				let reads = 0
				const slowFs = {
					open: fs.open,
					close: fs.close,
					read: (...[fd, buffer, offset, length, position, callback]: TReadArgs) => {
						if (++reads === 2) setTimeout(() => fs.read(fd, buffer, offset, length, position, callback), 300)
						else fs.read(fd, buffer, offset, length, position, callback)
					}
				}
				const body = createReadStream(small, { fs: slowFs })
				setTimeout(() => body.destroy(), 50)

				const err = await quick(body)

				expect(err.message).to.equal('The file stream was closed before it was read to its end')
			})

			it('no rejection is left unhandled when the request is aborted behind the call', async () => {
				const unhandled: unknown[] = []
				const record = (reason: unknown) => unhandled.push(reason)
				process.on('unhandledRejection', record)

				try {
					await quick(createReadStream(path.join(dir, 'missing.bin')))
					await settled()
					await settled()
				} finally {
					process.off('unhandledRejection', record)
				}

				expect(unhandled).to.deep.equal([])
			})
		})

		describe('a stream that cannot be used', () => {
			it('a stream destroyed before the call: refused at once with nothing sent', async () => {
				const body = createReadStream(file)
				body.destroy()

				const err = await failure(
					putObject(client, { bucket: 'media', key: 'x', body, contentType: 'application/octet-stream' })
				)

				expect(err.message).to.equal('The file stream was destroyed or read to its end before the call')
				expect(fake.requests).to.deep.equal([])
				await closed(body)
			})

			it('the stream of a failed upload given again: refused at once, only the first call sent a request', async () => {
				refuseAll()
				const body = createReadStream(file)
				await failure(putObject(client, { bucket: 'media', key: 'x', body, contentType: 'application/octet-stream' }))

				const started = Date.now()
				const err = await failure(
					putObject(client, { bucket: 'media', key: 'x', body, contentType: 'application/octet-stream' })
				)

				expect(err.message).to.equal('The file stream was destroyed or read to its end before the call')
				expect(Date.now() - started).to.be.lessThan(1_000)
				expect(fake.requests).to.have.length(1)
				await closed(body)
			})
		})

		describe('a file stream that is still opening when the call fails', () => {
			// open of the file held 100 ms, then ENOENT. Call fail first (abort / bad timeoutMs) → destroy hit a stream that is
			// still opening → ENOENT come AFTER the call rejected, own listeners long off. No listener = uncaught exception.
			// Without the delay the open race the 1 ms deadline → which one win is timing
			const lateMissing = () => {
				const slowFs = {
					open: ((target, flags, mode, callback) => {
						setTimeout(() => fs.open(target, flags, mode, callback), 100)
					}) as typeof fs.open,
					close: fs.close,
					read: fs.read
				}
				return createReadStream(path.join(dir, 'missing.bin'), { fs: slowFs })
			}

			// plain listener, not events.once: once() reject on 'error' and would add a listener itself
			const closedPlain = (body: ReturnType<typeof createReadStream>) =>
				new Promise<void>((resolve) => {
					if (body.closed) resolve()
					else body.once('close', () => resolve())
				})

			const cases: [string, { signal?: AbortSignal; timeoutMs?: number }, string][] = [
				['a signal that is aborted already', { signal: AbortSignal.abort() }, 'AbortError'],
				['timeoutMs of 1 ms', { timeoutMs: 1 }, 'AbortError'],
				['a timeoutMs of 0', { timeoutMs: 0 }, 'TypeError'],
				['a timeoutMs of NaN', { timeoutMs: Number.NaN }, 'TypeError']
			]
			for (const [name, limits, errorName] of cases) {
				it(`${name}: the call rejects, and the ENOENT the stream raises afterwards is dropped, not an uncaught exception`, async () => {
					hang()
					const body = lateMissing()
					const probe = captureUncaught()

					try {
						const err = await failure(
							putObject(client, { bucket: 'media', key: 'x', body, contentType: 'application/octet-stream', ...limits })
						)
						expect(err.name).to.equal(errorName)
						// call is over, stream not failed yet → the late error is what is tested
						expect(body.errored).to.equal(null)
						await closedPlain(body)
						await settled()
					} finally {
						probe.restore()
					}

					expect((body.errored as NodeJS.ErrnoException).code).to.equal('ENOENT')
					expect(probe.errors).to.deep.equal([])
					expect(body.destroyed).to.equal(true)
				})
			}
		})

		describe('signal and timeoutMs with a file stream', () => {
			const failedUpload = async (limits: { signal?: AbortSignal; timeoutMs?: number }, body = createReadStream(file)) => {
				const err = await failure(
					putObject(client, { bucket: 'media', key: 'x', body, contentType: 'application/octet-stream', ...limits })
				)
				expect(body.destroyed).to.equal(true)
				expect(listeners(body)).to.deep.equal(ABSORBER_ONLY)
				await closed(body)
				return err as Error & { cause?: unknown }
			}

			it('timeoutMs ends an upload that gets no answer: AbortError, and the stream is destroyed', async () => {
				hang()

				const err = await failedUpload({ timeoutMs: 150 })

				expect(err.name).to.equal('AbortError')
				expect((err.cause as Error).name).to.equal('TimeoutError')
			})

			it('signal ends an upload that gets no answer: AbortError with the reason, and the stream is destroyed', async () => {
				hang()
				const reason = new Error('caller gave up')
				const caller = new AbortController()
				setTimeout(() => caller.abort(reason), 50)

				const err = await failedUpload({ signal: caller.signal })

				expect(err.name).to.equal('AbortError')
				expect(err.cause).to.equal(reason)
			})

			it('a signal that is aborted already: AbortError, nothing sent, the stream is destroyed', async () => {
				const err = await failedUpload({ signal: AbortSignal.abort() })

				expect(err.name).to.equal('AbortError')
				expect(fake.requests).to.deep.equal([])
			})

			it('a timeoutMs that is not valid: TypeError, nothing sent, the stream is destroyed', async () => {
				const err = await failedUpload({ timeoutMs: 0 })

				expect(err).to.be.instanceOf(TypeError)
				expect(err.message).to.equal('Invalid timeoutMs: expected a whole number from 1 to 2147483647')
				expect(fake.requests).to.deep.equal([])
			})

			it('a worked upload inside the deadline stores the whole file', async () => {
				const body = createReadStream(small)

				await putObject(client, {
					bucket: 'media',
					key: 'in-time',
					body,
					contentType: 'application/octet-stream',
					signal: new AbortController().signal,
					timeoutMs: 10_000
				})

				expect(fake.objects.get('media/in-time')?.body.equals(SMALL)).to.equal(true)
				if (!body.closed) await once(body, 'close')
			})
		})
	})

	it('putObject: a refusal with a string or bytes body is rethrown as it is, nothing to destroy', async () => {
		refuseAll()

		for (const body of ['text', new Uint8Array([1, 2, 3])]) {
			const err = await failure(putObject(client, { bucket: 'media', key: 'a', body, contentType: 'text/plain' }))

			expect(err.$metadata?.httpStatusCode).to.equal(403)
		}
	})

	it('headObject: undefined content type stays undefined', async () => {
		fake.objects.set('media/raw', untyped('1234'))

		expect(await headObject(client, { bucket: 'media', key: 'raw' })).to.deep.equal({ size: 4, contentType: undefined })
	})

	it('headObject: 404 → undefined', async () => {
		expect(await headObject(client, { bucket: 'media', key: 'absent' })).to.equal(undefined)
		expect(fake.requests).to.deep.equal(['HEAD media/absent'])
	})

	it('headObject: another refusal is passed on, never read as absent', async () => {
		refuseAll()

		const err = await failure(headObject(client, { bucket: 'media', key: 'a' }))

		expect(err.$metadata?.httpStatusCode).to.equal(403)
	})

	it('headObject: an answer without a size throws', async () => {
		fake.override = (_req, res) => res.writeHead(200, { 'content-type': 'image/webp' }).end()

		const err = await failure(headObject(client, { bucket: 'media', key: 'a' }))

		expect(err.message).to.equal('The storage service did not report the object size')
	})

	it('deleteObject removes the object at bucket/key', async () => {
		fake.objects.set('media/a', untyped('x'))

		await deleteObject(client, { bucket: 'media', key: 'a' })

		expect(fake.objects.size).to.equal(0)
		expect(fake.requests).to.deep.equal(['DELETE media/a'])
	})

	it('deleteObject passes a refusal on', async () => {
		refuseAll()

		const err = await failure(deleteObject(client, { bucket: 'media', key: 'a' }))

		expect(err.$metadata?.httpStatusCode).to.equal(403)
	})
})
