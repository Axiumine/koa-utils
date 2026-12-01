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
import os, { availableParallelism } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import sinon from 'sinon'

import { initClamScan } from '../../dist/files/scanVirus.mjs'
import { uploadTempImage } from '../../dist/files/uploadTempImage.mjs'
import { holdReads, until } from '../helpers/holdReads.mjs'
import { ISentryProbe, startSentryProbe } from '../helpers/sentryProbeS2.mjs'

const SIDE = 48

describe('uploadTempImage — options and clean-up', () => {
	let dir: string
	let tempDir: string
	let source: string
	let read: boolean
	let probe: ISentryProbe
	let scanned: number[]
	let release = () => {}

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
		// mode of the stored upload read at scan time: upload is gone after the re-encode
		scanned = []
		sinon.stub(NodeClam.prototype, 'init').resolves({
			scanFile: sinon.stub().callsFake((file: string) => {
				scanned.push(statSync(file).mode & 0o777)
				return Promise.resolve({ isInfected: false, viruses: [] })
			})
		} as unknown as NodeClam)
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
		// parked re-encodes first: the limiter is process-wide, a turn never freed starves every later spec
		release()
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
		{ options: { maxWaitng: 10 }, message: 'Unknown key in options: maxWaitng' },
		{ options: { timeOut: 10 }, message: 'Unknown key in options: timeOut' },
		{ options: { maxOutputByte: 10 }, message: 'Unknown key in options: maxOutputByte' },
		{ options: { mode: 0o600 }, message: 'Unknown key in options: mode' },
		{ options: { allowedExtensions: ['.png'] }, message: 'Unknown key in options: allowedExtensions' },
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

	describe('default pixel limit', () => {
		let overLimit: string

		before(async function () {
			// solid PNG 8192 × 6145 = 8192 px over default limit 50 331 648: under 1 MB, far under size cap
			this.timeout(60000)
			overLimit = path.join(mkdtempSync(path.join(os.tmpdir(), 'upload.over.')), 'over.png')
			await sharp({ create: { width: 8192, height: 6145, channels: 3, background: { r: 200, g: 30, b: 30 } } })
				.png()
				.toFile(overLimit)
		})

		after(() => {
			rmSync(path.dirname(overLimit), { recursive: true, force: true })
		})

		it('SECURITY: an upload over 50 331 648 pixels is refused with no option given and leaves nothing in tempDir', async () => {
			source = overLimit
			expect(statSync(source).size).to.be.lessThan(5 * 1024 * 1024)

			const err = await failure(uploadTempImage(upload(), { tempDir }))

			expect(err.message).to.equal('Error storing image')
			expect(readdirSync(tempDir)).to.deep.equal([])
			// the refusal is the pixel limit, not the size cap or the scan
			const logged = (console.error as sinon.SinonStub).args.map(([, cause]) => (cause as Error).message)
			expect(logged).to.deep.equal(['Error processing the image'])
		})
	})

	// all places parked → maxWaiting of the options refuses the upload that finds the line full
	it('SECURITY: maxWaiting: an upload that finds the line full is refused and leaves no file behind', async () => {
		const places = Math.min(4, availableParallelism())
		const reads = holdReads()
		release = reads.release
		const refusals: Error[] = []
		const runs = Array.from({ length: places + 2 }, () =>
			uploadTempImage(upload(), { tempDir, maxWaiting: 1 }).catch((e: Error) => {
				refusals.push(e)
			})
		)

		await until(() => refusals.length > 0 && reads.started.length === places)
		release()
		await Promise.all(runs)
		await probe.flush()

		expect(refusals.map((e) => e.message)).to.deep.equal(['Error storing image'])
		// limiter refusal → no Sentry event: flood = 1 event per refused call otherwise
		expect(probe.texts()).to.not.include('Too many images are waiting to be re-encoded')
		const logged = (console.error as sinon.SinonStub).args.map(([, cause]) => (cause as Error).message)
		expect(logged).to.deep.equal(['Too many images are waiting to be re-encoded'])
		expect(readdirSync(tempDir)).to.have.lengthOf(places + 1)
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
		{ name: 'maxWaiting', max: Number.MAX_SAFE_INTEGER, options: { maxWaiting: 0 } },
		{ name: 'maxWaiting', max: Number.MAX_SAFE_INTEGER, options: { maxWaiting: Number.NaN } },
		{ name: 'timeout', max: 3_600_000, options: { timeout: 0 } },
		{ name: 'timeout', max: 3_600_000, options: { timeout: 3_600_001 } },
		{ name: 'timeout', max: 3_600_000, options: { timeout: Number.NaN } },
		{ name: 'maxOutputBytes', max: Number.MAX_SAFE_INTEGER, options: { maxOutputBytes: 0 } },
		{ name: 'maxOutputBytes', max: Number.MAX_SAFE_INTEGER, options: { maxOutputBytes: Number.NaN } },
		{ name: 'tempMode', max: 0o777, options: { tempMode: 0 } },
		{ name: 'tempMode', max: 0o777, options: { tempMode: 0o1000 } },
		{ name: 'tempMode', max: 0o777, options: { tempMode: Number.NaN } },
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

	// owner = this process: it reads the stored file (type checks) + writes the WebP. Mode w/o 0o600 → every upload fails after the
	// store, error w/o the option name. Refused before upload is read. 0o640 / 0o600 / 0o666 accepted (specs below).
	for (const tempMode of [0o444, 0o400, 0o200, 0o440, 0o1] as const) {
		it(`SECURITY: tempMode ${tempMode.toString(8)} (owner without read and write) → TypeError naming tempMode, before the upload is read`, async () => {
			const err = await failure(uploadTempImage(upload(), { tempDir, tempMode }))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal('Invalid tempMode: the owner needs read and write access, so the mode must include 0o600')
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

	describe('timeout', () => {
		// spy on prototype of a pipeline: seconds that reach sharp, no clock involved
		const spyTimeout = () => sinon.spy(Object.getPrototypeOf(sharp()) as { timeout: unknown }, 'timeout' as never)

		it('SECURITY: no option → 120 s reach sharp', async () => {
			const spy = spyTimeout()

			await uploadTempImage(upload(), { tempDir })

			expect(spy.args).to.deep.equal([[{ seconds: 120 }]])
		})

		it('an explicit timeout reaches sharp in whole seconds, rounded up', async () => {
			const spy = spyTimeout()

			await uploadTempImage(upload(), { tempDir, timeout: 2001 })

			expect(spy.args).to.deep.equal([[{ seconds: 3 }]])
		})
	})

	describe('maxOutputBytes', () => {
		it('a WebP of exactly the cap passes', async () => {
			const size = statSync((await uploadTempImage(upload(), { tempDir })).tempFile).size

			const result = await uploadTempImage(upload(), { tempDir, maxOutputBytes: size })

			expect(statSync(result.tempFile).size).to.equal(size)
		})

		it('SECURITY: a WebP over the cap is removed with the upload and the upload is refused', async () => {
			// size of the WebP an upload gives, then the folder is empty again
			const first = await uploadTempImage(upload(), { tempDir })
			const size = statSync(first.tempFile).size
			rmSync(first.tempFile)

			const err = await failure(uploadTempImage(upload(), { tempDir, maxOutputBytes: size - 1 }))

			expect(err.message).to.equal('Error storing image')
			expect(readdirSync(tempDir)).to.deep.equal([])
			const logged = (console.error as sinon.SinonStub).args.map(([, cause]) => (cause as Error).message)
			expect(logged).to.deep.equal(['Error processing the image'])
		})
	})

	describe('tempMode', () => {
		let umask: number

		beforeEach(() => {
			umask = process.umask(0o002)
		})

		afterEach(() => {
			process.umask(umask)
		})

		it('SECURITY: the stored upload and the WebP both get the mode', async () => {
			const result = await uploadTempImage(upload(), { tempDir, tempMode: 0o600 })

			expect(scanned.map((mode) => mode.toString(8))).to.deep.equal(['600'])
			expect((statSync(result.tempFile).mode & 0o777).toString(8)).to.equal('600')
			expect(readdirSync(tempDir)).to.deep.equal([path.basename(result.tempFile)])
		})

		it('no mode: the upload gets the default of Node.js, 0o666 minus the umask', async () => {
			await uploadTempImage(upload(), { tempDir })

			expect(scanned.map((mode) => mode.toString(8))).to.deep.equal(['664'])
		})

		it('a refused upload leaves nothing in tempDir, the empty WebP made for the mode included', async () => {
			const err = await failure(uploadTempImage(upload(), { tempDir, tempMode: 0o600, maxPixels: 1 }))

			expect(err.message).to.equal('Error storing image')
			expect(readdirSync(tempDir)).to.deep.equal([])
		})
	})
})
