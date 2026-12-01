// uploadTempPdf fail closed. Real fs, stubbed clamd verdict. Temp folder fixed → stored path read off scanFile arg.
import { expect } from 'chai'
import NodeClam from 'clamscan'
import { createReadStream, existsSync, mkdtempSync, promises as fsp, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sinon from 'sinon'

import { initClamScan } from '../../dist/files/scanVirus.mjs'
import { uploadTempPdf } from '../../dist/files/uploadTempPdf.mjs'
import { VirusScanError } from '../../dist/files/VirusScanError.mjs'
import { dumpPdf, newLoadedPdf, newPlainPdf, saveCopy } from '../helpers/pdfFixtures.mjs'
import { ISentryProbe, startSentryProbe } from '../helpers/sentryProbeS2.mjs'
import { newXrefBombPdf } from '../helpers/xrefBombPdf.mjs'

describe('uploadTempPdf — fail closed', () => {
	let dir: string
	let source: string
	let probe: ISentryProbe
	let scanFile: sinon.SinonStub
	let read: boolean

	const upload = (filename = 'document.pdf') =>
		Promise.resolve({
			createReadStream: () => {
				read = true
				return createReadStream(source)
			},
			filename,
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

	const storedPath = () => scanFile.firstCall.args[0] as string

	beforeEach(async () => {
		probe = await startSentryProbe()
		sinon.stub(console, 'info')
		sinon.stub(console, 'error')
		scanFile = sinon.stub().resolves({ isInfected: false, viruses: [] })
		sinon.stub(NodeClam.prototype, 'init').resolves({ scanFile } as unknown as NodeClam)
		await initClamScan()
		dir = mkdtempSync(path.join(os.tmpdir(), 'upload-pdf-'))
		source = path.join(dir, 'source.pdf')
		writeFileSync(source, '%PDF-1.4\n%%EOF\n')
		read = false
	})

	afterEach(async () => {
		await probe.stop()
		sinon.restore()
		if (scanFile.called) rmSync(storedPath(), { force: true })
		rmSync(dir, { recursive: true, force: true })
	})

	it('a clean verdict returns the stored file, left in place', async () => {
		const result = await uploadTempPdf(upload())

		expect(result).to.deep.equal({ ext: 'pdf', tempFile: storedPath() })
		expect(existsSync(result.tempFile)).to.equal(true)
	})

	it('an infected file is refused with VIRUS_FOUND and deleted', async () => {
		scanFile.resolves({ isInfected: true, viruses: ['Eicar-Test-Signature'] })

		const err = await failure(uploadTempPdf(upload()))

		expect(err).to.be.instanceOf(VirusScanError)
		expect((err as VirusScanError).code).to.equal('VIRUS_FOUND')
		expect((err as VirusScanError).viruses).to.deep.equal(['Eicar-Test-Signature'])
		expect(existsSync(storedPath())).to.equal(false)
	})

	const unscanned = [
		{ name: 'the scan fails', arrange: () => scanFile.rejects(new Error('connect ECONNREFUSED')) },
		{ name: 'ClamAV gives no verdict', arrange: () => scanFile.resolves({ isInfected: null, viruses: [] }) }
	]

	for (const { name, arrange } of unscanned) {
		it(`${name} → refused with SCAN_FAILED and deleted`, async () => {
			arrange()

			const err = await failure(uploadTempPdf(upload()))

			expect(err).to.be.instanceOf(VirusScanError)
			expect((err as VirusScanError).code).to.equal('SCAN_FAILED')
			expect(existsSync(storedPath())).to.equal(false)
		})
	}

	it('a failed clean-up is reported to Sentry and does not replace the refusal', async () => {
		scanFile.resolves({ isInfected: true, viruses: [] })
		sinon.stub(fsp, 'rm').rejects(new Error('EBUSY: rm failed'))

		const err = await failure(uploadTempPdf(upload()))
		await probe.flush()

		expect(err).to.be.instanceOf(VirusScanError)
		expect(probe.texts().filter((text) => text === 'EBUSY: rm failed')).to.have.lengthOf(1)
	})

	// validator delete the file itself → our clean-up find nothing
	it('a file already removed by a validator reports no clean-up failure', async () => {
		const err = await failure(uploadTempPdf(upload('document.txt')))
		await probe.flush()

		expect(err.message).to.equal('Error storing pdf')
		expect(probe.texts().filter((text) => text.includes('ENOENT'))).to.deep.equal([])
	})

	it('without reEncode the returned file holds the uploaded bytes', async () => {
		writeFileSync(source, saveCopy(newLoadedPdf()))

		for (const options of [undefined, {}, { reEncode: false }, { reEncode: undefined }]) {
			const result = await uploadTempPdf(upload(), options)

			expect(readFileSync(result.tempFile).equals(readFileSync(source))).to.equal(true)
			rmSync(result.tempFile)
		}
	})

	it('reEncode true strips the defaults and scans the new file too', async () => {
		writeFileSync(source, saveCopy(newLoadedPdf()))

		const result = await uploadTempPdf(upload(), { reEncode: true })

		const dump = dumpPdf(readFileSync(result.tempFile))
		expect(dump).to.not.include('SECRET-DOC-JS')
		expect(dump).to.not.include('SECRET-JS-URI')
		expect(dump).to.include('secret-link.example')
		expect(scanFile.args).to.deep.equal([[result.tempFile], [result.tempFile]])
	})

	it('reEncode.strip chooses what goes', async () => {
		writeFileSync(source, saveCopy(newLoadedPdf()))

		const result = await uploadTempPdf(upload(), { reEncode: { strip: { javaScript: false, links: true } } })

		const dump = dumpPdf(readFileSync(result.tempFile))
		expect(dump).to.include('SECRET-DOC-JS')
		expect(dump).to.not.include('secret-link.example')
	})

	it('a second scan that finds a virus refuses and deletes the re-encoded file', async () => {
		writeFileSync(source, saveCopy(newPlainPdf()))
		scanFile.onSecondCall().resolves({ isInfected: true, viruses: ['Late-Signature'] })

		const err = await failure(uploadTempPdf(upload(), { reEncode: true }))

		expect((err as VirusScanError).viruses).to.deep.equal(['Late-Signature'])
		expect(existsSync(storedPath())).to.equal(false)
	})

	it('an infected upload is refused before it is re-encoded', async () => {
		writeFileSync(source, saveCopy(newPlainPdf()))
		scanFile.resolves({ isInfected: true, viruses: [] })

		await failure(uploadTempPdf(upload(), { reEncode: true }))

		expect(scanFile.callCount).to.equal(1)
	})

	it('a file that cannot be re-encoded is refused and deleted', async () => {
		writeFileSync(source, saveCopy(newPlainPdf(), 'encrypt=aes-256,user-password=u,owner-password=o'))

		const err = await failure(uploadTempPdf(upload(), { reEncode: true }))

		expect(err.message).to.equal('Error storing pdf')
		expect(existsSync(storedPath())).to.equal(false)
	})

	it('SECURITY: a file that declares more objects than its size allows is refused and deleted', async () => {
		writeFileSync(source, newXrefBombPdf(1_000_000))

		const err = await failure(uploadTempPdf(upload(), { reEncode: true }))

		expect(err.message).to.equal('Error storing pdf')
		expect(existsSync(storedPath())).to.equal(false)
	})

	const wrong: { options: unknown; message: string }[] = [
		{ options: { strip: { links: true } }, message: 'Unknown key in options: strip' },
		{ options: { reEncode: { links: true } }, message: 'Unknown key in reEncode: links' },
		{ options: { reEncode: { timeout: 0 } }, message: 'Invalid reEncode.timeout: expected a whole number from 1 to 2147483647' },
		{ options: { reEncode: { strip: { link: true } } }, message: 'Unknown key in strip: link' },
		{ options: { reEncode: 'yes' }, message: 'Invalid reEncode: expected an object' },
		{ options: { reEncode: null }, message: 'Invalid reEncode: expected an object' },
		{ options: null, message: 'Invalid options: expected an object' }
	]

	for (const { options, message } of wrong) {
		it(`${JSON.stringify(options)} → TypeError before the upload is read`, async () => {
			const err = await failure(uploadTempPdf(upload(), options as never))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal(message)
			expect(read).to.equal(false)
		})
	}
})
