import { maxValues } from './maxValues.mjs'

/** counts a value, or the `weight` of one that costs more than a value: a string of many bytes */
export type TCount = (weight?: number) => void

/**
 * Build the function that counts the values of a file and refuses the file at the first one over the limit (`maxValues`).
 * Meant to be called for each entry of each dictionary and array the walk reads, with one counter for each walk, and with
 * a weight for a read that costs more than an entry (a string is read as a whole: `createScriptUriCheck`).
 *
 * @param size bytes of the file
 * @returns a function that throws `Error('The PDF holds too many values')` when what it was called with adds up to more than
 * the limit
 */
export function createValueCounter(size: number): TCount {
	const limit = maxValues(size)
	let counted = 0
	return (weight = 1) => {
		counted += weight
		if (counted > limit) throw new Error('The PDF holds too many values')
	}
}
