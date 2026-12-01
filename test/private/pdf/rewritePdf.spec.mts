// rewritePdf: what leaves a PDF + what stays. Real mupdf, in this thread.
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { rewritePdf } from '@private/pdf/rewritePdf.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import type { PDFDocument } from 'mupdf'
import sinon from 'sinon'

import type { IReEncodePdfOptions } from '../../../dist/files/reEncodePdf.mjs'
import {
	dumpPdf,
	newImagePdf,
	newLoadedPdf,
	newPlainPdf,
	newSharedListPdf,
	newUncountedPagePdf,
	openPdf,
	pageImage,
	pagePixels,
	pageText,
	PDF_MARKERS,
	saveCopy,
	TPdfCategory,
	UNCOUNTED_MARKERS,
	VISIBLE_TEXT
} from '../../helpers/pdfFixtures.mjs'
import { newClassicPdf, newLazyRepairPdf } from '../../helpers/classicPdf.mjs'
import { newMemberPdf } from '../../helpers/memberPdf.mjs'
import { newObjectStreamPdf } from '../../helpers/objectStreamPdf.mjs'
import { newXrefBombPdf, newXrefChainPdf } from '../../helpers/xrefBombPdf.mjs'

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

// schemes of the addresses in the loaded fixture: keeps `javascript:` addr too → category tests see only what `strip` removes
const FIXTURE_SCHEMES = ['http', 'https', 'mailto', 'javascript']

const survivors = (dump: string, markers = PDF_MARKERS) => Object.keys(markers).filter((marker) => dump.includes(marker))

const expected = (stripped: TPdfCategory[], markers = PDF_MARKERS) =>
	Object.entries(markers)
		.filter(([, removedBy]) => !removedBy.some((name) => stripped.includes(name)))
		.map(([marker]) => marker)

