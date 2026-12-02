import { redisClient } from '@dataSources/Redis.mjs'
import { withRedisDeadline } from '@private/dataSources/withRedisDeadline.mjs'
import * as Sentry from '@private/lib/sentry.mjs'

/**
 * Deletes a refresh session hash and returns the value of its `access` field (the access token issued with it),
 * read just before the delete. Both go through one MULTI: the read comes first, so the link is not lost.
 * The access lookup is optional, revoking the refresh session is not. If the MULTI is refused as a whole (a Redis
 * ACL user without MULTI, EXEC or HGET, or a proxy that does not support transactions), the error goes to Sentry
 * and the hash is deleted with a plain DEL, as before the lookup existed. The returned value is then `undefined`,
 * so the access token it named stays valid until its own TTL. A failing plain DEL rejects: the caller decides.
 * Which DEL ends the session depends on the refusal: without MULTI the commands behind it run un-queued, so the DEL of the
 * chain already deleted the hash and the plain DEL answers 0; without EXEC or HGET the chain is discarded whole and the
 * plain DEL answers 1. A missing HGET reaches this function only behind a guard that does not call HGET (the refresh
 * guard, `authenticatedAuthorizationHandler`): `authenticatedLogoutHandler` runs an HGET of its own and is refused first.
 * The MULTI runs under the deadline of `REDIS_COMMAND_TIMEOUT` (`withRedisDeadline`): one that times out takes the same road as
 * a refused one, the plain DEL. A hung Redis can so make this wait up to the deadline plus the plain DEL, which has no bound on
 * its reply. The reply is Redis data, not a trusted value: the caller must validate it before using it as a key.
 */
export async function deleteRefreshSession(refreshKey: string): Promise<unknown> {
	try {
		// node-redis types a reply as a tagged object, never as `string`, hence the cast: at run time it is the string, or null
		const [pairedAccess] = (await withRedisDeadline(
			redisClient.multi(refreshKey).hGet(refreshKey, 'access').del(refreshKey).exec()
		)) as unknown[]
		return pairedAccess
	} catch (e) {
		Sentry.captureException(e)
		await redisClient.del(refreshKey)
		return undefined
	}
}
