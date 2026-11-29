// rewritePdf: what leaves a PDF + what stays. Real mupdf, in this thread.
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { rewritePdf } from '@private/pdf/rewritePdf.mjs'
import { expect } from 'chai'

import type { IReEncodePdfOptions } from '../../../dist/files/reEncodePdf.mjs'
import {
	dumpPdf,
	newImagePdf,
	newLoadedPdf,
	newPlainPdf,
	openPdf,
	pageImage,
	pagePixels,
	pageText,
	PDF_MARKERS,
	saveCopy,
	TPdfCategory,
	VISIBLE_TEXT
} from '../../helpers/pdfFixtures.mjs'

const CATEGORIES: TPdfCategory[] = [
	'javaScript',
	'actions',
	'embeddedFiles',
	'multimedia',
	'metadata',
	'links',
	'forms',
	'annotations'
]
const DEFAULT_ON: TPdfCategory[] = ['javaScript', 'actions', 'embeddedFiles', 'multimedia', 'metadata']

const only = (...on: TPdfCategory[]) => Object.fromEntries(CATEGORIES.map((name) => [name, on.includes(name)]))

const survivors = (dump: string) => Object.keys(PDF_MARKERS).filter((marker) => dump.includes(marker))

const expected = (stripped: TPdfCategory[]) =>
	Object.entries(PDF_MARKERS)
		.filter(([, removedBy]) => !removedBy.some((name) => stripped.includes(name)))
		.map(([marker]) => marker)

