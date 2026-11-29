// reEncodePdf: file in, file out, work done in a worker. Content rules: test/private/pdf/rewritePdf.spec.mts.
import { expect } from 'chai'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os, { availableParallelism } from 'node:os'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'

import { reEncodePdf } from '../../dist/files/reEncodePdf.mjs'
import { dumpPdf, newLoadedPdf, newPlainPdf, pageText, saveCopy, VISIBLE_TEXT } from '../helpers/pdfFixtures.mjs'

describe('reEncodePdf', () => {
	let dir: string
	let file: string
	let workers: number

	const countWorker = () => {
		workers++
	}

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'reencode-pdf-'))
		file = path.join(dir, 'document.pdf')
		workers = 0
		process.on('worker', countWorker)
	})

	afterEach(() => {
		process.off('worker', countWorker)
		rmSync(dir, { recursive: true, force: true })
	})

	it('rewrites the file in place with the default removals and resolves its path', async () => {
		writeFileSync(file, saveCopy(newLoadedPdf()))

		const result = await reEncodePdf(file)

		expect(result).to.equal(file)
		const out = readFileSync(file)
		expect(pageText(out)).to.equal(VISIBLE_TEXT)
		expect(dumpPdf(out)).to.not.include('SECRET-DOC-JS')
		expect(dumpPdf(out)).to.include('secret-link.example')
	})

	it('removes what strip says', async () => {
		writeFileSync(file, saveCopy(newLoadedPdf()))

		await reEncodePdf(file, { strip: { javaScript: false, links: true } })

		const dump = dumpPdf(readFileSync(file))
		expect(dump).to.include('SECRET-DOC-JS')
		expect(dump).to.not.include('secret-link.example')
	})

	// own thread per call → event loop free + WASM memory gone with the thread
	it('does each file in a worker thread of its own', async () => {
		for (let call = 0; call < 2; call++) {
			writeFileSync(file, saveCopy(newPlainPdf()))
			await reEncodePdf(file)
		}

		expect(workers).to.equal(2)
	})

	// 'exit' listener of the module runs first, this one before the next call starts
	it('runs at most four threads at once, one per core on a smaller machine', async () => {
		let running = 0
		let peak = 0
		const watch = (worker: Worker) => {
			peak = Math.max(peak, ++running)
			worker.once('exit', () => {
				running--
			})
		}
		const files = Array.from({ length: 12 }, (_, at) => path.join(dir, `${at}.pdf`))
		for (const name of files) writeFileSync(name, saveCopy(newPlainPdf()))
		process.on('worker', watch)
		try {
			await Promise.all(files.map((name) => reEncodePdf(name)))
		} finally {
			process.off('worker', watch)
		}

		expect(peak).to.equal(Math.min(4, availableParallelism()))
		expect(workers).to.equal(12)
	})

	// all places taken + line of 1 full → next call refused, no thread, file untouched
	it('refuses at once a call that finds maxWaiting calls already waiting', async () => {
		const places = Math.min(4, availableParallelism())
		const original = saveCopy(newLoadedPdf())
		const files = Array.from({ length: places + 2 }, (_, at) => path.join(dir, `${at}.pdf`))
		for (const name of files) writeFileSync(name, original)

		const runs = await Promise.allSettled(files.map((name) => reEncodePdf(name, { maxWaiting: 1 })))

		expect(runs.map((run) => run.status)).to.deep.equal([...Array<string>(places + 1).fill('fulfilled'), 'rejected'])
		expect(runs.at(-1)).to.have.nested.property('reason.message', 'Too many PDF files are waiting to be re-encoded')
		expect(readFileSync(files.at(-1) as string).equals(original)).to.equal(true)
		expect(workers).to.equal(places + 1)
	})

	it('a file that takes longer than timeout is refused and left as it was', async () => {
		const original = saveCopy(newLoadedPdf())
		writeFileSync(file, original)

		const err = await failure(reEncodePdf(file, { timeout: 1 }))

		expect(err.message).to.equal('The worker gave no result in 1 ms')
		expect(readFileSync(file).equals(original)).to.equal(true)
	})

	it('a file it cannot write again is refused and left as it was', async () => {
		const original = saveCopy(newPlainPdf(), 'encrypt=aes-256,user-password=user,owner-password=owner')
		writeFileSync(file, original)

		const err = await failure(reEncodePdf(file))

		expect(err.message).to.equal('The PDF is password protected')
		expect(readFileSync(file).equals(original)).to.equal(true)
	})

	it('a wrong option → TypeError before the file is read or a worker starts', async () => {
		const err = await failure(reEncodePdf(path.join(dir, 'absent.pdf'), { strip: { link: true } } as never))

		expect(err).to.be.instanceOf(TypeError)
		expect(err.message).to.equal('Unknown key in strip: link')
		expect(workers).to.equal(0)
	})
})
