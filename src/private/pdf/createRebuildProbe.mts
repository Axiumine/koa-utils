import { randomUUID } from 'node:crypto'

import type { PDFDocument } from 'mupdf'

/**
 * Mark an open document, so that a rebuild of its cross-reference table can be told afterwards. MuPDF rebuilds the table, in
 * the middle of whatever reads the objects, when it reads one whose offset is wrong: it then scans the file and reads every
 * object again, and what was removed from the objects it had already handed out is back. The mark is an entry put in the
 * catalog, which the rebuild reads again from the file, so it is gone. The key and the value are made up for each probe: no
 * file can hold them. The catalog and not the trailer: `getTrailer()` of a file with a cross-reference stream answers a copy
 * each time, and an entry put in it does not stay.
 *
 * @returns a function that takes the mark off the catalog, and tells whether the table was rebuilt since the probe was made.
 * Call it once
 */
export function createRebuildProbe(pdf: PDFDocument) {
	const key = randomUUID()
	const token = randomUUID()
	pdf.getTrailer().get('Root').put(key, pdf.newString(token))
	return () => {
		const catalog = pdf.getTrailer().get('Root')
		// a value that is not a string, or is absent, reads as empty
		const rebuilt = catalog.get(key).asString() !== token
		catalog.delete(key)
		return rebuilt
	}
}
