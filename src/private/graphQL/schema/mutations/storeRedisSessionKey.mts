import { redisClient } from '@dataSources/Redis.mjs'
import { withRedisDeadline } from '@private/dataSources/withRedisDeadline.mjs'

/**
 * Writes one session hash and its TTL as a single MULTI/EXEC, so a dropped connection or a killed process
 * can never leave the hash behind without an expiry. One call per key: on a Redis cluster the two session
 * keys sit in different slots and cannot share a transaction.
 * The key doubles as the routing argument of the cluster client; the single-node client ignores it.
 * Every value of `data` must already be a string: from the npm client package `redis` (node-redis) 4.2 on (5.x
 * and 6.x included) only numbers are turned into strings and the encoder throws a TypeError for anything else,
 * an ObjectId included. (4.0 and 4.1 called toString() on every value.) These are client versions, not Redis
 * server versions.
 * The chain runs under the deadline of `REDIS_COMMAND_TIMEOUT` (`withRedisDeadline`), which covers the wait for the reply:
 * without it a chain waits for as long as Redis is unreachable or silent. On a timeout the promise rejects, and the chain may
 * still run when the connection comes back, or on the server if it was already written.
 */
export function storeRedisSessionKey(key: string, data: Record<string, string>, ttlSeconds: number) {
	return withRedisDeadline(redisClient.multi(key).hSet(key, data).expire(key, ttlSeconds).exec())
}
