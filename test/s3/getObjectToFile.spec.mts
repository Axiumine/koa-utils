// getObjectToFile cap + clean-up, driven by crafted answers: no length, lying length, cut transfer.
import { expect } from 'chai'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import sinon from 'sinon'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { getObjectToFile } from '../../dist/s3/getObjectToFile.mjs'
import { S3ObjectTooLargeError } from '../../dist/s3/S3ObjectTooLargeError.mjs'
import { IFakeS3, startFakeS3 } from '../helpers/fakeS3.mjs'

describe('s3 getObjectToFile', () => {
	let fake: IFakeS3
	let client: ReturnType<typeof createS3Client>
	let dir: string
	let filePath: string

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error & { code?: string }
		}
		return expect.fail('expected a rejection')
	}

	const get = (maxBytes: number, target = filePath) =>
		getObjectToFile(client, { bucket: 'media', key: 'model.glb', filePath: target, maxBytes })

	// answer left open: resolve when the client drop the connection → body destroyed
	const answerAndHold = (write: (res: http.ServerResponse) => void) =>
		new Promise<void>((dropped) => {
			fake.override = (_req, res) => {
				res.on('close', () => dropped())
				write(res)
			}
		})

	beforeEach(async () => {
		fake = await startFakeS3()
		client = createS3Client({ endpoint: fake.endpoint, region: 'auto', accessKeyId: 'test', secretAccessKey: 'test' })
		fake.objects.set('media/model.glb', {
			body: Buffer.from('0123456789'),
			contentType: 'model/gltf-binary',
			cacheControl: undefined
		})
		dir = mkdtempSync(path.join(os.tmpdir(), 's3-get-'))
		filePath = path.join(dir, 'model.glb')
	})

	afterEach(async () => {
		client.destroy()
		await fake.stop()
		rmSync(dir, { recursive: true, force: true })
	})

	it('writes the object and returns size and content type; exactly maxBytes passes', async () => {
		expect(await get(10)).to.deep.equal({ size: 10, contentType: 'model/gltf-binary' })
		expect(readFileSync(filePath, 'utf8')).to.equal('0123456789')
	})

	it('replaces a file that exists', async () => {
		writeFileSync(filePath, 'a much longer content than the object has')

		await get(100)

		expect(readFileSync(filePath, 'utf8')).to.equal('0123456789')
	})

	it('the body it destroys keeps a silent error listener, so an error the body emits later does not reach the process', async () => {
		// stand-in for the SDK body. Pipeline take its own listeners off at the end → bare destroy() leave a later 'error'
		// emit with no listener = uncaught exception. destroyed alone proves nothing: pipeline destroy it too
		const body = new PassThrough()
		body.end('0123456789')
		const send = sinon.stub(client, 'send').resolves({ Body: body, ContentLength: 10, ContentType: 'text/plain' } as never)

		try {
			expect(await get(100)).to.deep.equal({ size: 10, contentType: 'text/plain' })
		} finally {
			send.restore()
		}

		expect(body.destroyed).to.equal(true)
		expect(() => body.emit('error', new Error('late'))).to.not.throw()
	})

	it('a reported size over the limit stops before the file is touched', async () => {
		writeFileSync(filePath, 'previous')

		const err = await failure(get(9))

		expect(err).to.be.instanceOf(S3ObjectTooLargeError)
		expect(err.name).to.equal('S3ObjectTooLargeError')
		expect(err.message).to.equal('Object size exceeds the limit of 9 bytes')
		expect((err as unknown as S3ObjectTooLargeError).maxBytes).to.equal(9)
		expect(readFileSync(filePath, 'utf8')).to.equal('previous')
	})

	it('a reported size over the limit drops the connection', async () => {
		const dropped = answerAndHold((res) => {
			res.writeHead(200, { 'content-length': 1000 })
			res.write('x')
		})

		expect(await failure(get(10))).to.be.instanceOf(S3ObjectTooLargeError)
		await dropped
	})

	it('no reported size: the bytes are counted, the transfer stops past the limit and the file is removed', async () => {
		// no content-length → chunked, never ended: only the byte count can stop it
		const dropped = answerAndHold((res) => {
			res.writeHead(200)
			res.write('012345')
			res.write('678901')
		})

		const err = await failure(get(11))

		expect(err).to.be.instanceOf(S3ObjectTooLargeError)
		expect(existsSync(filePath)).to.equal(false)
		await dropped
	})

	it('no reported size within the limit is written whole', async () => {
		fake.override = (_req, res) => {
			res.writeHead(200)
			res.write('012345')
			res.end('67890')
		}

		expect(await get(11)).to.deep.equal({ size: 11, contentType: undefined })
		expect(readFileSync(filePath, 'utf8')).to.equal('01234567890')
	})

	it('a transfer cut short leaves no file', async () => {
		fake.override = (_req, res) => {
			res.writeHead(200, { 'content-length': 10 })
			res.write('0123', () => res.destroy())
		}

		await failure(get(10))

		expect(existsSync(filePath)).to.equal(false)
	})

	it('a file already gone when the transfer fails does not hide why it failed', async () => {
		fake.override = (_req, res) => {
			res.writeHead(200, { 'content-length': 10 })
			res.write('0123')
			// file opened by the call → remove it first, cut the transfer after
			const timer = setInterval(() => {
				if (!existsSync(filePath)) return
				clearInterval(timer)
				rmSync(filePath)
				res.destroy()
			}, 5)
		}

		const err = await failure(get(10))

		expect(err.code).to.not.equal('ENOENT')
	})

	// silent service → socketTimeout ends it, no pending call, no file
	for (const [name, write] of [
		['stalls in the middle of the body', (res: http.ServerResponse) => res.writeHead(200, { 'content-length': 10 }).write('0123')],
		['never answers', () => {}]
	] as const) {
		it(`a service that ${name} → TimeoutError, no file`, async () => {
			client.destroy()
			client = createS3Client({
				endpoint: fake.endpoint,
				region: 'auto',
				accessKeyId: 'test',
				secretAccessKey: 'test',
				socketTimeout: 200
			})
			fake.override = (_req, res) => void write(res)

			const err = await failure(get(10))

			expect(err.name).to.equal('TimeoutError')
			expect(existsSync(filePath)).to.equal(false)
		})
	}

	it('a folder that does not exist → ENOENT, connection dropped', async () => {
		const dropped = answerAndHold((res) => {
			res.writeHead(200, { 'content-length': 10 })
			res.write('0')
		})

		const err = await failure(get(10, path.join(dir, 'missing', 'model.glb')))

		expect(err.code).to.equal('ENOENT')
		await dropped
	})

	for (const maxBytes of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
		it(`maxBytes ${maxBytes} → TypeError, no request`, async () => {
			const err = await failure(get(maxBytes))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(`Invalid maxBytes: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`)
			expect(fake.requests).to.deep.equal([])
		})
	}
})
