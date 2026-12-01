import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { buildPrefixedRedisKey } from '@lib/Redis/buildPrefixedRedisKey.mjs'
import { setLoginCookies } from '@lib/setLoginCookies.mjs'
import { accessTokenExpiry, generateAccessToken, generateRefreshToken, REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import { tryCatchRethrow } from '@lib/tryCatchRethrow.mjs'
import { readRefreshState } from '@private/graphQL/schema/mutations/readRefreshState.mjs'
import { storeRedisSessionKey } from '@private/graphQL/schema/mutations/storeRedisSessionKey.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { RefreshType } from '@stypes/RefreshType.mjs'
import { GraphQLError, GraphQLNonNull } from 'graphql'

loadEnv()

// fields of the stored session that the new access hash must not inherit: `access` names the previous access
// token and `refreshToken` is only the key of the session being rotated
const NOT_CARRIED_OVER = new Set(['access', 'refreshToken'])

/**
 * Issues a new access token and a new refresh token for the session in `ctx.state.user` and deletes the refresh
 * entry it was called with. Answers `499` unless `ctx.state.user` exists, its `refreshToken` is a non-empty string, its
 * `id` is neither `undefined` nor `null` and its `stamp` is a non-empty string (`readRefreshState`). Of this package's
 * middleware only `authenticatedAuthorizationHandler` sets all three; a custom refresh guard must set `ctx.state.user.stamp`
 * to the mark it validated the session against (`ensureUserStamp`, then `isStampCurrent`).
 * The previous access token is not revoked by `refresh`: it stays valid until its own TTL, unless the user is revoked
 * (`revokeUserSessions`), which ends it too.
 *
 * Session fields: the new access hash is the stored refresh hash minus `access` and `refreshToken`, every value a
 * string, so it carries `id` and `stamp`. The new refresh hash holds only `{ id, access, stamp }`. So a field a consumer
 * added to the refresh hash reaches the access hash made by the first refresh that reads it, and not the access hash of the
 * refresh after that: the rotated refresh hash does not carry it, unless the consumer writes it there again.
 * Each hash is written with its TTL in one `MULTI`/`EXEC`, so the Redis user must be allowed to run both.
 *
 * Revocation: the successor inherits the `stamp` of `ctx.state.user`. This resolver never reads the user's mark, on
 * purpose. A revoke that lands after the guard validated the session leaves the successor with the older mark, so it dies
 * at its first use; reading the mark here would stamp it with the new one and keep a revoked lineage alive.
 */
export const refresh = {
	description: 'refresh token',
	type: new GraphQLNonNull(RefreshType),
	async resolve(_: unknown, {}, ctx: IContextRefresh) {
		// Stryker disable next-line BooleanLiteral: every path that returns assigns status = true first; the catch path always throws via tryCatchRethrow, so the initial value is never read
		let status = false // default

		// has the refresh token, access token already expired

		// Fail closed: 499 unless the refresh session key, the user id and the stamp are all there (see readRefreshState)
		const { oldRefresh, userId, stamp } = readRefreshState(ctx)

		// generates the 2 new tokens
		let accessToken = generateAccessToken()
		const refreshToken = generateRefreshToken()
		const accTokenExp = accessTokenExpiry()
		const keyAccess = `${process.env['REDIS_KEY']}access:${accessToken}`
		const keyRefresh = `${process.env['REDIS_KEY']}refresh:${refreshToken}`

		// Built from a copy: ctx.state.user is left untouched. Redis accepts strings only, so every value, the ObjectId `id` included, is stringified.
		const accessTokenData = Object.fromEntries(
			Object.entries(ctx.state.user as unknown as Record<string, unknown>)
				.filter(([field]) => !NOT_CARRIED_OVER.has(field))
				.map(([field, value]) => [field, String(value)])
		)
		// same shape as setRedisLoginSession: the refresh hash names the access token issued with it, and both carry the inherited stamp
		const refreshTokenData = { id: userId, access: accessToken, stamp }

		try {
			// Store session in Redis: each hash travels with its own TTL
			await Promise.all([
				storeRedisSessionKey(keyAccess, accessTokenData, accTokenExp),
				storeRedisSessionKey(keyRefresh, refreshTokenData, REFRESH_TOKEN_EXPIRY)
			])

			// deletes the refresh token used to make this call
			await redisClient.del(`${process.env['REDIS_KEY']}${buildPrefixedRedisKey('refresh:', oldRefresh)}`)

			// last step: no failure can follow it, so the client never keeps a cookie for a session that was rolled back
			setLoginCookies(ctx, refreshToken)

			status = true
		} catch (e: unknown) {
			Sentry.captureException(e)
			// delete keys, best effort: a failing cleanup must not replace the original error below
			await Promise.allSettled([redisClient.del(keyAccess), redisClient.del(keyRefresh)])
			// Stryker disable next-line StringLiteral: tryCatchRethrow right below always throws (throwIfMongoErr throws or returns, then both branches throw), so this reset is never read by the return
			accessToken = ''
			tryCatchRethrow(e as GraphQLError | Error)
		}

		return {
			status,
			accessToken
		}
	}
}
