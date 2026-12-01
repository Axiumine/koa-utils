/**
 * Turns the value of one environment variable of a connection setting into a whole number. The text goes through
 * `parseInt` as before, and anything that does not come out as a safe integer (unset, empty, `'abc'`, a number too large
 * to be exact) is `undefined`, never `NaN`.
 *
 * The call site passes `process.env['NAME']` itself, so the variable is still read at call time and stays a literal
 * key. The distinction matters to `pg-pool` for `idleTimeoutMillis`: it applies its 10 s default only for `undefined`
 * and keeps a `NaN`, which then disables the idle eviction. (`max` already falls back to 10 clients for any falsy value,
 * `NaN` and `0` included, so routing it through here changes nothing for the pool.) An explicit `'0'` stays `0`.
 */
export const envInt = (value: string | undefined): number | undefined => {
	// the template turns an unset variable into 'undefined', which parseInt reads as NaN, like an empty one
	const parsed = parseInt(`${value}`, 10)
	return Number.isSafeInteger(parsed) ? parsed : undefined
}
