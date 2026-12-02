import { IContextLogout } from '@context/IContextLogout.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { isValidUuidV4 } from '@lib/isValidUuidV4.mjs'
import { buildPrefixedRedisKey } from '@lib/Redis/buildPrefixedRedisKey.mjs'
import { deleteRefreshSession } from '@private/graphQL/schema/mutations/deleteRefreshSession.mjs'
import { clearRefreshCookies } from '@private/lib/clearRefreshCookies.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import { refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { GraphQLBoolean, GraphQLNonNull } from 'graphql'

loadEnv()

export const logout = {
	description: 'logout',
	type: new GraphQLNonNull(GraphQLBoolean),
	async resolve(_: unknown, {}, ctx: IContextLogout) {
		// A bad REFRESH_COOKIE_HOST_PREFIX is a mistake of the deployment, not a failure of this logout: read it before the try,
		// whose catch ignores errors, so that it reaches the app
		const mode = refreshCookieMode()
		// Same for REDIS_KEY: read inside the try, an unset variable would be swallowed by the catch, the answer would be `true`
		// and the session would stay alive
		const prefix = redisKeyPrefix()

		try {
			// clear the cookie first: a Redis failure below must not leave the cookie in the browser
			clearRefreshCookies(ctx, mode)

			// delete the refresh session used to make this call
			// buildPrefixedRedisKey is idempotent: the tokens are already prefixed when ctx.state.user
			// comes from authenticatedLogoutHandler, so re-adding the prefix here would delete
			// 'refresh:refresh:<uuid>' — a key that was never written — and leave the session alive
			const refreshKey = `${prefix}${buildPrefixedRedisKey('refresh:', ctx.state.user.refreshToken)}`

			// Deletes the refresh hash and reads the access token it names, in one MULTI. If the MULTI is refused (a Redis
			// ACL user without MULTI or EXEC, or without HGET behind a guard that does not call HGET: the refresh guard,
			// authenticatedAuthorizationHandler) it falls back to a plain DEL, so the refresh session is still revoked and only
			// the paired access token is not. Behind authenticatedLogoutHandler a user without HGET never gets here: the
			// guard's own HGET is refused first, with NOPERM, and nothing is deleted
			const pairedAccess = await deleteRefreshSession(refreshKey)

			// the access tokens to revoke: the one used to make this call, if it still exists, and the one
			// paired with the refresh session. They are often the same token, so a Set keeps each key once.
			const accessKeys = new Set<string>()
			const accessToken = ctx.state.user.accessToken || ''
			if (accessToken !== '') {
				accessKeys.add(`${prefix}${buildPrefixedRedisKey('access:', accessToken)}`)
			}
			// the hash is Redis data, not a trusted value: only a v4 uuid, the one shape this package writes, becomes a key
			if (typeof pairedAccess === 'string' && isValidUuidV4(pairedAccess)) {
				accessKeys.add(`${prefix}access:${pairedAccess}`)
			}
			await Promise.all([...accessKeys].map((key) => redisClient.del(key)))
		} catch (e) {
			// ignore errors
			Sentry.captureException(e)
		}

		return true
	}
}
