import { maxObjects } from './maxObjects.mjs'
import { maxValues } from './maxValues.mjs'

// What a re-encode may ask of the memory of the WebAssembly module of MuPDF, on top of what the module holds when the limit
// is set: 128 MiB, 32 bytes for each byte of the file, 1 KiB for each object the file may declare (`maxObjects`) and 256
// bytes for each value it may hold (`maxValues`), and never more than CEILING. Measured on files of the densest kind a
// program writes (annotations and structure elements packed into compressed object streams: up to 251 000 objects in one
// file, and 3.4 million values, in 211 000 objects, in another), a re-encode took at most 840 bytes for each object and 250
// bytes for each value, as the module grows its memory in jumps: the sum leaves room for such a file up to the point where
// CEILING decides (497 483 objects in a file of 6 MB, the most the object limit lets in, took 377 MiB; a flat 128 MiB plus
// 32 bytes for each byte of the file is 313 MiB and refuses it). A hostile file is what it stops: a few kilobytes of
// compressed data can make MuPDF ask for gigabytes (8 million declared objects, a chain of cross-reference sections that
// each declare millions, an object that holds millions of dictionaries) before anything counts them, and that memory is not
// the heap of JavaScript, so a limit on the heap of the thread (`resourceLimits`) does not see it.
const FLOOR = 128 * 1024 * 1024
const BYTES_PER_BYTE = 32
const BYTES_PER_OBJECT = 1024
const BYTES_PER_VALUE = 256
// What nothing can raise: the sum above grows with the size of the file, and a hostile file chooses its size, so padding it
// with random bytes would raise the sum up to gigabytes. The ceiling bounds the memory of the module only, not what else a
// thread holds (the file, copied into the worker and out of the module; a string read out of the module). Measured
// (`docs/code/files.md`), one thread took at most 1.03 GiB of the memory of the process, 50 MB of it the process itself, with
// a plain file of 105.5 MB, which passes; a hostile file took at most 0.85 GB, refused or not. A file that the limits of
// objects and values let in, and that still needs more than the ceiling, is refused for its memory, whatever it holds: a plain
// file of one page and one stream passes at 105.5 MB and is refused at 106.0 MB. The ceiling is applied at the first growth
// that would take the total over it, not at the total: the module asks for the room it needs and up to a fifth more, asks again
// for less when that is refused, and the refusal of the first request refuses the file even when the smaller one is granted
// (106.0 MB: 496 MiB granted in all). The refusal stays on purpose: telling a request that was absorbed from one that was lost
// is not possible from here, and a lost one, which MuPDF reads as a damaged file, can give a file with less in it
const CEILING = 512 * 1024 * 1024
// the unit `WebAssembly.Memory.grow` counts in
const PAGE = 65_536

// The build has no DOM library, so `WebAssembly` has no types: the part of it used here is described by hand
type TGrow = (this: object, delta: number) => number
const { prototype } = (globalThis as unknown as { WebAssembly: { Memory: { prototype: { grow: TGrow } } } }).WebAssembly.Memory

// A process started with `--frozen-intrinsics` has `WebAssembly` read only. No limit means no bound on what a hostile file
// asks for, so the work does not go on without one
function replaceGrow(replacement: TGrow) {
	try {
		prototype.grow = replacement
	} catch (cause) {
		throw new Error('The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only', {
			cause
		})
	}
}

/**
 * Refuse, from now until `release`, to let a WebAssembly memory grow by more than a budget, all growths counted together:
 * 128 MiB, 32 bytes for each byte of the file, 1 KiB for each object the file may declare and 256 bytes for each value it
 * may hold (`maxObjects`, `maxValues`). The module of Emscripten, which MuPDF is built with, grows its memory through
 * `WebAssembly.Memory.prototype.grow` and answers a refusal with a failed allocation, which MuPDF raises as an `Error`
 * (`malloc (64 bytes) failed`), or, for the cross-reference table, reads as a damaged file and rebuilds.
 *
 * The method is replaced on the prototype, for every memory of the thread, so call it only where nothing else of the thread
 * grows a memory (the worker of a re-encode), and with nothing awaited until `release`: two limits that overlap would
 * restore each other's method in the wrong order.
 *
 * @param size bytes of the file
 * @returns `exceeded()`: whether a growth was refused since now. `release()`: put the method back
 * @throws `Error` when the method cannot be replaced (a process started with `--frozen-intrinsics`); nothing is replaced
 */
export function limitWasmMemory(size: number) {
	const budget = Math.min(
		CEILING,
		FLOOR + BYTES_PER_BYTE * size + BYTES_PER_OBJECT * maxObjects(size) + BYTES_PER_VALUE * maxValues(size)
	)
	const grow = prototype.grow
	let granted = 0
	let exceeded = false
	replaceGrow(function (this: object, delta: number) {
		const bytes = delta * PAGE
		if (granted + bytes > budget) {
			exceeded = true
			throw new RangeError('The memory of the WebAssembly module may not grow any further')
		}
		const pages = grow.call(this, delta)
		granted += bytes
		return pages
	})
	return {
		exceeded: () => exceeded,
		release: () => {
			prototype.grow = grow
		}
	}
}
