import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * SHA-256 of the string's UTF-16 code units. `utf16le` rather than the default `utf8` on purpose: UTF-8
 * replaces every lone surrogate with U+FFFD, so two different strings could share a digest and compare
 * equal. UTF-16 keeps each code unit, which makes digest equality exactly the same relation as `===`.
 *
 * Exported so a caller that compares one submitted value with several stored ones can digest it once and
 * hand the result to `safeEqualToDigest` for each: `safeEqualSecret` digests both sides on every call, and
 * the submitted side's length is the requester's to choose (`hash: String!` has no cap), so N calls would
 * make one anonymous request hash it N times.
 */
export const digestSecret = (value: string): Buffer => createHash('sha256').update(value, 'utf16le').digest()

/**
 * Constant-time equality of a precomputed digest (from `digestSecret`) and a stored secret.
 *
 * Same verdict as `safeEqualSecret(submitted, stored)` for the string the digest was taken from: the stored
 * value is digested the same way (`utf16le`) and the two 32-byte digests go through `timingSafeEqual`. Fails
 * closed: a stored value that is not a string (an unset hash, a field read off a lean document) is `false`.
 */
export const safeEqualToDigest = (expected: Buffer, stored: unknown): boolean => {
	if (typeof stored !== 'string') {
		return false
	}
	return timingSafeEqual(expected, digestSecret(stored))
}

/**
 * Constant-time equality of two secret strings (a mail hash, a reset hash).
 *
 * `===` returns at the first differing character, so response time leaks how long a guessed prefix is
 * correct. Here both sides are hashed to 32 bytes first, which makes the compared buffers equal in length
 * whatever the inputs are (`timingSafeEqual` throws on unequal lengths and a length check would leak the
 * secret's length), and then `timingSafeEqual` compares the digests.
 *
 * Fails closed: anything that is not a string on either side (an unset stored hash, a field read off a
 * lean document) is `false`, including `undefined` against `undefined`. For two strings the result is
 * exactly `a === b`.
 */
export const safeEqualSecret = (a: unknown, b: unknown): boolean =>
	typeof a === 'string' && safeEqualToDigest(digestSecret(a), b)
