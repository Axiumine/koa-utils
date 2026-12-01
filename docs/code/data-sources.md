# Data Sources

Connect/disconnect helpers for each database engine backing a Koa + GraphQL service: MariaDB (via Sequelize), MongoDB (via Mongoose), PostgreSQL (via `pg`, both a single `Client` and a `Pool`), and Redis (via `redis`, single client or cluster). Each module reads its connection settings from `process.env` at import time (via the internal `loadEnv()`, which runs `dotenv.config()` when `dotenv` is installed and does nothing when it is not), constructs and exports the underlying client/handle as a module-level singleton, and exposes one or more `*Connect` / `*Disconnect` async functions to manage the connection lifecycle explicitly — typically called once at process boot and once at graceful shutdown. Connection failures are reported to Sentry and re-thrown as a plain `{ message, shutdown: true }` object so the caller's boot sequence can decide to exit the process.

## `sequelize`

**Import:** `import { sequelize } from '@axiumine/koa-utils/dataSources/MariaDB'`

**Signature:**
```ts
export const sequelize: Sequelize
```

The Sequelize instance for the MariaDB connection, constructed at module load time with `dialect: 'mariadb'`. Queries are configured to return raw results (`query: { raw: true }`). Import this to define/attach models or run queries; call `MariaDBConnect` before using it and `MariaDBDisconnect` when shutting down.

**Notes:** Configured with a connection pool (`max: 13`, `min: 1`, `idle: 10000`, `acquire: 20000`), a retry policy (below) and dialect options (`useUTC: true`, `skipSetTimezone: true`, `compress: true`, plus an `initSql` statement `SET max_statement_time=<seconds>` when `MARIADB_TIMEOUT` is set, see below). Reads env vars `MARIADB_DBNAME`, `MARIADB_USER`, `MARIADB_PWD`, `MARIADB_IP` (host), `MARIADB_PORT`, `MARIADB_RETRY`, `MARIADB_TIMEOUT`, `MARIADB_LOGGING`. Query logging is disabled only when `MARIADB_LOGGING === 'false'`; otherwise Sequelize's default logging behavior applies (`undefined` is passed through, it does not force logging on).

**Unset variables:** an unset or empty `MARIADB_DBNAME`, `MARIADB_USER`, `MARIADB_PWD` or `MARIADB_IP` is passed to Sequelize as unset, never as the string `'undefined'`, so Sequelize and the driver apply their own defaults (host `localhost`, no password). An unset `MARIADB_USER` connects as the driver's default user (the `USERNAME` environment variable, else none). Before, the string `'undefined'` was sent as the database and the user, the handshake was refused and `MariaDBConnect` threw `{ shutdown: true }` at boot. Now an unset `MARIADB_USER` is not refused by the package, so set it if you rely on a refused boot to catch a missing configuration. An unset `MARIADB_DBNAME` is still a failed boot: importing the module does not throw (a module imported only for its types, or next to another database, loads without it), but `MariaDBConnect` checks the name before it connects and, with none set, logs `[MariaDB] MARIADB_DBNAME is not set`, reports the error to Sentry and throws `{ shutdown: true }`, the same object as any failed connect. Queries run without `MariaDBConnect` are not checked: a query that names no schema then fails with `No database selected`.

**Retry policy:** `backoffBase: 100`, `backoffExponent: 1.1`, `backoffJitter: 0.1`, and `max` from `MARIADB_RETRY`.
- `max` is the **total number of attempts**, not the number of retries. `MARIADB_RETRY` counts only when it is made of decimal digits alone (`5`, `30`, `007` is `7`). Anything else is read as unset and gives the default `5`: empty, `5s`, `1e3`, `0x10`, a fraction, a sign (`-2`, `+3`), spaces around the number and a number too large to be exact. A prefix is deliberately not read, because `1e3` read as `1` would switch the retry off without a word. `1` and `0` give `1`: one attempt, no retry. A value above `30`, up to `9007199254740991`, gives `30` (see the point "At most 30 attempts" below); a larger number is too large to be exact, so it is read as unset and gives `5`.
- Only an error raised while a connection is opened is retried: the Sequelize `ConnectionError` family the mariadb dialect throws (connection refused, host not found, host not reachable, invalid connection, and any other connect failure such as a connect timeout). The statement never reached the server, so running it again cannot apply it twice.
- Two members of that family are not retried: `AccessDeniedError` (a retry cannot fix the credentials) and `ConnectionAcquireTimeoutError` (the pool stayed exhausted for the whole `acquire` period; a retry would only queue for another period, up to `max` times).
- Every error of a running statement is thrown on the first attempt: a duplicate key, data too long, a syntax error, a deadlock, and a connection lost while the statement runs (it may already be committed). A deadlock is not retried here because the server has rolled the whole transaction back; retry the transaction, not one statement, in the application.
- There is no retry `timeout`. Sequelize no longer abandons a running query without cancelling it; the wait for a free connection ends at the pool's `acquire` time (20 000 ms) and a statement is bounded only when `MARIADB_TIMEOUT` is set (see below).
- **At most 30 attempts.** The back-off is exponential and has no ceiling: the wait before attempt `k + 1` is `100 × 1.1^(k − 1)` ms, so the waits of `max` attempts add up to `100 × (1.1^(max − 1) − 1) / 0.1` ms, plus the time each attempt takes to fail. That is about 0.5 s for the default `5`, 1.4 s for `10` and 15 s for `30`; without a cap it would be 106 s for `50` and 3.5 hours for `100`. A `MARIADB_RETRY` above `30`, up to `9007199254740991`, is therefore read as `30` (a larger number is read as unset and gives the default `5`, see the first point), so the longest wait is about 15 s of back-off plus the connect time of each attempt. It applies to `MariaDBConnect` too: against a database that is down it fails with `{ shutdown: true }` only after the last attempt. The cap is on the number of attempts only: `retry-as-promised` has no maximum delay, and a `timeout` is not used (see the point above).
- A rejection that is not an `Error` (a consumer hook such as `beforeQuery` that rejects with `undefined` or `null`; the dialect never does) is not retried and reaches the caller as it is, after one attempt. The retry filter answers `false` for any value and never throws. `retry-as-promised` would otherwise call `err.toString()` on a `null` or `undefined` rejection while `match` is set, throw inside its own handler, and leave the query unsettled with an unhandled `TypeError`; the filter prevents that (see `isRetryableConnectionError` in [internal.md](./internal.md)).

