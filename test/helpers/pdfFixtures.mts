// PDF fixtures built w/ mupdf. Every hidden item carry own marker → spec see what survived.
import * as mupdf from 'mupdf'

export type TPdfCategory =
	| 'javaScript'
	| 'actions'
	| 'embeddedFiles'
	| 'multimedia'
	| 'metadata'
	| 'links'
	| 'forms'
	| 'annotations'

/** marker → categories that remove it */
export const PDF_MARKERS: Record<string, TPdfCategory[]> = {
	'SECRET-DOC-JS': ['javaScript'],
	'SECRET-CHAINED-JS': ['javaScript'],
	'SECRET-JS-KEY': ['javaScript', 'multimedia', 'actions'],
	'SECRET-XFA': ['javaScript', 'forms'],
	'SECRET-LAUNCH': ['actions'],
	'SECRET-SUBMIT': ['actions'],
	'SECRET-REMOTE': ['actions'],
	'SECRET-RENDITION-ACTION': ['actions', 'multimedia'],
	'SECRET-ATTACHED': ['embeddedFiles'],
	'SECRET-EMBEDDED': ['embeddedFiles'],
	'SECRET-ASSOCIATED': ['embeddedFiles'],
	'SECRET-RELATED': ['embeddedFiles'],
	'SECRET-PORTFOLIO': ['embeddedFiles'],
	'SECRET-EF-ONLY': ['embeddedFiles'],
	'SECRET-RF-ONLY': ['embeddedFiles'],
	'SECRET-SCRIPT-NAME': ['javaScript'],
	'SECRET-FILE-NAME': ['embeddedFiles'],
	'SECRET-MEDIA': ['multimedia'],
	'SECRET-RENDITION-TREE': ['multimedia'],
	'SECRET-AUTHOR': ['metadata'],
	'SECRET-XMP': ['metadata'],
	'SECRET-PAGE-XMP': ['metadata'],
	'SECRET-PIECE': ['metadata'],
	'SECRET-MODIFIED': ['metadata'],
	'SECRET-THUMB': ['metadata'],
	'secret-link.example': ['links'],
	'SECRET-JS-URI': ['javaScript', 'links'],
	'SECRET-FIELD': ['forms'],
	'SECRET-COMMENT': ['annotations']
}

/** markers of `newUncountedPagePdf` → categories that remove them */
export const UNCOUNTED_MARKERS: Record<string, TPdfCategory[]> = {
	'SECRET-UNCOUNTED-MEDIA': ['multimedia'],
	'SECRET-UNCOUNTED-FIELD': ['forms'],
	'SECRET-UNCOUNTED-FILE': ['embeddedFiles'],
	'SECRET-UNCOUNTED-COMMENT': ['annotations'],
	'uncounted-link.example': ['links']
}

export const VISIBLE_TEXT = 'Visible text'

const RECT = [0, 0, 10, 10]

export const openPdf = (bytes: Uint8Array) => {
	const pdf = mupdf.Document.openDocument(bytes, 'application/pdf').asPDF()
	if (pdf === null) throw new Error('fixture is not a PDF')
	return pdf
}

export const saveCopy = (doc: mupdf.PDFDocument, options = '') => Buffer.from(doc.saveToBuffer(options).asUint8Array())

/** 1 page, visible text, nothing hidden */
export function newPlainPdf() {
	const doc = new mupdf.PDFDocument()
	const font = doc.addSimpleFont(new mupdf.Font('Helvetica'))
	const content = `BT /F1 12 Tf 10 100 Td (${VISIBLE_TEXT}) Tj ET`
	doc.insertPage(-1, doc.addPage([0, 0, 200, 200], 0, { Font: { F1: font } }, content))
	return doc
}

/** 2 pages in /Kids, root /Count says 1 → MuPDF never reach page 2 by index. Page 2 annotations carry the markers */
export function newUncountedPagePdf() {
	const doc = newPlainPdf()
	const second = doc.addPage([0, 0, 200, 200], 0, {}, '')
	doc.insertPage(-1, second)
	doc.getTrailer().get('Root').get('Pages').put('Count', 1)
	const annot = (entries: Record<string, unknown>) => doc.addObject({ Type: 'Annot', Rect: RECT, ...entries })
	second.put('Annots', [
		annot({ Subtype: '3D', Contents: doc.newString('SECRET-UNCOUNTED-MEDIA') }),
		annot({ Subtype: 'Widget', FT: 'Tx', T: doc.newString('name'), V: doc.newString('SECRET-UNCOUNTED-FIELD') }),
		annot({ Subtype: 'FileAttachment', Contents: doc.newString('SECRET-UNCOUNTED-FILE') }),
		annot({ Subtype: 'Text', Contents: doc.newString('SECRET-UNCOUNTED-COMMENT') }),
		annot({ Subtype: 'Link', A: { S: 'URI', URI: doc.newString('https://uncounted-link.example/') } })
	])
	return doc
}

export const pageText = (bytes: Uint8Array) => openPdf(bytes).loadPage(0).toStructuredText('').asText().trim()

/** 1 page, 1 image w/ soft mask → image dictionary hold a reference (`/SMask`) */
export function newImagePdf() {
	const doc = new mupdf.PDFDocument()
	const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 8, 8], true)
	pixmap.getPixels().fill(200)
	const image = doc.addImage(new mupdf.Image(pixmap))
	doc.insertPage(-1, doc.addPage([0, 0, 40, 40], 0, { XObject: { Im: image } }, 'q 40 0 0 40 0 0 cm /Im Do Q'))
	return doc
}

