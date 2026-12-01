import * as Sentry from '@private/lib/sentry.mjs'
import { throwGraphQLError } from '@throw/throwGraphQLError.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { GraphQLError } from 'graphql'

import { throwIfMongoErr } from './MongoDB/throwIfMongoErr.mjs'

// Typed `unknown`: a `catch` can hand over any value (undefined, null, a string), so callers pass `e` as it is, with no
// cast. `throwIfMongoErr` reads `e` defensively and the else branch reports it and answers 500.
export function tryCatchRethrow(e: unknown) {
	throwIfMongoErr(e)

	// else throw here
	if (e instanceof GraphQLError) {
		// The installed graphql types declare `extensions` as always present. Older majors left it undefined and the
		// peer range has no floor, so it is read as optional, through the shape this function relies on.
		const extensions = e.extensions as { http?: { status?: number }; description?: string } | undefined
		const status = extensions?.http?.status || 500
		const desc = extensions?.description || ''
		throw throwGraphQLError(status, e.message, desc)
	} else {
		Sentry.captureException(e)
		throw throwInternalError()
	}
}
