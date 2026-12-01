// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- public API: consumers import the class and call `NumLib.parseFloatFixed()`; replacing it with plain functions is a breaking change
export class NumLib {
	/************
	 * parseFloat wants '.' as the decimal separator !!
	 *
	 * Replaces every `,` with `.`, then calls `parseFloat`. That is all: it handles a comma as the decimal separator
	 * (`'3,14'` is 3.14) and nothing else. It does NOT understand thousands separators, and it does not reject trailing
	 * characters: `'1.234,56'` and `'1,234.56'` both give 1.234 (not 1234.56), `'1,2,3'` gives 1.2 and `'12abc'` gives
	 * 12. `NaN` is not the only non-number result: `'1e400'` and `'Infinity'` give `Infinity`, `'0x10'` gives 0, and
	 * `'1,5e2'` gives 150. Do not use it on a price or a quantity typed by a user without validating the format first.
	 *
	 * @param val
	 * @returns {number}
	 */
	static parseFloatFixed(val: string): number {
		return parseFloat(val.replace(/,/g, '.'))
	}
} /* c8 ignore next */
