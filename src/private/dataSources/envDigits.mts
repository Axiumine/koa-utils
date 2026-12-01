const DIGITS = /^\d+$/

/**
 * Turns the value of one environment variable into a whole number, strictly: only a string made of decimal digits
 * counts (`'5000'`, `'0'`, `'007'`). Anything else is `undefined`, as if the variable were unset: empty, `'30s'`,
 * `'1e3'`, `' 5 '`, `'-5'`, `'1.5'`, and a run of digits too large to be an exact number.
 *
 * It is the opposite of `envInt` on purpose. `envInt` reads leading digits as `parseInt` always did, which suits the
 * settings that were parsed that way before (the `POSTGRESQL_*` numbers, which are `envInt`'s only users). This one is
 * for settings where a prefix read would do harm. `REDIS_CONNECT_TIMEOUT` and `REDIS_COMMAND_TIMEOUT` (read through
 * `redisClientOptions`) are new, so nothing was ever read by prefix there. The two settings of `dataSources/MariaDB.mts`
 * each have their own reason:
 * - `MARIADB_TIMEOUT` did nothing until now. Read by prefix, `'30s'` or `'1e3'` would become a real timeout of 30 ms or
 *   1 ms and the server would abort every statement, where a malformed value used to be ignored.
 * - `MARIADB_RETRY` was read by prefix before. Read that way, `'1e3'` is `1`, which switches the retry off without a
 *   word. Read strictly, a malformed value is unset, and the caller turns unset into the default of 5 attempts.
 *
 * The call site passes `process.env['NAME']` itself, so the variable is read at call time and stays a literal key.
 */
export const envDigits = (value: string | undefined): number | undefined => {
	// the template turns an unset variable into 'undefined', which is not digits, like an empty one
	const parsed = DIGITS.test(`${value}`) ? Number(value) : Number.NaN
	return Number.isSafeInteger(parsed) ? parsed : undefined
}
