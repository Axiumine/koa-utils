import { createTypeRegistry } from '@lib/PostgreSQL/parse/createTypeRegistry.mjs'
import { DEFAULT_CONNECT_TIMEOUT_MS } from '@lib/PostgreSQL/pool/DEFAULT_CONNECT_TIMEOUT_MS.mjs'
import { DEFAULT_KEEPALIVE_INITIAL_DELAY_MS } from '@lib/PostgreSQL/pool/DEFAULT_KEEPALIVE_INITIAL_DELAY_MS.mjs'
import type { ICreatePoolOptions } from '@lib/PostgreSQL/pool/ICreatePoolOptions.mjs'
import type { IPoolEvents } from '@lib/PostgreSQL/pool/IPoolEvents.mjs'
import { assertPoolOptions } from '@private/lib/PostgreSQL/assertPoolOptions.mjs'
import { checkedClient } from '@private/lib/PostgreSQL/checkedClient.mjs'
import { errorCodeOf } from '@private/lib/PostgreSQL/errorCodeOf.mjs'
import { hideConnectionString } from '@private/lib/PostgreSQL/hideConnectionString.mjs'
import type { IClientConstructor } from '@private/lib/PostgreSQL/IClientConstructor.mjs'
import { poolUrlSecrets } from '@private/lib/PostgreSQL/poolUrlSecrets.mjs'
import { scrubSecrets } from '@private/lib/PostgreSQL/scrubSecrets.mjs'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'not an Error')

/**
 * Makes the pool of a service, in the order a connection meets the pieces:
 *
 * 1. The driver is a parameter. This module imports nothing from `pg`; it is given the module (`import pg from 'pg'` in
 *    the caller) and uses three members of it: `Pool`, `Client` and `types`.
 * 2. The URL is checked before the driver sees it, and the driver is given the URL only through the `connectionString`
 *    setting. The query of the URL may hold `sslmode` and `sslrootcert` and nothing else, because node-postgres lets a
 *    parameter of the URL replace a setting of the pool. A URL that fails is refused with a `DbConnectError` that holds
 *    no part of it. The `connectionString` setting of the returned pool is non-enumerable, so that the default
 *    enumeration (`util.inspect(pool)`, `console.log`, `JSON.stringify`, `%O`, a logger payload that holds the pool) does
 *    not print the password; the URL is still readable by name (`pool.options.connectionString`). It is hiding, not
 *    erasing: `util.inspect(pool, { showHidden: true })`, `util.format('%o', pool)`, `Object.getOwnPropertyNames`,
 *    `Reflect.ownKeys` and `Object.getOwnPropertyDescriptors` still show it, as they show the `password` setting that
 *    pg-pool hides. A copy of the options (`{ ...pool.options }`, `Object.assign`) has no `connectionString`, so a client
 *    or a pool built from the copy ignores the URL and connects with the driver's defaults and the `PG*` environment
 *    variables, with no error: copy `pool.options.connectionString` as well. A driver whose pool keeps frozen or sealed
 *    options (node-postgres does not) leaves the setting enumerable; making the pool never throws for that.
 *
 *    The URL is not checked for TLS. `sslmode` is forwarded as it is given: with none the driver reads `PGSSLMODE` (and
 *    otherwise connects in clear), `sslmode=disable` and `sslmode=no-verify` are accepted, and `no-verify` is open to a
 *    man in the middle. A service that needs verified TLS checks the URL with `databaseUrlReason` (which requires
 *    `sslmode=verify-full`) before it makes the pool.
 * 3. Every client of the pool is an instance of a subclass of the driver's `Client` (the `Client` option of the pool).
 *    Its `connect` runs, inside one deadline of `connectTimeoutMs`, the driver's connect, the login and the session
 *    check: `SHOW timezone` must answer `UTC`. A failure of any step ends the client, destroys its socket (the end of a
 *    client that is still connecting only sends a FIN, and a peer that never answers would hold the socket) and rejects
 *    the checkout with a `DbConnectError` that has a closed reason and no text of the driver, so a password in the URL
 *    cannot reach a message, a log line or a stack through it. That covers the steps of the connect only: a `Client` that
 *    the driver cannot build is outside it, and the checkout rejects with the driver's own `Error`, whose text can name
 *    a part of the URL (an unreadable `sslrootcert` file gives `ENOENT: no such file or directory, open '<the path>'`).
 *    Until the checkout resolves the pool has no listener on the client, so the connect listens to its `error` event
 *    itself: a reset or a close of the socket between the login and the answer of `SHOW timezone` is a failure of the
 *    connect (`CONNECT_FAILED`, with the short `errorCode`), not an event that nobody handles, which would end the
 *    process. That needs a `Client` that is an `EventEmitter` (`on` and `removeListener`), as the one of node-postgres
 *    is, and pg-pool needs the same of every client: under node-postgres's `Pool` a `Client` with no `on` is not
 *    supported (pg-pool throws `client.on is not a function` in its connect callback, an unhandled rejection, and the
 *    checkout does not settle). The `TypeError` of the kit, raised before a timer or a connect is started, is the
 *    rejection of the checkout only when the pool does not call the missing method itself, such as a `Client` with `on`
 *    but no `removeListener`.
 * 4. The type parsers of {@link createTypeRegistry} are the `types` option of this pool only: no `Date` is built.
 * 5. An error of an idle client is an event of the pool; with no listener Node throws it and the process ends. The
 *    factory registers the listener: the event is logged (the driver's message passed through the scrub of the URL
 *    secrets) and counted.
 *
 * The `connectionTimeoutMillis` setting of the driver is not passed unless `checkoutTimeoutMs` is given. In pg-pool the
 * setting has two effects: it bounds the connect (the timer runs until the callback of the connect fires, which for
 * these clients is after `SHOW timezone` answered), and it bounds how long a checkout waits for a free client when the
 * pool is full. It is not passed by default because the second effect would change the behaviour of a service whose
 * requests wait, and because its failure is the driver's plain `Error`, with no closed reason. The deadline of
 * `connectTimeoutMs` covers the three steps of opening a connection and has the reason `CONNECT_TIMEOUT`; it does not
 * cover a request that waits in the queue of a full pool. With no `checkoutTimeoutMs` that wait has no limit: every
 * connection held by a hung statement or by a slow callback leaves the next requests queued, with no error, until a
 * connection is released. `withTx` sets only `lock_timeout`, so a service also sets `statement_timeout` and
 * `idle_in_transaction_session_timeout` (for example in the settings of its database role).
 *
 * `checkoutTimeoutMs` is the driver's setting, and a checkout that times out rejects with the driver's plain `Error`.
 * The timer of the driver starts when the request is queued and keeps running through the connect that follows, so it
 * measures the wait plus the connect. It must be greater than `connectTimeoutMs`, which is `DEFAULT_CONNECT_TIMEOUT_MS`
 * (5000) when it is not given: a `checkoutTimeoutMs` of 5000 or less needs a smaller `connectTimeoutMs` too, and the
 * `TypeError` for it names `connectTimeoutMs` even when the caller did not set it. The order makes a request that finds
 * a free slot meet the deadline of the connect first, so that it keeps its closed reason. It is not guaranteed: a
 * request that waited in the queue before its connect began, or a margin of a few milliseconds, can reach the timer of
 * the driver first. The connect that is still running then ends in one of two ways: if it does not finish before its own
 * deadline it fails then, and that is counted and logged as usual; if it finishes, the client goes idle in the pool and
 * nothing is counted or logged. The keepalive settings are the driver's own (`keepAlive`,
 * `keepAliveInitialDelayMillis`).
 *
 * It returns the instance of the driver's `Pool` class, so the caller's own types (`pg.Pool`) apply. Throws `TypeError`
 * for a parameter that is out of range (before anything is created) and `DbConnectError` with reason `URL_INVALID` for a
 * URL that does not pass the check.
 */
