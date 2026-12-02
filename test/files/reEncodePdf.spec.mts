// reEncodePdf: file in, file out, work done in a worker. Content rules: test/private/pdf/rewritePdf.spec.mts.
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os, { availableParallelism } from 'node:os'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'

import { reEncodePdf } from '../../dist/files/reEncodePdf.mjs'
import { newAnnotationPdf } from '../helpers/annotationPdf.mjs'
import { newClassicPdf } from '../helpers/classicPdf.mjs'
import { newObjectDensePdf } from '../helpers/objectDensePdf.mjs'
import { dumpPdf, newLoadedPdf, newPlainPdf, pageText, saveCopy, VISIBLE_TEXT } from '../helpers/pdfFixtures.mjs'
import { newObjectStreamPdf } from '../helpers/objectStreamPdf.mjs'
import { newXrefBombPdf } from '../helpers/xrefBombPdf.mjs'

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

	// list reach the worker through its data: real thread, no stand-in
	it('SECURITY: removes an address whose scheme is not on linkSchemes, in the thread', async () => {
		writeFileSync(file, saveCopy(newLoadedPdf()))

		await reEncodePdf(file, { linkSchemes: ['mailto'] })

		const dump = dumpPdf(readFileSync(file))
		expect(dump).to.not.include('secret-link.example')
		expect(dump).to.not.include('SECRET-JS-URI')
	})

	it('keeps the address of a scheme that linkSchemes names, in the thread', async () => {
		writeFileSync(file, saveCopy(newLoadedPdf()))

		await reEncodePdf(file, { linkSchemes: ['https'] })

		expect(dumpPdf(readFileSync(file))).to.include('secret-link.example')
	})

	it('refuses linkSchemes that is not a list of schemes before the file is read, and leaves the file', async () => {
		writeFileSync(file, saveCopy(newLoadedPdf()))
		const before = readFileSync(file)

		const err = await failure(reEncodePdf(file, { linkSchemes: 'https' as never }))

		expect(err).to.be.instanceOf(TypeError)
		expect(err.message).to.equal('Invalid reEncode.linkSchemes: expected a list of schemes in lower case, such as "https"')
		expect(readFileSync(file).equals(before)).to.equal(true)
		expect(workers).to.equal(0)
	})

	// own thread per call → event loop free + WASM memory gone with the thread
	it('does each file in a worker thread of its own', async () => {
		for (let call = 0; call < 2; call++) {
			writeFileSync(file, saveCopy(newPlainPdf()))
			await reEncodePdf(file)
		}

		expect(workers).to.equal(2)
	})

	// 'worker' event hand over the thread at start → limits read from the thread, not from a stub
	it('starts each thread with a limit of 256 MB on its heap of JavaScript', async () => {
		const seen: (number | undefined)[] = []
		const read = (worker: Worker) => {
			seen.push(worker.resourceLimits?.maxOldGenerationSizeMb)
		}
		process.on('worker', read)
		writeFileSync(file, saveCopy(newPlainPdf()))

		try {
			await reEncodePdf(file)
		} finally {
			process.off('worker', read)
		}

		expect(seen).to.deep.equal([256])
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

	// 1 000 000 declared: 4 KB file cost ~0.5 GB in thread w/o check. 8 000 000 declared cost 2.6 GB
	it('SECURITY: a file that declares more objects than its size allows is refused and left as it was', async () => {
		const original = newXrefBombPdf(1_000_000)
		writeFileSync(file, original)

		const err = await failure(reEncodePdf(file))

		expect(err.message).to.equal('The PDF declares too many objects')
		expect(readFileSync(file).equals(original)).to.equal(true)
	})

	// 8 000 000 declared = 256 MB table → MuPDF in the worker ask for more memory than the thread may grow by
	it('SECURITY: a file that makes MuPDF ask for gigabytes is refused in the worker and left as it was', async () => {
		const original = newXrefBombPdf(8_000_000)
		writeFileSync(file, original)

		const err = await failure(reEncodePdf(file))

		expect(err.message).to.equal('The PDF needs too much memory')
		expect(readFileSync(file).equals(original)).to.equal(true)
		expect(workers).to.equal(1)
	})

	// MuPDF parse the whole object at once, before the walk counts a value: 8 000 000 dicts of 4 bytes = 32 MB of text in 40 KB.
	// Fresh thread → fresh module: the memory it has is what the limit counts from
	it('SECURITY: an object that holds millions of dictionaries is refused in the worker and the file is left as it was', async () => {
		const original = newObjectStreamPdf(`[${'<<>>'.repeat(8_000_000)}]`)
		expect(original.length).to.be.below(100_000)
		writeFileSync(file, original)

		const err = await failure(reEncodePdf(file))

		expect(err.message).to.equal('The PDF needs too much memory')
		expect(readFileSync(file).equals(original)).to.equal(true)
	})

	// 50 000 annots = 1.4 MB, ~100 MB WASM. Fresh thread → fresh module → growth counted from zero.
	// Far below heap limit of thread: refuse this kind from ~100 000 annots on
	it('a dense file that the limits let in is not refused for its memory, and keeps its annotations', async () => {
		writeFileSync(file, newAnnotationPdf(50_000))

		await reEncodePdf(file)

		const out = new mupdf.PDFDocument(readFileSync(file))
		expect(out.countPages()).to.equal(1)
		expect(out.findPage(0).get('Annots').length).to.equal(50_000)
	})

	// 495 000 objs = 497 483 in table (limit 500 000), 6 MB, 377 MiB WASM growth. Flat 128 MiB + 32 B/byte = 313 MiB → refused.
	// Budget with 1 KiB per allowed obj → in. Fresh thread → growth counted from zero
	it('a file at the limit of objects, which a flat budget would refuse, is not refused for its memory', async () => {
		writeFileSync(file, newObjectDensePdf(495_000))

		await reEncodePdf(file)

		const out = new mupdf.PDFDocument(readFileSync(file))
		expect(out.getTrailer().get('Root').get('Extra').length).to.equal(495_000)
	}).timeout(60_000)

	// dict of 200 000 keys cleared key by key = 32 s = whole 30 s timeout → 4 files of 2 MB hold every slot. Time not asserted: `delete`
	// calls counted in `rewritePdf.spec.mts`
	it('SECURITY: an action of 200 000 keys is refused in the worker, and the file is left as it was', async () => {
		const keys = Array.from({ length: 200_000 }, (_, at) => `/K${at} 1`).join(' ')
		const original = newClassicPdf({
			1: '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>',
			2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
			3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
			4: `<< /S /JavaScript /JS (x) ${keys} >>`
		})
		writeFileSync(file, original)

		const err = await failure(reEncodePdf(file))

		expect(err.message).to.equal('The PDF holds too many values')
		expect(readFileSync(file).equals(original)).to.equal(true)
	})

	// obj 5 bad offset → MuPDF rebuild the table when load pass read it, before any rule removed obj 4 action. Pin the property
	it('SECURITY: removes the JavaScript of a file whose table MuPDF rebuilds while the objects are read', async () => {
		writeFileSync(
			file,
			newClassicPdf(
				{
					1: '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>',
					2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
					3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
					4: '<< /S /JavaScript /JS (SECRET-JS) >>',
					5: '<< /Foo /Bar >>'
				},
				{ broken: [5] }
			)
		)

		await reEncodePdf(file)

		const out = readFileSync(file)
		expect(new mupdf.PDFDocument(out).countPages()).to.equal(1)
		expect(dumpPdf(out)).to.not.include('SECRET-JS')
	})

	it('a wrong option → TypeError before the file is read or a worker starts', async () => {
		const err = await failure(reEncodePdf(path.join(dir, 'absent.pdf'), { strip: { link: true } } as never))

		expect(err).to.be.instanceOf(TypeError)
		expect(err.message).to.equal('Unknown key in strip: link')
		expect(workers).to.equal(0)
	})
})
