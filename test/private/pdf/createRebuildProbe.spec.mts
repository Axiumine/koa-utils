// createRebuildProbe: mark in catalog, gone once MuPDF rebuild xref table. Real mupdf, real damaged files.
import { createRebuildProbe } from '@private/pdf/createRebuildProbe.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import type { PDFDocument, PDFObject } from 'mupdf'
import sinon from 'sinon'

import { newClassicPdf } from '../../helpers/classicPdf.mjs'
import { newObjectStreamPdf } from '../../helpers/objectStreamPdf.mjs'

const OBJECTS = {
	1: '<< /Type /Catalog /Pages 2 0 R >>',
	2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
	3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
	4: '<< /Foo /Bar >>',
	5: '<< /Foo /Baz >>'
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

describe('createRebuildProbe', () => {
	afterEach(() => {
		sinon.restore()
	})

	const keysOf = (object: PDFObject) => {
		const keys: string[] = []
		object.forEach((_value, key) => keys.push(String(key)))
		return keys.sort()
	}
	const catalogOf = (document: PDFDocument) => document.getTrailer().get('Root')
	const readAll = (document: PDFDocument) => {
		for (let number = 1; number < document.countObjects(); number++) document.newIndirect(number).resolve()
	}
	// obj 5 bad offset → MuPDF rebuild at first read of it, not at open
	const damaged = () => new mupdf.PDFDocument(newClassicPdf(OBJECTS, { broken: [5] }))

	it('tells that the table was not rebuilt, after every object was read', () => {
		const document = new mupdf.PDFDocument(newClassicPdf(OBJECTS))
		const wasRebuilt = createRebuildProbe(document)

		readAll(document)

		expect(document.wasRepaired()).to.equal(false)
		expect(wasRebuilt()).to.equal(false)
	})

	it('SECURITY: tells that the table was rebuilt, after MuPDF read an object whose offset is wrong', () => {
		const document = damaged()
		expect(document.wasRepaired()).to.equal(false)
		const wasRebuilt = createRebuildProbe(document)

		readAll(document)

		expect(document.wasRepaired()).to.equal(true)
		expect(wasRebuilt()).to.equal(true)
	})

	it('tells that a table rebuilt before the probe was made was not rebuilt since', () => {
		const document = damaged()
		readAll(document)
		expect(document.wasRepaired()).to.equal(true)
		const wasRebuilt = createRebuildProbe(document)

		readAll(document)

		expect(wasRebuilt()).to.equal(false)
	})

	// first version put the mark in the trailer → `getTrailer()` of xref stream file answer a copy each call → mark lost → always "rebuilt"
	it('tells that the table was not rebuilt in a file with a cross-reference stream', () => {
		const document = new mupdf.PDFDocument(newObjectStreamPdf('[1 1 1]'))
		const wasRebuilt = createRebuildProbe(document)

		readAll(document)

		expect(wasRebuilt()).to.equal(false)
	})

	for (const [name, make] of [
		['not rebuilt', () => new mupdf.PDFDocument(newClassicPdf(OBJECTS))],
		['rebuilt', damaged]
	] as const) {
		it(`takes the mark off the catalog when the table was ${name}`, () => {
			const document = make()
			const before = keysOf(catalogOf(document))
			const wasRebuilt = createRebuildProbe(document)
			expect(keysOf(catalogOf(document))).to.have.length(before.length + 1)
			readAll(document)

			wasRebuilt()

			expect(keysOf(catalogOf(document))).to.deep.equal(before)
		})
	}

	describe('the mark', () => {
		// last `put` on catalog = the mark: key + value read back from the spies
		const marked = () => {
			const put = sinon.spy(mupdf.PDFObject.prototype, 'put')
			const newString = sinon.spy(mupdf.PDFDocument.prototype, 'newString')
			const document = new mupdf.PDFDocument(newClassicPdf(OBJECTS))
			const wasRebuilt = createRebuildProbe(document)
			const key = put.lastCall.args[0] as string
			const token = newString.lastCall.args[0]
			return { document, wasRebuilt, key, token }
		}

		it('has a key and a value that are no PDF name or string a file would hold: an UUID each', () => {
			const { key, token } = marked()

			expect(key).to.match(UUID)
			expect(token).to.match(UUID)
			expect(key).to.not.equal(token)
		})

		it('SECURITY: is made up again for each probe: no file can hold it, and one probe never reads the mark of another', () => {
			const first = marked()
			sinon.restore()
			const second = marked()

			expect(first.key).to.not.equal(second.key)
			expect(first.token).to.not.equal(second.token)
		})

		it('SECURITY: counts as lost when the value is another string', () => {
			const { document, wasRebuilt, key } = marked()

			catalogOf(document).put(key, document.newString('forged'))

			expect(wasRebuilt()).to.equal(true)
		})

		it('SECURITY: counts as lost when the value is not a string', () => {
			const { document, wasRebuilt, key } = marked()

			catalogOf(document).put(key, 5)

			expect(wasRebuilt()).to.equal(true)
		})

		it('counts as lost when the entry is gone', () => {
			const { document, wasRebuilt, key } = marked()

			catalogOf(document).delete(key)

			expect(wasRebuilt()).to.equal(true)
		})

		it('counts as kept when the value is the one it was made with', () => {
			const { document, wasRebuilt, key, token } = marked()

			catalogOf(document).put(key, document.newString(token))

			expect(wasRebuilt()).to.equal(false)
		})
	})
})
