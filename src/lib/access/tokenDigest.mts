import { prepareToken } from '@private/lib/access/matchesStoredToken.mjs'

/**
 * The form in which the package stores an activation, email-change or password-reset token: the SHA-256 of the token as
 * 43 characters of base64url (32 bytes, no padding).
 *
 * The mail carries the raw token and the database holds this digest, so a read-only copy of the collection (a backup, a
 * replica, an export) yields no usable link. The token is 250 random bits, so a plain unsalted SHA-256 is enough: there
 * is nothing to guess and nothing to slow down.
 *
 * The hash runs over the UTF-16 code units of the string (the same bytes the package's own constant-time compare
 * hashes), not over its UTF-8 bytes. For the 50 characters of `[0-9a-v]` the package mints the two differ, so a digest
 * made by another tool from the UTF-8 text does not match: use this function to seed fixtures or to write a token from
 * your own code.
 *
 * Write the digest with this function when your own code stores a token in `account.email.hash` or `account.resetHash`
 * (or the paths you gave a flow) and mail the raw token. A raw token of exactly 50 characters of `[0-9a-v]` still
 * verifies, for the few days a token from before the upgrade lives; a stored value of any other shape never verifies.
 * A digest is never accepted as a token: submitting the stored digest itself fails. An empty token never verifies, not
 * even against the stored digest of `''`.
 *
 * @param token - the raw token, as it is mailed
 * @returns 43 characters of base64url
 * @throws {TypeError} when `token` is not a string (a `Buffer`, a `Uint8Array` or a `DataView` included)
 */
export function tokenDigest(token: string): string {
	return prepareToken(token).tokenDigest
}
