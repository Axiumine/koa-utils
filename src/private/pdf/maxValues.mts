// What a re-encode may spend on the values of one file, for each walk of its objects. MuPDF hands each value it is asked for
// to JavaScript as a wrapper that costs about 130 bytes of the heap for a while, whatever it holds, and an array of millions
// of names or numbers is a few kilobytes of a compressed file: 29 KB held 10 million and one worker took 1.1 GB. Measured on
// real files (reports, forms, drawings, scans) the densest held 0.07 values for each byte, so 4 for each byte leaves room
// for any file written by a program. A value costs MuPDF up to about 250 bytes of the memory of the WebAssembly module for
// the work of a re-encode: `limitWasmMemory` sizes its budget from this limit: a file that passes it is refused for its
// memory only when it needs more than the ceiling of that budget, and for the heap of its thread (`reEncodePdf`) before that
// when it is as dense as 2 million values in 3.7 MB.
const MIN_VALUES = 500_000
const VALUES_PER_BYTE = 4
const MAX_VALUES = 4_000_000

/**
 * The number of values a walk may read in a file: 500 000 and four more for each byte of the file, 4 000 000 at most.
 *
 * @param size bytes of the file
 */
export function maxValues(size: number) {
	return Math.min(MAX_VALUES, MIN_VALUES + size * VALUES_PER_BYTE)
}
