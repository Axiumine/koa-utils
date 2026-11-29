import type { PDFDocument, PDFObject } from 'mupdf'

import { clearDictionary, visitDictionaries } from './pdfDictionary.mjs'
import { ACTION_CATEGORY, ANNOTATION_CATEGORY, ANY_KEYS, CATALOG_KEYS, NAME_TREE_KEYS, TRAILER_KEYS } from './pdfStripRules.mjs'
import type { TPdfStrip } from './resolvePdfOptions.mjs'

function removeKeys(dictionary: PDFObject, rules: typeof ANY_KEYS, strip: TPdfStrip) {
	for (const [category, keys] of rules) {
		if (strip.has(category)) {
			for (const key of keys) dictionary.delete(key)
		}
	}
}

function isStrippedAnnotation(annotation: PDFObject, strip: TPdfStrip) {
	const subtype = annotation.get('Subtype').asName()
	// a link goes with its action, `links` or `actions`: what is left of it does nothing
	if (subtype === 'Link') return false
	return strip.has(ANNOTATION_CATEGORY.get(subtype) ?? 'annotations')
}

function stripAnnotationList(annotations: PDFObject, strip: TPdfStrip) {
	for (let at = annotations.length - 1; at >= 0; at--) {
		const annotation = annotations.get(at)
		if (!annotation.isDictionary() || isStrippedAnnotation(annotation, strip)) {
			// emptied as well as unlisted: a structure tree can still reference it
			if (annotation.isDictionary()) clearDictionary(annotation)
			annotations.delete(at)
		}
	}
}

function stripAnnotations(pdf: PDFDocument, strip: TPdfStrip) {
	for (let page = 0; page < pdf.countPages(); page++) {
		// no list on the page, or something that is not one, has length 0
		stripAnnotationList(pdf.findPage(page).get('Annots'), strip)
	}
}

function cleanDictionary(dictionary: PDFObject, strip: TPdfStrip) {
	const category = ACTION_CATEGORY.get(dictionary.get('S').asName())
	if (category !== undefined && strip.has(category)) {
		clearDictionary(dictionary)
		return
	}
	removeKeys(dictionary, ANY_KEYS, strip)
}

function stripCatalog(pdf: PDFDocument, strip: TPdfStrip) {
	const catalog = pdf.getTrailer().get('Root')
	removeKeys(catalog, CATALOG_KEYS, strip)
	const names = catalog.get('Names')
	if (names.isDictionary()) removeKeys(names, NAME_TREE_KEYS, strip)
}

/**
 * Remove from an open document what `strip` asks for. The removed objects are only unreachable afterwards: the document
 * must be saved with garbage collection for them to leave the file.
 */
export function stripPdf(pdf: PDFDocument, strip: TPdfStrip) {
	stripAnnotations(pdf, strip)
	stripCatalog(pdf, strip)
	removeKeys(pdf.getTrailer(), TRAILER_KEYS, strip)

	const clean = (dictionary: PDFObject) => {
		cleanDictionary(dictionary, strip)
	}
	visitDictionaries(pdf.getTrailer(), clean)
	// Stryker disable next-line EqualityOperator: only the <= replacement is equivalent (the number one past the last entry resolves to null, which holds no dictionary to visit). The >= replacement visits no object and is not equivalent: Stryker cannot disable one replacement only, so it was applied by hand and the rewritePdf specs that expect content to leave the file fail on it.
	for (let number = 1; number < pdf.countObjects(); number++) {
		visitDictionaries(pdf.newIndirect(number).resolve(), clean)
	}
}