describe('rewritePdf', () => {
	const rewrite = async (bytes: Uint8Array, options: IReEncodePdfOptions = {}) =>
		Buffer.from(await rewritePdf(bytes, resolvePdfOptions(options).strip))

	const failure = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	it('the fixture holds every marker', () => {
		expect(survivors(dumpPdf(saveCopy(newLoadedPdf())))).to.deep.equal(Object.keys(PDF_MARKERS))
	})

	it('by default removes scripts, actions, files, media and metadata, keeps links, forms and comments', async () => {
		const out = await rewrite(saveCopy(newLoadedPdf()))

		expect(survivors(dumpPdf(out))).to.deep.equal(expected(DEFAULT_ON))
	})

	it('with every category off removes no marker', async () => {
		const out = await rewrite(saveCopy(newLoadedPdf()), { strip: only() })

		expect(survivors(dumpPdf(out))).to.deep.equal(Object.keys(PDF_MARKERS))
	})

	for (const category of CATEGORIES) {
		it(`strip.${category} alone removes its own content and nothing else`, async () => {
			const out = await rewrite(saveCopy(newLoadedPdf()), { strip: only(category) })

			expect(survivors(dumpPdf(out))).to.deep.equal(expected([category]))
		})
	}

	it('a category set to undefined keeps its default', async () => {
		const out = await rewrite(saveCopy(newLoadedPdf()), { strip: { javaScript: undefined, links: true } })

		expect(survivors(dumpPdf(out))).to.deep.equal(expected([...DEFAULT_ON, 'links']))
	})

	it('with everything stripped the jump inside the document and the text stay', async () => {
		const out = await rewrite(saveCopy(newLoadedPdf()), { strip: only(...CATEGORIES) })

		expect(survivors(dumpPdf(out))).to.deep.equal([])
		expect(dumpPdf(out)).to.include('/S/GoTo/D')
		expect(pageText(out)).to.equal(VISIBLE_TEXT)
	})

	it('empties a removed annotation that something else still references', async () => {
		const doc = newLoadedPdf()
		const annots = doc.findPage(0).get('Annots')
		const kept: unknown[] = []
		for (let at = 0; at < annots.length; at++) kept.push(annots.get(at))
		doc.getTrailer().get('Root').put('Kept', kept)
		const out = await rewrite(saveCopy(doc), { strip: only('multimedia', 'annotations') })

		const left = survivors(dumpPdf(out))
		expect(left).to.not.include('SECRET-MEDIA')
		expect(left).to.not.include('SECRET-COMMENT')
		expect(left).to.include('SECRET-ATTACHED')
	})

	// entries w/o dictionary (list among them) + page w/o Annots + annotation w/o Subtype
	it('copes with odd annotation lists', async () => {
		const doc = newPlainPdf()
		doc.insertPage(-1, doc.addPage([0, 0, 10, 10], 0, {}, ''))
		doc.findPage(0).put('Annots', [null, 7, [1, 2], doc.addObject({ Type: 'Annot', Contents: doc.newString('NO-SUBTYPE') })])
		const out = await rewrite(saveCopy(doc), { strip: { annotations: true } })

		expect(openPdf(out).countPages()).to.equal(2)
		expect(openPdf(out).findPage(0).get('Annots').length).to.equal(0)
		expect(dumpPdf(out)).to.not.include('NO-SUBTYPE')
	})

	it('removes an action that sits in an object only the trailer references', async () => {
		const doc = newPlainPdf()
		doc.getTrailer().put('Info', doc.addObject({ A: { S: 'Launch', F: doc.newString('SECRET-LAUNCH') } }))
		const out = await rewrite(saveCopy(doc), { strip: { metadata: false } })

		expect(dumpPdf(out)).to.not.include('SECRET-LAUNCH')
	})

	// direct dictionary in trailer = no object number → reached by trailer walk only, MuPDF keep it on save
	it('cleans a dictionary written directly in the trailer', async () => {
		const doc = newPlainPdf()
		doc.getTrailer().put('Info', { JS: doc.newString('SECRET-DIRECT-JS') })
		const out = await rewrite(saveCopy(doc), { strip: { metadata: false } })

		expect(dumpPdf(out)).to.include('/Info')
		expect(dumpPdf(out)).to.not.include('SECRET-DIRECT-JS')
	})

	const documentActions = [
		'GoToR',
		'GoToE',
		'GoToDp',
		'Launch',
		'Thread',
		'Sound',
		'Movie',
		'Hide',
		'Named',
		'SubmitForm',
		'ResetForm',
		'ImportData',
		'SetOCGState',
		'SetState',
		'NOP',
		'Rendition',
		'Trans',
		'GoTo3DView',
		'RichMediaExecute'
	]

	for (const kind of documentActions) {
		it(`strip.actions removes a ${kind} action`, async () => {
			const doc = newPlainPdf()
			doc.getTrailer().get('Root').put('OpenAction', { S: kind, T: doc.newString('SECRET-ACTION') })
			const out = await rewrite(saveCopy(doc))

			expect(dumpPdf(out)).to.not.include('SECRET-ACTION')
		})
	}

	for (const subtype of ['Screen', 'Movie', 'Sound', '3D', 'RichMedia']) {
		it(`strip.multimedia removes a ${subtype} annotation`, async () => {
			const doc = newPlainPdf()
			doc.findPage(0).put('Annots', [doc.addObject({ Subtype: subtype, Contents: doc.newString('SECRET-MEDIA') })])
			const out = await rewrite(saveCopy(doc), { strip: { annotations: false } })

			expect(dumpPdf(out)).to.not.include('SECRET-MEDIA')
		})
	}

	it('writes a new file: bytes after the end of the old one are gone', async () => {
		const out = await rewrite(Buffer.concat([saveCopy(newPlainPdf()), Buffer.from('\nTRAILING-PAYLOAD\n')]))

		expect(out.toString('latin1')).to.not.include('TRAILING-PAYLOAD')
	})

	it('keeps no earlier version of an incrementally saved file', async () => {
		const first = newPlainPdf()
		first.getTrailer().get('Root').put('Old', first.addObject({ Note: first.newString('EARLIER-VERSION') }))
		const second = openPdf(saveCopy(first))
		second.getTrailer().get('Root').delete('Old')
		const incremental = saveCopy(second, 'incremental')
		expect(incremental.toString('latin1')).to.include('EARLIER-VERSION')

		const out = await rewrite(incremental, { strip: only() })

		expect(out.toString('latin1')).to.not.include('EARLIER-VERSION')
		expect(dumpPdf(out)).to.not.include('EARLIER-VERSION')
	})

	// objects w/o stream → packed + compressed → no bloat. Version ≥ 1.5, object streams need it.
	// MuPDF `objstms` pack unreferenced objects too → removal specs above = guard for the 2nd save
	it('packs objects into object streams, so the file does not grow', async () => {
		const doc = newPlainPdf()
		const root = doc.getTrailer().get('Root')
		for (let at = 0; at < 200; at++) root.put(`Kept${at}`, doc.addObject({ Note: doc.newString(`value ${at}`) }))
		const packed = saveCopy(doc, 'compress,objstms')

		const out = await rewrite(packed, { strip: only() })

		expect(out.toString('latin1')).to.include('/ObjStm')
		expect(out.toString('latin1', 0, 8)).to.match(/^%PDF-1\.[5-7]$/)
		expect(out.length).to.be.lessThan(packed.length * 1.1)
		expect(dumpPdf(out)).to.include('value 199')
		expect(pageText(out)).to.equal(VISIBLE_TEXT)
	})

	it('removes the encryption of a file that opens without a password', async () => {
		const encrypted = saveCopy(newPlainPdf(), 'encrypt=aes-256,owner-password=owner')
		expect(encrypted.toString('latin1')).to.include('/Encrypt')

		const out = await rewrite(encrypted)

		expect(out.toString('latin1')).to.not.include('/Encrypt')
		expect(pageText(out)).to.equal(VISIBLE_TEXT)
	})

	// MuPDF `deduplicate` merge objects once loaded → text broke on a real file
	it('merges no objects, equal ones included', async () => {
		const doc = newPlainPdf()
		const root = doc.getTrailer().get('Root')
		root.put('First', doc.addObject({ Note: doc.newString('twin') }))
		root.put('Second', doc.addObject({ Note: doc.newString('twin') }))

		const out = await rewrite(saveCopy(doc))

		const catalog = openPdf(out).getTrailer().get('Root')
		expect(catalog.get('First').asIndirect()).to.not.equal(catalog.get('Second').asIndirect())
	})

	// MuPDF `clean` / `sanitize` rewrite content → pages of real files rendered different
	it('leaves page content as it was written', async () => {
		const content = 'q   1 0 0 1 0 0 cm\n% note\nQ Q q'
		const doc = newPlainPdf()
		doc.findPage(0).put('Contents', doc.addStream(content, {}))

		const out = await rewrite(saveCopy(doc))

		const saved = openPdf(out).findPage(0).get('Contents').readStream().asUint8Array()
		expect(Buffer.from(saved).toString('latin1')).to.equal(content)
	})

	// Regression guard. MuPDF `garbage=compact` renumbers the objects, and while it does so it copies every object that has
	// more than one reference and whose dictionary holds a reference; the copy loses its stream. `mupdf` 1.28.6 leaves one
	// reference too many on each object handed to JavaScript, so an image with a soft mask left the file whenever none of
	// `javaScript`, `embeddedFiles` and `metadata` was stripped. The save must not renumber.
	const imageCases: [string, IReEncodePdfOptions][] = [
		['the default', {}],
		['every category off', { strip: only() }]
	]
	for (const [name, options] of imageCases) {
		it(`keeps an image whose dictionary holds a reference, with ${name}`, async () => {
			const bytes = saveCopy(newImagePdf())
			expect(pageImage(bytes).get('SMask').isIndirect()).to.equal(true)

			const out = await rewrite(bytes, options)

			expect(pageImage(out).isStream()).to.equal(true)
			expect(pagePixels(out).equals(pagePixels(bytes))).to.equal(true)
		})
	}

	// view of WASM memory → whole heap cloned out of the worker
	it('answers bytes of its own, not a view into the memory of mupdf', async () => {
		const out = await rewritePdf(saveCopy(newPlainPdf()), resolvePdfOptions({}).strip)

		expect(out.buffer.byteLength).to.equal(out.byteLength)
	})

	it('leaves the bytes it was given alone', async () => {
		const bytes = saveCopy(newLoadedPdf())
		const copy = Buffer.from(bytes)

		await rewrite(bytes)

		expect(bytes.equals(copy)).to.equal(true)
	})

	const refused = [
		{
			name: 'a password protected file',
			bytes: () => saveCopy(newPlainPdf(), 'encrypt=aes-256,user-password=user,owner-password=owner'),
			message: 'The PDF is password protected'
		},
		{
			name: 'a file without pages',
			bytes: () =>
				Buffer.from(
					'%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
				),
			message: 'The PDF has no pages'
		},
		{ name: 'a file that is no PDF', bytes: () => Buffer.from('this is not a pdf'), message: 'no objects found' },
		{
			name: 'a file with 100 000 nested arrays',
			bytes: () =>
				Buffer.from(
					`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R/X ${'['.repeat(100000)}${']'.repeat(100000)}>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF`
				),
			message: 'The PDF has no pages'
		}
	]

	for (const { name, bytes, message } of refused) {
		it(`refuses ${name} and keeps working`, async () => {
			const err = await failure(rewrite(bytes()))

			expect(err.message).to.equal(message)
			expect(pageText(await rewrite(saveCopy(newPlainPdf())))).to.equal(VISIBLE_TEXT)
		})
	}
})
