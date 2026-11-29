// presignPutUrl: what get signed. Server-side refusal = test/s3/s3Server.spec.mts vs real server.
import { expect } from 'chai'
import sinon from 'sinon'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { presignPutUrl } from '../../dist/s3/presignPutUrl.mjs'

const INPUT = { bucket: 'media', key: 'up/model.glb', contentType: 'model/gltf-binary', contentLength: 1234, expiresIn: 300 }

describe('s3 presignPutUrl', () => {
	const client = createS3Client({
		endpoint: 'https://account.r2.cloudflarestorage.com',
		region: 'auto',
		accessKeyId: 'key-id',
		secretAccessKey: 'key-secret'
	})

	after(() => client.destroy())

	afterEach(() => sinon.restore())

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	it('signs content-type and content-length, with the life asked for', async () => {
		const url = new URL(await presignPutUrl(client, INPUT))

		expect(url.pathname).to.equal('/media/up/model.glb')
		expect(url.searchParams.get('X-Amz-SignedHeaders')).to.equal('content-length;content-type;host')
		expect(url.searchParams.get('X-Amz-Expires')).to.equal('300')
		expect(url.searchParams.get('X-Amz-Signature')).to.match(/^[0-9a-f]{64}$/)
	})

	it('carries no checksum of an empty body', async () => {
		const url = new URL(await presignPutUrl(client, INPUT))

		expect([...url.searchParams.keys()].filter((name) => /checksum/i.test(name))).to.deep.equal([])
	})

	it('the signature changes with the content type and with the length', async () => {
		// signing time frozen → only the input can move the signature
		sinon.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date'] })
		const signature = async (over: Partial<typeof INPUT>) =>
			new URL(await presignPutUrl(client, { ...INPUT, ...over })).searchParams.get('X-Amz-Signature')
		const base = await signature({})

		expect(await signature({})).to.equal(base)
		expect(await signature({ contentType: 'text/html' })).to.not.equal(base)
		expect(await signature({ contentLength: 1235 })).to.not.equal(base)
	})

	it('accepts the longest life of 7 days', async () => {
		const url = new URL(await presignPutUrl(client, { ...INPUT, expiresIn: 604_800 }))

		expect(url.searchParams.get('X-Amz-Expires')).to.equal('604800')
	})

	const wrong = [
		{ over: { contentType: '' }, message: 'Invalid contentType: expected a non-empty string' },
		{ over: { contentLength: 0 }, message: `Invalid contentLength: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}` },
		{ over: { contentLength: Number.NaN }, message: `Invalid contentLength: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}` },
		{ over: { expiresIn: 0 }, message: 'Invalid expiresIn: expected a whole number from 1 to 604800' },
		{ over: { expiresIn: 604_801 }, message: 'Invalid expiresIn: expected a whole number from 1 to 604800' }
	]

	for (const { over, message } of wrong) {
		it(`${JSON.stringify(over)} → TypeError`, async () => {
			const err = await failure(presignPutUrl(client, { ...INPUT, ...over }))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(message)
		})
	}
})
