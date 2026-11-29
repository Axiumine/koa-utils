import type { TPdfStrip } from './resolvePdfOptions.mjs'
import { stripPdf } from './stripPdf.mjs'

// `garbage=yes` leaves out the objects nothing references any more, the removed ones included, and keeps the number of
// every other object. `compact` is left out on purpose: it renumbers, and while it does so MuPDF copies every object that
// has more than one reference and whose dictionary holds a reference, and the copy loses its stream. `mupdf` 1.28.6 leaves
// one reference too many on each object handed to JavaScript (see `rewritePdf`), so images left the file. `deduplicate`
// renumbers too, and it, `clean` and `sanitize` each changed how pages of real files render
const CLEAN_OPTIONS = 'garbage=yes,compress,encrypt=none'
// `objstms` packs the objects that are not streams into compressed object streams (PDF 1.5) and renumbers nothing: without
// it a file that came with object streams was written back up to twice as big. MuPDF 1.28.6 packs the unreferenced objects
// too, whatever `garbage` says, so content that was just removed would stay in the file: it is only ever used on the output
// of a save without it, which holds no such object
const PACK_OPTIONS = `${CLEAN_OPTIONS},objstms`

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
	const cleaned = new mupdf.PDFDocument(document.saveToBuffer(CLEAN_OPTIONS))
	// copied out: the buffer is a view of the memory of the WebAssembly module
	return cleaned.saveToBuffer(PACK_OPTIONS).asUint8Array().slice()
}
