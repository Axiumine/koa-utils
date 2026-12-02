/** What the stored name keeps of the extension of the client file name: a dot, then 1 to 16 lower-case letters or digits */
export const SAFE_EXTENSION = /^\.[a-z0-9]{1,16}$/

/**
 * Reject an `allowedExtensions` option that is not a non-empty array of extensions in the form the stored name keeps (see
 * `SAFE_EXTENSION`): `['.jpg', '.png']`. An empty list would refuse every upload, and an entry such as `'JPG'` or `'.JPG'`
 * could never match, because the extension of the client file name is lower-cased before the comparison.
 *
 * @param value the caller-supplied list
 * @param name  option name, used in the error message
 */
export function assertAllowedExtensions(value: unknown, name: string) {
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		!value.every((entry) => typeof entry === 'string' && SAFE_EXTENSION.test(entry))
	) {
		throw new TypeError(`Invalid ${name}: expected a non-empty array of lower-case extensions such as ['.jpg']`)
	}
}