**Statement timeout:** `MARIADB_TIMEOUT` (milliseconds) becomes a limit of the session on the server. When it is set, every connection the pool opens first runs `SET max_statement_time=<seconds>` (`1500` is `SET max_statement_time=1.5`, `5000` is `SET max_statement_time=5`) and the server aborts any statement of that connection that runs longer. The statement is sent through the `initSql` dialect option, next to the `SET time_zone` that Sequelize adds, and the connection is handed out only after the server has answered it. Only a string of decimal digits above zero counts (`5000`, `0030`): anything else is read as unset, nothing is sent and there is no limit. That covers a value with a unit (`30s`), an exponent (`1e3`), a fraction, a sign, spaces around the number, an empty value and a number too large to be exact. A prefix is deliberately not read, because `30s` read as `30` would become a real 30 ms limit that aborts every statement. `0` means no limit, as unset does, and sends nothing. A value above 31 536 000 000 ms (31 536 000 s, one year, the largest `max_statement_time` of MariaDB) is sent as that maximum: `9007199254740991` gives `SET max_statement_time=31536000`. On MariaDB 12.3.4 (see the run below) the default `sql_mode` clamps a larger value with warning 1292, but `STRICT_ALL_TABLES` and `TRADITIONAL` refuse the `SET` with errno 1231, which would fail every connect, so the package caps the value itself. **It needs a server that knows `max_statement_time`: MariaDB (run here on 12.3.4; the release that introduced the variable was not checked).** A server that does not know the variable (MySQL, which has no `max_statement_time` and has `max_execution_time` instead; MySQL 8.4.13 was run) rejects the `SET` as an unknown system variable, and with it the connection: every connect attempt fails the same way, as a `ConnectionError` that is retried like any connect failure (`MARIADB_RETRY` attempts), and `MariaDBConnect` throws `{ shutdown: true }`. The failure stays at connect: the package does not skip the limit when the server cannot apply it. `MariaDBConnect` also logs one constant line to `console.error`, `[MariaDB] MARIADB_TIMEOUT is set and the server refused SET max_statement_time. The server may not have this variable (MySQL 8.4 has none): unset MARIADB_TIMEOUT for this server.`, when the driver reports that a statement of `initSql` failed and that statement was the `SET max_statement_time`. The line carries no driver text, no host and no user; a refused `SET time_zone`, a `SET time_zone` that the server aborts for running too long (errno 1969, whose server text names `max_statement_time` too), or any other failed connect, does not log it: the check reads the statement that failed, which the driver puts at the end of its message, not the server's error text. Leave `MARIADB_TIMEOUT` unset on such a server. The limit is not set through the driver's own `queryTimeout` option on purpose: that option sends the same `SET`, but the mariadb driver (3.5.5) neither awaits nor handles it, so a `SET` that fails (the connection drops right after the handshake, a server that refuses it) would be an unhandled promise rejection, which ends a Node process under its default settings, instead of a failed connect. A statement the server aborts surfaces as a `DatabaseError` (not retried).

