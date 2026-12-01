// What a re-encode may spend on the cross-reference table of one file. MuPDF takes every number up to the declared size as
// an object, free entries included, and a table of free entries compresses about 1000:1: 31 KB declared 8 million
// objects. Measured on real files (documents, reports, forms, drawings) the densest ones hold 1 object per 70 bytes, so 1
// per 4 bytes leaves room for any file written by a program. An object costs MuPDF up to about 840 bytes of the memory of
// the WebAssembly module for the work of a re-encode (the document is opened, walked, and written twice):
// `limitWasmMemory` sizes its budget from this limit: a file that passes it is refused for its memory only when it needs
// more than the ceiling of that budget.
const MIN_OBJECTS = 10_000
const BYTES_PER_OBJECT = 4
const MAX_OBJECTS = 500_000

/**
 * The number of objects a file may declare: 10 000 and one more for each 4 bytes of the file, 500 000 at most.
 *
 * @param size bytes of the file
 */
export function maxObjects(size: number) {
	return Math.min(MAX_OBJECTS, MIN_OBJECTS + size / BYTES_PER_OBJECT)
}
