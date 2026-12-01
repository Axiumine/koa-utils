/** What a bracket does to the depth, outside a string. Every other character leaves it alone. */
const DEPTH_STEP = new Map([
	['[', 1],
	['{', 1],
	[']', -1],
	['}', -1]
])

interface IScan {
	depth: number
	/** Inside a string, where a bracket is text. */
	inString: boolean
	/** The previous character was the backslash of an escape, so this one is part of the string whatever it is. */
	escaped: boolean
}

function step(scan: IScan, char: string): void {
	if (scan.escaped) {
		scan.escaped = false
	} else if (scan.inString) {
		scan.escaped = char === '\\'
		scan.inString = char !== '"'
	} else if (char === '"') {
		scan.inString = true
	} else {
		scan.depth += DEPTH_STEP.get(char) ?? 0
	}
}

/**
 * True when the JSON text nests arrays and objects deeper than `max` levels, the outermost one being level 1. A flat walk
 * over the characters with no recursion and no allocation per level, so it is safe on text that `JSON.parse` would turn
 * into hundreds of megabytes. Brackets inside strings, and escaped quotes, do not count. For valid JSON the answer is
 * exact; for text that is not JSON it is only a bound, and `JSON.parse` refuses such text anyway.
 */
export function exceedsJsonDepth(text: string, max: number): boolean {
	const scan: IScan = { depth: 0, inString: false, escaped: false }
	for (const char of text) {
		step(scan, char)
		if (scan.depth > max) {
			return true
		}
	}
	return false
}
