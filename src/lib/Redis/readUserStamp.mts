import { redisClient } from '@dataSources/Redis.mjs'
import { userStampKey } from '@private/lib/access/sessionStamp.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'

loadEnv()

/**
 * The current mark of a user, or `null` when none exists. One `GET`, read only. For a consumer's own guard: pass the
 * answer and the `stamp` field of the session hash to `isStampCurrent` (`@axiumine/koa-utils/lib/access/isStampCurrent`), and
 * treat a `false` as an expired session. Read it from the primary: do not set `useReplicas` on a cluster client.
 *
 * @param userId the user `_id`, an ObjectId or 24 hexadecimal digits (any case)
 * @throws TypeError for any other `userId`, before Redis is called
 * @throws Error naming `REDIS_KEY` when it is unset, before Redis is called
 * @throws the node-redis error when Redis rejects the command, or when it waits in the client queue longer than
 * `REDIS_COMMAND_TIMEOUT` (the npm client package `redis` 5.6.0 and later; on earlier clients the option is not applied, see
 * L27 of `docs/security.md`). A `GET` already written to a server that then stops answering is not bounded by the package:
 * the call stays pending (wrap it in your own deadline if that matters)
 */
export async function readUserStamp(userId: string | { toHexString(): string }): Promise<string | null> {
	return redisClient.get(userStampKey(userId))
}
