import { IMongoDBError } from '@lib/MongoDB/IMongoDBError.mjs'
import { throwIfMongoErr } from '@lib/MongoDB/throwIfMongoErr.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'

// Typed `IMongoDBError`: callers write `throwMongoDBErrors(e as IMongoDBError)`. A `catch` can still hand over undefined,
// null or a string. `throwIfMongoErr` reads `e` defensively and the fallback reports it and answers 500.
export const throwMongoDBErrors = (e: IMongoDBError): never => {
	throwIfMongoErr(e)
	// else throw here

	Sentry.captureException(e)
	throw throwInternalError()
}
