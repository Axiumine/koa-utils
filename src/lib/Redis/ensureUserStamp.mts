import { redisClient } from '@dataSources/Redis.mjs'
import { withRedisDeadline } from '@private/dataSources/withRedisDeadline.mjs'
import { newStamp, STAMP_TTL_SECONDS, userStampKey } from '@private/lib/access/sessionStamp.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'

loadEnv()

/**
 * Creates the user's mark when it is absent (a seed), renews its TTL, and returns the current mark. One round trip, one key:
 * `MULTI`, `SETNX`, `EXPIRE`, `GET`, `EXEC`. For a consumer's own login code, which writes its own `access:` and `refresh:`
 * hashes: write the result as the field `stamp` of both. Without it, after the first revoke of that user every new session of
 * that user answers 498.
 *
 * Call it in one of two orders. Any other order can leave a session made with an old password alive after a reset:
 * - A login that does not write the user document: read only the `_id` by email, call this, then read and verify the
 *   credentials, then write both hashes with the stamp. This order depends on the second revoke of the reset (after the
 *   commit): a call made between the first revoke and the commit gets the first revoke's mark while the old password still
 *   verifies, and if the second revoke fails (Sentry only) that session stays live until the next revoke of the user.
 * - A login inside one MongoDB transaction (what the package logins do): read and verify the credentials, call this, write
 *   the user document (for example `login.lastLogin`), and write both hashes with the stamp after the commit. The write
 *   conflict with a concurrent password reset is what protects this order.
 *
 * The chain runs under the deadline of `REDIS_COMMAND_TIMEOUT` (default 5000 ms, `0` for none), read at each call, which
 * covers the wait for the reply (the client's own command timeout would not). A login also puts its own, shorter deadline
 * around it (`SESSION_STAMP_DEADLINE_MS`).
 *
 * @param userId the user `_id`, an ObjectId or 24 hexadecimal digits (any case)
 * @throws TypeError for any other `userId` (before Redis is called), or when Redis does not answer the mark as a string
 * @throws Error naming `REDIS_KEY` when it is unset (before Redis is called), `Error('Redis did not answer in <n> ms')` when the
 * chain has not answered within `REDIS_COMMAND_TIMEOUT`, and whatever the chain itself rejects with
 */
export async function ensureUserStamp(userId: string | { toHexString(): string }): Promise<string> {
	const key = userStampKey(userId)
	const replies: unknown[] = await withRedisDeadline(
		redisClient.multi(key).setNX(key, newStamp('s')).expire(key, STAMP_TTL_SECONDS).get(key).exec()
	)
	const mark = replies[2]
	if (typeof mark !== 'string') {
		throw new TypeError('Redis did not answer the user stamp as a string')
	}

	return mark
}