**Run on real servers (2026-12-01):** `yarn test:mariadb` (`scripts/mariadb-server-test.sh`; it needs Docker and is not run by the hooks or by CI) starts MariaDB 12.3.4 (`mariadb@sha256:7a6c5d2070f93bb2b233ca818e46dc5ae2f25dd655f794e5216e36dba2d114a3`) and MySQL 8.4.13 (`mysql@sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00`) and runs `test/dataSources/MariaDB.server.spec.mts` against them, with the `mariadb` driver 3.5.5 and `sequelize` 6.37.8. On that day all 19 specs passed. The specs are pending when their port variables are unset, so `yarn test` never needs Docker; the script runs mocha with `--fail-zero --forbid-pending`, so a run that matches no spec, or whose specs skipped themselves, exits non-zero. This is what the two servers showed, and nothing more:
- MariaDB 12.3.4, the limit: `MARIADB_TIMEOUT=1500` gave `@@session.max_statement_time` 1.5 on three connections of the pool held at the same time, and an unset variable gave 0. With `MARIADB_TIMEOUT=500` the server ended `SELECT SLEEP(5)` after about half a second with errno 1969 (`ER_STATEMENT_TIMEOUT`). It surfaced as a `DatabaseError` (not a `ConnectionError`), the retry filter answered `false`, the statement was sent once, and the pool answered the next statement.
- MariaDB 12.3.4, the errnos the retry filter expects: errno 1062 came back as a `UniqueConstraintError` and errno 1213 as a `DatabaseError` whose transaction Sequelize had rolled back; a connection killed with `KILL CONNECTION` during a statement came back as a `DatabaseError` with driver errno 45009 (`ER_SOCKET_UNEXPECTED_CLOSE`) and the statement did not start again. Each ran once: the server counted exactly the four lock statements that were sent in the deadlock case. A wrong password (errno 1045, `AccessDeniedError`) was one attempt; an unknown database (errno 1049) was a `ConnectionError` that failed on each of the `MARIADB_RETRY` attempts (3 with `MARIADB_RETRY=3`). With `MARIADB_DBNAME` unset, a statement that names a table failed with errno 1046 (`No database selected`).
- MariaDB 12.3.4, a value above the maximum: before the cap, `MARIADB_TIMEOUT=9007199254740991` sent `SET max_statement_time=9007199254740.99` (the JavaScript division, as the spec builds it). In the default `sql_mode` of the image the server did not refuse it: it answered with warning 1292 (`Truncated incorrect max_statement_time value`) and set 31536000 seconds. With the session `sql_mode` set to `STRICT_ALL_TABLES`, and again to `TRADITIONAL`, the server refused the same statement with errno 1231 (`ER_WRONG_VALUE_FOR_VAR`) and set nothing, and with the global `sql_mode` set to `STRICT_ALL_TABLES` that statement, given to the driver as `initSql`, failed the connect (driver errno 45030 carrying errno 1231). The package now sends `SET max_statement_time=31536000` (read from `initSql` in the spec): with the default `sql_mode` and with the global `sql_mode` set to `STRICT_ALL_TABLES`, the connect worked and `@@session.max_statement_time` read 31536000.
- MySQL 8.4.13: `SET max_statement_time` is refused with errno 1193 (`ER_UNKNOWN_SYSTEM_VARIABLE`), and the server knows `max_execution_time`. With `MARIADB_TIMEOUT` set the connect failed as described above: a `ConnectionError` (driver errno 45030 carrying errno 1193) on each of the `MARIADB_RETRY` attempts, `MariaDBConnect` threw `{ shutdown: true }` and logged the hint line. Without `MARIADB_TIMEOUT`, the package connected and ran a statement, but only after another client had logged in once with the public key of the server: with the server's cache of the default login (`caching_sha2_password`) empty, the connect failed before any init statement, with driver errno 45044 (`ER_CANNOT_RETRIEVE_RSA_KEY`), because the package sets neither TLS nor `allowPublicKeyRetrieval`. This page documents MariaDB only: the MySQL specs show the refusal and the login above, not that the rest of the package works on MySQL.

## `MariaDBConnect`

**Import:** `import { MariaDBConnect } from '@axiumine/koa-utils/dataSources/MariaDB'`

**Signature:**
```ts
export const MariaDBConnect = async (): Promise<Sequelize>
```

Checks that a database name is set, then authenticates the shared `sequelize` instance against MariaDB (`sequelize.authenticate()`). Logs progress via `console.info`. Call this once at boot before running any query.

**Returns:** `Promise<Sequelize>` — the same `sequelize` instance, resolved once authentication succeeds.

**Throws:** `{ message: '[MariaDB] FAIL: Unable to connect to the database', shutdown: true }` — when `sequelize.authenticate()` rejects, and before it is called when `MARIADB_DBNAME` is unset or empty (`sequelize.getDatabaseName()` is falsy). In both cases the original error is also sent to Sentry via `Sentry.captureException` before the throw; for a missing name that error is `MARIADB_DBNAME is not set`, and the console gets `[MariaDB] MARIADB_DBNAME is not set` as well, because the fixed message does not say why. The check runs inside the function, never at import. When the connect failed because the server refused `SET max_statement_time`, the console also gets the one line described under "Statement timeout" above; nothing else about the cause is logged.

**Notes:** The thrown value is a plain object, not an `Error` instance — callers checking `instanceof Error` will not match it. The `shutdown: true` flag signals the boot sequence should terminate the process.

## `MariaDBDisconnect`

**Import:** `import { MariaDBDisconnect } from '@axiumine/koa-utils/dataSources/MariaDB'`

**Signature:**
```ts
export const MariaDBDisconnect = async (): Promise<void>
```

Closes the shared `sequelize` connection (`sequelize.close()`). Call during graceful shutdown.

**Returns:** `Promise<void>`.

**Throws:** `{ message: '[MariaDB] FAIL: Unable to close the database connection: ', shutdown: true }` — when `sequelize.close()` rejects; the original error is sent to Sentry first.

## `MongoDBConnect`

**Import:** `import { MongoDBConnect } from '@axiumine/koa-utils/dataSources/MongoDB'`

**Signature:**
```ts
export async function MongoDBConnect(): Promise<void>
```

Opens the Mongoose default connection to MongoDB using `mongoose.connect(process.env.MONGODB_URI, options)`. Before connecting it sets two global Mongoose flags: `mongoose.set('sanitizeFilter', true)` (guards against NoSQL query-injection via user-supplied filter objects) and `mongoose.set('strictQuery', false)`. Connect options: `family: 4` (force IPv4), `serverSelectionTimeoutMS: 5000`, `autoIndex: true`. Call once at boot before any model operation.

