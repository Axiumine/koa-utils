/** The characters that open or close an array or an object. */
const BRACKETS = new Set(['[', '{', ']', '}'])

interface IScan {
	/** Inside a string, where a bracket is text. */
	inString: boolean
	/** The previous character was the backslash of an escape, so this one is part of the string whatever it is. */
	escaped: boolean
}

function step(scan: IScan, char: string): boolean {
	if (scan.escaped) {
		scan.escaped = false
	} else if (scan.inString) {
		scan.escaped = char === '\\'
		scan.inString = char !== '"'
	} else if (char === '"') {
		scan.inString = true
	} else {
		return BRACKETS.has(char)
	}
	return false
}

/**
 * Walk JSON text once and call `visit` with every bracket that is outside a string, in the order they are written (`[`, `{`,
 * `]` or `}`). A flat walk over the characters with no recursion and no allocation per level, so it is safe on text that
 * `JSON.parse` would turn into hundreds of megabytes. Brackets inside strings, and escaped quotes, are not visited. For valid
 * JSON the brackets are exact; for text that is not JSON they are only a bound, and `JSON.parse` refuses such text anyway.
 *
 * @param text the JSON text
 * @param visit called for each bracket; returning `true` stops the walk
 */
export function scanJsonBrackets(text: string, visit: (bracket: string) => boolean): void {
	const scan: IScan = { inString: false, escaped: false }
	for (const char of text) {
		if (step(scan, char) && visit(char)) {
			return
		}
	}
}
