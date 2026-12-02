import { envDigits } from './envDigits.mjs'

/** How long `RedisConnect` waits for `connect()` when `REDIS_CONNECT_TIMEOUT` is unset, in milliseconds. */
const DEFAULT_REDIS_CONNECT_TIMEOUT_MS = 30_000

/** How long a Redis command may wait when `REDIS_COMMAND_TIMEOUT` is unset, in milliseconds. */
const DEFAULT_REDIS_COMMAND_TIMEOUT_MS = 5000

/** The longest delay a Node.js timer takes: a longer one fires after 1 ms, so a client timeout is capped here. */
const LONGEST_DELAY = 2_147_483_647

/**
 * Milliseconds `RedisConnect` waits for `connect()`, from `REDIS_CONNECT_TIMEOUT`, read at call time. Only a string of
 * decimal digits counts (`envDigits`): anything else, unset included, gives the default. `0` is the old endless wait.
 */
export const redisConnectTimeout = (): number =>
	envDigits(process.env['REDIS_CONNECT_TIMEOUT']) ?? DEFAULT_REDIS_CONNECT_TIMEOUT_MS

/**
 * Milliseconds from `REDIS_COMMAND_TIMEOUT`, read at call time. Only a string of decimal digits counts (`envDigits`): anything
 * else, unset included, gives the default. `0` means no bound. It is the `commandOptions.timeout` of the client, which bounds
 * the wait in the client queue before a command is written, not the wait for the reply, and the deadline of the three
 * `multi().exec()` chains (`withRedisDeadline`), which does cover the reply.
 */
export const redisCommandTimeout = (): number =>
	envDigits(process.env['REDIS_COMMAND_TIMEOUT']) ?? DEFAULT_REDIS_COMMAND_TIMEOUT_MS

/**
 * The `commandOptions` of the client (and, top level, of the cluster). The timeout is the one of `redisCommandTimeout()`,
 * capped at the longest timer delay. node-redis arms it when a command is queued and drops it when the command is written, so
 * it bounds only the wait before the write: a command already sent to a server that stops answering is not bounded by it
 * (only `socket.socketTimeout` would be, and the package does not set that). `0` is passed on as `0`, not left out: node-redis
 * 6 merges its own 5000 ms default under whatever is set here, and only a falsy `timeout` switches that default off. A client
 * that has no such option (4.x, 5.5 and earlier) ignores it.
 */
export const redisCommandOptions = (): { timeout: number } => ({ timeout: Math.min(redisCommandTimeout(), LONGEST_DELAY) })

/**
 * `{ disableOfflineQueue: true }` when `REDIS_OFFLINE_QUEUE` is exactly `false`, else nothing: the client keeps queueing
 * commands while it reconnects, as it always did. Exact match on purpose, like `MARIADB_LOGGING`: `FALSE`, `0` and `no`
 * leave the queue on. With the queue off a plain command sent while the socket is down fails at once (`ClientOfflineError`);
 * the three `multi().exec()` chains are not gated by it on @redis/client 6.3.x and earlier, and fail at once from 6.4.0.
 */
export const redisQueueOptions = (): { disableOfflineQueue?: true } =>
	process.env['REDIS_OFFLINE_QUEUE'] === 'false' ? { disableOfflineQueue: true } : {}
