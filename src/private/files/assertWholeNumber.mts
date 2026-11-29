/**
 * Reject a limit that is not a whole number from 1 to `max`. A limit such as `NaN` (an unset environment variable
 * passed through `Number`) or `0` (which sharp reads as "no limit") would otherwise switch the check off.
 *
 * @param value the caller-supplied value
 * @param name  option name, used in the error message
 * @param max   highest accepted value
 */
export function assertWholeNumber(value: number, name: string, max: number = Number.MAX_SAFE_INTEGER) {
	if (!Number.isInteger(value) || value < 1 || value > max) {
		throw new TypeError(`Invalid ${name}: expected a whole number from 1 to ${max}`)
	}
}
