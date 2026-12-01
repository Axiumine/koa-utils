import { IMongoDBError } from '@lib/MongoDB/IMongoDBError.mjs'
import { MongoDBErrType } from '@lib/MongoDB/MongoDBErrType.mjs'
import { throwConflictError } from '@throw/throwConflictError.mjs'
import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

// The driver reports `code` as an open number: widening the catalogue entry keeps this a number-to-number comparison.
const DUPLICATE_KEY: number = MongoDBErrType.DuplicateKeyError

function isDuplicateKey(err: Partial<IMongoDBError> | null | undefined): boolean {
	return err?.errorResponse?.code === DUPLICATE_KEY || err?.parent?.errorResponse?.code === DUPLICATE_KEY
}

/**
 * Maps a duplicate-key error to a 409 and a `[Validator]` message to a 400; anything else returns normally.
 *
 * A `catch` can receive any value, so `e` is `unknown` and is read defensively: `undefined`, `null`, a string or a
 * plain object returns normally (the caller then reports it and answers 500) instead of raising a `TypeError` here.
 */
export function throwIfMongoErr(e: unknown) {
	const err = e as Partial<IMongoDBError> | null | undefined
	if (isDuplicateKey(err)) {
		throw throwConflictError()
	}
	const message = err?.message
	if (typeof message === 'string' && message.startsWith('[Validator]')) {
		throw throwErrorWrongUserInput(message.replace('[Validator]', '').trim())
	}
}