**Returns:** `Promise<void>` — resolves once `mongoose.connect` resolves.

**Notes:** Reads `MONGODB_URI`. There is no dedicated exported client/handle — subsequent code uses Mongoose's default connection (e.g. via `mongoose.model(...)`) directly, since `mongoose` manages a single global connection under the hood. No try/catch here: a rejected `mongoose.connect` call propagates as-is (unlike the MariaDB/PostgreSQL/Redis connect helpers, this one does not wrap failures in a `{ message, shutdown }` object or report to Sentry).

## `MongoDBDisconnect`

**Import:** `import { MongoDBDisconnect } from '@axiumine/koa-utils/dataSources/MongoDB'`

**Signature:**
```ts
export async function MongoDBDisconnect(): Promise<void>
```

Closes the Mongoose default connection (`mongoose.disconnect()`). Call during graceful shutdown.

**Returns:** `Promise<void>`.

**Notes:** No try/catch — a rejection propagates to the caller unwrapped.

## `pgClient`

**Import:** `import { pgClient } from '@axiumine/koa-utils/dataSources/PostgreSQL'`

**Signature:**
```ts
export const pgClient: pg.Client
```

**Deprecated.** `pgClient`, `PostgreSQLClientConnect` and `PostgreSQLClientDisconnect` are marked `@deprecated`, and a new service should use `createPool` and `withTx` of the `lib/PostgreSQL` kit instead (see [lib-postgres.md](./lib-postgres.md)): a client of the pool is checked out for each transaction, so no single connection has to last for the life of the process, which is what `pgClient` cannot do (see below). They keep working and stay exported; nothing is removed in this release. `pgPool` and `PostgreSQLPoolDisconnect` are not deprecated by this change.

A single `pg.Client` instance intended for transactions and single-connection usage. Constructed at module load from `POSTGRESQL_USER`, `POSTGRESQL_PWD`, `POSTGRESQL_HOST`, `POSTGRESQL_PORT`, `POSTGRESQL_DBNAME`. Use `PostgreSQLClientConnect` / `PostgreSQLClientDisconnect` to manage its lifecycle.

**Unset variables:** an unset or empty `POSTGRESQL_*` variable is passed to `pg` as unset, never as the string `'undefined'`, so `pg` falls back to the libpq variables `PGUSER`, `PGPASSWORD`, `PGHOST`, `PGPORT` and `PGDATABASE`, and then to its own defaults (host `localhost`, port `5432`, database = the user name). `POSTGRESQL_*` wins when both are set. `pgPool` follows the same rule.

**Single-use, it does not survive a connection error:** a `pg.Client` cannot be reconnected. `pg` refuses a second `connect()` on a client once the first one was started (`Client has already been connected. You cannot reuse a client.`), whether that first connect succeeded, failed or the connection dropped later. When the connection drops (database restart, failover, a proxy or firewall that resets an idle socket) `pgClient` emits `'error'` once and is not queryable any more: every later `pgClient.query()` rejects with `Client has encountered a connection error and is not queryable`, and `PostgreSQLClientConnect` cannot bring it back. The `'error'` listener this module attaches only logs and reports the error. It does not exit the process (unlike the `pgPool` listener) and does not replace the client, so the process stays up and everything built on `pgClient` fails until it is restarted. `pgPool` is no way around that: pg-pool removes a failed idle client from the pool, but the `'error'` listener this module puts on `pgPool` calls `process.exit(-1)` (see `pgPool`), so the same fault ends the process there. Run the service under a process manager that restarts it, whichever of the two you use. A pool made with `createPool` of the `lib/PostgreSQL` kit, whose idle-client listener logs and counts instead of exiting, used through `withTx` (both in [lib-postgres.md](./lib-postgres.md)), checks a client out for each transaction, so no single connection has to last for the life of the process.

## `pgPool`

**Import:** `import { pgPool } from '@axiumine/koa-utils/dataSources/PostgreSQL'`

**Signature:**
```ts
export const pgPool: pg.Pool
```

A connection pool for concurrent query workloads. Constructed at module load from the same `POSTGRESQL_USER` / `POSTGRESQL_PWD` / `POSTGRESQL_HOST` / `POSTGRESQL_PORT` / `POSTGRESQL_DBNAME` env vars, plus `max` (from `POSTGRESQL_POOL_MAX`) and `idleTimeoutMillis` (from `POSTGRESQL_IDLE_TIMEOUT`). An unset or empty connection variable falls back to the libpq `PG*` variables and `pg`'s defaults, as described for `pgClient`. `POSTGRESQL_POOL_MAX` unset or not a number gives `pg-pool`'s default of `10`. `POSTGRESQL_IDLE_TIMEOUT` unset, empty or not a number gives `pg-pool`'s default of `10000` ms, so an idle pooled client is closed after 10 s; `POSTGRESQL_IDLE_TIMEOUT=0` switches the idle eviction off, any other whole number is the timeout in ms. The numeric variables (`POSTGRESQL_PORT`, `_POOL_MAX`, `_IDLE_TIMEOUT`) are read like `parseInt(value, 10)`: the leading digits count and whatever follows is ignored, so `30s` is `30` ms and `1e3` is `1` ms. Write the plain number. A `POSTGRESQL_IDLE_TIMEOUT` above `2147483647` (about 24.8 days) or below zero is accepted as it stands, but a Node timer cannot hold it: it fires after 1 ms (Node prints `TimeoutOverflowWarning` or `TimeoutNegativeWarning`), so idle clients are closed at once. Usage pattern (per source comment):