export function createPool<TPool extends IPoolEvents>(options: ICreatePoolOptions<TPool>): TPool {
	const { driver, url, max, applicationName, logger } = options
	const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
	const keepAliveInitialDelayMs = options.keepAliveInitialDelayMs ?? DEFAULT_KEEPALIVE_INITIAL_DELAY_MS
	// read once: the value that is checked is the value that is passed
	const { checkoutTimeoutMs } = options
	const count = options.counter ?? ((): void => undefined)
	assertPoolOptions({
		max,
		applicationName,
		connectTimeoutMs,
		keepAliveInitialDelayMs,
		checkoutTimeoutMs
	})
	const secrets = poolUrlSecrets(url)

	const Client = checkedClient(driver.Client as unknown as IClientConstructor, { connectTimeoutMs, logger, count })
	const PoolClass = driver.Pool as unknown as new (config: Record<string, unknown>) => TPool
	const pool = new PoolClass({
		connectionString: url,
		max,
		application_name: applicationName,
		keepAlive: options.keepAlive ?? true,
		keepAliveInitialDelayMillis: keepAliveInitialDelayMs,
		types: createTypeRegistry(driver.types),
		...(checkoutTimeoutMs === undefined ? {} : { connectionTimeoutMillis: checkoutTimeoutMs }),
		Client
	})
	hideConnectionString(pool)
	pool.on('error', (error) => {
		count('db_pool_idle_client_errors_total')
		const code = errorCodeOf(error)
		logger.error('database pool idle client error', {
			reason: 'IDLE_CLIENT_ERROR',
			...(code === undefined ? {} : { errorCode: code }),
			detail: scrubSecrets(messageOf(error), secrets)
		})
	})
	return pool
}
