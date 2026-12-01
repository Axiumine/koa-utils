import { redisClient } from '@dataSources/Redis.mjs'
import { newStamp, STAMP_TTL_SECONDS, userStampKey } from '@private/lib/access/sessionStamp.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'

loadEnv()

/**
 * Ends every session of the user that was issued before this call: access and refresh, stamped or legacy. It is one
 * `SETEX` of a fresh revoke mark, so it is atomic, O(1), unconditional (it works whether the mark is absent, a seed or an
 * earlier revoke mark) and idempotent. It deletes no session key: a dead hash expires by its own TTL.
 *
 * Call it after you write `disabled` or `deleted` on an account, and after any event that must log a user out everywhere.
 * Nothing in the package notices a disabled account by itself.
 *
 * @param userId the user `_id`, an ObjectId or 24 hexadecimal digits (any case)
 * @throws TypeError for any other `userId`, before Redis is called
 * @throws Error naming `REDIS_KEY` when it is unset, before Redis is called
 * @throws the node-redis error when Redis rejects the command, or when it waits in the client queue longer than
 * `REDIS_COMMAND_TIMEOUT` (the npm client package `redis` 5.6.0 and later; on earlier clients the option is not applied, see
 * L27 of `docs/security.md`); the call is idempotent, so retry it. A `SETEX` already written to a server that then stops
 * answering is not bounded by the package: the call stays pending (wrap it in your own deadline if that matters)
 */
export async function revokeUserSessions(userId: string | { toHexString(): string }): Promise<void> {
	await redisClient.setEx(userStampKey(userId), STAMP_TTL_SECONDS, newStamp('r'))
}
