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

	it('checksums only when an operation requires them', async () => {
		const { config } = createS3Client(OPTIONS)

		expect(await config.requestChecksumCalculation()).to.equal('WHEN_REQUIRED')
		expect(await config.responseChecksumValidation()).to.equal('WHEN_REQUIRED')
	})
})
