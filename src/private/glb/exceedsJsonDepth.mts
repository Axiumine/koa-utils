import { scanJsonBrackets } from './scanJsonBrackets.mjs'

/** An opening bracket goes one level down, a closing one one level up. */
const isOpening = (bracket: string): boolean => bracket === '[' || bracket === '{'

/**
 * True when the JSON text nests arrays and objects deeper than `max` levels, the outermost one being level 1. A flat walk
 * over the characters with no recursion and no allocation per level, so it is safe on text that `JSON.parse` would turn
 * into hundreds of megabytes. Brackets inside strings, and escaped quotes, do not count. For valid JSON the answer is
 * exact; for text that is not JSON it is only a bound, and `JSON.parse` refuses such text anyway.
 */
export function exceedsJsonDepth(text: string, max: number): boolean {
	let depth = 0
	let exceeded = false
	scanJsonBrackets(text, (bracket) => {
		depth += isOpening(bracket) ? 1 : -1
		exceeded = depth > max
		return exceeded
	})
	return exceeded
}
