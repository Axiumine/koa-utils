// uploadTempPdf options tempDir + maxFileSize. Real fs, stubbed clamd verdict.
import { expect } from 'chai'
import NodeClam from 'clamscan'
import { createReadStream, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sinon from 'sinon'

import { initClamScan } from '../../dist/files/scanVirus.mjs'
import { uploadTempPdf } from '../../dist/files/uploadTempPdf.mjs'
import { newPlainPdf, saveCopy } from '../helpers/pdfFixtures.mjs'

describe('uploadTempPdf — options', () => {
	let dir: string
	let tempDir: string
	let source: string
	let size: number
	let read: boolean
	let logged: sinon.SinonStub

	const upload = () =>
		Promise.resolve({
			createReadStream: () => {
				read = true
				return createReadStream(source)
			},
			filename: 'document.pdf',
			mimetype: 'application/pdf',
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

	beforeEach(async () => {
		sinon.stub(console, 'info')
		logged = sinon.stub(console, 'error')
		const scanFile = sinon.stub().resolves({ isInfected: false, viruses: [] })
		sinon.stub(NodeClam.prototype, 'init').resolves({ scanFile } as unknown as NodeClam)
		await initClamScan()
		dir = mkdtempSync(path.join(os.tmpdir(), 'upload-pdf-options-'))
		tempDir = mkdtempSync(path.join(dir, 'temp-'))
		source = path.join(dir, 'source.pdf')
		const bytes = saveCopy(newPlainPdf())
		size = bytes.length
		writeFileSync(source, bytes)
		read = false
	})

	afterEach(() => {
		sinon.restore()
		rmSync(dir, { recursive: true, force: true })
	})

	it('writes into /tmp without tempDir', async () => {
		const result = await uploadTempPdf(upload())

		expect(path.dirname(result.tempFile)).to.equal('/tmp')
		rmSync(result.tempFile)
	})

	for (const reEncode of [false, true]) {
		it(`writes into tempDir, reEncode ${String(reEncode)}`, async () => {
			const result = await uploadTempPdf(upload(), { tempDir, reEncode })

			expect(path.dirname(result.tempFile)).to.equal(tempDir)
			expect(readdirSync(tempDir)).to.deep.equal([path.basename(result.tempFile)])
		})
	}

	it('maxFileSize: exactly the limit passes, one byte over is refused and leaves nothing in tempDir', async () => {
		const result = await uploadTempPdf(upload(), { tempDir, maxFileSize: size })
		rmSync(result.tempFile)

		const err = await failure(uploadTempPdf(upload(), { tempDir, maxFileSize: size - 1 }))

		expect(err.message).to.equal('Error storing pdf')
		expect((logged.lastCall.args[1] as Error).message).to.equal(`File size exceeds the limit of ${size - 1} bytes`)
		expect(readdirSync(tempDir)).to.deep.equal([])
	})

	const range = `expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`
	const misused = [
		{ options: { tempDir: '' }, message: 'Invalid tempDir: expected the path of a folder' },
		{ options: { tempDir: 5 }, message: 'Invalid tempDir: expected the path of a folder' },
		{ options: { maxFileSize: 0 }, message: `Invalid maxFileSize: ${range}` },
		{ options: { maxFileSize: 1.5 }, message: `Invalid maxFileSize: ${range}` },
		{ options: { tmpDir: '/x' }, message: 'Unknown key in options: tmpDir' },
		{ options: { maxFilesize: 1 }, message: 'Unknown key in options: maxFilesize' },
		{ options: { mode: 0o600 }, message: 'Unknown key in options: mode' },
		{ options: { tempMode: 0 }, message: 'Invalid tempMode: expected a whole number from 1 to 511' },
		{ options: { tempMode: 0o1000 }, message: 'Invalid tempMode: expected a whole number from 1 to 511' },
		{ options: { tempMode: 1.5 }, message: 'Invalid tempMode: expected a whole number from 1 to 511' },
		{ options: { tempMode: Number.NaN }, message: 'Invalid tempMode: expected a whole number from 1 to 511' },
		// owner = this process: reads the stored file, and `reEncode` writes it again → needs 0o600. Same rule as `uploadTempImage`
		...[0o444, 0o400, 0o200, 0o440, 0o1].map((tempMode) => ({
			options: { tempMode },
			message: 'Invalid tempMode: the owner needs read and write access, so the mode must include 0o600'
		})),
		{ options: { reEncode: { maxWaiting: 0 } }, message: `Invalid reEncode.maxWaiting: ${range}` },
		{
			options: { reEncode: { linkSchemes: ['HTTPS'] } },
			message: 'Invalid reEncode.linkSchemes: expected a list of schemes in lower case, such as "https"'
		}
	]

	for (const { options, message } of misused) {
		it(`${JSON.stringify(options)} → TypeError before the upload is read`, async () => {
			const err = await failure(uploadTempPdf(upload(), options as object))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(message)
			expect(read).to.equal(false)
			expect(logged.called).to.equal(false)
		})
	}

	describe('tempMode', () => {
		let umask: number

		beforeEach(() => {
			umask = process.umask(0o002)
		})

		afterEach(() => {
			process.umask(umask)
		})

		const modeOf = (file: string) => (statSync(file).mode & 0o777).toString(8)

		// re-encode rewrites in place (writeFile on the stored path) → keeps the mode of the stored file
		for (const reEncode of [false, true]) {
			it(`SECURITY: tempMode 0o600 gives the file that mode, reEncode ${String(reEncode)}`, async () => {
				const result = await uploadTempPdf(upload(), { tempDir, tempMode: 0o600, reEncode })

				expect(modeOf(result.tempFile)).to.equal('600')
			})
		}

		it('no tempMode: the default of Node.js, 0o666 minus the umask', async () => {
			const result = await uploadTempPdf(upload(), { tempDir })

			expect(modeOf(result.tempFile)).to.equal('664')
		})
	})
})
