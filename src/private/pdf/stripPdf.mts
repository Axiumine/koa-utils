import type { PDFDocument, PDFObject } from 'mupdf'

import { assertObjectCount } from './assertObjectCount.mjs'
import { createAnnotationStripper } from './createAnnotationStripper.mjs'
import { createRebuildProbe } from './createRebuildProbe.mjs'
import { createUriRemovalCheck } from './createUriRemovalCheck.mjs'
import { createValueCounter, type TCount } from './createValueCounter.mjs'
import { clearDictionary, visitDictionaries } from './pdfDictionary.mjs'
import { ACTION_CATEGORY, ANY_KEYS, CATALOG_KEYS, NAME_TREE_KEYS, TRAILER_KEYS } from './pdfStripRules.mjs'
import { readNameOrString } from './readNameOrString.mjs'
import type { TPdfStrip } from './resolvePdfOptions.mjs'

function removeKeys(dictionary: PDFObject, rules: typeof ANY_KEYS, strip: TPdfStrip) {
	for (const [category, keys] of rules) {
		if (strip.has(category)) {
			for (const key of keys) dictionary.delete(key)
		}
	}
}

function isStrippedAction(action: PDFObject, strip: TPdfStrip, isRemovedUri: (uri: PDFObject) => boolean, count: TCount) {
	const type = readNameOrString(action.get('S'), count)
	const category = ACTION_CATEGORY.get(type)
	if (category !== undefined && strip.has(category)) return true
	return type === 'URI' && isRemovedUri(action.get('URI'))
}

function createCleaner(pdf: PDFDocument, strip: TPdfStrip, count: TCount, linkSchemes: readonly string[]) {
	// An address goes when its scheme is not on the list, `links` or not. One that runs a script goes too when `javaScript` is
	// removed: it is JavaScript, whatever the list says
	const isRemovedUri = createUriRemovalCheck(
		pdf.getTrailer().get('Root', 'URI', 'Base'),
		count,
		linkSchemes,
		strip.has('javaScript')
	)
	// Every dictionary, not the pages the root `/Count` reaches: a page listed in `/Kids` only, or in no tree at all, is
	// written out with its annotations
	const stripAnnotations = createAnnotationStripper(strip, count)
	return (dictionary: PDFObject) => {
		if (isStrippedAction(dictionary, strip, isRemovedUri, count)) {
			clearDictionary(dictionary, count)
			return
		}
		removeKeys(dictionary, ANY_KEYS, strip)
		stripAnnotations(dictionary)
	}
}

function stripCatalog(pdf: PDFDocument, strip: TPdfStrip) {
	const catalog = pdf.getTrailer().get('Root')
	removeKeys(catalog, CATALOG_KEYS, strip)
	const names = catalog.get('Names')
	if (names.isDictionary()) removeKeys(names, NAME_TREE_KEYS, strip)
}

// Read again each time, and bound each time: resolving an object whose offset is wrong makes MuPDF rebuild the table by
// scanning the file, and the rebuilt table declares as many objects as the highest number written in the file
function boundedObjectCount(pdf: PDFDocument, size: number) {
	const count = pdf.countObjects()
	assertObjectCount(count, size)
	return count
}

// A file that MuPDF repaired when it opened it answers the first read of some objects that sit in an object stream with null,
// and the next read with the object: one read more, for what answered null. Every other object is read once
function resolveObject(pdf: PDFDocument, number: number) {
	const object = pdf.newIndirect(number).resolve()
	return object.isNull() ? pdf.newIndirect(number).resolve() : object
}

// Every read made through a reference answers null the first time, for such an object, and so does each read of the rules:
// the type of an action, of an annotation, a list of annotations, an address, the names of the catalog. A rule that sees
// null does nothing, and the content it was written for stays in the file, while an annotation it takes for no dictionary
// is taken off its list. So all the objects are read here, once each, before any rule reads one: the reads of the rules are
// answered from what the document holds
function loadObjects(pdf: PDFDocument, size: number) {
	for (let number = 1; number < boundedObjectCount(pdf, size); number++) resolveObject(pdf, number)
}

function walk(pdf: PDFDocument, strip: TPdfStrip, size: number, linkSchemes: readonly string[]) {
	loadObjects(pdf, size)
	stripCatalog(pdf, strip)
	removeKeys(pdf.getTrailer(), TRAILER_KEYS, strip)

	const count = createValueCounter(size)
	const clean = createCleaner(pdf, strip, count, linkSchemes)
	visitDictionaries(pdf.getTrailer(), clean, count)
	for (let number = 1; number < boundedObjectCount(pdf, size); number++) {
		visitDictionaries(pdf.newIndirect(number).resolve(), clean, count)
	}
}

// A rebuild of the table forgets what the walk removed before it, so one that comes after the walk began makes the whole walk run
// again, with new caches and a new counter. The load pass takes the rebuild an object with a wrong offset causes (34 shapes of
// damaged files were tried: every one rebuilt inside it), before any rule removes anything. The mark is planted before it all
// the same: it is what tells a rebuild at any other time
function walkOnce(pdf: PDFDocument, strip: TPdfStrip, size: number, linkSchemes: readonly string[]) {
	const wasRebuilt = createRebuildProbe(pdf)
	walk(pdf, strip, size, linkSchemes)
	return wasRebuilt()
}

/**
 * Remove from an open document what `strip` asks for. The removed objects are only unreachable afterwards: the document
 * must be saved with garbage collection for them to leave the file.
 *
 * Every object is read once before any rule runs (the load pass), so that a rule that reads through a reference answers from
 * what the document holds, also for an object of an object stream that MuPDF cannot load to its end.
 *
 * MuPDF rebuilds the table of the file when it reads an object whose offset is wrong, and the rebuild reads every object from
 * the file again, so what a walk removed before it is back. The load pass reads every object before any rule runs, so that
 * rebuild comes inside the load pass, where nothing is removed yet. The walk plants a mark all the same, and runs again on the
 * rebuilt table, once, when the mark is gone at the end: a safeguard for a rebuild after the load pass. No file that makes
 * MuPDF do that is known (34 shapes of damage were tried), so only call counts and a simulated rebuild pin it. A file that is
 * rebuilt again during the second walk is refused: nothing can be said of what it still holds. MuPDF 1.28.6 rebuilds a
 * document at most once, so no file does that.
 *
 * @param pdf the open document; it is changed in place
 * @param strip what to remove, as resolved from the options of the caller
 * @param size bytes of the file: the number of objects is checked against it at every object (`assertObjectCount`), and
 * the number of values read against it as well (`createValueCounter`, a counter for each walk)
 * @param linkSchemes the schemes an address of a URI action may have to stay (`https`); any other address loses its action
 * @throws `Error` when the document declares more objects than `size` allows, at any time during a walk, holds more values
 * than it allows in a walk, or is rebuilt during both walks
 */
export function stripPdf(pdf: PDFDocument, strip: TPdfStrip, size: number, linkSchemes: readonly string[]) {
	if (!walkOnce(pdf, strip, size, linkSchemes)) return
	if (walkOnce(pdf, strip, size, linkSchemes)) throw new Error('The PDF was rebuilt again while it was cleaned')
}
