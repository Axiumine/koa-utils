import { createTypeRegistry } from '@lib/PostgreSQL/parse/createTypeRegistry.mjs'
import { DEFAULT_CONNECT_TIMEOUT_MS } from '@lib/PostgreSQL/pool/DEFAULT_CONNECT_TIMEOUT_MS.mjs'
import { DEFAULT_KEEPALIVE_INITIAL_DELAY_MS } from '@lib/PostgreSQL/pool/DEFAULT_KEEPALIVE_INITIAL_DELAY_MS.mjs'
import type { ICreatePoolOptions } from '@lib/PostgreSQL/pool/ICreatePoolOptions.mjs'
import type { IPoolEvents } from '@lib/PostgreSQL/pool/IPoolEvents.mjs'
import { assertPoolKeys } from '@private/lib/PostgreSQL/assertPoolKeys.mjs'
import { assertPoolOptions } from '@private/lib/PostgreSQL/assertPoolOptions.mjs'
import { checkedClient } from '@private/lib/PostgreSQL/checkedClient.mjs'
import { checkedPool } from '@private/lib/PostgreSQL/checkedPool.mjs'
import { errorCodeOf } from '@private/lib/PostgreSQL/errorCodeOf.mjs'
import { hideConnectionString } from '@private/lib/PostgreSQL/hideConnectionString.mjs'
import type { IClientConstructor } from '@private/lib/PostgreSQL/IClientConstructor.mjs'
import type { IPoolConstructor } from '@private/lib/PostgreSQL/IPoolConstructor.mjs'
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
 *    A `sslrootcert` must be an absolute path (`isAbsolutePath`: it starts with `/`, has no `..` segment and no control
 *    character; the rule is POSIX, so `C:\...` is refused). A relative path, an empty value and the libpq word `system`
 *    are refused with `URL_INVALID`: the driver reads a relative value, and `system`, as a file relative to the working
 *    directory of the process, and it ignores an empty value, so the CA file you meant is not used (with
 *    `sslmode=require`, `verify-ca` or `verify-full` the driver verifies against the default roots of Node; with
 *    `sslmode=no-verify` it does not verify; with `sslmode=disable` there is no TLS; with no `sslmode` it reads
 *    `PGSSLMODE`). The query must
 *    not hold a `%` either (a space or a non-ASCII character counts, because the URL parser writes both as `%` escapes):
 *    when a URL holds a space or an invalid `%` escape anywhere (a password `100%` is enough) pg-connection-string runs
 *    `encodeURI` over the whole string first, and `%2F` in the query then stays three characters for the driver while
 *    the check would read a slash. Write the `/` as it is, write a space of a path as `+` (the parser and the driver
 *    both read a `+` of the query as a space), and rename a file whose path holds a non-ASCII character or a `+`. The same
 *    pre-encode keeps a TAB, a LF and a CR, which the parser deletes, and a leading or trailing space, which it strips, so
 *    a URL that holds a control character (U+0000 to U+001F, U+007F) or starts or ends with a space is refused too:
 *    `ssl<TAB>mode=verify-full` would read as `sslmode` here and as an unknown key for the driver, which would then
 *    connect with no TLS. An interior space is accepted. The file is not opened here, so a secret that is mounted
 *    later does not stop the pool from being made; a file that cannot be read when a client is built is point 3.
 *
 *    TLS is not required unless `requireTls` is `true`. `sslmode` is forwarded as it is given: with none the driver
 *    reads `PGSSLMODE` (and otherwise connects in clear), `sslmode=disable` and `sslmode=no-verify` are accepted, and
 *    `no-verify` is open to a man in the middle. With `requireTls: true` every URL but one with `sslmode=verify-full` is
 *    refused with `URL_INVALID`, whatever the host (there is no exemption for a loopback host: pass
 *    `requireTls: !isDev`). A service that also wants the other checks of a URL (role, host, port, database name) calls
 *    `databaseUrlReason` before it makes the pool.
 * 3. Every client of the pool is an instance of a subclass of the driver's `Client` (the `Client` option of the pool).
 *    Its `connect` runs, inside one deadline of `connectTimeoutMs`, the driver's connect, the login and the session
 *    check: `SHOW timezone` must answer `UTC`. A failure of any step ends the client, destroys its socket (the end of a
 *    client that is still connecting only sends a FIN, and a peer that never answers would hold the socket) and rejects
 *    the checkout with a `DbConnectError` that has a closed reason and no text of the driver, so a password in the URL
 *    cannot reach a message, a log line or a stack through it. The constructor of the checked client covers a `Client`
 *    that the driver cannot build too: node-postgres reads the `sslrootcert` file in its constructor, and an unreadable
 *    file throws an error of the file system that names the path (`ENOENT: no such file or directory, open '<the path>'`
 *    for a file that is not there). That throw is counted (`db_pool_connect_failures_total`), logged, and replaced by a
 *    `DbConnectError` with the reason `CONNECT_FAILED` and the code of the driver's error (for example `ENOENT`,
 *    `EACCES` or `EISDIR`), so the path goes no further. Until the checkout resolves the pool has no listener on the client,
 *    so the connect listens to its `error` event itself: a reset or a close of the socket between the login and the
 *    answer of `SHOW timezone` is a failure of the connect (`CONNECT_FAILED`, with the short `errorCode`), not an event
 *    that nobody handles, which would end the process. That needs a `Client` that is an `EventEmitter` (`on` and
 *    `removeListener`), as the one of node-postgres is, and pg-pool needs the same of every client. The constructor of
 *    the checked client refuses a `Client` without either with a `TypeError` (`the Client of the driver must be an
 *    EventEmitter: it needs on and removeListener`), before pg-pool registers it or calls anything on it. Nothing is
 *    counted or logged for it, because it is a fault of a hand-written driver and not of the database.
 * 4. The type parsers of {@link createTypeRegistry} are the `types` option of this pool only: no `Date` is built.
 * 5. An error of an idle client is an event of the pool; with no listener Node throws it and the process ends. The
 *    factory registers the listener: the event is logged (the driver's message passed through the scrub of the URL
 *    secrets) and counted.
 * 6. The returned pool is an instance of a subclass of the driver's `Pool` class, named `CheckedPool` (`pool instanceof
 *    pg.Pool` holds, and the caller's own types apply). pg-pool builds a client in two places, and the subclass covers
 *    both. Its `connect`, in the promise form and in the callback form (`pool.query` uses the callback form; a `null` or
 *    `undefined` callback is the promise form, as in the driver), turns a throw out of the driver's `connect` into a
 *    rejection (or the error of the callback), and turns the checkout timeout of the driver into a `DbConnectError`
 *    (below). Its `newClient`, which pg-pool also calls for a request that waited in the queue, in the callback of a
 *    client that was removed from a full pool (released with an error, closed after an error, expired, or failed to
 *    connect), answers the waiting request with the error when the driver cannot build the client: the request is
 *    rejected once, the pool's counts stay right, and nothing throws out of an event callback, which would end the
 *    process. The error is the `DbConnectError` of point 3, already counted and logged, so it is not counted twice. A
 *    request whose own timer has fired is left alone, as pg-pool leaves it. The override needs `newClient` on the pool
 *    class of the driver; with a driver that has none the factory writes the warning `database pool driver is not fully
 *    supported` (reason `POOL_NEW_CLIENT_MISSING`) once for each pool, and a client that cannot be built while a request
 *    waits is again an uncaught exception.
 *
 * The `connectionTimeoutMillis` setting of the driver is not passed unless `checkoutTimeoutMs` is given. In pg-pool the
 * setting has two effects: it bounds the connect (the timer runs until the callback of the connect fires, which for
 * these clients is after `SHOW timezone` answered), and it bounds how long a checkout waits for a free client when the
 * pool is full. It is not passed by default because the second effect would change the behaviour of a service whose
 * requests wait. The deadline of `connectTimeoutMs` covers the three steps of opening a connection and has the reason
 * `CONNECT_TIMEOUT`; it does not cover a request that waits in the queue of a full pool. With no `checkoutTimeoutMs`
 * that wait has no limit: every connection held by a hung statement or by a slow callback leaves the next requests
 * queued, with no error, until a connection is released. `withTx` sets only `lock_timeout`, so a service also sets
 * `statement_timeout` and `idle_in_transaction_session_timeout` (for example in the settings of its database role).
 *
 * `checkoutTimeoutMs` is the driver's setting. The timer of the driver starts when the request is queued and keeps
 * running through the connect that follows, so it measures the wait plus the connect. A checkout that it ends rejects
 * with a `DbConnectError` with the reason `CHECKOUT_TIMEOUT`: the pool maps the driver's plain `Error` (`timeout
 * exceeded when trying to connect`) and nothing else, counts it under `db_pool_checkout_timeouts_total` (not under the
 * connect-failure counter, so that a saturated pool is not read as a failing database) and logs `warn` `database
 * connection refused` with that reason. The value must be greater than `connectTimeoutMs`, which is
 * `DEFAULT_CONNECT_TIMEOUT_MS` (5000) when it is not given: a `checkoutTimeoutMs` of 5000 or less needs a smaller
 * `connectTimeoutMs` too, and the `TypeError` for it names the value it compares with (`5000 by default` when the
 * caller gave none). The order makes a request that finds a free slot meet the deadline of the connect first, so that
 * it keeps its reason `CONNECT_TIMEOUT`. It is not guaranteed: a request that waited in the queue before its connect
 * began, or a margin of a few milliseconds, can reach the timer of the driver first, and the caller then gets
 * `CHECKOUT_TIMEOUT` while the connect is still running. That connect ends in one of two ways: if it does not finish
 * before its own deadline it fails then, and that is counted (`db_pool_connect_failures_total`) and logged as usual;
 * if it finishes, the client goes idle in the pool and nothing is counted or logged. The keepalive settings are the
 * driver's own (`keepAlive`, `keepAliveInitialDelayMillis`).
 *
 * The options are a closed set, as those of `createS3Client` are: a key that `ICreatePoolOptions` does not list is
 * refused, because a misspelt `requireTLS` from plain JavaScript would otherwise leave the default (`false`) in force
 * without a word, and a security option must not fail open. `ssl`, which the driver takes but this factory does not pass
 * on, is refused the same way.
 *
 * Throws `TypeError` for options that are not an object, for a key that is not an option, for a parameter that is out of
 * range, and for a `requireTls` that is neither `true`, `false` nor missing (before anything is created), and
 * `DbConnectError` with reason `URL_INVALID` for a URL that does not pass the check.
 */
export function createPool<TPool extends IPoolEvents>(options: ICreatePoolOptions<TPool>): TPool {
	assertPoolKeys(options)
	const { driver, url, max, applicationName, logger, requireTls } = options
	const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
	const keepAliveInitialDelayMs = options.keepAliveInitialDelayMs ?? DEFAULT_KEEPALIVE_INITIAL_DELAY_MS
	// read once: the value that is checked is the value that is passed
	const { checkoutTimeoutMs } = options
	const count = options.counter ?? ((): void => undefined)
	assertPoolOptions({
		max,
		applicationName,
		connectTimeoutMs,
		connectTimeoutByDefault: options.connectTimeoutMs === undefined,
		keepAliveInitialDelayMs,
		checkoutTimeoutMs,
		requireTls
	})
	const secrets = poolUrlSecrets(url, requireTls === true)

	const Client = checkedClient(driver.Client as unknown as IClientConstructor, { connectTimeoutMs, logger, count })
	const PoolClass = checkedPool(driver.Pool as unknown as IPoolConstructor, { logger, count }) as unknown as new (
		config: Record<string, unknown>
	) => TPool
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
