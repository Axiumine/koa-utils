// uploadTempImage options + clean-up. Real sharp, real fs in a private dir, stubbed clamd verdict.
import { expect } from 'chai'
import NodeClam from 'clamscan'
import {
	createReadStream,
	existsSync,
	mkdtempSync,
	promises as fsp,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import sinon from 'sinon'

import { initClamScan } from '../../dist/files/scanVirus.mjs'
import { uploadTempImage } from '../../dist/files/uploadTempImage.mjs'
import { ISentryProbe, startSentryProbe } from '../helpers/sentryProbeS2.mjs'

const SIDE = 48

describe('uploadTempImage — options and clean-up', () => {
	let dir: string
	let tempDir: string
	let source: string
	let read: boolean
	let probe: ISentryProbe

	const upload = () =>
		Promise.resolve({
			createReadStream: () => {
				read = true
				return createReadStream(source)
			},
			filename: 'logo.png',
			mimetype: 'image/png',
			encoding: '7bit'
		})

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	const rawPixels = async (file: string) => (await sharp(file).removeAlpha().raw().toBuffer()).toString('base64')

	beforeEach(async () => {
		probe = await startSentryProbe()
		sinon.stub(console, 'info')
		sinon.stub(console, 'error')
		sinon
			.stub(NodeClam.prototype, 'init')
			.resolves({ scanFile: sinon.stub().resolves({ isInfected: false, viruses: [] }) } as unknown as NodeClam)
		await initClamScan()
		read = false
		// dot in the dir name → only the last extension may be swapped when the output path is built
		dir = mkdtempSync(path.join(os.tmpdir(), 'upload.opts.'))
		tempDir = mkdtempSync(path.join(dir, 'tmp.dir-'))
		source = path.join(dir, 'source.png')
		await sharp({
			create: {
				width: SIDE,
				height: SIDE,
				channels: 3,
				background: { r: 128, g: 128, b: 128 },
				noise: { type: 'gaussian', mean: 128, sigma: 60 }
			}
		})
			.png()
			.toFile(source)
	})

	afterEach(async () => {
		await probe.stop()
		sinon.restore()
		rmSync(dir, { recursive: true, force: true })
	})

	it('tempDir holds the result and nothing else', async () => {
		const result = await uploadTempImage(upload(), { tempDir })

		expect(path.dirname(result.tempFile)).to.equal(tempDir)
		expect(readdirSync(tempDir)).to.deep.equal([path.basename(result.tempFile)])
	})

	it('default WebP is lossless: decoded pixels identical to the upload', async () => {
		const result = await uploadTempImage(upload(), { tempDir })

		expect(await rawPixels(result.tempFile)).to.equal(await rawPixels(source))
	})

	it('webp.lossless false → lossy output, webp.quality honoured', async () => {
		const high = await uploadTempImage(upload(), { tempDir, webp: { lossless: false, quality: 95 } })
		const low = await uploadTempImage(upload(), { tempDir, webp: { lossless: false, quality: 10 } })

		expect(await rawPixels(high.tempFile)).to.not.equal(await rawPixels(source))
		expect(statSync(low.tempFile).size).to.be.lessThan(statSync(high.tempFile).size)
	})

	it('webp.quality alone makes the output lossy, and the quality counts', async () => {
		const high = await uploadTempImage(upload(), { tempDir, webp: { quality: 95 } })
		const low = await uploadTempImage(upload(), { tempDir, webp: { quality: 10 } })

		expect(await rawPixels(high.tempFile)).to.not.equal(await rawPixels(source))
		expect(statSync(low.tempFile).size).to.be.lessThan(statSync(high.tempFile).size)
	})

	for (const webp of [{}, { quality: 10, lossless: true }, { lossless: true }]) {
		it(`webp ${JSON.stringify(webp)} keeps the output lossless`, async () => {
			const result = await uploadTempImage(upload(), { tempDir, webp })

			expect(await rawPixels(result.tempFile)).to.equal(await rawPixels(source))
		})
	}

	const misused = [
		{ options: { tmpDir: '/x' }, message: 'Unknown key in options: tmpDir' },
		{ options: { maxFilesize: 10 }, message: 'Unknown key in options: maxFilesize' },
		{ options: { webp: { qualty: 10 } }, message: 'Unknown key in webp: qualty' },
		{ options: { webp: null }, message: 'Invalid webp: expected an object' },
		{ options: { tempDir: '' }, message: 'Invalid tempDir: expected the path of a folder' },
		{ options: { tempDir: 5 }, message: 'Invalid tempDir: expected the path of a folder' }
	]

	for (const { options, message } of misused) {
		it(`${JSON.stringify(options)} → TypeError before the upload is read`, async () => {
			const err = await failure(uploadTempImage(upload(), options as object))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(message)
			expect(read).to.equal(false)
		})
	}

	it('maxFileSize: the exact size passes', async () => {
		const size = readFileSync(source).length

		const result = await uploadTempImage(upload(), { tempDir, maxFileSize: size })

		expect(result.ext).to.equal('webp')
	})

	it('maxFileSize: one byte over is refused and leaves nothing in tempDir', async () => {
		const size = readFileSync(source).length

		const err = await failure(uploadTempImage(upload(), { tempDir, maxFileSize: size - 1 }))

		expect(err.message).to.equal('Error storing image')
		expect(readdirSync(tempDir)).to.deep.equal([])
	})

	it('maxPixels: the exact pixel count passes', async () => {
		const result = await uploadTempImage(upload(), { tempDir, maxPixels: SIDE * SIDE })

		expect(result.ext).to.equal('webp')
	})

	it('maxPixels: one pixel over is refused and leaves nothing in tempDir', async () => {
		const err = await failure(uploadTempImage(upload(), { tempDir, maxPixels: SIDE * SIDE - 1 }))

		expect(err.message).to.equal('Error storing image')
		expect(readdirSync(tempDir)).to.deep.equal([])
	})

	it('a refused upload without extension removes nothing outside tempDir', async () => {
		// path a regex crossing "/" would build from the dot in the tempDir name
		const bystander = path.join(dir, 'tmp.webp')
		writeFileSync(bystander, 'not ours')
		const nameless = upload().then((file) => ({ ...file, filename: 'logo' }))

		await failure(uploadTempImage(nameless, { tempDir }))

		expect(existsSync(bystander)).to.equal(true)
		expect(readdirSync(tempDir)).to.deep.equal([])
	})

	it('a failure after the re-encode removes both the upload and the WebP', async () => {
		sinon.stub(fsp, 'unlink').rejects(new Error('EACCES: permission denied'))

		const err = await failure(uploadTempImage(upload(), { tempDir }))

		expect(err.message).to.equal('Error storing image')
		expect(readdirSync(tempDir)).to.deep.equal([])
	})

	it('a failed clean-up is reported to Sentry and does not replace the refusal', async () => {
		// new Error per call: Sentry drop a 2nd capture of the same object
		sinon.stub(fsp, 'rm').callsFake(() => Promise.reject(new Error('EBUSY: rm failed')))

		const err = await failure(uploadTempImage(upload(), { tempDir, maxPixels: 1 }))
		await probe.flush()

		expect(err.message).to.equal('Error storing image')
		expect(probe.texts().filter((text) => text === 'EBUSY: rm failed')).to.have.lengthOf(2)
	})

	it('a clean-up that finds no partial WebP reports nothing', async () => {
		await failure(uploadTempImage(upload(), { tempDir, maxPixels: 1 }))
		await probe.flush()

		expect(probe.texts().filter((text) => text.includes('ENOENT'))).to.deep.equal([])
	})

	it('an upload that never arrives is refused without any clean-up', async () => {
		const rm = sinon.spy(fsp, 'rm')

		const err = await failure(uploadTempImage(Promise.reject(new Error('client gone')), { tempDir }))

		expect(err.message).to.equal('Error storing image')
		expect(rm.called).to.equal(false)
	})

	const wrong = [
		{ name: 'maxFileSize', max: Number.MAX_SAFE_INTEGER, options: { maxFileSize: 0 } },
		{ name: 'maxPixels', max: Number.MAX_SAFE_INTEGER, options: { maxPixels: 0 } },
		{ name: 'maxPixels', max: Number.MAX_SAFE_INTEGER, options: { maxPixels: Number.NaN } },
		{ name: 'webp.quality', max: 100, options: { webp: { quality: 101 } } },
		{ name: 'webp.quality', max: 100, options: { webp: { quality: 0 } } }
	]

	for (const { name, max, options } of wrong) {
		it(`${JSON.stringify(options)} (${name}) → TypeError before the upload is read`, async () => {
			const err = await failure(uploadTempImage(upload(), { tempDir, ...options }))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(`Invalid ${name}: expected a whole number from 1 to ${max}`)
			expect(read).to.equal(false)
			expect(readdirSync(tempDir)).to.deep.equal([])
		})
	}

	it('webp.quality 100 and 1 are accepted', async () => {
		for (const quality of [1, 100]) {
			const result = await uploadTempImage(upload(), { tempDir, webp: { lossless: false, quality } })

			expect(result.ext).to.equal('webp')
		}
	})
})
