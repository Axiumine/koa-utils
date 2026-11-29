/**
 * Reject a folder option that is not a non-empty string. `path.join('', name)` is a name relative to the working folder
 * of the process, so an unset variable would put the uploads there.
 *
 * @param value the caller-supplied folder
 * @param name  option name, used in the error message
 */
export function assertFolder(value: unknown, name: string) {
	if (typeof value !== 'string' || value === '') {
		throw new TypeError(`Invalid ${name}: expected the path of a folder`)
	}
}
