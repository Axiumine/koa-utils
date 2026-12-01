import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { buildPrefixedRedisKey } from '@lib/Redis/buildPrefixedRedisKey.mjs'
import { setLoginCookies } from '@lib/setLoginCookies.mjs'
import { accessTokenExpiry, generateAccessToken, generateRefreshToken, REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import { tryCatchRethrow } from '@lib/tryCatchRethrow.mjs'
import { readRefreshState } from '@private/graphQL/schema/mutations/readRefreshState.mjs'
import { storeRedisSessionKey } from '@private/graphQL/schema/mutations/storeRedisSessionKey.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import { refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { RefreshType } from '@stypes/RefreshType.mjs'
import { throwRefreshTokenExpiredOrDeleted } from '@throw/throwRefreshTokenExpiredOrDeleted.mjs'
import { GraphQLError, GraphQLNonNull } from 'graphql'

loadEnv()

// fields of the stored session that the new access hash must not inherit: `access` names the previous access
// token and `refreshToken` is only the key of the session being rotated
const NOT_CARRIED_OVER = new Set(['access', 'refreshToken'])

// Deletes the two keys this call wrote, best effort: a failing cleanup must not replace the outcome of the caller.
const discardNewSession = (keyAccess: string, keyRefresh: string) =>
	Promise.allSettled([redisClient.del(keyAccess), redisClient.del(keyRefresh)])

/**
 * Issues a new access token and a new refresh token for the session in `ctx.state.user` and deletes the refresh
 * entry it was called with. Answers `499` unless `ctx.state.user` exists, its `refreshToken` is a non-empty string, its
 * `id` is an ObjectId or a string of exactly 24 hexadecimal digits and its `stamp` is a non-empty string
 * (`readRefreshState`). Of this package's middleware only `authenticatedAuthorizationHandler` sets all three; a custom
 * refresh guard must set `ctx.state.user.stamp` to the mark it validated the session against (`ensureUserStamp`, then
 * `isStampCurrent`).
 * The previous access token is not revoked by `refresh`: it stays valid until its own TTL, unless the user is revoked
 * (`revokeUserSessions`), which ends it too. This is by design: ending it at rotation would end the token of every other
 * open tab on each refresh.
 *
 * Single use: a refresh token works once. After both new hashes are written, the resolver deletes the old refresh key and
 * reads the reply of that `DEL`. Only the call whose `DEL` answers `1` sets the cookie and answers. Any other reply means the
 * key is already gone: another request redeemed it (two tabs with one cookie), a logout deleted it after the guard read it,
 * or it expired meanwhile. The call then deletes its own two new keys (best effort), sets no cookie and answers `498`
 * (`throwRefreshTokenExpiredOrDeleted`). That is an expected outcome, not an error, so it is not reported to Sentry. A
 * client lets one tab refresh at a time (Web Locks or a `BroadcastChannel`), or tries the refresh once more after a short
 * wait before it treats the session as ended. Not closed: a logout whose delete of the old refresh entry runs after the
 * winning refresh's `DEL` (it arrives after the refresh, or it passed its guard before the `DEL`) finds no entry, answers
 * 204 or `true`, and does not end the successor session.
 *
 * Session fields: the new access hash is the stored refresh hash minus `access` and `refreshToken`, every value a
 * string, so it carries `id` and `stamp`. The new refresh hash holds only `{ id, access, stamp }`. In both, `id` is the
 * 24 lower-case hex digits that `readRefreshState` returned. So a field a consumer added to the refresh hash reaches the
 * access hash made by the first refresh that reads it, and not the access hash of the refresh after that: the rotated
 * refresh hash does not carry it, unless the consumer writes it there again.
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
		// true only for the call that won the single use of the refresh token (see the DEL below)
		let status = false

		// has the refresh token, access token already expired

		// Fail closed: 499 unless the refresh session key, the user id and the stamp are all there (see readRefreshState)
		const { oldRefresh, userId, stamp } = readRefreshState(ctx)

		// A bad REFRESH_COOKIE_HOST_PREFIX throws here, before the first Redis write: `setLoginCookies` would throw it after the
		// two new hashes were stored, and the catch below does not tell that error from a Redis failure
		refreshCookieMode()

		// Same for REDIS_KEY: an unset variable throws here, before the first Redis write and outside the try below
		const prefix = redisKeyPrefix()

		// generates the 2 new tokens
		let accessToken = generateAccessToken()
		const refreshToken = generateRefreshToken()
		const accTokenExp = accessTokenExpiry()
		const keyAccess = `${prefix}access:${accessToken}`
		const keyRefresh = `${prefix}refresh:${refreshToken}`

		// Built from a copy: ctx.state.user is left untouched. Redis accepts strings only, so every value but `id` is stringified.
		// `id` is left out of that and set from `userId`, the 24 lower-case hex digits readRefreshState checked: toString() is never
		// called on the id, whatever shape or case the guard put in ctx.state.user (a duck id whose toString throws, or none at all)
		const accessTokenData = {
			...Object.fromEntries(
				Object.entries(ctx.state.user as unknown as Record<string, unknown>)
					.filter(([field]) => field !== 'id' && !NOT_CARRIED_OVER.has(field))
					.map(([field, value]) => [field, String(value)])
			),
			id: userId
		}
		// same shape as setRedisLoginSession: the refresh hash names the access token issued with it, and both carry the inherited stamp
		const refreshTokenData = { id: userId, access: accessToken, stamp }

		try {
			// Store session in Redis: each hash travels with its own TTL
			await Promise.all([
				storeRedisSessionKey(keyAccess, accessTokenData, accTokenExp),
				storeRedisSessionKey(keyRefresh, refreshTokenData, REFRESH_TOKEN_EXPIRY)
			])

			// Claims the refresh token used to make this call: only the DEL that removes the key answers 1. Any other reply
			// means a concurrent refresh or a logout got there first, and this call must not hand out a session.
			if ((await redisClient.del(`${prefix}${buildPrefixedRedisKey('refresh:', oldRefresh)}`)) === 1) {
				// last step: no failure can follow it, so the client never keeps a cookie for a session that was rolled back
				setLoginCookies(ctx, refreshToken)

				status = true
			}
		} catch (e: unknown) {
			Sentry.captureException(e)
			await discardNewSession(keyAccess, keyRefresh)
			// Stryker disable next-line StringLiteral: tryCatchRethrow right below always throws (throwIfMongoErr throws or returns, then both branches throw), so this reset is never read by the return
			accessToken = ''
			tryCatchRethrow(e as GraphQLError | Error)
		}

		if (!status) {
			// Lost the race: an expected outcome, so no Sentry report (the catch above is the error path, and it always throws).
			// Nobody holds the two new keys yet: delete them, set no cookie.
			await discardNewSession(keyAccess, keyRefresh)
			throw throwRefreshTokenExpiredOrDeleted()
		}

		return {
			status,
			accessToken
		}
	}
}
