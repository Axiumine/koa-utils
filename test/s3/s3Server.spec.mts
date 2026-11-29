/**
 * Same specs vs fake (default) or real S3-compatible server:
 * `S3_TEST_ENDPOINT`, `S3_TEST_BUCKET` (must exist), `S3_TEST_ACCESS_KEY_ID`, `S3_TEST_SECRET_ACCESS_KEY`,
 * `S3_TEST_REGION` (default `auto`). Presigned URL refusals need signature check → real server only, skipped on fake.
 */
import { expect } from 'chai'
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { deleteObject } from '../../dist/s3/deleteObject.mjs'
import { getObjectToFile } from '../../dist/s3/getObjectToFile.mjs'
import { headObject } from '../../dist/s3/headObject.mjs'
import { presignPutUrl } from '../../dist/s3/presignPutUrl.mjs'
import { putObject } from '../../dist/s3/putObject.mjs'
import { S3ObjectTooLargeError } from '../../dist/s3/S3ObjectTooLargeError.mjs'
import { IFakeS3, startFakeS3 } from '../helpers/fakeS3.mjs'

const REAL = process.env['S3_TEST_ENDPOINT']
const BUCKET = process.env['S3_TEST_BUCKET'] ?? 'bucket'
const TYPE = 'model/gltf-binary'

describe(`s3 round trip — ${REAL ? 'real server' : 'in-memory server'}`, () => {
	let fake: IFakeS3 | undefined
	let client: ReturnType<typeof createS3Client>
	let dir: string
	const keys: string[] = []

	const newKey = (name: string) => {
		const key = `koa-utils-test/${randomUUID()}/${name}`
		keys.push(key)
		return key
	}

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	before(async () => {
		if (!REAL) fake = await startFakeS3()
		client = createS3Client({
			endpoint: REAL ?? fake?.endpoint ?? '',
			region: process.env['S3_TEST_REGION'] ?? 'auto',
			accessKeyId: process.env['S3_TEST_ACCESS_KEY_ID'] ?? 'test',
			secretAccessKey: process.env['S3_TEST_SECRET_ACCESS_KEY'] ?? 'test'
		})
		dir = mkdtempSync(path.join(os.tmpdir(), 's3-roundtrip-'))
	})

	after(async () => {
		for (const key of keys) await deleteObject(client, { bucket: BUCKET, key })
		client.destroy()
		await fake?.stop()
		rmSync(dir, { recursive: true, force: true })
	})

	it('put → head → get → delete: bytes, size and content type come back', async () => {
		// space + non-ASCII in the key → signing and path encoding exercised
		const key = newKey('a model é.glb')
		const body = randomBytes(300_000)

		await putObject(client, { bucket: BUCKET, key, body, contentType: TYPE, cacheControl: 'max-age=60' })

		expect(await headObject(client, { bucket: BUCKET, key })).to.deep.equal({ size: body.length, contentType: TYPE })
		const filePath = path.join(dir, 'down.glb')
		const got = await getObjectToFile(client, { bucket: BUCKET, key, filePath, maxBytes: body.length })
		expect(got).to.deep.equal({ size: body.length, contentType: TYPE })
		expect(readFileSync(filePath).equals(body)).to.equal(true)

		await deleteObject(client, { bucket: BUCKET, key })
		expect(await headObject(client, { bucket: BUCKET, key })).to.equal(undefined)
	})

	it('a file stream is accepted as the body', async () => {
		const key = newKey('stream.bin')
		const source = path.join(dir, 'source.bin')
		writeFileSync(source, randomBytes(200_000))

		await putObject(client, { bucket: BUCKET, key, body: createReadStream(source), contentType: TYPE })

		const filePath = path.join(dir, 'stream-down.bin')
		await getObjectToFile(client, { bucket: BUCKET, key, filePath, maxBytes: 200_000 })
		expect(readFileSync(filePath).equals(readFileSync(source))).to.equal(true)
	})

	it('past maxBytes → S3ObjectTooLargeError, no file', async () => {
		const key = newKey('big.bin')
		await putObject(client, { bucket: BUCKET, key, body: randomBytes(1000), contentType: TYPE })
		const filePath = path.join(dir, 'big.bin')

		const err = await failure(getObjectToFile(client, { bucket: BUCKET, key, filePath, maxBytes: 999 }))

		expect(err).to.be.instanceOf(S3ObjectTooLargeError)
		expect(existsSync(filePath)).to.equal(false)
	})

	it('a missing key: get rejects with NoSuchKey, no file', async () => {
		const filePath = path.join(dir, 'absent.bin')

		const err = await failure(
			getObjectToFile(client, { bucket: BUCKET, key: newKey('absent'), filePath, maxBytes: 10 })
		)

		expect(err.name).to.equal('NoSuchKey')
		expect(existsSync(filePath)).to.equal(false)
	})

	it('deleting a missing key is not an error', async () => {
		await deleteObject(client, { bucket: BUCKET, key: newKey('never-there') })
	})

	describe('presigned PUT', () => {
		const body = Buffer.from('0123456789')

		before(function () {
			if (!REAL) this.skip()
		})

		const sign = (key: string) =>
			presignPutUrl(client, { bucket: BUCKET, key, contentType: TYPE, contentLength: body.length, expiresIn: 60 })

		const put = async (url: string, sent: Buffer, contentType: string) =>
			(await fetch(url, { method: 'PUT', body: new Uint8Array(sent), headers: { 'content-type': contentType } })).status

		it('the signed type and length are accepted', async () => {
			const key = newKey('presigned.glb')

			expect(await put(await sign(key), body, TYPE)).to.equal(200)
			expect(await headObject(client, { bucket: BUCKET, key })).to.deep.equal({ size: 10, contentType: TYPE })
		})

		it('another content type is refused and stores nothing', async () => {
			const key = newKey('wrong-type.glb')

			expect(await put(await sign(key), body, 'text/html')).to.equal(403)
			expect(await headObject(client, { bucket: BUCKET, key })).to.equal(undefined)
		})

		for (const [name, sent] of [
			['longer', Buffer.from('0123456789X')],
			['shorter', Buffer.from('012345678')]
		] as const) {
			it(`a ${name} body is refused and stores nothing`, async () => {
				const key = newKey(`wrong-length-${name}.glb`)

				expect(await put(await sign(key), sent, TYPE)).to.equal(403)
				expect(await headObject(client, { bucket: BUCKET, key })).to.equal(undefined)
			})
		}
	})
})