```ts
const pgPoolClient = await pgPool.connect()
// ... queries via pgPoolClient.query('YOUR_QUERY')
pgPoolClient.release()
```

**Notes:** An `error` listener is registered on `pgPool` at module load time (not inside a connect function): on an idle-client backend error, it logs `'Unexpected error on idle client'` and calls `process.exit(-1)` — a network partition or backend error on an idle pooled client will terminate the process. There is no exported `PostgreSQLPoolConnect`; the pool connects lazily per the `pg` library's own behavior — only pool teardown (`PostgreSQLPoolDisconnect`) is exposed here.

## `PostgreSQLClientConnect`

**Import:** `import { PostgreSQLClientConnect } from '@axiumine/koa-utils/dataSources/PostgreSQL'`

**Deprecated:** see `pgClient`.

**Signature:**
```ts
export const PostgreSQLClientConnect = async (): Promise<void>
```

Connects the shared `pgClient` (`pgClient.connect()`) and, only on first call (guarded via `pgClient.listenerCount(...)`), attaches three listeners:
- `'error'` — logs `[PostgreSQL Client] something bad has happened!` followed by the cause, and reports it to Sentry (`Sentry.captureException`) with `catchMex` detail. The listener is attached after `pgClient.connect()` has resolved, so it sees the failures of an established connection (`read ECONNRESET`, `Connection terminated unexpectedly`, a server termination); a failure while connecting rejects `connect()` instead and emits no `'error'` event. The cause is the message of the error; when that is empty, the messages of the errors it holds (an `AggregateError`), else its `code`, else its `name`. An `Error` of another realm (a `vm` context, a Jest sandbox) is read the same way. A value that is not an `Error` logs the fixed text `not an Error`, and one that cannot be read logs `unreadable error`; connection settings are never logged and the listener never throws. Without `@sentry/node` the console line is the only trace of the cause. It does not end the process or rebuild the client (see `pgClient`).
- `'notification'` — logs the channel and the length of the payload, and reports a Sentry warning (`Sentry.captureMessage` at `'warning'` level, message `[PostgreSQL Client] notification: <channel>`) with `extra: { channel, payloadLength }`. The payload itself is neither logged nor reported: a `NOTIFY` often carries a whole row (`row_to_json(NEW)::text`), personal data included. The console gets two `console.info` lines, `[PostgreSQL Client] <channel>` and `[PostgreSQL Client] payload length <n>`; a missing payload counts as length `0`. Every `NOTIFY` is still one Sentry event, so the event volume follows the volume of notifications. To read payloads, register your own `'notification'` listener on `pgClient` **before** you call `PostgreSQLClientConnect`: the function adds this listener only when none is registered (a listener added after the connect runs next to it, it does not replace it). The same holds for `'error'` and `'notice'`.
- `'notice'` — reports to Sentry via `Sentry.captureMessage` at `'warning'` level (PostgreSQL server notices/warnings).

**Returns:** `Promise<void>`.

**Throws:** `{ message: '[PostgreSQL Client] FAIL: Unable to connect to the database: ' + error, shutdown: true }` — when `pgClient.connect()` (or listener setup) throws. For a host with more than one address, such as `localhost`, a refused connection is an `AggregateError` with an empty message, so `error` reads just `AggregateError` and names neither the address nor the port.

**Notes:** Reads `POSTGRESQL_USER`, `POSTGRESQL_PWD`, `POSTGRESQL_HOST`, `POSTGRESQL_PORT`, `POSTGRESQL_DBNAME` (via the module-level `pgClient` construction). Call it **once**. `pgClient` is single-use (see `pgClient`): a second call, after a connect that succeeded or one that failed, rejects with `{ shutdown: true }` and a message ending `Error: Client has already been connected. You cannot reuse a client.` A second call never reaches the listener setup, because `pgClient.connect()` throws first, so the `listenerCount` guards never come into play and the call is not safe to repeat. A boot-time loop that waits for the database by calling `PostgreSQLClientConnect` again fails on its second turn: retry from a process that is restarted, or check the database before you call it.

## `PostgreSQLClientDisconnect`

**Import:** `import { PostgreSQLClientDisconnect } from '@axiumine/koa-utils/dataSources/PostgreSQL'`

**Signature:**
```ts
export const PostgreSQLClientDisconnect = async (): Promise<void>
```

Ends the shared `pgClient` connection (`pgClient.end()`). Call during graceful shutdown.

**Returns:** `Promise<void>`.

**Throws:** `{ message: '[PostgreSQL Client] FAIL: Unable to close the database connection: ' + error, shutdown: true }` — when `pgClient.end()` rejects.

**Deprecated:** see `pgClient`.

## `PostgreSQLPoolDisconnect`

**Import:** `import { PostgreSQLPoolDisconnect } from '@axiumine/koa-utils/dataSources/PostgreSQL'`

**Signature:**
```ts
export const PostgreSQLPoolDisconnect = async (): Promise<void>
```

