import { Types } from 'mongoose'

const OBJECT_ID_HEX_RE = /^[0-9a-f]{24}$/i

/**
 * The user id of a Redis session hash as an ObjectId, or `undefined` when the hash holds no usable id.
 *
 * Only a string of exactly 24 hex digits counts. `new Types.ObjectId(undefined)` mints a fresh random id, so a hash
 * without an `id` field (for instance the `{ role: 'x' }` an `hSet` leaves behind on an expired key) would pass as a user
 * that exists nowhere; a non-hex string throws a `BSONError` (a 500); and on bson 6 and older a 12-character string is
 * read as raw bytes. The parameter is `unknown` and the type is checked before the pattern: `RegExp.test` coerces its
 * argument, so an array, a `Buffer` or a `String` object whose text is 24 hex digits would pass the pattern and then
 * make the constructor throw. The callers answer `undefined` with the same 498 as an unknown session.
 */
export function parseSessionUserId(id: unknown): Types.ObjectId | undefined {
	return typeof id === 'string' && OBJECT_ID_HEX_RE.test(id) ? new Types.ObjectId(id) : undefined
}
