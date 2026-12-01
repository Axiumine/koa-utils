import { assertWholeNumber } from './assertWholeNumber.mjs'

/**
 * Reject a file mode that is not a whole number from 1 to 0o777 (511). A mode of 0 would make a file nobody can read, and a
 * value above 0o777 sets bits other than the permission bits (setuid, setgid, sticky).
 *
 * @param value the caller-supplied mode
 * @param name  option name, used in the error message
 */
export function assertFileMode(value: number, name: string) {
	assertWholeNumber(value, name, 0o777)
}