Ends the shared `pgPool` (`pgPool.end()`), closing all pooled connections. Call during graceful shutdown.

**Returns:** `Promise<void>`.

**Throws:** `{ message: '[PostgreSQL Pool] FAIL: Unable to close the database connection: ' + error, shutdown: true }` — when `pgPool.end()` rejects.

## `redisClient`

**Import:** `import { redisClient } from '@axiumine/koa-utils/dataSources/Redis'`

**Signature:**
```ts
export const redisClient: RedisClusterType | RedisClientType
```

The shared Redis handle, chosen at module load time based on `REDIS_IS_CLUSTER`:
- `REDIS_IS_CLUSTER === '1'` → `createCluster({ rootNodes: [...3 nodes...], commandOptions: { timeout }, defaults: { username, password, socket, disableOfflineQueue? } })`, with root nodes built from `REDIS_DB1_HOST`/`REDIS_DB1_PORT`, `REDIS_DB2_HOST`/`REDIS_DB2_PORT`, `REDIS_DB3_HOST`/`REDIS_DB3_PORT`, and auth from `REDIS_USERNAME` / `REDIS_PASSWORD`.
- otherwise → `createClient({ url: resolveRedisUrl(process.env.REDIS_URL), commandOptions: { timeout }, disableOfflineQueue? })`.

Use `RedisConnect` / `RedisDisconnect` to manage its lifecycle.

### Timeouts and the offline queue (12.0.0)

Before 12.0.0 the package set no bound on any wait for Redis: `connect()` waited for ever for a server that never answered. Three variables set bounds; all are optional. Read the second row with care: it does not bound the wait for a reply (see below).

| Variable | Read | Meaning |
|---|---|---|
| `REDIS_CONNECT_TIMEOUT` | at each `RedisConnect()` call | Milliseconds `RedisConnect` waits for `connect()`. Unset: `30000`. `0`: wait for ever, as before 12.0.0. Digits only: a value that is empty, signed, fractional, in exponent form, has a space, or is a run of digits too large to be an exact number (above `9007199254740991`) is read as unset and gives `30000`; a value above `2147483647` (the longest delay a Node timer holds) acts as that value. |
| `REDIS_COMMAND_TIMEOUT` | the client option at module load, the chain deadline at each call | node-redis' `commandOptions.timeout`: the milliseconds a command may wait in the client's queue **before it is written** to the socket. It does not bound the wait for the reply to a command already sent. It is also the whole-wait deadline of the package's three `multi().exec()` chains, which do cover the reply. Unset: `5000`. `0`: no timeout. Same digit rule: a run of digits above `9007199254740991` is read as unset (`5000`), and a value from `2147483648` up to `9007199254740991` is cut to `2147483647`. |
| `REDIS_OFFLINE_QUEUE` | at module load | Exactly `false` turns the offline queue off (`disableOfflineQueue: true`): a plain command sent while the socket is down fails at once with `ClientOfflineError` instead of waiting for the reconnect. The package's three `multi().exec()` chains are not gated by the option on @redis/client 6.3.x and earlier (read in 6.3.1 and 5.12.4): they wait in the queue and end at the next socket error or at the `REDIS_COMMAND_TIMEOUT` deadline; from 6.4.0 (read in its source) they fail at once too. Any other value, unset included, leaves node-redis' queue on. |

`REDIS_COMMAND_TIMEOUT` is passed as `commandOptions: { timeout }` (to the cluster itself, not to `defaults`). It is node-redis' own option and it bounds one thing: how long a command waits in the client's queue before it is written, during a reconnect or behind other commands. node-redis removes the timer at the moment of the write (`commands-queue.js` of @redis/client 6.3.1 and 6.4.0, and 5.12.4, whose comment reads "The timeout covers only the wait to be sent"; probed on 6.3.1: a `get` sent to a server that answered the handshake and then went silent was still pending after 3 s with the option at 300 ms). The option is applied from the npm client package `redis` 5.6.0 (6.0.0 added the 5000 ms default). On 4.x and on 5.x before 5.6.0 it does nothing (advice, not a floor on the peer range): an `HGETALL` queued with no socket and a timeout of 300 ms stayed pending past 1500 ms on 4.7.1, 5.0.0, 5.1.1, 5.5.5 and 5.5.6, and was rejected after 300 ms on 5.6.0, 5.12.4 and 6.4.0. On those older clients `REDIS_OFFLINE_QUEUE=false` is the setting that ends the wait while the socket is down: the same command failed at once with `ClientOfflineError` on every one of the eight versions (see L27 of `docs/security.md`). The consequence is that **a plain command already sent to a server that stops answering is not bounded by the package**: the `HGETALL` and `GET` of the guards, `readUserStamp`, and the plain `del` that `logout` falls back to. Only `socket.socketTimeout` would bound them, and the package never sets it: it also closes a connection that is merely idle.

