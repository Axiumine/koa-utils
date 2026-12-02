import { scanJsonBrackets } from './scanJsonBrackets.mjs'

/**
 * The number of objects and arrays in the JSON text, at any depth: every `[` and `{` that is outside a string. It is what
 * `JSON.parse` makes of the text, one value for each, and what the Khronos validator then builds its own objects from, so
 * it bounds the memory of both whatever the names of the collections are. A walk over the characters that parses nothing,
 * so it is safe on text that `JSON.parse` would turn into hundreds of megabytes. Brackets inside strings do not count. For
 * valid JSON the answer is exact; for text that is not JSON it is only a bound.
 */
export function countJsonObjects(text: string): number {
	let count = 0
	scanJsonBrackets(text, (bracket) => {
		if (bracket === '[' || bracket === '{') {
			count++
		}
		return false
	})
	return count
}
