import { IMongoDBError } from '@lib/MongoDB/IMongoDBError.mjs'
import { isDuplicateKeyError } from '@private/lib/isDuplicateKeyError.mjs'
import { throwConflictError } from '@throw/throwConflictError.mjs'
import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

/**
 * Maps a duplicate-key error to a 409 and a `[Validator]` message to a 400; anything else returns normally.
 *
 * A `catch` can receive any value, so `e` is `unknown` and is read defensively: `undefined`, `null`, a string or a
 * plain object returns normally (the caller then reports it and answers 500) instead of raising a `TypeError` here.
 */
export function throwIfMongoErr(e: unknown) {
	if (isDuplicateKeyError(e)) {
		throw throwConflictError()
	}
	const err = e as Partial<IMongoDBError> | null | undefined
	const message = err?.message
	if (typeof message === 'string' && message.startsWith('[Validator]')) {
		throw throwErrorWrongUserInput(message.replace('[Validator]', '').trim())
	}
}
