const DIGITS = /^\d+$/

/**
 * Turns the value of one environment variable into a whole number, strictly: only a string made of decimal digits
 * counts (`'5000'`, `'0'`, `'007'`). Anything else is `undefined`, as if the variable were unset: empty, `'30s'`,
 * `'1e3'`, `' 5 '`, `'-5'`, `'1.5'`, and a run of digits too large to be an exact number.
 *
 * It is the opposite of `envInt` on purpose. `envInt` reads leading digits as `parseInt` always did, which suits
 * settings that were parsed that way before. This one is for a setting that did nothing until now (`MARIADB_TIMEOUT`):
 * if `'30s'` or `'1e3'` were read by prefix they would become a real timeout of 30 ms or 1 ms and the server would abort
 * every statement, where a malformed value used to be ignored.
 *
 * The call site passes `process.env['NAME']` itself, so the variable is read at call time and stays a literal key.
 */
export const envDigits = (value: string | undefined): number | undefined => {
	// the template turns an unset variable into 'undefined', which is not digits, like an empty one
	const parsed = DIGITS.test(`${value}`) ? Number(value) : Number.NaN
	return Number.isSafeInteger(parsed) ? parsed : undefined
}