The three `multi().exec()` chains of the package (the write of a session hash and its TTL in `storeRedisSessionKey`, used by every login and by `refresh`; the delete of the refresh session in `logout`, `deleteRefreshSession`; and `ensureUserStamp`) are the exception, and they are bounded as a whole, reply included. node-redis 6.3.x and earlier put no timeout on a chain. From 6.4.0 the client applies its timeout to the chain too, but again only until the first command of the batch is written (the read side is the opt-in `commandOptions.rejectInFlight`, which the package does not set). So the chains run under the same number as a deadline of their own through `withDeadline`, which does cover the reply; where the client's timeout also exists, both fire at about the same time. The deadline cuts the wait, not the command: the command may still run on the server after the caller was told that Redis did not answer (`Redis did not answer in <n> ms`). The package never sets `commandsQueueMaxLength`, `socket.socketTimeout` or a capped reconnect strategy: they change what node-redis does with an outage that the application should see, or end a connection that a slow `MULTI` is still using.

### The key prefix — `REDIS_KEY` (12.0.0, breaking)

Every key of the package starts with `REDIS_KEY`: `access:`, `refresh:` and `stamp:` (every site that builds a key). The variable is read at each call through one private function, never at import, and an unset variable is a plain `Error` that names it (`[Redis] REDIS_KEY is not set. Set it to a key prefix such as "app:" (an empty string means no prefix).`), thrown before a command is built. An empty variable (`REDIS_KEY=`) is a real value: no prefix. Before 12.0.0 an unset variable became the text `undefined` in the key (`undefinedaccess:<uuid>`); a deployment that ran like that holds its sessions under the prefix `undefined`, and setting `REDIS_KEY=undefined` keeps every one of them. `RedisConnect` calls the same function first, so a process without `REDIS_KEY` refuses to start, a consumer that uses `redisClient` only as a cache included: set `REDIS_KEY` to anything, or to an empty string, for it.

### TLS — the `REDIS_TLS` flag

The connection scheme is configurable. `REDIS_TLS` is read at module load and its only enabling value is
the exact string `'true'`; unset, empty, `'1'`, `'TRUE'` and `'yes'` all leave the client exactly where it
was before the flag existed, so an existing deployment upgrades with no configuration change and no
behaviour change.

| `REDIS_TLS` | Single client (`REDIS_URL`) | Cluster (`REDIS_IS_CLUSTER=1`) |
|---|---|---|
| unset / anything but `'true'` | `REDIS_URL` passed through untouched, `undefined` included | root nodes built as `redis://host:port`, `defaults.socket = { tls: false }` |
| `'true'` | `REDIS_URL` **must** carry the `rediss:` scheme, or module load throws | root nodes built as `rediss://host:port`, `defaults.socket = { tls: true }` |

With the flag on, a `REDIS_URL` that is not `rediss://` is refused rather than silently upgraded. The check
runs in `resolveRedisUrl` before any socket is opened, so the failure is one startup crash naming the
offending scheme instead of a TLS handshake error later against a host nobody meant to change. The scheme is
compared through `new URL()`, which lower-cases the protocol, so `REDISS://cache:6379` is accepted exactly as
node-redis's own `RedisClient.parseURL` accepts it.

**Throws (at import time, `REDIS_TLS=true` only):**

| Condition | Message |
|---|---|
| `REDIS_URL` unset or empty | `[Redis] REDIS_TLS is enabled but REDIS_URL is not set — a rediss:// URL is required.` |
| `REDIS_URL` not parsable by `new URL()` | `[Redis] REDIS_TLS is enabled but REDIS_URL is not a valid URL — a rediss:// URL is required.` |
| scheme is anything but `rediss:` | `` [Redis] REDIS_TLS is enabled but REDIS_URL uses scheme "<protocol>" — rediss:// required. `` |

Note that `defaults.socket` carries the cluster's TLS setting, not the `rediss://` scheme on `rootNodes`.
node-redis uses `rootNodes` only to discover the cluster topology and does **not** inherit their socket
configuration for the connections it then opens to the discovered nodes — setting the scheme alone would
leave every real cluster connection on plaintext. Both are set together for that reason; do not drop
`defaults.socket` on the assumption that the scheme covers it.

The signature above is the form the emitted `dist/dataSources/Redis.d.mts` publishes since 12.0.0: the export is annotated with the
bare `RedisClusterType | RedisClientType` of the `redis` package, with no type argument. The generics therefore follow the
defaults of the major the consumer installed, and they are not frozen to the 6.x arguments. Before, the declaration was
inferred and named five arguments, `RedisClusterType<{}, {}, {}, 3, {}> | RedisClientType<{}, {}, {}, 3, {}>`. The npm client
package `redis` 4.x, whose types take three, could not read that (TS2707 under `skipLibCheck: false`), and a 5.x consumer was
told RESP 3 while that client speaks RESP 2 by default. Checked in throwaway consumer projects (strict, `skipLibCheck: false`)
against the built declaration: on 4.7.1 and 5.12.4 it compiles; on 6.3.1 and 6.4.0 it compiles and `redisClient`, the replies of
`hGetAll` and `get`, and the reply of a `multi().exec()` chain are the same types as with the inferred declaration (compared with
an identity check, not by eye). What changes is for a consumer on 5.x: `redisClient` is now the bare 5.x type, with that
client's own defaults (RESP 2 and its default modules), so a variable of the old `<..., 3, ...>` form written against it no longer
compiles. `test/dataSources/Redis.declaration.spec.mts` pins the emitted text, so the declaration cannot drift back to a major's
arguments without a failing spec.

