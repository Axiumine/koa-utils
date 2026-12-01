import { IMongoDBError } from '@lib/MongoDB/IMongoDBError.mjs'
import { MongoDBErrType } from '@lib/MongoDB/MongoDBErrType.mjs'

// The driver reports `code` as an open number: widening the catalogue entry keeps this a number-to-number comparison.
const DUPLICATE_KEY: number = MongoDBErrType.DuplicateKeyError

/**
 * Is `e` a MongoDB duplicate-key error (E11000), on the error itself (`errorResponse.code`) or on the error it wraps
 * (`parent.errorResponse.code`)?
 *
 * A `catch` can receive any value, so `e` is `unknown` and is read defensively: `undefined`, `null`, a string or a plain object is
 * not a duplicate-key error and never raises a `TypeError` here. The one test shared by `throwIfMongoErr` (a duplicate key is a 409)
 * and the email-change confirmation (a duplicate key on the login address is the answer `false`), so the two can never disagree
 * on what counts as one.
 */
export function isDuplicateKeyError(e: unknown): boolean {
	const err = e as Partial<IMongoDBError> | null | undefined
	return err?.errorResponse?.code === DUPLICATE_KEY || err?.parent?.errorResponse?.code === DUPLICATE_KEY
}
