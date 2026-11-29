/**
 * Reject an option object that holds a key nothing reads. A misspelt option would otherwise be ignored, and the default
 * would apply without a word.
 *
 * @param value the caller-supplied object
 * @param known the keys that are read
 * @param name  option name, used in the error message
 */
export function assertKnownKeys(value: unknown, known: string[], name: string) {
	if (typeof value !== 'object' || value === null) {
		throw new TypeError(`Invalid ${name}: expected an object`)
	}
	const unknownKey = Object.keys(value).find((key) => !known.includes(key))
	if (unknownKey !== undefined) {
		throw new TypeError(`Unknown key in ${name}: ${unknownKey}`)
	}
}
