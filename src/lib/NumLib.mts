// One optional sign, digits, at most one decimal part, nothing else (blanks at either end are allowed). After the comma was
// turned into a dot, so `3,14` and `3.14` are the same shape. No grouping, no exponent, no hex, no `Infinity`, no `.5`, no `1.`
// eslint-disable-next-line security/detect-unsafe-regex -- the only nested quantifier is the optional decimal group, which is not repeated, and no two neighbouring parts match the same character, so a match attempt is linear in the input
const PLAIN_NUMBER = /^\s*[+-]?\d+(?:\.\d+)?\s*$/

// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- public API: consumers import the class and call `NumLib.parseFloatFixed()`; replacing it with plain functions is a breaking change
export class NumLib {
	/************
	 * Parses a number typed with `.` or `,` as the decimal separator.
	 *
	 * Strict since 12.0.0: the whole input must be one number, an optional sign (`+` or `-`), digits, and at most one
	 * decimal part of `.` or `,` with digits on both sides (`'3,14'` and `'3.14'` are 3.14, `'-42'` is -42). Blanks at
	 * either end are ignored. Anything else gives `NaN`: a thousands separator (`'1.234,56'`, `'1,234.56'`, `'1 234'`),
	 * a second separator (`'1,2,3'`), trailing text (`'12abc'`, `'50%'`), an exponent (`'1e3'`), hex (`'0x10'`),
	 * `'Infinity'`, `'.5'`, `'1.'` and the empty string. A number beyond the range of a double (larger than about
	 * 1.8e308, written out in digits) gives `NaN` too, so the result is either `NaN` or a finite number.
	 *
	 * A lone separator followed by exactly three digits is still a decimal: `'1.234'` is 1.234, not 1234, because
	 * nothing in the text says it is a thousands separator. Parse by locale yourself when your input can be grouped.
	 *
	 * @param val
	 * @returns {number}
	 */
	static parseFloatFixed(val: string): number {
		const dotted = val.replace(',', '.')
		if (!PLAIN_NUMBER.test(dotted)) return NaN
		const parsed = parseFloat(dotted)
		return Number.isFinite(parsed) ? parsed : NaN
	}
} /* c8 ignore next */
