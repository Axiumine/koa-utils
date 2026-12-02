import { digestSecret, safeEqualToDigest } from './safeEqualSecret.mjs'

/**
 * A token as the package minted it before tokens were stored as digests: exactly 50 characters of the alphabet
 * `StringLib.randomString` draws from. A stored value of this shape is a raw token, left over from before the
 * upgrade; it lives until its own expiry (3 days for an activation or email-change token, 60 minutes for a reset).
 */
const LEGACY_TOKEN = /^[0-9a-v]{50}$/

/** A stored digest: 43 characters of base64url, what `tokenDigest` returns (SHA-256, 32 bytes, no padding). */
const DIGEST_TOKEN = /^[A-Za-z0-9_-]{43}$/

/**
 * What the comparisons need of a submitted token, computed once per request by `prepareToken`.
 *
 * The submitted value is the requester's to size (`hash: String!` has no length cap) and the email-change read compares
 * it with up to 100 rows, so it is hashed here, once, and never again by `matchesStoredToken`. The 43-character text of
 * its digest is hashed here too, once, so that each stored value costs exactly one hash and one compare.
 */
export interface IPreparedToken {
	/** The submitted text as it came in. */
	raw: string
	/** SHA-256 of the UTF-16 code units (`digestSecret`): what the constant-time compare of a legacy raw token uses. */
	digest: Buffer
	/** The same 32 bytes as `tokenDigest(raw)` returns them: base64url, 43 characters. What a stored digest is compared with. */
	tokenDigest: string
	/** `digestSecret(tokenDigest)`: the form of `tokenDigest` the constant-time compare of a stored digest uses. */
	tokenDigestHash: Buffer
}

/**
 * Hash a submitted token once and keep everything the comparisons need. The only place a submitted token is hashed.
 *
 * Anything that is not a string throws a `TypeError`, a `Buffer`, a `Uint8Array` or a `DataView` included: the hash
 * would take those bytes as they are and give a digest of something other than text. A reader that must answer a
 * non-string submitted value as a wrong hash (a strike, a 403) checks `typeof` before it calls this: the guard of the
 * verify-email flow (`handleIfHashBad`), the reset check (`assertResetAllowed`) and the email-change reader
 * (`loadVerifyContext`) all do.
 */
export function prepareToken(raw: string): IPreparedToken {
	if (typeof raw !== 'string') {
		throw new TypeError('A token must be a string')
	}
	const digest = digestSecret(raw)
	const tokenDigest = digest.toString('base64url')

	return { raw, digest, tokenDigest, tokenDigestHash: digestSecret(tokenDigest) }
}

/** True for exactly 50 characters of `[0-9a-v]`: a raw token of the shape the package minted before 12.0.0. */
export function isLegacyToken(value: unknown): value is string {
	return typeof value === 'string' && LEGACY_TOKEN.test(value)
}

/** True for exactly 43 characters of base64url: the shape of a stored `tokenDigest`. */
export function isDigestToken(value: unknown): value is string {
	return typeof value === 'string' && DIGEST_TOKEN.test(value)
}

/**
 * Does the submitted token match the value stored for the account? The only compare of a stored token.
 *
 * The shape of the stored value picks the branch, and the compare is constant time (`safeEqualToDigest`) in both:
 * - 50 characters of `[0-9a-v]` (a raw token from before the upgrade): the digest of the submitted token against the
 *   digest of the stored text. The same relation as `===`.
 * - 43 characters of base64url (a stored digest): the digest text of the submitted token against the stored text. The
 *   submitted token is never compared with a stored digest as it stands.
 * - anything else (empty, missing, another length, not a string): no match, and no compare is made.
 *
 * An empty submitted token never matches, whatever is stored: not even the stored digest of `''` (`tokenDigest('')`),
 * which a consumer's own code could have written. No compare is made for it either.
 *
 * Never loosen this. A stored digest accepted through a raw comparison, here or in a query, lets whoever reads the digest
 * from a database copy submit the digest itself as the token. A stored value that is not one of the two shapes is
 * refused rather than guessed at: a raw token of any other shape no longer verifies, and a stored `''` is no secret.
 *
 * This function never hashes the submitted token (`prepareToken` did, once); it only digests the stored value, which is
 * a database value, not request data.
 */
export function matchesStoredToken(prepared: IPreparedToken, stored: unknown): boolean {
	if (prepared.raw === '') {
		return false
	}
	if (isLegacyToken(stored)) {
		return safeEqualToDigest(prepared.digest, stored)
	}
	if (isDigestToken(stored)) {
		return safeEqualToDigest(prepared.tokenDigestHash, stored)
	}
	return false
}
