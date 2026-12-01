import { IContextAuthenticatedResource } from '@context/IContextAuthenticatedResource.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { isSessionBlocked } from '@lib/isSessionBlocked.mjs'
import { isValidUuidV4 } from '@lib/isValidUuidV4.mjs'
import { assertAccessStamp } from '@private/lib/access/assertAccessStamp.mjs'
import { parseSessionUserId } from '@private/lib/access/parseSessionUserId.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import { verifyIntrospectionCode } from '@private/lib/verifyIntrospectionCode.mjs'
import { throwAccessTokenExpiredOrDeleted } from '@throw/throwAccessTokenExpiredOrDeleted.mjs'
import { throwAccessTokenRequired } from '@throw/throwAccessTokenRequired.mjs'
import { throwForbiddenError } from '@throw/throwForbiddenError.mjs'
import { throwMissingMalformedInvalidToken } from '@throw/throwMissingMalformedInvalidToken.mjs'
import { throwPreconditionFailedNoAuthHeader } from '@throw/throwPreconditionFailedNoAuthHeader.mjs'
import { Next } from 'koa'

loadEnv()

/**
 * Find out access token in Bearer header
 */
export const authenticatedResourceHandler = () => async (ctx: IContextAuthenticatedResource, next: Next) => {
	/***************************
	 * CLIENT:
	 * - in authorization: ctx.request.header.authorization =  'Bearer ACCESS_TOKEN
	 */

	const authorization = ctx.request.header?.authorization

	// more detailed errors code instead of generic 401 unauthorized (tampering)
	if (authorization === undefined) {
		throw throwPreconditionFailedNoAuthHeader()
	}
	if (!authorization.startsWith('Bearer access:')) {
		throw throwAccessTokenRequired()
	}

	const key = authorization.replace('Bearer ', '')

	// the prefix check above leaves the rest of the key client-controlled: the suffix must be a
	// real v4 uuid — the only shape generateAccessToken produces — before it reaches Redis
	if (!isValidUuidV4(key.slice('access:'.length))) {
		throw throwMissingMalformedInvalidToken()
	}

	// does the key access:xxx exist in Redis ? read Redis...
	const redSession = await redisClient.hGetAll(
		`${redisKeyPrefix()}${key}` // 'access:' present inside key
	)
	if (Object.keys(redSession).length !== 0) {
		const redData = { ...redSession } // A copy the guard owns. node-redis 6.3.1 answers a plain object with Object.prototype (RESP 3); nothing here relies on its prototype.
		// is the user reported as blocked within the session ? (see isSessionBlocked)
		if (isSessionBlocked(redData)) {
			throw throwForbiddenError()
		}

		// a hash without a 24-hex `id` is no session: new Types.ObjectId(undefined) would mint a random user id
		const userId = parseSessionUserId(redData['id'])
		if (userId === undefined) {
			throw throwAccessTokenExpiredOrDeleted()
		}

		// revocation: one GET of the user's mark, after the blocked check and the id parse. A stale session answers the same
		// 498 as an expired token. A revoke that lands after this GET is not seen by this request, but by the next one.
		await assertAccessStamp(redData, userId)

		ctx.state.user = {
			...redData, // includes `stamp`, when the hash has one
			id: userId // fix id as ObjectId
		}
	} else if (!verifyIntrospectionCode(ctx.request.header?.['x-introspectioncode'])) {
		throw throwAccessTokenExpiredOrDeleted()
	} // else return next

	return next() as Promise<unknown>
}