**Notes:** All Redis key conventions elsewhere in this package assume `redisClient` is connected (e.g. keys prefixed with `${REDIS_KEY}`, which must be set (see above), refresh tokens under `${REDIS_KEY}refresh:<uuid>`, access tokens under `${REDIS_KEY}access:<uuid>`, and the per-user session mark under `${REDIS_KEY}stamp:<id>`, see [Lib — Utility Classes](./lib-utilities.md#session-revocation-the-per-user-mark)).

## `RedisConnect`

**Import:** `import { RedisConnect } from '@axiumine/koa-utils/dataSources/Redis'`

**Signature:**
```ts
export const RedisConnect = async (): Promise<void>
```

Checks `REDIS_KEY` first (an unset variable throws the plain `Error` described above, before anything else happens), then attaches an `'error'` listener to `redisClient` and calls `redisClient.connect()`, waiting at most `REDIS_CONNECT_TIMEOUT` milliseconds. Call once at boot.

The listener logs `'Redis Client Error'` followed by the cause for every error, and reports to Sentry (`Sentry.captureException`) only the first error of an outage: node-redis emits `error` on every failed attempt, about one every 2 seconds for as long as Redis is down, and one report per attempt would bury the incident. The outage ends, and the next error is reported again, on `ready` (a single client) or `node-ready` (a cluster, which has no `ready` of its own), or when `RedisConnect` runs again; `connect` and `reconnecting` do not end it, because a wrong password connects on every retry. The cause is the message of the error, or when that is empty (a connect failure to `localhost` with the port closed is an `AggregateError` with an empty message) the messages of the errors it holds, else its `code`, else its `name`; a value that is not an `Error` logs the fixed text `not an Error`, an unreadable one `unreadable error`, and connection settings are never logged; without `@sentry/node` the console line is the only trace of the cause. Registering the listeners is idempotent: they are removed before they are added, so any number of calls leaves one of each, and a listener of your own stays. The call itself is not: a second `RedisConnect` on an open client rejects with node-redis' `Socket already opened`.

**Returns:** `Promise<void>`.

**Throws:**
- a plain `Error` that names `REDIS_KEY`, when it is unset.
- `{ message: '[Redis] FAIL: Unable to connect to the database', shutdown: true }`, the same object as the MariaDB connect, when `connect()` did not finish within `REDIS_CONNECT_TIMEOUT` (default 30000 ms). Before it is thrown the timeout is reported to Sentry once (`extra.connectTimeoutMs` holds the wait) and the client is dropped (`destroy()`, or `disconnect()` on a 4.x client; an error of that call is logged and does not replace the object). Handle it as you do the other connect helpers: log and exit. **With a single client this is how every failure to connect ends.** A wrong or missing password, an unreachable host, a DNS or a TLS failure does not make `connect()` reject: node-redis retries the connection for ever with its default reconnect strategy and emits an `error` event on each attempt (probed: a server that answers every handshake with `WRONGPASS` leaves `connect()` pending, with six error events in 3.5 s). The call therefore ends as the shutdown object after the timeout, and the cause is only in the `Redis Client Error` lines and in the first Sentry report, never in the thrown object.
- What propagates unchanged, because it is not the timeout of this function (which has a fixed message that begins with `[Redis]`): a second call on an open client (`Socket already opened`); a client that was closed meanwhile (node-redis' `ClientClosedError`); on a cluster, a failed discovery of the root nodes, which rejects at once with `All the root nodes are unavailable` (the discovery connections do not retry; read in 6.3.1, no cluster was run here) and `Cluster already open` for a second call.
- A refused `REDIS_URL` (`REDIS_TLS=true` with the URL unset, unparsable, or with a scheme other than `rediss://`) is not a rejection of this function at all: it throws when `dataSources/Redis` is imported (see the TLS section).

**Notes:** `REDIS_CONNECT_TIMEOUT=0` restores the wait for ever: with it the cases that end as the shutdown object never end, `RedisConnect` stays pending, as before 12.0.0, and the only trace is the error lines. The timeout does not cover a later outage: after a first connection node-redis reconnects by itself, and the commands that wait in the client queue for the socket are bounded by `REDIS_COMMAND_TIMEOUT` (the npm client package `redis` 5.6.0 and later; on earlier clients the option is not applied, see L27 of `docs/security.md`) or fail at once with `REDIS_OFFLINE_QUEUE=false` (every version measured); a command already sent is not bounded (see above).

## `RedisDisconnect`

**Import:** `import { RedisDisconnect } from '@axiumine/koa-utils/dataSources/Redis'`

**Signature:**
```ts
export async function RedisDisconnect(): Promise<void>
```

Gracefully closes the `redisClient` connection with `redisClient.close()`, or with `redisClient.quit()` on a 4.x client, which has no `close` (node-redis 5 and 6 keep `quit` as a deprecated alias). Call during graceful shutdown.

**Returns:** `Promise<void>`.

**Throws:** Re-throws any error other than the specific "already closed" case (see Notes) after logging and reporting it to Sentry via `Sentry.captureException`.

**Notes:** Any other error is logged as `'[Redis] Error during disconnection'` followed by its cause (the same text as the `RedisConnect` listener, from `errorMessage`), reported to Sentry and re-thrown. If `redisClient.close()` (or `quit()`) rejects with an `Error` whose `message === 'The client is closed'`, this is treated as a no-op success — it logs `'[Redis] Client was already closed'` and returns normally instead of throwing, so calling `RedisDisconnect` on an already-closed client is safe.
