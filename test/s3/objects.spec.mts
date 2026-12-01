// putObject, headObject, deleteObject: wire details + error paths a real server cannot be forced into.
import { S3Client } from '@aws-sdk/client-s3'
import { expect } from 'chai'
import { once } from 'node:events'
import fs, { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { deleteObject } from '../../dist/s3/deleteObject.mjs'
import { headObject } from '../../dist/s3/headObject.mjs'
import { putObject } from '../../dist/s3/putObject.mjs'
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

		// BIG > stream buffer (64 KiB) → stream not read to end on failure, fd stay open unless destroyed.
		// BIG >= 2 MiB → SDK send Expect: 100-continue + own agent not kept alive → conn closed with answer.
		// SMALL < 2 MiB → default client keep conn alive
		beforeEach(() => {
			dir = mkdtempSync(path.join(os.tmpdir(), 's3-put-'))
			file = path.join(dir, 'big.bin')
			small = path.join(dir, 'small.bin')
			writeFileSync(file, BIG)
			writeFileSync(small, SMALL)
		})

		afterEach(() => {
			rmSync(dir, { recursive: true, force: true })
		})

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
		})

		it('destroys the file stream when the connection is cut', async () => {
			fake.override = (req) => req.socket.destroy()
			const body = createReadStream(file)

			const err = await failure(
				putObject(client, { bucket: 'media', key: 'big', body, contentType: 'application/octet-stream' })
			)

			expect(err).to.be.instanceOf(Error)
			expect(body.destroyed).to.equal(true)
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

		it('leaves the stream of a worked upload to the caller when the connection closes with the answer', async () => {
			// BIG → conn closed with answer, EOF read held → pipe broken → stream never end. Residual, documented → caller
			// destroy it. Call must not: kept-alive conn need the stream end (test above)
			const { fs: heldFs, release } = holdEof()
			const body = createReadStream(file, { fs: heldFs })

			await putObject(client, { bucket: 'media', key: 'held-big', body, contentType: 'application/octet-stream' })

			expect(body.destroyed).to.equal(false)
			release()
			body.destroy()
			if (!body.closed) await once(body, 'close')
			expect(fake.objects.get('media/held-big')?.body.equals(BIG)).to.equal(true)
		})

		it('leaves the stream to the caller when a service answers 2xx before it read the body', async () => {
			// BIG → Expect: 100-continue. 200 in place of 100 Continue → call succeed. Success → call must not destroy stream
			// (caller own it). Read state of stream = SDK detail, never assert it
			fake.override = (_req, res) => res.writeHead(200).end()
			const body = createReadStream(file)

			await putObject(client, { bucket: 'media', key: 'early', body, contentType: 'application/octet-stream' })

			expect(body.destroyed).to.equal(false)
			body.destroy()
			if (!body.closed) await once(body, 'close')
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
