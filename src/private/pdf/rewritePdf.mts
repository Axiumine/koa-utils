import type { TPdfStrip } from './resolvePdfOptions.mjs'
import { stripPdf } from './stripPdf.mjs'

// `compact` leaves out the objects nothing references any more, the removed ones included. MuPDF's `deduplicate`, `clean`
// and `sanitize` are left out on purpose: on real files each of them changed how pages render
const SAVE_OPTIONS = 'garbage=compact,compress,encrypt=none'

/**
 * Parse a PDF, remove what `strip` says and write it as a new file.
 *
 * Meant for a worker thread that ends afterwards (`rewritePdfWorker`), so nothing is released here. Releasing would not
 * be enough: `mupdf` 1.28.6 takes two references for every object it hands to JavaScript and gives back one, so each
 * file would leave its objects in the memory of the WebAssembly module for the life of the thread.
 *
 * @throws `Error` for a password protected file, a file without pages or one MuPDF cannot read
 */
export async function rewritePdf(bytes: Uint8Array, strip: TPdfStrip): Promise<Uint8Array> {
	// loaded at first use: only a caller that re-encodes a PDF needs the optional peer
	const mupdf = await import('mupdf')
	const document = new mupdf.PDFDocument(bytes)
	if (document.needsPassword()) throw new Error('The PDF is password protected')
	if (document.countPages() < 1) throw new Error('The PDF has no pages')
	stripPdf(document, strip)
	// copied out: the buffer is a view of the memory of the WebAssembly module
	return document.saveToBuffer(SAVE_OPTIONS).asUint8Array().slice()
}
