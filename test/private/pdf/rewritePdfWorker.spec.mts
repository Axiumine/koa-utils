// worker entry run in this thread w/ stand-in port + data. Inside real worker: no coverage, no mutant active →
// entry would stay unchecked by mutation gate. Real thread: test/files/reEncodePdf.spec.mts
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { expect } from 'chai'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import threads from 'node:worker_threads'

import { newPlainPdf, pageText, saveCopy, VISIBLE_TEXT } from '../../helpers/pdfFixtures.mjs'

describe('rewritePdfWorker', () => {
	const real = { parentPort: threads.parentPort, workerData: threads.workerData }

	afterEach(() => {
		Object.assign(threads, real)
		syncBuiltinESMExports()
	})

	it('posts the PDF of its data, written again, to the parent', async () => {
		const posted: Uint8Array[] = []
		const { strip, linkSchemes } = resolvePdfOptions({})
		Object.assign(threads, {
			parentPort: { postMessage: (value: Uint8Array) => posted.push(value) },
			workerData: { bytes: saveCopy(newPlainPdf()), strip, linkSchemes }
		})
		syncBuiltinESMExports()

		// new URL per run: cached module would not run again when Stryker repeat the test in 1 process
		await import(new URL(`../../../dist/private/pdf/rewritePdfWorker.mjs?${randomUUID()}`, import.meta.url).href)

		expect(posted.map((bytes) => pageText(bytes))).to.deep.equal([VISIBLE_TEXT])
	})
})
