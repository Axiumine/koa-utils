import { errorMessage } from '@private/dataSources/errorMessage.mjs'
import { isRedisTlsRequired } from '@private/dataSources/isRedisTlsRequired.mjs'
import { redisCommandOptions, redisConnectTimeout, redisQueueOptions } from '@private/dataSources/redisClientOptions.mjs'
import { redisNodeUrl } from '@private/dataSources/redisNodeUrl.mjs'
import { closeRedisClient, destroyRedisClient } from '@private/dataSources/redisShutdown.mjs'
import { resolveRedisUrl } from '@private/dataSources/resolveRedisUrl.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { withDeadline } from '@private/lib/withDeadline.mjs'
import { createClient, createCluster, type RedisClientType, type RedisClusterType } from 'redis'

loadEnv()

// The bare client types, so that the generics follow the defaults of the installed major (RESP 3 on 6.x, RESP 2 on 5.x). Left
// to inference, the emitted `.d.mts` named the 5 type arguments of 6.x (`<{}, {}, {}, 3, {}>`), which 4.x (3 parameters) cannot
// read, and which told a 5.x consumer a RESP version the client does not speak by default.
export const redisClient: RedisClusterType | RedisClientType =
	process.env['REDIS_IS_CLUSTER'] === '1'
		? /* c8 ignore start -- cluster branch: requires REDIS_IS_CLUSTER=1 + 3 redis nodes, not in unit env */
			createCluster({
				rootNodes: [
					{ url: redisNodeUrl(process.env['REDIS_DB1_HOST'], process.env['REDIS_DB1_PORT']) },
					{ url: redisNodeUrl(process.env['REDIS_DB2_HOST'], process.env['REDIS_DB2_PORT']) },
					{ url: redisNodeUrl(process.env['REDIS_DB3_HOST'], process.env['REDIS_DB3_PORT']) }
				],
				// the cluster takes the command options at its own level, not in `defaults`
				commandOptions: redisCommandOptions(),
				defaults: {
					// casts only satisfy exactOptionalPropertyTypes (tsconfig.check.json); an unset var still reaches node-redis as undefined
					username: process.env['REDIS_USERNAME'] as string,
					password: process.env['REDIS_PASSWORD'] as string,
					// rootNodes only carry the topology-discovery connections; node-redis does not inherit their
					// TLS setting for the connections it then opens to the discovered nodes. Without this the
					// rediss:// scheme above would be a no-op and every real cluster connection would stay
					// plaintext. See the rootNodes JSDoc in @redis/client's cluster/index.d.ts.
					socket: isRedisTlsRequired() ? { tls: true } : { tls: false },
					...redisQueueOptions()
				}
			})
		: /* c8 ignore stop */
			createClient({
				url: resolveRedisUrl(process.env['REDIS_URL']) as string, // cast: see the cluster branch above
				commandOptions: redisCommandOptions(),
				...redisQueueOptions()
			})

const CONNECT_FAILED = '[Redis] FAIL: Unable to connect to the database'

// The rejection `withDeadline` makes when the wait runs out. Its text is fixed and begins with `[Redis]`, so no error of
// node-redis can be mistaken for it; the length of the wait goes to Sentry as data, not into the text.
const CONNECT_TIMED_OUT = '[Redis] connect() did not finish in time'

// Events that tell an outage is over: `ready` of a single client, `node-ready` of a cluster (which has no `ready` of its own).
const RECOVERY_EVENTS = ['ready', 'node-ready'] as const

// True once the first error of the running outage went to Sentry. node-redis emits `error` on every failed attempt, about one
// every 2 seconds for as long as Redis is down: all of them are logged, only the first is reported. It has no initial value
// on purpose: `RedisConnect` sets it to `false` before it attaches the listener, the only place that attaches it, so a value
// given here could never be read.
let outageReported: boolean

const onClientError = (e: unknown) => {
	console.error('Redis Client Error', errorMessage(e))
	if (!outageReported) {
		outageReported = true
		Sentry.captureException(e)
	}
}

const onClientRecovered = () => {
	outageReported = false
}

/**
 * Connects `redisClient`, waiting at most `REDIS_CONNECT_TIMEOUT` milliseconds (default 30000, read at each call; `0` waits
 * for ever, as before 12.0.0). When the wait runs out the timeout is reported to Sentry once, the client is dropped
 * (`destroy`, or `disconnect` on a 4.x client) and the call throws `{ message, shutdown: true }`, like the MariaDB connect.
 * With a single client this is also how a wrong or missing password, an unreachable host, and a DNS or TLS failure end:
 * node-redis retries them, `connect()` does not reject, and the cause is only in the `Redis Client Error` lines and the first
 * Sentry report. What propagates unchanged is a rejection that is not that timeout: a second call on an open client
 * (`Socket already opened`), a client closed meanwhile, and on a cluster a failed discovery of the root nodes. With `0` none
 * of the cases that end as the timeout ever ends. A refused `REDIS_URL` scheme throws when this module is imported.
 *
 * @throws Error when `REDIS_KEY` is unset, before a socket opens
 */
export const RedisConnect = async () => {
	// fail before the socket opens: every session key needs the prefix
	redisKeyPrefix()
	console.info('[Redis] Try connect to database... ')

	// off before on: one listener each however many times this runs, and a listener of the consumer stays where it is
	outageReported = false
	redisClient.off('error', onClientError)
	redisClient.on('error', onClientError)
	for (const event of RECOVERY_EVENTS) {
		redisClient.off(event, onClientRecovered)
		redisClient.on(event, onClientRecovered)
	}

	const wait = redisConnectTimeout()
	try {
		const connecting: Promise<unknown> = redisClient.connect() // a client and a cluster answer with different promises
		await (wait === 0 ? connecting : withDeadline(connecting, wait, CONNECT_TIMED_OUT))
	} catch (e) {
		if (!(e instanceof Error && e.message === CONNECT_TIMED_OUT)) {
			throw e
		}
		Sentry.captureException(e, { extra: { detail: CONNECT_FAILED, connectTimeoutMs: wait } })
		await destroyRedisClient(redisClient)
		throw {
			message: CONNECT_FAILED,
			shutdown: true
		}
	}
	console.info('[Redis] OK: Redis connection has been established successfully. ')
}

export async function RedisDisconnect() {
	console.info('[Redis] Try close connection to database... ')
	try {
		await closeRedisClient(redisClient) // Gracefully close a client's connection to Redis: `close`, or `quit` on a 4.x client
		console.info('[Redis] OK: Redis connection has been closed successfully.')
	} catch (e) {
		if (e instanceof Error && e.message === 'The client is closed') {
			console.info('[Redis] Client was already closed')
			return // Continue execution if client is already closed
		}
		// For any other errors, log (with the cause) and re-throw
		console.error('[Redis] Error during disconnection', errorMessage(e))
		Sentry.captureException(e)
		throw e
	}
}
