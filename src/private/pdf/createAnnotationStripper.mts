import type { PDFObject } from 'mupdf'

import type { TCount } from './createValueCounter.mjs'
import { clearDictionary } from './pdfDictionary.mjs'
import { ANNOTATION_CATEGORY } from './pdfStripRules.mjs'
import { readNameOrString } from './readNameOrString.mjs'
import type { TPdfStrip } from './resolvePdfOptions.mjs'

// Taking an entry off a list makes MuPDF move every entry after it, and a list of hundreds of thousands of entries, with the
// ones to keep at its end, is moved as many times as the others are removed. A move of an entry costs about 0.025 ns and the
// read of a value 0.4 us (measured), a 16 000th: an entry is charged 1 value for each 4 096 that are moved, which is more than
// it costs, and a list of ordinary size pays 1 for each entry removed
const ENTRIES_PER_VALUE = 4096

function isStrippedAnnotation(annotation: PDFObject, strip: TPdfStrip, count: TCount) {
	const subtype = readNameOrString(annotation.get('Subtype'), count)
	// a link goes with its action, `links` or `actions`: what is left of it does nothing
	if (subtype === 'Link') return false
	return strip.has(ANNOTATION_CATEGORY.get(subtype) ?? 'annotations')
}

function stripAnnotationList(annotations: PDFObject, strip: TPdfStrip, count: TCount) {
	for (let at = annotations.length - 1; at >= 0; at--) {
		count()
		const annotation = annotations.get(at)
		if (!annotation.isDictionary() || isStrippedAnnotation(annotation, strip, count)) {
			// emptied as well as unlisted: a structure tree can still reference it
			if (annotation.isDictionary()) clearDictionary(annotation, count)
			// the entries after this one are the ones MuPDF moves
			count(Math.ceil((annotations.length - 1 - at) / ENTRIES_PER_VALUE))
			annotations.delete(at)
		}
	}
}

/**
 * Build the function that takes the removed annotations off the `/Annots` list of a dictionary. A dictionary with no
 * list, or with something that is not one, has nothing to take off.
 *
 * A list that is an indirect object is cleaned once for each object number that points at it: each dictionary that
 * references it costs a few bytes of a file, the list thousands of entries, and cleaning it for every reference would
 * multiply the two. An object that holds nothing but a reference to the list (an alias) is another number, so a list
 * with many aliases is cleaned once for each of them, as the walk of the objects visits it once for each. Build a new
 * function for each walk of the document.
 *
 * @param strip the categories to remove
 * @param count called for each entry of a list and of an annotation that is read, with a weight for each entry removed from
 * an annotation (`clearDictionary`), with a weight for each annotation taken off a list: the entries after it, as many
 * 4 096ths, for MuPDF moves them, so that time that grows with the square of the length of a list is charged for, and with
 * the weight of a subtype of 64 characters or more (`readNameOrString`)
 */
export function createAnnotationStripper(strip: TPdfStrip, count: TCount) {
	const cleaned = new Set<number>()
	return (dictionary: PDFObject) => {
		const annotations = dictionary.get('Annots')
		if (annotations.isIndirect()) {
			const number = annotations.asIndirect()
			if (cleaned.has(number)) return
			cleaned.add(number)
		}
		stripAnnotationList(annotations, strip, count)
	}
}
