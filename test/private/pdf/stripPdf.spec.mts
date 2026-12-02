// stripPdf: load pass read every obj before any rule runs. Walk runs again, once, when the probe mark is gone at the end (safeguard). Content rules: rewritePdf.spec.mts. Real mupdf, real damaged files.
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { stripPdf } from '@private/pdf/stripPdf.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import type { PDFDocument } from 'mupdf'
import sinon from 'sinon'

import { newClassicPdf } from '../../helpers/classicPdf.mjs'
import { newMemberPdf } from '../../helpers/memberPdf.mjs'
import { newObjectStreamPdf } from '../../helpers/objectStreamPdf.mjs'

// obj 8 bad offset → MuPDF rebuild table when load pass read it, before any rule removed obj 5-7 content
const OBJECTS = {
	1: '<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>',
	2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
	3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [6 0 R 7 0 R] >>',
	4: '<< /Length 0 >>\nstream\n\nendstream',
	5: '<< /S /JavaScript /JS (SECRET-JS) >>',
	6: '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] /A << /S /URI /URI (javascript:SECRET-URI) >> >>',
	7: '<< /Type /Annot /Subtype /3D /Rect [0 0 1 1] /Contents (SECRET-MEDIA) >>',
	8: '<< /Foo /Bar >>'
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

describe('stripPdf', () => {
	const { strip, linkSchemes } = resolvePdfOptions({})

	afterEach(() => {
		sinon.restore()
	})

	const open = (broken: number[] = []) => {
		const bytes = newClassicPdf(OBJECTS, { broken })
		return { document: new mupdf.PDFDocument(bytes), size: bytes.length }
	}
	const object = (document: PDFDocument, number: number) => document.newIndirect(number).resolve()
	// what the walk leaves in memory: action emptied, address of the link emptied, media annotation unlisted and emptied
	const leftOver = (document: PDFDocument) => ({
		action: object(document, 5).get('S').asName(),
		address: object(document, 6).get('A').get('URI').asString(),
		listed: object(document, 3).get('Annots').length,
		media: object(document, 7).get('Contents').asString()
	})
	const CLEAN = { action: '', address: '', listed: 1, media: '' }
	const DIRTY = { action: 'JavaScript', address: 'javascript:SECRET-URI', listed: 2, media: 'SECRET-MEDIA' }

	it('the fixture holds what the walk removes', () => {
		expect(leftOver(open().document)).to.deep.equal(DIRTY)
	})

	it('removes it from a file whose table is not rebuilt', () => {
		const { document, size } = open()

		stripPdf(document, strip, size, linkSchemes)

		expect(document.wasRepaired()).to.equal(false)
		expect(leftOver(document)).to.deep.equal(CLEAN)
	})

	// obj stream with a broken obj after obj 5: MuPDF load obj 5, fail at obj 7, keep obj 5 → 1st read answer null, 2nd the obj.
	// Pages walk of the old code read it before the loop, by accident
	describe('an object that sits in an object stream MuPDF fails to load to its end', () => {
		const damaged = () => {
			const bytes = newObjectStreamPdf('<< /S /JavaScript /JS (SECRET-JS) >>', { tail: '<< /A [' })
			return { document: new mupdf.PDFDocument(bytes), size: bytes.length }
		}

		it('the fixture answers null to the first read of the object and the object to the second', () => {
			const { document } = damaged()

			expect(document.newIndirect(5).resolve().isNull()).to.equal(true)
			expect(document.newIndirect(5).resolve().get('S').asName()).to.equal('JavaScript')
		})

		it('SECURITY: removes what the object holds', () => {
			const { document, size } = damaged()

			stripPdf(document, strip, size, linkSchemes)

			expect(document.newIndirect(5).resolve().get('S').asName()).to.equal('')
			expect(document.newIndirect(5).resolve().get('JS').asString()).to.equal('')
		})

		// load pass: 1 to 7 + 5 and 7 again (answered null). visit pass: 1 to 7, 1 read each → cache stable, no retry
		it('reads again only what answered null, and only in the load pass: 9 reads, then 7', () => {
			const { document, size } = damaged()
			const newIndirect = sinon.spy(mupdf.PDFDocument.prototype, 'newIndirect')

			stripPdf(document, strip, size, linkSchemes)

			expect(newIndirect.callCount).to.equal(16)
		})
	})

	// Members of obj stream 6 sit before its broken tail: kept, but answer null to 1st read, through a reference too. Rule that read a
	// member before walk reached it (type of action, subtype, list of annots, address, base, names) saw null → did nothing. Load pass
	// before any rule → rules read stable cache. SECURITY specs fail with load pass off. Others pass anyway: rule read the value twice
	// (`asName` then `asByteString`; `isDictionary` then `clearDictionary`) → 2nd read see cache. Pin the property, not the fix
	describe('a value a reference leads to, which sits in an object stream MuPDF fails to load to its end', () => {
		const base = (catalog = '', page = '') => ({
			1: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
			2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
			3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] ${page} >>`
		})
		const LINK = '<< /Type /Annot /Subtype /Link /Rect [0 0 5 5]'
		const stripped = (regular: Record<number, string>, members: { number: number; text: string }[], options = {}) => {
			const bytes = newMemberPdf(regular, members)
			const document = new mupdf.PDFDocument(bytes)
			const resolved = resolvePdfOptions(options)
			stripPdf(document, resolved.strip, bytes.length, resolved.linkSchemes)
			return document
		}
		const written = (document: PDFDocument, number: number) => object(document, number)

		it('the fixture answers null to the first read of a member and the member to the second', () => {
			const document = new mupdf.PDFDocument(newMemberPdf(base(), [{ number: 40, text: '/Launch' }]))

			expect(document.newIndirect(40).resolve().isNull()).to.equal(true)
			expect(document.newIndirect(40).resolve().asName()).to.equal('Launch')
		})

		it('SECURITY: removes an action whose type is a reference', () => {
			const document = stripped(
				{ ...base('/OpenAction 20 0 R'), 20: '<< /S 40 0 R /F (cmdMARK.exe) >>' },
				[{ number: 40, text: '/Launch' }]
			)

			expect(written(document, 20).get('F').asString()).to.equal('')
		})

		it('SECURITY: removes a URI action of a script whose type is a reference', () => {
			const document = stripped(
				{ ...base('', '/Annots [21 0 R]'), 21: `${LINK} /A 24 0 R >>`, 24: '<< /S 41 0 R /URI (javascript:SMARK) >>' },
				[{ number: 41, text: '/URI' }]
			)

			expect(written(document, 24).get('URI').asString()).to.equal('')
		})

		it('SECURITY: removes an annotation whose subtype is a reference', () => {
			const document = stripped(
				{ ...base('', '/Annots [22 0 R]'), 22: '<< /Type /Annot /Subtype 43 0 R /Rect [0 0 5 5] /T (ANN3DMARK) >>' },
				[{ number: 43, text: '/3D' }]
			)

			expect(written(document, 22).get('T').asString()).to.equal('')
			expect(written(document, 3).get('Annots').length).to.equal(0)
		})

		it('removes an annotation that is itself an object of the stream', () => {
			const document = stripped(base('', '/Annots [23 0 R]'), [
				{ number: 23, text: '<< /Type /Annot /Subtype /3D /Rect [0 0 5 5] /T (ANN3DMEMBER) >>' }
			])

			expect(written(document, 23).get('T').asString()).to.equal('')
			expect(written(document, 3).get('Annots').length).to.equal(0)
		})

		it('keeps a comment that is itself an object of the stream, which a null read took for no dictionary', () => {
			const document = stripped(base('', '/Annots [23 0 R]'), [
				{ number: 23, text: '<< /Type /Annot /Subtype /Text /Rect [0 0 5 5] /Contents (KEEPMARK) >>' }
			])

			expect(written(document, 3).get('Annots').length).to.equal(1)
			expect(written(document, 23).get('Contents').asString()).to.equal('KEEPMARK')
		})

		it('SECURITY: strips a list of annotations that is itself a reference', () => {
			const document = stripped(
				{ ...base('', '/Annots 44 0 R'), 23: '<< /Type /Annot /Subtype /3D /Rect [0 0 5 5] /T (ANN3DLIST) >>' },
				[{ number: 44, text: '[ 23 0 R ]' }]
			)

			expect(written(document, 44).length).to.equal(0)
			expect(written(document, 23).get('T').asString()).to.equal('')
		})

		it('SECURITY: removes an annotation of forms whose subtype is a reference, when forms are stripped', () => {
			const document = stripped(
				{ ...base('', '/Annots [22 0 R]'), 22: '<< /Type /Annot /Subtype 43 0 R /Rect [0 0 5 5] /T (WIDGETMARK) >>' },
				[{ number: 43, text: '/Widget' }],
				{ strip: { forms: true } }
			)

			expect(written(document, 22).get('T').asString()).to.equal('')
		})

		for (const [kind, text] of [
			['string', '(javascript:URIMARK)'],
			['name', '/javascript#3AURINAMEMARK']
		] as const) {
			it(`removes a URI action whose address is a ${kind} that is a reference`, () => {
				const document = stripped({ ...base('', '/Annots [21 0 R]'), 21: `${LINK} /A << /S /URI /URI 42 0 R >> >>` }, [
					{ number: 42, text }
				])

				expect(written(document, 21).get('A').get('S').asName()).to.equal('')
			})
		}

		for (const [kind, text] of [
			['string', '(javascript)'],
			['name', '/javascript']
		] as const) {
			it(`removes a URI action that a base which is a ${kind} that is a reference turns into a script`, () => {
				const document = stripped(
					{
						...base('/URI 25 0 R', '/Annots [21 0 R]'),
						21: `${LINK} /A << /S /URI /URI (:BASEMARK) >> >>`,
						25: '<< /Base 45 0 R >>'
					},
					[{ number: 45, text }]
				)

				expect(written(document, 21).get('A').get('S').asName()).to.equal('')
			})
		}

		for (const key of ['JavaScript', 'EmbeddedFiles']) {
			it(`SECURITY: removes the ${key} names of a catalog whose names dictionary is a reference`, () => {
				const document = stripped(base('/Names 46 0 R'), [
					{ number: 46, text: `<< /${key} << /Names [(a) << /S /JavaScript /JS (JSTREEMARK) >>] >> >>` }
				])

				expect(written(document, 46).get(key).isNull()).to.equal(true)
			})
		}
	})

	// Rebuild come inside load pass (obj 8 = last read there), before any rule removed something → load pass absorb it, 1 walk enough.
	// Walk run again anyway: mark planted before load pass is gone. No file found where 2nd walk is the only remover: 34 shapes tried
	// (junk offset of each obj of classic table + xref stream, of obj stream, tail broken, obj only found by repair, shadow obj after
	// EOF) → every rebuild inside load pass. So content specs pin the property, call-count + simulated 2nd rebuild specs pin safeguard
	describe('a file whose table MuPDF rebuilds while the objects are read', () => {
		it('SECURITY: removes the content of a file whose table is rebuilt in the load pass', () => {
			const { document, size } = open([8])
			expect(document.wasRepaired()).to.equal(false)

			stripPdf(document, strip, size, linkSchemes)

			expect(document.wasRepaired()).to.equal(true)
			expect(leftOver(document)).to.deep.equal(CLEAN)
		})

		it('walks every object again, once: two walks, not one and not three', () => {
			const { document, size } = open([8])
			const newIndirect = sinon.spy(mupdf.PDFDocument.prototype, 'newIndirect')

			stripPdf(document, strip, size, linkSchemes)

			// objects 1 to 8, load pass + visit pass, twice
			expect(newIndirect.callCount).to.equal(32)
		})

		it('walks a file whose table is not rebuilt once', () => {
			const { document, size } = open()
			const newIndirect = sinon.spy(mupdf.PDFDocument.prototype, 'newIndirect')

			stripPdf(document, strip, size, linkSchemes)

			// objects 1 to 8, load pass + visit pass
			expect(newIndirect.callCount).to.equal(16)
		})

		// obj 2 read by `countPages` of `rewritePdf`, before `stripPdf` → rebuilt already → nothing left to repeat
		it('walks once a table that was rebuilt before it started', () => {
			const { document, size } = open([2])
			document.countPages()
			expect(document.wasRepaired()).to.equal(true)
			const newIndirect = sinon.spy(mupdf.PDFDocument.prototype, 'newIndirect')

			stripPdf(document, strip, size, linkSchemes)

			expect(newIndirect.callCount).to.equal(16)
			expect(leftOver(document)).to.deep.equal(CLEAN)
		})

		// list of annots = obj of its own, cleaned once per number by 1 stripper, 1 stripper per walk. Rebuilt file → list emptied too.
		// Stripper per walk matter only if 2nd walk run → no known file needs it, property pinned not the hoist
		it('SECURITY: removes the annotation of a list that is an object of its own, in a file whose table is rebuilt', () => {
			const bytes = newClassicPdf(
				{
					...OBJECTS,
					3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots 6 0 R >>',
					6: '[7 0 R]'
				},
				{ broken: [8] }
			)
			const document = new mupdf.PDFDocument(bytes)

			stripPdf(document, strip, bytes.length, linkSchemes)

			expect(document.wasRepaired()).to.equal(true)
			expect(object(document, 6).length).to.equal(0)
			expect(object(document, 7).get('Contents').asString()).to.equal('')
		})

		// each walk count its values from 0. 300 000 per walk, limit of the file 504 340: one counter for both walks would refuse it
		it('counts the values of each walk alone: a file with over half of its limit in values is not refused for the second walk', () => {
			const bytes = newObjectStreamPdf(`[${'1 '.repeat(300_000)}]`, { damaged: true })
			const document = new mupdf.PDFDocument(bytes)

			expect(() => {
				stripPdf(document, strip, bytes.length, linkSchemes)
			}).to.not.throw()

			expect(document.wasRepaired()).to.equal(true)
		})

		it('takes the mark of each walk off the catalog: only the keys the file had are left', () => {
			const { document, size } = open([8])

			stripPdf(document, strip, size, linkSchemes)

			const keys: string[] = []
			document
				.getTrailer()
				.get('Root')
				.forEach((_value, key) => keys.push(String(key)))
			expect(keys.sort()).to.deep.equal(['OpenAction', 'Pages', 'Type'])
		})

		// MuPDF 1.28.6 rebuild a document once at most → no file make it happen. Simulated: after the first rebuild every object read
		// put another string in place of the mark of the probe, as a second rebuild would
		describe('when it is rebuilt again during the second walk', () => {
			const simulateSecondRebuild = () => {
				const put = sinon.spy(mupdf.PDFObject.prototype, 'put')
				const original = mupdf.PDFDocument.prototype.newIndirect
				sinon.stub(mupdf.PDFDocument.prototype, 'newIndirect').callsFake(function (this: PDFDocument, number: number) {
					const mark = put
						.getCalls()
						.filter((call) => typeof call.args[0] === 'string' && UUID.test(call.args[0]))
						.at(-1)
					if (this.wasRepaired() && mark) this.getTrailer().get('Root').put(mark.args[0], this.newString('forged'))
					return original.call(this, number)
				})
			}

			it('SECURITY: refuses the file', () => {
				const { document, size } = open([8])
				simulateSecondRebuild()

				expect(() => {
					stripPdf(document, strip, size, linkSchemes)
				}).to.throw(Error, 'The PDF was rebuilt again while it was cleaned')
			})

			it('walks no third time', () => {
				const { document, size } = open([8])
				simulateSecondRebuild()
				const newIndirect = mupdf.PDFDocument.prototype.newIndirect as sinon.SinonStub

				expect(() => {
					stripPdf(document, strip, size, linkSchemes)
				}).to.throw(Error)

				expect(newIndirect.callCount).to.equal(32)
			})
		})
	})
})
