import { maxObjects } from './maxObjects.mjs'

/**
 * Refuse a file that declares more objects than its size allows (`maxObjects`). Meant to run before anything walks the
 * objects. This bounds the table and the number of objects the walk visits, not what they hold: the memory of the file is
 * bounded by `limitWasmMemory`, and the time by the timeout.
 *
 * @param declared objects the file declares
 * @param size bytes of the file
 * @throws `Error` when `declared` is over the limit
 */
export function assertObjectCount(declared: number, size: number) {
	if (declared > maxObjects(size)) throw new Error('The PDF declares too many objects')
}