describe('rewritePdf', () => {
	const rewrite = async (bytes: Uint8Array, options: IReEncodePdfOptions = {}) => {
		const { strip, linkSchemes } = resolvePdfOptions(options)
		return Buffer.from(await rewritePdf(bytes, strip, linkSchemes))
	}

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
		const out = await rewrite(saveCopy(newLoadedPdf()), { strip: only(), linkSchemes: FIXTURE_SCHEMES })

		expect(survivors(dumpPdf(out))).to.deep.equal(Object.keys(PDF_MARKERS))
	})

	for (const category of CATEGORIES) {
		it(`strip.${category} alone removes its own content and nothing else`, async () => {
			const out = await rewrite(saveCopy(newLoadedPdf()), { strip: only(category), linkSchemes: FIXTURE_SCHEMES })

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

	// MuPDF take page count from root /Count → hostile file set it below real /Kids number
	it('the fixture of an uncounted page counts 1 page for 2 kids and holds every marker', () => {
		const bytes = saveCopy(newUncountedPagePdf())

		expect(openPdf(bytes).countPages()).to.equal(1)
		expect(openPdf(bytes).getTrailer().get('Root').get('Pages').get('Kids').length).to.equal(2)
		expect(survivors(dumpPdf(bytes), UNCOUNTED_MARKERS)).to.deep.equal(Object.keys(UNCOUNTED_MARKERS))
	})

	// every category off → markers stay = proof specs below not pass because page gone
	it('writes out a page the root count leaves out', async () => {
		const out = await rewrite(saveCopy(newUncountedPagePdf()), { strip: only() })

		expect(survivors(dumpPdf(out), UNCOUNTED_MARKERS)).to.deep.equal(Object.keys(UNCOUNTED_MARKERS))
	})

	it('by default strips the annotations of a page the root count leaves out as those of any other page', async () => {
		const out = await rewrite(saveCopy(newUncountedPagePdf()))

		expect(survivors(dumpPdf(out), UNCOUNTED_MARKERS)).to.deep.equal(expected(DEFAULT_ON, UNCOUNTED_MARKERS))
	})

	for (const category of CATEGORIES) {
		it(`SECURITY: strip.${category} alone removes its own annotations from a page the root count leaves out`, async () => {
			const out = await rewrite(saveCopy(newUncountedPagePdf()), { strip: only(category) })

			expect(survivors(dumpPdf(out), UNCOUNTED_MARKERS)).to.deep.equal(expected([category], UNCOUNTED_MARKERS))
		})
	}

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

	// `links` off default → URI action stays. 1 that run script = JavaScript → go with it
	const rewriteAction = async (action: (doc: PDFDocument) => Record<string, unknown>, options: IReEncodePdfOptions = {}) => {
		const doc = newPlainPdf()
		doc.getTrailer().get('Root').put('OpenAction', action(doc))
		return dumpPdf(await rewrite(saveCopy(doc), options))
	}
	const uriAction = (uri: string) => (doc: PDFDocument) => ({ S: 'URI', URI: doc.newString(uri) })

	it('SECURITY: strip.javaScript removes a URI action that runs a script, with strip.links off', async () => {
		const dump = await rewriteAction(uriAction('javascript:SECRET-SCRIPT-URI'))

		expect(dump).to.not.include('SECRET-SCRIPT-URI')
	})

	it('SECURITY: removes it wherever it sits: in a link, in the actions of a page, behind another action', async () => {
		const out = await rewrite(saveCopy(newLoadedPdf()), { strip: only('javaScript') })

		expect(dumpPdf(out)).to.not.include('SECRET-JS-URI')
		const doc = newPlainPdf()
		const script = { S: 'URI', URI: doc.newString('javascript:SECRET-CHAINED-URI') }
		doc.findPage(0).put('AA', { O: script })
		doc
			.getTrailer()
			.get('Root')
			.put('OpenAction', { S: 'GoTo', D: [doc.findPage(0), 'Fit'], Next: [script] })
		const chained = await rewrite(saveCopy(doc))

		expect(dumpPdf(chained)).to.not.include('SECRET-CHAINED-URI')
		expect(dumpPdf(chained)).to.include('/S/GoTo')
	})

	// `javascript` not in default list → addr go even w/ javaScript off. Listed + javaScript off → stays
	it('removes a script address while strip.javaScript is off, unless linkSchemes names javascript', async () => {
		const off = { javaScript: false }

		expect(await rewriteAction(uriAction('javascript:SECRET-SCRIPT-URI'), { strip: off })).to.not.include('SECRET-SCRIPT-URI')
		expect(await rewriteAction(uriAction('javascript:SECRET-SCRIPT-URI'), { strip: off, linkSchemes: ['javascript'] })).to.include(
			'SECRET-SCRIPT-URI'
		)
	})

	it('SECURITY: removes a script address that linkSchemes names while strip.javaScript is on', async () => {
		const dump = await rewriteAction(uriAction('javascript:SECRET-SCRIPT-URI'), { linkSchemes: ['javascript', 'https'] })

		expect(dump).to.not.include('SECRET-SCRIPT-URI')
	})

	it('strip.links removes a script address with strip.javaScript off', async () => {
		const dump = await rewriteAction(uriAction('javascript:SECRET-SCRIPT-URI'), { strip: { javaScript: false, links: true } })

		expect(dump).to.not.include('SECRET-SCRIPT-URI')
	})

	// default list = web + mail. Other schemes: test/private/pdf/rewritePdf.linkSchemes.spec.mts
	const webAddresses = [
		'https://example.example/SECRET-ADDRESS',
		'http://example.example/SECRET-ADDRESS',
		'mailto:SECRET-ADDRESS@example.example',
		'https://example.example/?u=javascript:SECRET-ADDRESS'
	]
	for (const address of webAddresses) {
		it(`keeps the address ${address} by default and removes it with strip.links`, async () => {
			expect(await rewriteAction(uriAction(address))).to.include('SECRET-ADDRESS')
			expect(await rewriteAction(uriAction(address), { strip: { links: true } })).to.not.include('SECRET-ADDRESS')
		})
	}

	it('keeps a jump that carries a script address under /URI: only a URI action is read as one', async () => {
		const dump = await rewriteAction((doc) => ({
			S: 'GoTo',
			D: [doc.findPage(0), 'Fit'],
			URI: doc.newString('javascript:SECRET-STRAY-URI')
		}))

		expect(dump).to.include('SECRET-STRAY-URI')
		expect(dump).to.include('/S/GoTo')
	})

	// no address = no scheme on the list → action go (opens nothing, nothing lost)
	it('removes a URI action with no address, or one that is neither a string nor a name', async () => {
		expect(await rewriteAction(() => ({ S: 'URI' }))).to.not.include('/S/URI')
		expect(await rewriteAction(() => ({ S: 'URI', URI: 5 }))).to.not.include('/S/URI')
	})

	// type or address read as name or as string (fail-closed hardening), MuPDF answer 1 kind only → rule that read 1 kind is bypassed by the other
	describe('a string where a name is read, and a name where a string is read', () => {
		it('SECURITY: removes a script address whose action has a string for its type', async () => {
			const dump = await rewriteAction((doc) => ({
				S: doc.newString('URI'),
				URI: doc.newString('javascript:SECRET-TYPE-STRING')
			}))

			expect(dump).to.not.include('SECRET-TYPE-STRING')
		})

		it('SECURITY: removes a script address that is a name', async () => {
			const dump = await rewriteAction((doc) => ({ S: 'URI', URI: doc.newName('javascript:SECRET-NAME-ADDRESS') }))

			expect(dump).to.not.include('SECRET-NAME-ADDRESS')
		})

		it('SECURITY: removes a script address that is a name written with hex escapes', async () => {
			const objects = baseObjects({ 5: '<< /S /URI /URI /javascript#3ASECRET-HEX-ADDRESS >>' })
			objects[1] = '<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>'
			const doc = openPdf(newClassicPdf(objects))
			expect(doc.getTrailer().get('Root', 'OpenAction', 'URI').asName()).to.equal('javascript:SECRET-HEX-ADDRESS')

			const out = await rewrite(newClassicPdf(objects))

			expect(dumpPdf(out)).to.not.include('SECRET-HEX-ADDRESS')
		})

		it('keeps a web address that is a name, as it keeps a string', async () => {
			const dump = await rewriteAction((doc) => ({
				S: doc.newString('URI'),
				URI: doc.newName('https://example.example/SECRET-ADDRESS')
			}))

			expect(dump).to.include('SECRET-ADDRESS')
		})

		it('SECURITY: reads a base that is a name, with an address that is a string', async () => {
			const doc = newPlainPdf()
			doc
				.getTrailer()
				.get('Root')
				.put('URI', { Base: doc.newName('javascript:') })
			doc
				.getTrailer()
				.get('Root')
				.put('OpenAction', { S: 'URI', URI: doc.newString('SECRET-NAME-BASE') })

			expect(dumpPdf(await rewrite(saveCopy(doc)))).to.not.include('SECRET-NAME-BASE')
		})

		const stringTypes: [string, string][] = [
			['Launch', 'actions'],
			['SubmitForm', 'actions'],
			['JavaScript', 'javaScript'],
			['URI', 'links']
		]
		for (const [type, category] of stringTypes) {
			// web address on every action → URI action stays when `links` off (no address = removed by the list)
			const action = (doc: PDFDocument) => ({
				S: doc.newString(type),
				X: doc.newString('SECRET-STRING-TYPE'),
				URI: doc.newString('https://example.example/')
			})
			it(`SECURITY: strip.${category} removes a ${type} action that has a string for its type`, async () => {
				const stripped = await rewriteAction(action, { strip: only(category as TPdfCategory) })
				const kept = await rewriteAction(action, { strip: only() })

				expect(stripped).to.not.include('SECRET-STRING-TYPE')
				expect(kept).to.include('SECRET-STRING-TYPE')
			})
		}

		it('SECURITY: strip.forms removes a widget that has a string for its subtype, and the default keeps it', async () => {
			const widget = () => {
				const doc = newPlainPdf()
				doc
					.findPage(0)
					.put('Annots', [
						doc.addObject({
							Type: 'Annot',
							Subtype: doc.newString('Widget'),
							Rect: [0, 0, 1, 1],
							V: doc.newString('SECRET-WIDGET-VALUE')
						})
					])
				return saveCopy(doc)
			}

			expect(dumpPdf(await rewrite(widget(), { strip: { forms: true } }))).to.not.include('SECRET-WIDGET-VALUE')
			expect(dumpPdf(await rewrite(widget()))).to.include('SECRET-WIDGET-VALUE')
		})
	})

	// viewer build address = `/Base` of catalog `/URI` dict + relative string → each piece alone look harmless
	const rewriteBase = async (base: string, uri: string, options: IReEncodePdfOptions = {}) => {
		const doc = newPlainPdf()
		doc
			.getTrailer()
			.get('Root')
			.put('URI', { Base: doc.newString(base) })
		doc
			.getTrailer()
			.get('Root')
			.put('OpenAction', { S: 'URI', URI: doc.newString(uri) })
		return dumpPdf(await rewrite(saveCopy(doc), options))
	}

	// base string stay in catalog → assert on the action (`/S/URI`), not on marker
	const scriptBases: [string, string][] = [
		['javascript', ':alert(1)'],
		['javascript:', 'alert(1)'],
		['javascript:alert(1)//', ''],
		['JAVA\tSCRIPT:', 'alert(1)'],
		['javascript:', 'HTTPS://example.example/'],
		['javascript:', ' https://example.example/']
	]
	for (const [base, uri] of scriptBases) {
		it(`SECURITY: strip.javaScript removes a URI action that only runs a script joined to its base: ${JSON.stringify([base, uri])}`, async () => {
			expect(await rewriteBase(base, uri)).to.not.include('/S/URI')
		})
	}

	it('keeps a base-joined script address only with javaScript off and javascript listed, and strip.links removes it', async () => {
		const off = { javaScript: false }

		expect(await rewriteBase('javascript', ':alert(1)', { strip: off })).to.not.include('/S/URI')
		expect(await rewriteBase('javascript', ':alert(1)', { strip: off, linkSchemes: ['javascript'] })).to.include('/S/URI')
		expect(await rewriteBase('javascript', ':alert(1)', { strip: { ...off, links: true }, linkSchemes: ['javascript'] })).to.not.include(
			'/S/URI'
		)
	})

	it('keeps a relative address after a web base by default, and strip.links removes it', async () => {
		expect(await rewriteBase('https://example.example/', 'page.pdf')).to.include('/S/URI')
		expect(await rewriteBase('https://example.example/', 'page.pdf', { strip: { links: true } })).to.not.include('/S/URI')
	})

	it('SECURITY: reads a base that sits in an indirect string of an indirect dictionary', async () => {
		const doc = newPlainPdf()
		const root = doc.getTrailer().get('Root')
		root.put('URI', doc.addObject({ Base: doc.addObject(doc.newString('javascript')) }))
		root.put('OpenAction', { S: 'URI', URI: doc.addObject(doc.newString(':SECRET-BASE-URI')) })

		expect(dumpPdf(await rewrite(saveCopy(doc)))).to.not.include('SECRET-BASE-URI')
	})

	it('still removes a script address when the /URI entry of the catalog is not a dictionary', async () => {
		const doc = newPlainPdf()
		const root = doc.getTrailer().get('Root')
		root.put('URI', 5)
		root.put('OpenAction', { S: 'URI', URI: doc.newString('javascript:SECRET-BASE-URI') })

		expect(dumpPdf(await rewrite(saveCopy(doc)))).to.not.include('SECRET-BASE-URI')
	})

	it('keeps a URI action whose address has a scheme of its own after a script base, as it keeps every link', async () => {
		expect(await rewriteBase('javascript:', 'https://example.example/')).to.include('/S/URI')
		expect(await rewriteBase('javascript', 'mailto:someone@example.example')).to.include('/S/URI')
		expect(await rewriteBase('javascript:', 'https://example.example/', { strip: { links: true } })).to.not.include('/S/URI')
	})

	// 1 + 4 objs of a page, then `extra` objs
	const baseObjects = (extra: Record<number, string>): Record<number, string> => ({
		1: '<< /Type /Catalog /Pages 2 0 R >>',
		2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
		4: '<< /Length 0 >>\nstream\n\nendstream',
		...extra
	})

	// obj 5 = 1 action w/ its address written inside, objs 6.. = alias `5 0 R` → walk of the objs visit the action once per alias
	describe('an action that many objects of one reference each lead to', () => {
		// web address → stays in the action, so every visit reads it again (an address off the list is cleared at the 1st visit)
		const aliased = (aliases: number, length: number) => {
			const extra: Record<number, string> = { 5: `<< /S /URI /URI (https://${'a'.repeat(length)}) >>` }
			for (let at = 0; at < aliases; at++) extra[6 + at] = '5 0 R'
			return newClassicPdf(baseObjects(extra))
		}

		afterEach(() => {
			sinon.restore()
		})

		// 2000 aliases x 40 KB = 80 MB read, decoded + searched, w/o count. 1 unit per 64 bytes → refused after ~1500 reads
		it('SECURITY: refuses a file whose address is read again for each alias, at the read that takes it over the limit', async () => {
			const bytes = aliased(2000, 40_000)
			expect(bytes.length).to.be.below(200_000)
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')

			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal('The PDF holds too many values')
			expect(asByteString.callCount).to.be.below(2000)
		})

		it('accepts the same file with a few aliases', async () => {
			const out = await rewrite(aliased(20, 40_000))

			expect(openPdf(out).countPages()).to.equal(1)
		})

		it('accepts an address of an ordinary size behind many aliases', async () => {
			const out = await rewrite(aliased(5000, 100))

			expect(openPdf(out).countPages()).to.equal(1)
		})
	})

	// 1 check for the walk, not 1 for each action → the string is read once. Spy on the read itself, in the walk of `rewritePdf`
	describe('a string that many URI actions share', () => {
		afterEach(() => {
			sinon.restore()
		})

		// obj 5 = the string, objs 6.. = link annotations of the page, each w/ its action → reachable, so they stay in the file
		const shared = (actions: number, address = '(https://example.example/shared)') => {
			const annots = Array.from({ length: actions }, (_, at) => `${6 + at} 0 R`).join(' ')
			const extra: Record<number, string> = {
				3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Annots [${annots}] >>`,
				5: address
			}
			for (let at = 0; at < actions; at++) {
				extra[6 + at] = '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] /A << /S /URI /URI 5 0 R >> >>'
			}
			return newClassicPdf(baseObjects(extra))
		}

		it('is read once, whatever the number of actions: the check is built once for the walk', async () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')

			await rewrite(shared(60))

			// the base (absent: 1 read) + the string
			expect(asByteString.callCount).to.equal(2)
		})

		it('is read once also by the walk of 600 actions: the count does not grow with them', async () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')

			await rewrite(shared(600))

			expect(asByteString.callCount).to.equal(2)
		})

		it('keeps the actions: it is a web address', async () => {
			const out = await rewrite(shared(3))

			expect(dumpPdf(out)).to.include('https://example.example/shared')
		})

		it('removes the actions when the shared string is a script', async () => {
			const out = await rewrite(shared(3, '(javascript:SECRET-SHARED-SCRIPT)'))

			expect(dumpPdf(out)).to.not.include('SECRET-SHARED-SCRIPT')
		})
	})

	// `/S` + `/Subtype` read as string too. String of megabytes in obj stream = few KB of file, behind 1000 refs → decoded 1000 times, uncounted → 67 KB file held a worker for the whole timeout. Now: counted 1 unit per 64 bytes, not decoded over 64 bytes. Pin the property (refused, no decode), never the time
	describe('a string of megabytes that many types lead to', () => {
		const MEGABYTE = 1024 * 1024
		// obj 10 = the string (8 MB: 131 072 units each read; file of ~14 to 22 KB allows ~555 000 to ~590 000 → 5th read refused). objs 11.. = members
		const sharedString = (megabytes: number, members: { number: number; text: string }[], annots = '') =>
			newMemberPdf(
				{
					1: '<< /Type /Catalog /Pages 2 0 R >>',
					2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
					3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] ${annots} >>`
				},
				[{ number: 10, text: `(${'a'.repeat(megabytes * MEGABYTE)})` }, ...members],
				{ broken: false }
			)
		const members = (count: number, text: string) => Array.from({ length: count }, (_, at) => ({ number: 11 + at, text }))
		const sharedType = (megabytes: number, count: number) => sharedString(megabytes, members(count, '<< /S 10 0 R >>'))
		const sharedSubtype = (megabytes: number, count: number) =>
			sharedString(
				megabytes,
				members(count, '<< /Type /Annot /Subtype 10 0 R /Rect [0 0 5 5] >>'),
				`/Annots [${Array.from({ length: count }, (_, at) => `${11 + at} 0 R`).join(' ')}]`
			)
		const shapes = [
			['the type of 1000 actions', sharedType],
			['the subtype of 1000 annotations of one list', sharedSubtype]
		] as const

		afterEach(() => {
			sinon.restore()
		})

		for (const [shape, build] of shapes) {
			it(`the fixture holds the string once and reads it through a reference: ${shape}`, () => {
				const bytes = build(8, 1000)
				const document = openPdf(bytes)

				expect(bytes.length).to.be.below(30_000)
				expect(document.newIndirect(10).resolve().asByteString()).to.have.lengthOf(8 * MEGABYTE)
				expect(document.newIndirect(11).resolve().isDictionary()).to.equal(true)
				expect(document.newIndirect(1010).resolve().isDictionary()).to.equal(true)
			})

			it(`SECURITY: refuses the file at the 5th read of the string, which costs more than the file paid for: ${shape}`, async () => {
				const bytes = build(8, 1000)
				const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')

				const err = await failure(rewrite(bytes))

				expect(err.message).to.equal('The PDF holds too many values')
				// the 5th read of 8 MB takes the count over: file of ~14 to 22 KB allows ~555 000 to ~590 000 units, a read is 131 072
				expect(asByteString.returnValues.filter((value) => value.length === 8 * MEGABYTE)).to.have.lengthOf(5)
			})

			it(`SECURITY: decodes none of the reads of the string: ${shape}`, async () => {
				const asString = sinon.spy(mupdf.PDFObject.prototype, 'asString')

				await failure(rewrite(build(8, 1000)))

				// exactly 1 asString call, returns '': read of absent catalog /Base in createScriptUriCheck. Rebuild probe never reads → refusal throws first. Decode of the 8 MB string = more calls or a long return → fails
				expect(asString.callCount).to.equal(1)
				expect(asString.returnValues[0]).to.equal('')
			})

			it(`accepts the same string behind a few of them: ${shape}`, async () => {
				const out = await rewrite(build(2, 10))

				expect(openPdf(out).countPages()).to.equal(1)
			})
		}

		it('keeps the annotations whose subtype is a string too long to be a type: it is no known subtype of a removed category', async () => {
			const out = await rewrite(sharedSubtype(2, 10))

			expect(openPdf(out).findPage(0).get('Annots').length).to.equal(10)
		})
	})

	describe('a list of annotations that many dictionaries share', () => {
		afterEach(() => {
			sinon.restore()
		})

		const sharedList = (bytes: Uint8Array) => openPdf(bytes).getTrailer().get('Root').get('Shared').get(0).get('Annots')

		it('is cleaned for all of them: the removed annotation goes, the links stay', async () => {
			const bytes = saveCopy(newSharedListPdf(3, 5))
			expect(dumpPdf(bytes)).to.include('SECRET-SHARED-MEDIA')
			expect(sharedList(bytes).length).to.equal(6)

			const out = await rewrite(bytes)

			expect(dumpPdf(out)).to.not.include('SECRET-SHARED-MEDIA')
			expect(sharedList(out).length).to.equal(5)
		})

		it('is left whole while every category is off', async () => {
			const out = await rewrite(saveCopy(newSharedListPdf(3, 5)), { strip: only() })

			expect(dumpPdf(out)).to.include('SECRET-SHARED-MEDIA')
			expect(sharedList(out).length).to.equal(6)
		})

		// 40 dicts x 40 entries: read once → ~3 x 40 reads of an entry. Once per dict → 40 x 40 and more. Counted, not timed
		it('SECURITY: is read once, not once for each dictionary that points at it', async () => {
			const bytes = saveCopy(newSharedListPdf(40, 40))
			const get = sinon.spy(mupdf.PDFObject.prototype, 'get')

			await rewrite(bytes)

			const entryReads = get.getCalls().filter((call) => typeof call.args[0] === 'number').length
			expect(entryReads).to.be.below((40 * 40) / 2)
			expect(entryReads).to.be.at.least(40)
		})

		it('cleans each list of the dictionaries that hold their own', async () => {
			const doc = newPlainPdf()
			const media = (marker: string) =>
				doc.addObject({ Type: 'Annot', Subtype: '3D', Rect: [0, 0, 10, 10], Contents: doc.newString(marker) })
			doc.findPage(0).put('Annots', [media('SECRET-FIRST-LIST')])
			doc
				.getTrailer()
				.get('Root')
				.put('Other', { Annots: [media('SECRET-SECOND-LIST')] })

			const dump = dumpPdf(await rewrite(saveCopy(doc)))

			expect(dump).to.not.include('SECRET-FIRST-LIST')
			expect(dump).to.not.include('SECRET-SECOND-LIST')
		})
	})

	// obj 8 bad offset → MuPDF rebuild table when load pass read it, before any rule removed obj 5-7 content. Load pass absorb it:
	// specs pin the property (content gone), not the 2nd walk. No file known where 2nd walk is the only remover (stripPdf.spec.mts)
	describe('a file whose table MuPDF rebuilds while the objects are read', () => {
		const objects = {
			1: '<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>',
			2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
			3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [6 0 R 7 0 R] >>',
			4: '<< /Length 0 >>\nstream\n\nendstream',
			5: '<< /S /JavaScript /JS (SECRET-JS) >>',
			6: '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] /A << /S /URI /URI (javascript:SECRET-URI) >> >>',
			7: '<< /Type /Annot /Subtype /3D /Rect [0 0 1 1] /Contents (SECRET-MEDIA) >>',
			8: '<< /Foo /Bar >>'
		}
		const MARKERS = ['SECRET-JS', 'SECRET-URI', 'SECRET-MEDIA']
		const present = (bytes: Uint8Array) => MARKERS.filter((marker) => dumpPdf(bytes).includes(marker))

		it('the fixture holds all three markers, rebuilds when its last object is read, and does not when it is sound', () => {
			const sound = newClassicPdf(objects)
			const damaged = newClassicPdf(objects, { broken: [8] })
			expect(present(sound)).to.deep.equal(MARKERS)
			expect(present(damaged)).to.deep.equal(MARKERS)

			const document = new mupdf.PDFDocument(damaged)
			expect(document.wasRepaired()).to.equal(false)
			document.newIndirect(8).resolve()

			expect(document.wasRepaired()).to.equal(true)
			expect(new mupdf.PDFDocument(sound).wasRepaired()).to.equal(false)
		})

		it('SECURITY: removes the JavaScript action', async () => {
			expect(present(await rewrite(newClassicPdf(objects, { broken: [8] })))).to.not.include('SECRET-JS')
		})

		it('SECURITY: removes the URI action that runs a script', async () => {
			expect(present(await rewrite(newClassicPdf(objects, { broken: [8] })))).to.not.include('SECRET-URI')
		})

		it('SECURITY: removes the annotation of a removed category', async () => {
			expect(present(await rewrite(newClassicPdf(objects, { broken: [8] })))).to.not.include('SECRET-MEDIA')
		})

		it('writes the same pages and the same link as the sound file', async () => {
			const sound = await rewrite(newClassicPdf(objects))
			const damaged = await rewrite(newClassicPdf(objects, { broken: [8] }))

			expect(present(sound)).to.deep.equal([])
			expect(present(damaged)).to.deep.equal([])
			for (const out of [sound, damaged]) {
				expect(openPdf(out).countPages()).to.equal(1)
				expect(openPdf(out).findPage(0).get('Annots').length).to.equal(1)
			}
		})

		it('removes them whichever object is the bad one', async () => {
			for (const broken of [4, 5, 6, 7, 8]) {
				expect(present(await rewrite(newClassicPdf(objects, { broken: [broken] })))).to.deep.equal([])
			}
		})
	})

	// dict of n keys: each key removed = MuPDF search + move → n² steps: 200 000 keys took 32 s. Weight of a removal = ceil(n / 64)
	describe('a dictionary with a huge number of keys, which is removed key by key', () => {
		const keys = (count: number) => Array.from({ length: count }, (_, at) => `/K${at} 1`).join(' ')
		const objectsWith = (extra: Record<number, string>) => ({
			1: '<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>',
			2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
			3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [6 0 R] >>',
			4: '<< /Length 0 >>\nstream\n\nendstream',
			5: '<< /Foo /Bar >>',
			6: '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] >>',
			...extra
		})

		afterEach(() => {
			sinon.restore()
		})

		// 200 000 keys = 2 MB file → value limit 4 000 000, keys read 200 000 → 3.8 M left / 3125 per removal = 1216 removals at most
		it('SECURITY: refuses an action of 200 000 keys after a few removals, not after all of them', async () => {
			const bytes = newClassicPdf(objectsWith({ 5: `<< /S /JavaScript /JS (x) ${keys(200_000)} >>` }))
			expect(bytes.length).to.be.above(2_000_000)
			const remove = sinon.spy(mupdf.PDFObject.prototype, 'delete')

			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal('The PDF holds too many values')
			expect(remove.callCount).to.be.within(1, 2000)
		})

		it('SECURITY: refuses an annotation of 200 000 keys that is to be removed, after a few removals', async () => {
			const bytes = newClassicPdf(
				objectsWith({ 6: `<< /Type /Annot /Subtype /3D /Rect [0 0 1 1] /Contents (x) ${keys(200_000)} >>` })
			)
			const remove = sinon.spy(mupdf.PDFObject.prototype, 'delete')

			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal('The PDF holds too many values')
			expect(remove.callCount).to.be.within(1, 2000)
		})

		it('keeps an annotation of 200 000 keys that is not to be removed: it is read, not cleared key by key', async () => {
			const bytes = newClassicPdf(objectsWith({ 6: `<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] ${keys(200_000)} >>` }))

			const out = await rewrite(bytes, { strip: only('javaScript') })

			expect(openPdf(out).findPage(0).get('Annots').length).to.equal(1)
		})

		it('removes an action of a few dozen keys, as before', async () => {
			const bytes = newClassicPdf(objectsWith({ 5: `<< /S /JavaScript /JS (SECRET-JS) ${keys(60)} >>` }))

			const out = await rewrite(bytes)

			expect(dumpPdf(out)).to.not.include('SECRET-JS')
			expect(dumpPdf(out)).to.not.include('/K59')
		})

		it('removes an action of 500 keys, which a file of 6 KB may hold', async () => {
			const bytes = newClassicPdf(objectsWith({ 5: `<< /S /JavaScript /JS (SECRET-JS) ${keys(500)} >>` }))
			expect(bytes.length).to.be.below(10_000)

			const out = await rewrite(bytes)

			expect(dumpPdf(out)).to.not.include('SECRET-JS')
		})
	})

	// list of N entries, removal of an entry = MuPDF moves every entry after it → N dead names in front of N kept links = N² moves
	// (300 000 each: 3 s in process, 600 000 each: 10 s). Charge ceil(moved / 4096) → refused after a few removals
	describe('a list of annotations in which every removal makes MuPDF move a long tail', () => {
		const page = (annots: string) => ({
			1: '<< /Type /Catalog /Pages 2 0 R >>',
			2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
			3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [${annots}] >>`,
			4: '<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] >>'
		})

		afterEach(() => {
			sinon.restore()
		})

		it('SECURITY: refuses 300 000 dead entries in front of 300 000 kept ones after a few removals, not after all of them', async () => {
			const bytes = newClassicPdf(page(`${'/N '.repeat(300_000)}${'4 0 R '.repeat(300_000)}`))
			expect(bytes.length).to.be.below(3_000_000)
			const remove = sinon.spy(mupdf.PDFObject.prototype, 'delete')

			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal('The PDF holds too many values')
			// 4 000 000 values at most, 300 000 read for the links first, each removal moves 300 000 entries, 75 units → some 49 000
			expect(remove.callCount).to.be.within(1, 150_000)
		})

		it('keeps a list that holds dead entries in front of a few kept ones', async () => {
			const bytes = newClassicPdf(page(`${'/N '.repeat(1000)}${'4 0 R '.repeat(10)}`))

			const out = await rewrite(bytes)

			expect(openPdf(out).findPage(0).get('Annots').length).to.equal(10)
		})

		// 30 000 comments on a page, each followed by a link that stays: each removal moves the kept links after it, 1 to 30 000
		// entries → some 125 000 values on top of the 7 for each comment (210 000), the reads and the page. Charge for each entry
		// moved, not for each 4096 → 450 million → refused
		it('removes 30 000 comments that sit among links that stay, as a real file of that size may hold', async () => {
			const numbers = Array.from({ length: 30_000 }, (_, at) => 5 + at)
			const objects: Record<number, string> = page(numbers.map((number) => `${number} 0 R 4 0 R`).join(' '))
			for (const number of numbers) objects[number] = '<< /Type /Annot /Subtype /Text /Rect [0 0 1 1] >>'

			const out = await rewrite(newClassicPdf(objects), { strip: only('annotations') })

			expect(openPdf(out).findPage(0).get('Annots').length).to.equal(30_000)
		})
	})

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

	// MuPDF take every number up to declared /Size as object → 4 KB declare 1 million
	it('SECURITY: refuses a file that declares more objects than its size allows', async () => {
		const err = await failure(rewrite(newXrefBombPdf(1_000_000)))

		expect(err.message).to.equal('The PDF declares too many objects')
	})

	// 50 above floor 10 000 → pass only because file size count too
	it('accepts as many objects as the size of the file allows', async () => {
		const bytes = newXrefBombPdf(10_050)
		expect(bytes.length / 4).to.be.at.least(50)

		const out = await rewrite(bytes)

		expect(openPdf(out).countPages()).to.equal(1)
	})

	describe('what a refused file costs', () => {
		let newIndirect: sinon.SinonSpy
		let saveToBuffer: sinon.SinonSpy

		beforeEach(() => {
			newIndirect = sinon.spy(mupdf.PDFDocument.prototype, 'newIndirect')
			saveToBuffer = sinon.spy(mupdf.PDFDocument.prototype, 'saveToBuffer')
		})

		afterEach(() => {
			sinon.restore()
		})

		// Stryker not mutate order of statements → only spy prove check come before walk and saves
		const refusedAfterWalking = async (bytes: Uint8Array, walked: number) => {
			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal('The PDF declares too many objects')
			expect(newIndirect.callCount).to.equal(walked)
			expect(saveToBuffer.callCount).to.equal(0)
		}

		it('SECURITY: walks no object and saves nothing of a file that declares too many', async () => {
			await refusedAfterWalking(newXrefBombPdf(1_000_000), 0)
		})

		it('the spies see the walk and the saves of a file that is accepted', async () => {
			await rewrite(
				newClassicPdf({
					1: '<< /Type /Catalog /Pages 2 0 R >>',
					2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
					3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1 1] >>'
				})
			)

			expect(newIndirect.callCount).to.be.at.least(3)
			expect(saveToBuffer.callCount).to.equal(2)
		})

		// 6 objects declared, 1 has a wrong offset, 1 `N 0 obj` at the end: MuPDF rebuild table at first read of a bad one
		// → count = N + 1. Rebuild start at `countPages` for obj 1-2 → nothing walked. In the walk for obj 4-5 → walk stop
		// at the bad one, 4 or 5 objs: next count read refuse
		it('the fixture declares 6 objects at open and a million after MuPDF rebuilds its table', () => {
			const document = new mupdf.PDFDocument(newLazyRepairPdf(5, 1_000_000))
			expect(document.countObjects()).to.equal(6)

			document.countPages()
			document.newIndirect(5).resolve()

			expect(document.countObjects()).to.equal(1_000_001)
		})

		for (const [broken, walked] of [
			[1, 0],
			[2, 0],
			[4, 4],
			[5, 5]
		] as const) {
			it(`SECURITY: refuses a file whose table grows to too many objects when MuPDF rebuilds it, wrong offset on object ${broken}`, async () => {
				await refusedAfterWalking(newLazyRepairPdf(broken, 1_000_000), walked)
			})
		}

		it('a table that grows within the limit when MuPDF rebuilds it is accepted', async () => {
			const out = await rewrite(newLazyRepairPdf(4, 100))

			expect(openPdf(out).countPages()).to.equal(1)
		})
	})

	// module never give memory back → whether a refusal happen in this thread depend on what earlier specs grew it to. Only the ask
	// of 2.3 GB (9 tables of 8 000 000 x 32 B) always need growth over budget → tested here. Table of 8 000 000 objects, object
	// of millions of dicts → fresh thread, test/files/reEncodePdf.spec.mts
	describe('what a file may ask of the memory of the WebAssembly module', () => {
		const MESSAGE = 'The PDF needs too much memory'
		// no DOM lib → wasm API described by hand
		const memory = (globalThis as unknown as { WebAssembly: { Memory: { prototype: { grow: unknown } } } }).WebAssembly.Memory

		it('SECURITY: refuses a chain of cross-reference sections that each declare millions of objects', async () => {
			const bytes = newXrefChainPdf(9, 8_000_000)
			expect(bytes.length).to.be.below(100_000)

			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal(MESSAGE)
		})

		it('takes the limit off when the file is written', async () => {
			const before = memory.prototype.grow

			await rewrite(saveCopy(newPlainPdf()))

			expect(memory.prototype.grow).to.equal(before)
		})

		it('takes the limit off when the file is refused for lack of memory', async () => {
			const before = memory.prototype.grow

			await failure(rewrite(newXrefChainPdf(9, 8_000_000)))

			expect(memory.prototype.grow).to.equal(before)
		})

		it('takes the limit off when the file is refused for another reason', async () => {
			const before = memory.prototype.grow

			await failure(rewrite(saveCopy(newPlainPdf(), 'encrypt=aes-256,user-password=user,owner-password=owner')))

			expect(memory.prototype.grow).to.equal(before)
		})

		// MuPDF can read a failed allocation as a damaged file, repair it and finish → no error reaches rewritePdf, the file must still go
		describe('when a growth is refused and the work goes on without the memory', () => {
			// 100 000 pages = 6.5 GB, over any budget. Refusal swallowed, as MuPDF does when it repairs
			const refuseGrowth = () => {
				const Memory = (
					globalThis as unknown as {
						WebAssembly: { Memory: new (descriptor: { initial: number }) => { grow(delta: number): number } }
					}
				).WebAssembly.Memory
				sinon.stub(mupdf.PDFDocument.prototype, 'needsPassword').callsFake(function () {
					try {
						new Memory({ initial: 0 }).grow(100_000)
					} catch {
						// refusal swallowed on purpose: MuPDF reads it as damage and repairs
					}
					return false
				})
			}

			afterEach(() => {
				sinon.restore()
			})

			it('SECURITY: refuses the file although the call returned', async () => {
				refuseGrowth()

				const err = await failure(rewrite(saveCopy(newPlainPdf())))

				expect(err.message).to.equal(MESSAGE)
			})

			it('takes the limit off', async () => {
				const before = memory.prototype.grow
				refuseGrowth()

				await failure(rewrite(saveCopy(newPlainPdf())))

				expect(memory.prototype.grow).to.equal(before)
			})

			it('accepts the same file when nothing is refused', async () => {
				const out = await rewrite(saveCopy(newPlainPdf()))

				expect(openPdf(out).countPages()).to.equal(1)
			})
		})

		// `--frozen-intrinsics` make `WebAssembly` read only → `grow` not writable gives the same failure. Binding decision: refuse, never
		// run unbounded. Pin it here, not only in `limitWasmMemory`: a try/catch around the limit in `rewritePdf` keep every other spec green
		describe('in a process where the limit cannot be set', () => {
			const descriptor = Object.getOwnPropertyDescriptor(memory.prototype, 'grow') as PropertyDescriptor

			beforeEach(() => {
				Object.defineProperty(memory.prototype, 'grow', { ...descriptor, writable: false })
			})

			afterEach(() => {
				Object.defineProperty(memory.prototype, 'grow', descriptor)
			})

			it('SECURITY: refuses the file instead of re-encoding it with no bound on its memory', async () => {
				const err = await failure(rewrite(saveCopy(newPlainPdf())))

				expect(err.message).to.equal(
					'The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only'
				)
			})

			it('leaves the method as it was', async () => {
				await failure(rewrite(saveCopy(newPlainPdf())))

				expect(memory.prototype.grow).to.equal(descriptor.value)
			})
		})

		// 1 000 000 entries = 32 MB: inside the memory limit → the count check answers, not the limit
		it('leaves a file that fits in the limit to the check of the object count', async () => {
			const err = await failure(rewrite(newXrefBombPdf(1_000_000)))

			expect(err.message).to.equal('The PDF declares too many objects')
		})
	})

	// each entry of each dict + array read costs a JS wrapper → 4 values per byte + 500 000, 4 000 000 at most
	describe('what a file may hold of values', () => {
		it('SECURITY: refuses an array of 600 000 numbers in a file of a few hundred bytes', async () => {
			const bytes = newObjectStreamPdf(`[${'1 '.repeat(600_000)}]`)
			expect(bytes.length).to.be.below(2000)

			const err = await failure(rewrite(bytes))

			expect(err.message).to.equal('The PDF holds too many values')
		})

		it('accepts an array of 100 000 numbers in the same kind of file', async () => {
			const out = await rewrite(newObjectStreamPdf(`[${'1 '.repeat(100_000)}]`))

			expect(openPdf(out).countPages()).to.equal(1)
		})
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
		const { strip, linkSchemes } = resolvePdfOptions({})
		const out = await rewritePdf(saveCopy(newPlainPdf()), strip, linkSchemes)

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
