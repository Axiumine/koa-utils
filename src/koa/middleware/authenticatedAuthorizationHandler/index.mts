import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { isSessionBlocked } from '@lib/isSessionBlocked.mjs'
import { parseSessionUserId } from '@private/lib/access/parseSessionUserId.mjs'
import { requireRefreshStamp } from '@private/lib/access/requireRefreshStamp.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import { refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import { verifyIntrospectionCode } from '@private/lib/verifyIntrospectionCode.mjs'
import { throwForbiddenError } from '@throw/throwForbiddenError.mjs'
import { throwRefreshTokenExpiredOrDeleted } from '@throw/throwRefreshTokenExpiredOrDeleted.mjs'
import Keygrip from 'keygrip'
import { Next } from 'koa'

import { verifySignedRefreshToken } from './verifySignedRefreshToken.mjs'

loadEnv()

const authorizationHandler = (keys: Keygrip) => async (ctx: IContextRefresh, next: Next) => {
	/***************************
	 * CLIENT:
	 * - sends opaque token as cookie
	 */

	// does the key exist in redis? ok, read redis
	const refreshTokenRedis = verifySignedRefreshToken(ctx, keys)
	const redSession = await redisClient.hGetAll(`${redisKeyPrefix()}${refreshTokenRedis}`)
	if (Object.keys(redSession).length !== 0) {
		const redData = { ...redSession } // A copy the guard owns. node-redis 6.3.1 answers a plain object with Object.prototype (RESP 3); nothing here relies on its prototype.

		// is the user reported as blocked within the session? (see isSessionBlocked)
		if (isSessionBlocked(redData)) {
			throw throwForbiddenError()
		}
		// a hash without a 24-hex `id` is no session: new Types.ObjectId(undefined) would mint a random user id,
		// and refresh would write it into a new 90-day session
		const userId = parseSessionUserId(redData['id'])
		if (userId === undefined) {
			throw throwRefreshTokenExpiredOrDeleted()
		}
		// revocation: ensure the user's mark, compare it with the session (498 when stale), and keep the mark this session was
		// validated against. `refresh` copies it into the successor and never reads the mark itself: a revoke that lands
		// after this point leaves the successor with an older mark, dead at its first use. For a legacy session (no
		// `stamp` field) the mark is the current seed, so its lineage is stamped from here on.
		const stamp = await requireRefreshStamp(redData, userId)
		ctx.state.user = {
			...redData,
			id: userId,
			refreshToken: refreshTokenRedis,
			stamp
		}
	} else if (!verifyIntrospectionCode(ctx.request.header?.['x-introspectioncode'])) {
		throw throwRefreshTokenExpiredOrDeleted()
	} // else return next()

	return next() as Promise<unknown>
}

export const authenticatedAuthorizationHandler = (keys: Keygrip) => {
	// a bad REFRESH_COOKIE_HOST_PREFIX stops the app at start, not at the first refresh
	refreshCookieMode()

	return authorizationHandler(keys)
}