export const pageImage = (bytes: Uint8Array) => openPdf(bytes).findPage(0).get('Resources', 'XObject', 'Im')

/** page 1 rendered → image gone = other pixels */
export const pagePixels = (bytes: Uint8Array) => {
	const page = openPdf(bytes).loadPage(0)
	return Buffer.from(page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB).getPixels())
}

/** every object + decoded stream of the file as 1 text → compression hide nothing */
export function dumpPdf(bytes: Uint8Array) {
	const doc = openPdf(bytes)
	const parts = [doc.getTrailer().toString(true, true)]
	for (let num = 1; num < doc.countObjects(); num++) {
		const ref = doc.newIndirect(num)
		parts.push(ref.resolve().toString(true, true))
		if (ref.isStream()) parts.push(Buffer.from(ref.readStream().asUint8Array()).toString('latin1'))
	}
	return parts.join('\n')
}

export function newLoadedPdf() {
	const doc = newPlainPdf()
	const text = (value: string) => doc.newString(value)
	const stream = (value: string) => doc.addStream(value, {})
	const filespec = (marker: string, extra: Record<string, unknown> = {}) =>
		doc.addObject({ Type: 'Filespec', F: text('a.txt'), EF: { F: stream(marker) }, ...extra })
	const annot = (entries: Record<string, unknown>) => doc.addObject({ Type: 'Annot', Rect: RECT, ...entries })
	const link = (action: Record<string, unknown>) => annot({ Subtype: 'Link', A: action })

	const page = doc.findPage(0)
	const goToPage = [page, 'Fit']

	const attachment = annot({ Subtype: 'FileAttachment', FS: filespec('SECRET-ATTACHED') })
	const richMedia = annot({ Subtype: 'RichMedia', Contents: text('SECRET-MEDIA') })
	const widget = annot({ Subtype: 'Widget', FT: 'Tx', T: text('name'), V: text('SECRET-FIELD') })
	const screen = annot({
		Subtype: 'Screen',
		A: { S: 'Rendition', OP: 0, N: text('SECRET-RENDITION-ACTION'), JS: text('SECRET-JS-KEY') }
	})

	page.put('Annots', [
		link({ S: 'URI', URI: text('https://secret-link.example/') }),
		link({ S: 'URI', URI: text('javascript:SECRET-JS-URI') }),
		link({ S: 'GoTo', D: goToPage }),
		link({ S: 'GoToR', F: text('SECRET-REMOTE'), D: [0, 'Fit'] }),
		link({ S: 'Launch', F: text('SECRET-LAUNCH') }),
		widget,
		annot({ Subtype: 'Text', Contents: text('SECRET-COMMENT') }),
		attachment,
		richMedia,
		screen
	])
	page.put('AA', { O: { S: 'SubmitForm', F: text('SECRET-SUBMIT') } })
	page.put('Metadata', stream('SECRET-PAGE-XMP'))
	page.put('PieceInfo', { App: { Private: text('SECRET-PIECE') } })
	page.put('LastModified', text('SECRET-MODIFIED'))
	page.put('Thumb', stream('SECRET-THUMB'))

	const root = doc.getTrailer().get('Root')
	// OpenAction harmless itself, script chained behind it
	root.put('OpenAction', {
		S: 'GoTo',
		D: goToPage,
		Next: [doc.addObject({ S: 'JavaScript', JS: stream('SECRET-CHAINED-JS') })]
	})
	root.put('Names', {
		JavaScript: { Names: [text('SECRET-SCRIPT-NAME'), { S: 'JavaScript', JS: text('SECRET-DOC-JS') }] },
		EmbeddedFiles: {
			Names: [text('SECRET-FILE-NAME'), filespec('SECRET-EMBEDDED', { RF: { F: [text('b'), stream('SECRET-RELATED')] } })]
		},
		Renditions: { Names: [text('movie'), { Type: 'Rendition', N: text('SECRET-RENDITION-TREE') }] }
	})
	root.put('AcroForm', { Fields: [widget], XFA: stream('SECRET-XFA') })
	root.put('AF', [doc.addObject({ Type: 'Filespec', F: text('c.txt'), Desc: text('SECRET-ASSOCIATED') })])
	root.put('Collection', { D: text('SECRET-PORTFOLIO') })
	// file specs under key nothing removes → EF + RF go by own rule, not along w/ name tree
	root.put('KeptFiles', [
		filespec('SECRET-EF-ONLY'),
		doc.addObject({ Type: 'Filespec', F: text('d.txt'), RF: { F: [text('e.txt'), stream('SECRET-RF-ONLY')] } })
	])
	root.put('Metadata', stream('SECRET-XMP'))
	doc.getTrailer().put('Info', doc.addObject({ Author: text('SECRET-AUTHOR') }))
	return doc
}

/** `dictionaries` direct dicts in 1 array, all point `/Annots` at 1 indirect list: 1 `3D` annot + `entries` links */
export function newSharedListPdf(dictionaries: number, entries: number) {
	const doc = newPlainPdf()
	const media = doc.addObject({ Type: 'Annot', Subtype: '3D', Rect: RECT, Contents: doc.newString('SECRET-SHARED-MEDIA') })
	const link = doc.addObject({ Type: 'Annot', Subtype: 'Link', Rect: RECT })
	const list = doc.addObject([media, ...Array.from({ length: entries }, () => link)])
	doc.getTrailer()
		.get('Root')
		.put(
			'Shared',
			Array.from({ length: dictionaries }, () => ({ Annots: list }))
		)
	return doc
}
