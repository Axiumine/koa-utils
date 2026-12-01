import { expect } from 'chai'

import { createS3Client } from '../../dist/s3/createS3Client.mjs'

const OPTIONS = {
	endpoint: 'https://account.eu.r2.cloudflarestorage.com',
	region: 'auto',
	accessKeyId: 'key-id',
	secretAccessKey: 'key-secret'
}

describe('createS3Client', () => {
	it('carries endpoint, region and credentials', async () => {
		const { config } = createS3Client(OPTIONS)

		const endpoint = await config.endpoint?.()
		expect([endpoint?.protocol, endpoint?.hostname]).to.deep.equal(['https:', 'account.eu.r2.cloudflarestorage.com'])
		expect(await config.region()).to.equal('auto')
		const credentials = await config.credentials()
		expect([credentials.accessKeyId, credentials.secretAccessKey]).to.deep.equal(['key-id', 'key-secret'])
	})

	it('path style by default, off when asked', () => {
		expect(createS3Client(OPTIONS).config.forcePathStyle).to.equal(true)
		expect(createS3Client({ ...OPTIONS, forcePathStyle: false }).config.forcePathStyle).to.equal(false)
	})

	// handler resolves its config async → read the promise it keeps
	const timeoutsOf = async (options: object) => {
		const handler = createS3Client({ ...OPTIONS, ...options }).config.requestHandler as unknown as {
			configProvider: Promise<{ connectionTimeout: number; socketTimeout: number }>
		}
		const { connectionTimeout, socketTimeout } = await handler.configProvider
		return { connectionTimeout, socketTimeout }
	}

	it('timeouts: 10 s to connect and 60 s of silence by default, own values taken', async () => {
		expect(await timeoutsOf({})).to.deep.equal({ connectionTimeout: 10_000, socketTimeout: 60_000 })
		expect(await timeoutsOf({ connectionTimeout: 1, socketTimeout: 2_147_483_647 })).to.deep.equal({
			connectionTimeout: 1,
			socketTimeout: 2_147_483_647
		})
	})

	for (const name of ['connectionTimeout', 'socketTimeout']) {
		it(`${name}: not a whole number of milliseconds a timer takes → TypeError`, () => {
			for (const value of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
				expect(() => createS3Client({ ...OPTIONS, [name]: value })).to.throw(
					TypeError,
					`Invalid ${name}: expected a whole number from 1 to 2147483647`
				)
			}
		})
	}

	it('SECURITY: a misspelt option is refused, never ignored with the default in force', () => {
		for (const key of ['forcePathstyle', 'socketTimout', 'connectionTimeOut', 'accesKeyId', 'requestHandler']) {
			expect(() => createS3Client({ ...OPTIONS, [key]: 1 })).to.throw(TypeError, `Unknown key in options: ${key}`)
		}
	})

	it('every option it reads is known, an explicit undefined included', () => {
		expect(() =>
			createS3Client({ ...OPTIONS, forcePathStyle: undefined, connectionTimeout: undefined, socketTimeout: undefined })
		).not.to.throw()
		expect(() => createS3Client({ ...OPTIONS, forcePathStyle: false, connectionTimeout: 5, socketTimeout: 6 })).not.to.throw()
	})

	it('options that is not an object → TypeError', () => {
		for (const value of [undefined, null, 'https://x', 1]) {
			// invalid options on purpose → cast past IS3ClientOptions
			expect(() => createS3Client(value as never)).to.throw(TypeError, 'Invalid options: expected an object')
		}
	})

	it('checksums only when an operation requires them', async () => {
		const { config } = createS3Client(OPTIONS)

		expect(await config.requestChecksumCalculation()).to.equal('WHEN_REQUIRED')
		expect(await config.responseChecksumValidation()).to.equal('WHEN_REQUIRED')
	})
})
