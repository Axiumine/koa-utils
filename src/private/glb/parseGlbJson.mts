import type { IGlbReason } from '../../files/IGlbSanitiseResult.mjs'
import { countJsonObjects } from './countJsonObjects.mjs'
import { exceedsJsonDepth } from './exceedsJsonDepth.mjs'
import { limitReasons } from './glbReason.mjs'
import { hasNonFiniteNumber } from './hasNonFiniteNumber.mjs'
import { type IJsonObject, isObject } from './jsonAccess.mjs'

export type IGlbJsonResult = { json: IJsonObject; reasons: [] } | { json: null; reasons: IGlbReason[] }

/**
 * Levels of arrays and objects the JSON chunk may nest, the root object being level 1. Real glTF stays under 10, and
 * `extras` and extension data are the deepest parts. The Khronos validator recurses on nested arrays and overflows its
 * stack, outside any `try`, a few thousand levels down, so this bound is checked before the text is parsed.
 */
const MAX_JSON_DEPTH = 64

const NOT_JSON = 'the JSON chunk is not valid UTF-8 JSON'

const OUT_OF_RANGE = 'the JSON chunk holds a number outside the range of a double'

const invalid = (message: string): IGlbJsonResult => ({ json: null, reasons: [{ code: 'JSON_INVALID', message }] })

/** The chunk as strict UTF-8 text, or `null` when a byte sequence is not UTF-8. */
function decode(chunk: Uint8Array): string | null {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(chunk)
	} catch {
		return null
	}
}

/** The parsed value in a box, so that `null` and `undefined` stay values, or `null` for text that is not JSON. */
function parse(text: string): { value: unknown } | null {
	try {
		return { value: JSON.parse(text) }
	} catch {
		return null
	}
}

/**
 * Decode the JSON chunk as strict UTF-8 and parse it. The result must be one JSON object, nested no deeper than 64
 * levels and holding no more than `maxObjects` objects and arrays in all: both are measured on the text first, so a hostile
 * chunk never becomes a deep or a huge structure in memory (the count is `LIMIT_EXCEEDED` with `limit: 'maxJsonObjects'`).
 * No number in it may be outside the range of a double (`1e400` parses as `Infinity`, which the Khronos validator cannot
 * read and which ends the host process), so every later stage sees finite numbers only.
 *
 * @param chunk the bytes of the JSON chunk
 * @param maxObjects the most objects and arrays the text may hold, from `IGlbPolicy.maxJsonObjects`
 */
export function parseGlbJson(chunk: Uint8Array, maxObjects: number): IGlbJsonResult {
	const text = decode(chunk)
	if (text === null) {
		return invalid(NOT_JSON)
	}
	if (exceedsJsonDepth(text, MAX_JSON_DEPTH)) {
		return invalid(`the JSON chunk is nested deeper than ${MAX_JSON_DEPTH} levels`)
	}
	const objects = countJsonObjects(text)
	if (objects > maxObjects) {
		return { json: null, reasons: limitReasons('maxJsonObjects', 'objects and arrays in the JSON chunk', objects, maxObjects) }
	}
	const parsed = parse(text)
	if (parsed === null) {
		return invalid(NOT_JSON)
	}
	if (!isObject(parsed.value)) {
		return invalid('the JSON chunk does not hold one JSON object')
	}
	return hasNonFiniteNumber(parsed.value) ? invalid(OUT_OF_RANGE) : { json: parsed.value, reasons: [] }
}
