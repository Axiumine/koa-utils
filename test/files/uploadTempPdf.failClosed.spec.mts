// uploadTempPdf fail closed. Real fs, stubbed clamd verdict. Temp folder fixed → stored path read off scanFile arg.
import { expect } from 'chai'
import NodeClam from 'clamscan'
import { createReadStream, existsSync, mkdtempSync, promises as fsp, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sinon from 'sinon'

import { initClamScan } from '../../dist/files/scanVirus.mjs'
import { uploadTempPdf } from '../../dist/files/uploadTempPdf.mjs'
import { VirusScanError } from '../../dist/files/VirusScanError.mjs'
import { ISentryProbe, startSentryProbe } from '../helpers/sentryProbeS2.mjs'

describe('uploadTempPdf — fail closed', () => {
	let dir: string
	let source: string
	let probe: ISentryProbe
	let scanFile: sinon.SinonStub

	const upload = (filename = 'document.pdf') =>
		Promise.resolve({
			createReadStream: () => createReadStream(source),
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
})
