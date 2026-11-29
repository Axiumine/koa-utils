// putObject, headObject, deleteObject: wire details + error paths a real server cannot be forced into.
import { expect } from 'chai'
import { PassThrough, Readable } from 'node:stream'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'
import { deleteObject } from '../../dist/s3/deleteObject.mjs'
import { headObject } from '../../dist/s3/headObject.mjs'
import { putObject } from '../../dist/s3/putObject.mjs'
import { IFakeObject, IFakeS3, startFakeS3 } from '../helpers/fakeS3.mjs'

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
