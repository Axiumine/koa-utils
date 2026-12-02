import type { PDFDocument } from 'mupdf'

import { limitWasmMemory } from './limitWasmMemory.mjs'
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

const MEMORY_REFUSAL = 'The PDF needs too much memory'

function rewrite(Document: typeof PDFDocument, bytes: Uint8Array, strip: TPdfStrip, linkSchemes: readonly string[]) {
	const document = new Document(bytes)
	if (document.needsPassword()) throw new Error('The PDF is password protected')
	if (document.countPages() < 1) throw new Error('The PDF has no pages')
	// bounds the objects it walks, each of which costs a wrapper, and so the two saves that write them all
	stripPdf(document, strip, bytes.length, linkSchemes)
	const cleaned = new Document(document.saveToBuffer(CLEAN_OPTIONS))
	// copied out: the buffer is a view of the memory of the WebAssembly module
	return cleaned.saveToBuffer(PACK_OPTIONS).asUint8Array().slice()
}

/**
 * Parse a PDF, remove what `strip` says and the addresses whose scheme is not in `linkSchemes`, and write it as a new file.
 *
 * Meant for a worker thread that ends afterwards (`rewritePdfWorker`), so nothing is released here. Releasing would not
 * be enough: `mupdf` 1.28.6 takes two references for every object it hands to JavaScript and gives back one, so each
 * file would leave its objects in the memory of the WebAssembly module for the life of the thread.
 *
 * The memory of the WebAssembly module may grow only by a budget that depends on the size of the file, and by 512 MiB at
 * most, while it runs (`limitWasmMemory`). The limit is taken off before it returns or throws. A growth that is refused
 * refuses the file, whether MuPDF raised an error or went on without the memory.
 *
 * @throws `Error` for a password protected file, a file without pages, a file that declares more objects, or holds more
 * values, than its size allows (`assertObjectCount` and `createValueCounter`, in `stripPdf`), a file that MuPDF rebuilds
 * again while its objects are walked a second time (`stripPdf`), a file that needs more memory than the limit gives, a
 * process in which the limit cannot be set (`--frozen-intrinsics`) or a file MuPDF cannot read
 */
export async function rewritePdf(bytes: Uint8Array, strip: TPdfStrip, linkSchemes: readonly string[]): Promise<Uint8Array> {
	// loaded at first use: only a caller that re-encodes a PDF needs the optional peer
	const mupdf = await import('mupdf')
	// Nothing is awaited from here to the end: the limit is on for this call only, and no other call can overlap it
	const limit = limitWasmMemory(bytes.length)
	let rewritten: Uint8Array
	try {
		rewritten = rewrite(mupdf.PDFDocument, bytes, strip, linkSchemes)
	} catch (error) {
		limit.release()
		// MuPDF answers a refused growth with the error of a failed allocation: say what it was
		if (limit.exceeded()) throw new Error(MEMORY_REFUSAL)
		throw error
	}
	limit.release()
	// MuPDF does not always raise an error when a growth is refused: it can read the failed allocation as a damaged file and
	// repair it (a table of cross-reference sections), and what it wrote then is what it could read with less. Such a file is
	// refused as well: it asked for more than the limit gives
	if (limit.exceeded()) throw new Error(MEMORY_REFUSAL)
	return rewritten
}
