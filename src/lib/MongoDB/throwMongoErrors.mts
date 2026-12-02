import { throwIfMongoErr } from '@lib/MongoDB/throwIfMongoErr.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'

// Typed `unknown`: a `catch` can hand over any value (undefined, null, a string), so callers pass `e` as it is, with no
// cast. `throwIfMongoErr` reads `e` defensively and the fallback reports it and answers 500.
export const throwMongoDBErrors = (e: unknown): never => {
	throwIfMongoErr(e)
	// else throw here

	Sentry.captureException(e)
	throw throwInternalError()
}
