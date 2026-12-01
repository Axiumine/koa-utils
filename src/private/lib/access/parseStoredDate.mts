/**
 * Read the stored `resetDateReq` as a `Date`, or `null` when there is no usable one.
 *
 * `null` for `undefined`, for a stored `null` and for anything that does not parse (an Invalid Date, a string
 * that is not a date, a `NaN`, a boolean, an object). Callers must treat `null` as "no valid request on
 * record". Comparing the elapsed minutes of an Invalid Date instead is `NaN`, and every `>` or `>=` test on
 * `NaN` is false: a reset link never expired and the 10-minute throttle never re-armed.
 *
 * A number is epoch milliseconds, which is what Mongoose stores when a consumer's own layout types the column
 * as `Number`; it used to be read through `String()`, which made it an Invalid Date.
 */
export function parseStoredDate(value: unknown): Date | null {
	if (!(value instanceof Date || typeof value === 'string' || typeof value === 'number')) {
		return null
	}

	const date = new Date(value)

	return Number.isNaN(date.getTime()) ? null : date
}
