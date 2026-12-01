import { redisClient } from '@dataSources/Redis.mjs'
import * as Sentry from '@private/lib/sentry.mjs'

/**
 * Deletes a refresh session hash and returns the value of its `access` field (the access token issued with it),
 * read just before the delete. Both go through one MULTI: the read comes first, so the link is not lost.
 * The access lookup is optional, revoking the refresh session is not. If the MULTI is refused as a whole (a Redis
 * ACL user without MULTI, EXEC or HGET, or a proxy that does not support transactions), the error goes to Sentry
 * and the hash is deleted with a plain DEL, as before the lookup existed. The returned value is then `undefined`,
 * so the access token it named stays valid until its own TTL. A failing plain DEL rejects: the caller decides.
 * The reply is Redis data, not a trusted value: the caller must validate it before using it as a key.
 */
export async function deleteRefreshSession(refreshKey: string): Promise<unknown> {
	try {
		// node-redis types a reply as a tagged object, never as `string`, hence the cast: at run time it is the string, or null
		const [pairedAccess] = (await redisClient.multi(refreshKey).hGet(refreshKey, 'access').del(refreshKey).exec()) as unknown[]
		return pairedAccess
	} catch (e) {
		Sentry.captureException(e)
		await redisClient.del(refreshKey)
		return undefined
	}
}
