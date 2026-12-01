import { redisClient } from '@dataSources/Redis.mjs'
import { REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { Types } from 'mongoose'

import { storeRedisSessionKey } from './storeRedisSessionKey.mjs'

loadEnv()

/**
 * Stores the two session hashes of a login. Both carry the `stamp` field: it is what `isStampCurrent` compares with the
 * user's mark at every use, so a session made before a revoke dies at its next check.
 *
 * @param id     the user id
 * @param tokens the access token and its TTL, the refresh token, and the user's mark (`ensureUserStamp`)
 */
export async function setRedisLoginSession(
	id: Types.ObjectId,
	tokens: { accessToken: string; accTokenExp: number; refreshToken: string; stamp: string }
) {
	const { accessToken, accTokenExp, refreshToken, stamp } = tokens
	const keyDataAccess = { id: id.toString(), stamp }
	const keyDataRefresh = { ...keyDataAccess, access: accessToken }

	const keyAccess = `${process.env['REDIS_KEY']}access:${accessToken}`
	const keyRefresh = `${process.env['REDIS_KEY']}refresh:${refreshToken}`

	try {
		// Store session in Redis: each hash travels with its own TTL
		await Promise.all([
			storeRedisSessionKey(keyAccess, keyDataAccess, accTokenExp),
			storeRedisSessionKey(keyRefresh, keyDataRefresh, REFRESH_TOKEN_EXPIRY) // 90 days
		])
	} catch (e) {
		// report the original error first: a failing cleanup below must not hide it
		Sentry.captureException(e)
		// delete keys, best effort
		await Promise.allSettled([redisClient.del(keyAccess), redisClient.del(keyRefresh)])
		throw throwInternalError()
	}
}
