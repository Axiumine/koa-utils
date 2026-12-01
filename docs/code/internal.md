# Internal Helpers (private/)

Everything under `src/private/**` is **INTERNAL** — none of it appears in `package.json` `exports`, and per `CLAUDE.md` it must never be added there or imported by consumers. These modules exist purely to back the *public* surface (mutations like `signUp`, `loginRememberme`, `login4Ever`, `loginAdmin`, the `routerVerifyEmail` Koa router, and the image-upload wrappers `reEncodeToJpeg`/`reEncodeToPng`/`reEncodeToWebp`). This doc is for maintainers only: the Redis connection-scheme helpers, the environment and error helpers of the legacy data sources, image re-encode/MIME sniffing internals, the `UserAdminKoaUtils` Mongo model, GraphQL context shapes used by internal resolvers, the login-check pipeline (Mongo + SQL variants, Redis session write), the helpers of the per-user session mark (the check every guard runs and the revoke of the reset flow), and the `handleIf*`/`db/*` chain that backs email verification. Every symbol below has **Import:** `_internal — not exported_` since none of it is reachable from outside the package.

## `dataSources/` — environment and error helpers

Six helpers backing `dataSources/MariaDB.mts`, `dataSources/PostgreSQL.mts` and `dataSources/Redis.mts`. They exist so the unset-variable and error-text rules of the legacy data sources live in one place and stay under coverage.

### `envString`

**Import:** _internal — not exported_

**Signature:**
```ts
export const envString = (value: string | undefined): string | undefined
```

Turns the value of one connection setting into what the driver expects: `value || undefined`. An unset or empty variable is `undefined`, never the string `'undefined'` that an interpolated template literal (`` `${process.env.X}` ``) gives. `pg` and Sequelize fall back to their own defaults (the `PG*` variables, `localhost`, no password) only for a falsy setting, so the truthy `'undefined'` string used to switch the fallback off and produce a connection attempt as role `'undefined'` on host `'undefined'`. The call site passes `process.env['NAME']` itself, so the variable is read at module load and stays a literal key.

| Name | Type | Description |
|---|---|---|
| value | string \| undefined | `process.env['POSTGRESQL_USER']`, `process.env['MARIADB_IP']`, ... |

**Returns:** `string | undefined` — `value`, or `undefined` for `undefined` and `''`.

### `envInt`

**Import:** _internal — not exported_

**Signature:**
```ts
export const envInt = (value: string | undefined): number | undefined
```

Turns the value of one connection setting into a whole number: `parseInt(value, 10)`, kept only when `Number.isSafeInteger`, else `undefined`. Unset, empty, `'abc'` and a number too large to be exact all give `undefined`, never `NaN`: this matters to `pg-pool` for `idleTimeoutMillis`: it applies its 10 s default only for `undefined` and keeps a `NaN`, which switched the idle eviction off. `max` already fell back to 10 clients for any falsy value (`NaN` and `0` included), so routing `POSTGRESQL_POOL_MAX` through `envInt` changes nothing for the pool. An explicit `'0'` is `0`, and a negative value is returned as it is, for the caller to judge. Leading digits are read as `parseInt` always did (`'12abc'` is `12`). It reads the numeric `POSTGRESQL_*` variables of `dataSources/PostgreSQL.mts` only: `MARIADB_TIMEOUT` and `MARIADB_RETRY` go through `envDigits`; `MARIADB_PORT` is still a plain `parseInt` in `MariaDB.mts`.

| Name | Type | Description |
|---|---|---|
| value | string \| undefined | `process.env['POSTGRESQL_IDLE_TIMEOUT']`, `process.env['POSTGRESQL_PORT']`, ... |

**Returns:** `number | undefined`.

### `envDigits`

**Import:** _internal — not exported_

**Signature:**
```ts
export const envDigits = (value: string | undefined): number | undefined
```

The strict twin of `envInt`, used for `MARIADB_TIMEOUT`, `MARIADB_RETRY`, `REDIS_CONNECT_TIMEOUT` and `REDIS_COMMAND_TIMEOUT` (the last two through `redisClientOptions`). Only a string made of decimal digits counts (`'5000'`, `'0'`, `'007'` is `7`); it is turned into a number with `Number`, and kept only when it is a safe integer. Everything else is `undefined`, as if the variable were unset: empty, `'30s'`, `'1e3'`, `'1.5'`, `'-5'`, `'+5'`, `' 5 '`, `'0x10'`, a non-ASCII digit, and a run of digits too large to be exact. It is not `envInt` on purpose: `envInt` reads leading digits as `parseInt` always did, which suits the settings that were parsed that way before. `MARIADB_TIMEOUT` did nothing until it was wired to the server's `max_statement_time`, and read by prefix `'30s'` would become a real 30 ms limit and `'1e3'` a 1 ms one, so the server would abort every statement where a malformed value used to be ignored. `MARIADB_RETRY` is read strictly because a prefix read of `'1e3'` is `1`, which switches the retry off without a word; the caller turns a missing value into the default 5 and caps a large one at 30.

| Name | Type | Description |
|---|---|---|
| value | string \| undefined | `process.env['MARIADB_TIMEOUT']`, `process.env['MARIADB_RETRY']` |

**Returns:** `number | undefined`.

### `errorMessage`

**Import:** _internal — not exported_

**Signature:**
```ts
export const errorMessage = (error: unknown): string
```

The text the `error` listeners of `pgClient` and `redisClient` log next to their fixed line, and `initClamScan` logs next to `[ClamScan] Error`, never empty. A value that is not an `Error` is the fixed text `'not an Error'`. An `Error` is its `message`; when that is empty, the messages of the errors it holds (an `AggregateError`, joined with `'; '`), then its string `code`, then its string `name`. The fallbacks matter because since Node 20 a connect to a host with more than one address (`localhost`, any dual-stack name) fails with an `AggregateError` whose own `message` is `''` and whose `code` is `ECONNREFUSED`: the Redis listener then logs `connect ECONNREFUSED ::1:6379; connect ECONNREFUSED 127.0.0.1:6379` (node-redis reports that failure through its `error` event; `pg` rejects `connect()` with it and emits no `error` event, so the `pgClient` listener sees only the failures of an established connection). A `message`, `code` or `name` that is not a string counts as missing.

An `Error` is recognised across realms: `value instanceof Error` or the internal Error brand (`Error.isError`, available from Node 24), so an `Error` created in a `vm` context or a Jest sandbox, which is not an `instanceof Error` here, still gives its message; an `AggregateError` is read through its `errors` array (`Array.isArray`), not `instanceof AggregateError`, for the same reason. An object that merely looks like an error (a `message` property and nothing more) is not one and gives `'not an Error'`.

It never prints the value itself, because a driver error can carry connection settings and a non-`Error` value could be anything. It never throws either, since it runs inside an event listener: a value that cannot be read (a `message` getter that throws, a revoked `Proxy`) gives the fixed text `'unreadable error'`, which is also what an `Error` with an empty message, no code and an empty name gives.

**Returns:** `string`.

### `isRetryableConnectionError`

**Import:** _internal — not exported_

**Signature:**
```ts
export const isRetryableConnectionError = (error: unknown): boolean
```

The one entry of `retry.match` of the `sequelize` instance in `dataSources/MariaDB.mts`. `true` for an instance of Sequelize's `ConnectionError`, which the mariadb dialect throws only while it opens a connection (refused, host not found or not reachable, invalid, any other connect failure), except `AccessDeniedError` (the credentials; a retry cannot fix them) and `ConnectionAcquireTimeoutError` (the pool stayed exhausted for the whole `acquire` period; a retry would queue for another period, `max` times over). `false` for everything else, in particular every `DatabaseError` (duplicate key, data too long, syntax error, deadlock, a connection lost while the statement runs): those either fail the same way again or may already be committed.

It never throws and answers `false` for any value, so a `null` or `undefined` rejection (only a consumer hook such as `beforeQuery` can produce one; the dialect never does) and a hostile object (a `Proxy` whose prototype lookup throws) are not retried and reach the caller as they are, after one attempt. That takes two things, both about how `retry-as-promised` 7 calls a `match` function. It first tries `error instanceof match` and uses `match(error)` as a predicate only when that throws. `instanceof` throws for an arrow function (no `prototype`) when the error is an object, but not for `null`, `undefined` or any other primitive: it answers `false`, the library goes on to `err.toString()` inside its own `.catch` handler, throws there, and the query never settles with an unhandled `TypeError` (with the old empty `match` such a rejection reached the caller). So the function carries a `Symbol.hasInstance` that throws for every value, defined with `Object.defineProperty` because `Function.prototype[Symbol.hasInstance]` is not writable, and the library always takes the predicate path. The body is wrapped in `try` / `catch` returning `false`, so a throw of the filter itself cannot reach the same handler. The `Symbol.hasInstance` also means the function cannot be used with `instanceof` yourself: it throws a `TypeError` for every operand. The spec of `dataSources/MariaDB.mts` drives a real `sequelize.query` with a `null`, an `undefined` and a hostile rejection through it, so a change in that behaviour of the library shows up as a failing test. The module imports `sequelize`, so `./dataSources/MariaDB` is listed under `sequelize` in `test/__snapshots__/peer-reach.json`.

**Returns:** `boolean`.

### `isRefusedStatementTimeout`

**Import:** _internal — not exported_

**Signature:**
```ts
export const isRefusedStatementTimeout = (error: unknown): boolean
```

Used by `MariaDBConnect` to decide whether to log its one hint line about `MARIADB_TIMEOUT`. `true` when the `parent` of the error (the mariadb driver's fatal error under Sequelize's `ConnectionError`) has the code `ER_INITIAL_SQL_ERROR`, which the driver gives to any failed `initSql` statement, **and** a message that holds the statement that failed, `sql: SET max_statement_time=` (the driver ends the message with the text of that statement, as `sql: SET max_statement_time=1.5 - parameters:[]`). Both have to hold: the code alone would take a refused `SET time_zone` for the timeout. The check reads the failed statement and not the server's own error text, because that text names `max_statement_time` for any statement the server aborts for running too long (errno 1969), a `SET time_zone` of Sequelize included, and the hint would then tell the operator to unset a variable that is not the cause. It does not read the server's own error number, which the driver puts only into the message text.

It never throws and answers `false` for any value. The shape is read inside a `try`, so a `null` or `undefined` rejection, an error with no `parent` and a hostile object all end in the `catch`, which matters because `MariaDBConnect` calls it inside its own `catch`, where a throw would replace the `{ shutdown: true }` object.

**Returns:** `boolean`.

### `statementTimeSql`

**Import:** _internal — not exported_

**Signature:**
```ts
export const statementTimeSql = (milliseconds: number): string
```

Builds the init statement `dataSources/MariaDB.mts` sends for `MARIADB_TIMEOUT`: `SET max_statement_time=<seconds>`, so `1500` is `SET max_statement_time=1.5` and `5000` is `SET max_statement_time=5`. A value above 31 536 000 000 ms (31 536 000 s, one year, the largest `max_statement_time` of MariaDB) is sent as that maximum, `SET max_statement_time=31536000`. The cap is there because MariaDB 12.3.4 clamps a larger value with warning 1292 under its default `sql_mode` but refuses it with errno 1231 under `STRICT_ALL_TABLES` and `TRADITIONAL`, and a refused init statement fails every connect (run of 2026-12-01, see [data-sources.md](./data-sources.md)). The caller passes a whole number above zero: `0` or an unset variable sends no statement, and that test stays in `MariaDB.mts`.

**Returns:** `string`.

## `dataSources/` — Redis connection scheme

Three helpers backing `dataSources/Redis.mts`. All three run at *module load* of that file — before any
socket is opened — and all three read `process.env` at call time rather than caching it in a module-level
constant, because an ESM module is evaluated once and a cached constant could never be re-read. The
consumer-facing description of the flag lives in [Data Sources → TLS](./data-sources.md#tls--the-redis_tls-flag).

### `isRedisTlsRequired`

**Import:** _internal — not exported_

**Signature:**
```ts
export const isRedisTlsRequired = (): boolean
```

Returns `true` only when `process.env.REDIS_TLS` is exactly the string `'true'`. Every other value — unset, empty, `'1'`, `'TRUE'`, `'yes'`, `'false'` — returns `false`, leaving the plaintext `redis://` scheme in place exactly as it was before the flag existed.

The match is exact on purpose and must stay exact. `Boolean(process.env.REDIS_TLS)` reads the literal string `'false'` as true, forcing TLS on an operator who explicitly turned it off; `process.env.REDIS_TLS !== 'false'` reads an unset variable as true, forcing TLS on every deployment that predates the flag. Both rewrites pass a test suite that only checks `'true'` and `'false'`, which is why the spec pins the unset / `''` / `'1'` / `'TRUE'` cases. The accepted trade-off is the other direction: a misspelled `REDIS_TLS=TRUE` silently stays on plaintext rather than failing, so the accepted spelling is documented in `README.md`.

**Returns:** `boolean` — `true` only for the exact string `'true'`.

### `redisNodeUrl`

**Import:** _internal — not exported_

**Signature:**
```ts
export const redisNodeUrl = (host: string | undefined, port: string | undefined): string
```

Builds one `createCluster` root-node URL: `redis://host:port`, or `rediss://host:port` when `isRedisTlsRequired()`.

It is a separate module purely so the scheme choice stays under coverage. Its only call site is the `createCluster` arm of `dataSources/Redis.mts`, which is `c8 ignore`d wholesale (it needs `REDIS_IS_CLUSTER=1` plus three live nodes), so interpolating the scheme inline there would park that arm's one security-relevant decision outside the 100% gate.

`host` and `port` are interpolated exactly as the previous inline template did, `undefined` included — an unset `REDIS_DB1_HOST` still yields the literal `'undefined'` in the URL, and cluster boot still surfaces it as a connect error. That is unchanged behaviour, pinned by a spec.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| host | string \| undefined | `REDIS_DB{1,2,3}_HOST`, forwarded verbatim |
| port | string \| undefined | `REDIS_DB{1,2,3}_PORT`, forwarded verbatim |

**Returns:** `string` — `` `${scheme}://${host}:${port}` ``.

### `resolveRedisUrl`

**Import:** _internal — not exported_

**Signature:**
```ts
export const resolveRedisUrl = (url: string | undefined): string | undefined => { ... }
```

Returns the standalone-client connection URL, refusing a plaintext one when TLS is required.

With `REDIS_TLS` off this is a pure pass-through — `REDIS_URL` reaches `createClient` untouched, `undefined` and unparsable values included — so it adds no failure mode to any deployment that does not opt in.

With `REDIS_TLS=true` the URL must carry the `rediss:` scheme. Anything else throws, at module load, before a socket exists. It fails closed rather than upgrading the scheme silently: rewriting `redis://` to `rediss://` would hide the misconfiguration until the TLS handshake failed, against a host that may not be the intended one. The scheme is read through `new URL().protocol`, not `startsWith`, so it is compared the way node-redis's own `RedisClient.parseURL` compares it — `URL` lower-cases the protocol, making `REDISS://cache:6379` valid here and there alike. A bare `cache.internal:6379` parses (`cache.internal` is a syntactically valid scheme) and is therefore reported as a wrong scheme, not as an unparsable URL.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| url | string \| undefined | `process.env.REDIS_URL`, as read by `dataSources/Redis.mts` |

**Returns:** `string | undefined` — `url` unchanged. The function never rewrites the value it is given.

**Throws:** `Error` — only when `REDIS_TLS === 'true'`:

| Condition | Message |
|---|---|
| `url` is not a string, or is empty | `[Redis] REDIS_TLS is enabled but REDIS_URL is not set — a rediss:// URL is required.` |
| `new URL(url)` throws | `[Redis] REDIS_TLS is enabled but REDIS_URL is not a valid URL — a rediss:// URL is required.` |
| protocol is not `rediss:` | `` [Redis] REDIS_TLS is enabled but REDIS_URL uses scheme "<protocol>" — rediss:// required. `` |

### `redisClientOptions`

**Import:** _internal — not exported_ (`src/private/dataSources/redisClientOptions.mts`)

**Signature:**
```ts
export const redisConnectTimeout = (): number
export const redisCommandTimeout = (): number
export const redisCommandOptions = (): { timeout: number }
export const redisQueueOptions = (): { disableOfflineQueue?: true }
```

The settings that `dataSources/Redis.mts` hands to node-redis, and the two timeouts it reads later. `redisConnectTimeout()` is `REDIS_CONNECT_TIMEOUT` through `envDigits`, default `30000`, `0` meaning no wait limit; `redisCommandTimeout()` is `REDIS_COMMAND_TIMEOUT` the same way, default `5000`, `0` meaning none. Both read `process.env` at each call. `redisCommandOptions()` answers `{ timeout }` with the command timeout capped at 2147483647: node-redis arms a timer with it, and a Node.js timer longer than that fires after 1 ms. node-redis arms that timeout when a command is queued and drops it when the command is written (`commands-queue.js` of @redis/client 6.3.1; the option exists from 5.6.0), so it bounds only the wait in the client queue before the write, never the wait for the reply to a command already sent: a plain command to a server that stops answering after the write stays pending, and only `socket.socketTimeout` (never set by the package, it also closes an idle client) would bound it. A `0` is passed on as `0` and not left out: node-redis 6 merges its own 5000 ms default under whatever is given, and only a falsy `timeout` switches that default off; a client without the option (4.x, 5.5 and earlier) ignores it. With `REDIS_OFFLINE_QUEUE=false` a plain command sent while the socket is down fails at once (`ClientOfflineError`); the three `multi().exec()` chains are not gated by the option on @redis/client 6.3.x and earlier, and fail at once from 6.4.0. `redisQueueOptions()` answers `{ disableOfflineQueue: true }` only for the exact text `REDIS_OFFLINE_QUEUE=false`, else `{}` (the key is absent, not `false`, because of `exactOptionalPropertyTypes`). `dataSources/Redis.mts` reads the two option helpers once, at module load; `RedisConnect` reads `redisConnectTimeout()` at each call.

### `withRedisDeadline`

**Import:** _internal — not exported_ (`src/private/dataSources/withRedisDeadline.mts`)

**Signature:**
```ts
export const withRedisDeadline = <T,>(work: Promise<T>): Promise<T>
```

`work` under the `REDIS_COMMAND_TIMEOUT` deadline (read at each call), through `withDeadline`: it rejects with `Error('Redis did not answer in <n> ms')` when the promise has not settled in time, and it is `work` itself when the timeout is `0`. This is the only bound on the wait for a reply that the package sets, and it is why the chains go through it: node-redis 6.3.x and earlier put no timeout on a `multi().exec()` chain at all, and from 6.4.0 the client times a chain too, but only until its first command is written, so both fire at about the same time and the package deadline still runs. The chains are `storeRedisSessionKey`, `deleteRefreshSession` and `ensureUserStamp`. A plain command (the guards' `HGETALL` and `GET`, `readUserStamp`, the plain `del`) is not wrapped. The deadline cuts the wait, not the command, which can still run on the server. A raw `setTimeout` is never used for this.

### `redisShutdown`

**Import:** _internal — not exported_ (`src/private/dataSources/redisShutdown.mts`)

**Signature:**
```ts
export const closeRedisClient = (client: IRedisShutdown): Promise<unknown>
export const destroyRedisClient = async (client: IRedisShutdown): Promise<void>
```

The two ways to end a node-redis connection, for every major the peer range allows. node-redis 5 and 6 have `close()` (graceful) and `destroy()` (at once) and keep `quit()` and `disconnect()` as deprecated aliases; 4.x has only `quit()` and `disconnect()`. `closeRedisClient` calls `close()` when the client has it, else `quit()`. `destroyRedisClient` calls `destroy()` when the client has it, else `disconnect()`, and catches whatever that throws: it logs `[Redis] Error while dropping the connection` with the cause (`errorMessage`) and returns, so the caller that is already failing keeps its own error. `RedisDisconnect` uses the first, `RedisConnect` the second, after a connect timeout. The specs of `Redis.spec.mts` use fakes shaped like each major; `Redis.lifecycle.spec.mts` connects and shuts down a real client on the fake server, and passed on 4.7.1, 5.12.4 and 6.4.0 (a copy of the tree with that version of the npm client package `redis`, 2026-12-01; no real Redis server, see L27 of `docs/security.md`).

## `email/` — message builders and HTML escaping

`SocketLabsLib` (public, [email.md](./email.md)) is a thin dispatcher: the subject, text part and HTML part of each mail are built by pure functions in `src/private/email/`, which return an `IEmailContent` (`{ subject, textBody, htmlBody }`). Every value a builder places in `htmlBody` is escaped for its context with `escapeHtml`; `textBody` and `subject` carry the raw value. The fixed copy of each mail is unchanged from before the split.

**Import:** _internal — not exported_

### `escapeHtml`

```ts
export function escapeHtml(value: string | number): string
```

The only escaping helper of the mail templates. Converts the value with `String()` (a number is accepted, and a non-string a JS caller passes is stringified like the old concatenation did), then replaces `&` first, then `<`, `>`, `"` and `'` with `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. The result is safe in element content and in a single- or double-quoted attribute value. Other characters, non-ASCII included, are untouched. It is not a URL encoder. Since 12.0.0 the public `lib/escapeHtml` (`src/lib/escapeHtml.mts`, see [lib-core.md](./lib-core.md#escapehtml)) calls this function, so consumers get the same encoder; this file stays the implementation.

### `messageParts`

- `fixName(name: string): string` — `` ` ${name}` `` or `''` for the empty name (raw; callers escape it for the HTML part).
- `htmlLink(link: string, linkText = ''): string` — `StringLib.makeLink(escapeHtml(link), escapeHtml(linkText))`: the URL is escaped as an attribute value and as visible text, so a quote, `<` or `&` in the address, hash or base cannot leave the `href`.
- `httpLinkBase(linkBase: string): string` — returns `linkBase` exactly as given when it is an absolute `http:` / `https:` URL, otherwise throws `throwInternalError()` (500 `Internal Server Error`, `Error reported to Dev Team.`). Judged on the URL the WHATWG parser returns (`URL.parse`), not on a prefix: the scheme must be `http:` or `https:`, the user name and password must be empty, and the string must hold no control character, whitespace or backslash (the parser would strip or rewrite them, and the base is emitted as written). Every builder that takes a `linkBase` calls it first, and `SocketLabsLib.sendEmailChangeVerify` reaches it on `APP_DOMAIN` through `confirmationLink`; see [Link base validation](./email.md#link-base-validation).
- `isHttpLinkBase(linkBase: string): boolean` — the test `httpLinkBase` applies, exported so a caller can ask before it writes anything: `true` for exactly the values `httpLinkBase` returns, `false` for exactly the ones it throws on. `httpLinkBase` is `isHttpLinkBase` plus the throw.
- `linkRoot(linkBase: string): string` — `httpLinkBase(linkBase)` with every trailing slash dropped: the base a path is joined to, so `<root>/path` has one slash however `APP_DOMAIN` was spelled (`https://app.example.com/` and `https://app.example.com` give the same link). Slashes inside the base are kept. Used by `confirmationLink`, `subscriptionMessage` and `resetConfirmationHashMessage`; every place that shows the base itself, as a link or as text, keeps it as written: the home link of `welcomeMessage` and `resetConfirmationMessage`, the platform-name link of `subscriptionMessage`, the "log in at" text of `resetConfirmationHashMessage`. The trailing-slash strip is a loop on `endsWith`, because `/\/+$/` backtracks quadratically on long slash runs.
- `confirmationLink(linkBase, linkPath, emailTo, hash): string` — `<root><path>/<email>/<hash>`; the root is `linkRoot(linkBase)` (so `linkBase` goes through `httpLinkBase` first), every leading slash of the path is dropped and one is added. The address goes through `encodeURI` and then `#`, `?` and `/` are escaped (`%23`, `%3F`, `%2F`, a module-private `encodeEmailSegment`): `encodeURI` leaves those three, and a URL parser reads them as a fragment, a query or another segment, so the route `/check/verify-email/:email/:hash` never matched `a#b@x.com`. `@` and `+` stay as written, so an address without `#`, `?` or `/` gives the bytes `encodeURI` always gave. The hash is appended as given. An address with an unpaired surrogate is refused first by `assertNoLoneSurrogate` (400 `Email contains invalid characters`) instead of `encodeURI` throwing `URIError`; the base is checked before it, so a bad base answers 500 first.

### `appLinkBase`

**Import:** _internal — not exported_ (`src/private/email/appLinkBase.mts`)

```ts
export function readAppLinkBase(): string
export function isAppLinkBaseUsable(): boolean
```

`readAppLinkBase()` is the plain read of `APP_DOMAIN` the `SocketLabsLib` constructor has always made (`` `${process.env['APP_DOMAIN']}` ``, so an unset variable reads as the text `undefined`). It never checks and never throws: the constructor runs at module scope for a default mailer and must not fail an import. `isAppLinkBaseUsable()` runs that same read through `isHttpLinkBase`: `true` only for an absolute `http(s)` URL with no user name, password, control character, whitespace or backslash. `signUp` calls it after the password check and before it opens a session, so a deployment whose `APP_DOMAIN` can never produce a working link refuses the sign-up with 500 before it writes a row or spends a bcrypt hash. The two functions share the one read, so the pre-check and the later send cannot disagree about the value.

### `htmlFrame`

`FALLBACK_HEADER_1`, `FALLBACK_HEADER_2` and `FALLBACK_FOOTER` are the default wrapper around every HTML part (doctype, head up to `<title>`, the rest through the opening paragraph, the closing tags). `orFallback(custom, fallback)` returns `custom` unless it is `''`. `standaloneHeader(title)` is the full-document opening used by `getHtmlHeader` and by the two legacy mails that build their own document; it escapes `title`.

### `accountMessages`, `resetMessages`, `noticeMessages`

Builders, one per mail: `verifyMessage`, `changeVerifyMessage`, `welcomeMessage`, `subscriptionMessage`, `otpMessage` (account); `resetMessage`, `resetConfirmationMessage`, `resetConfirmationHashMessage` (reset); `ACCOUNT_DISABLED`, `ACCOUNT_BANNED`, `EMAIL_ALREADY_VALID`, `HASH_REQ_TOO_OLD`, `TOO_MUCH_VERIFY_REQUESTS`, `WRONG_HASH_NOTICE`, `REGISTRATION_PENDING`, `EMAIL_CHANGE_REQUEST_TOO_OLD` (constants), `wrongHashMessage`, `alertDevMessage`, `postReportedMessage` (notice). Builders that take a link receive the finished URL and show it raw in `textBody` and escaped in `htmlBody`. The builders that take a `linkBase` (`welcomeMessage`, `subscriptionMessage`, `resetConfirmationMessage`, `resetConfirmationHashMessage`) run it through `httpLinkBase` before using it, and throw `throwInternalError()` for a base that is not an absolute `http(s)` URL. `subscriptionMessage` and `resetConfirmationHashMessage` join their path to `linkRoot(base)`, so a trailing slash on `APP_DOMAIN` does not give `//x/emailVerify` or `//index.php`. `resetConfirmationHashMessage` puts the hash and the address in a query string, each through a module-private `queryValue` (`encodeURIComponent`, then `%40` written back as `@`): `encodeURI` left `+`, `&`, `#` and `=`, so `john+tag@gmail.com` was read back as `john tag@gmail.com`. An ordinary address and hash give the same bytes as before. `wrongHashMessage(times)` throws `throwInternalError()` when `times > 5`, as `SocketLabsLib.wrongHash` always did. A new interpolated value in any builder must go through `escapeHtml` (or `htmlLink` for a URL) in the HTML part.

### `orFalse`

```ts
export async function orFalse(send: () => Promise<boolean>): Promise<boolean>
```

Runs the send; a rejection or a synchronous throw is reported with `Sentry.captureException(e)` and the result is `false`. Used by `sendOTP` and `sendResetPwdConfirmationHash`.

### `socketLabsClient` and its parts

The `fetch` client that `createSocketLabsSender` and `SocketLabsLib` send through, replacing the `@socketlabs/email` SDK. The wire format, the retries and the result mapping are described in [email.md](./email.md#createsocketlabssender); this is the file map. `createSocketLabsSender` and `SocketLabsLib` are the only importers, and the sender subpath still reaches no peer: none of these files imports a package.

```ts
export function createSocketLabsClient(options: ISocketLabsClientOptions): ISocketLabsClient
export function backoffMs(retry: number, random: () => number): number
```

- `socketLabsClient.mts` — `createSocketLabsClient({ serverId, apiKey, requestTimeout, numberOfRetries, endpointUrl?, sleep?, random? })`. The last three are for the specs (a loopback server, no waiting, a fixed back-off) and are never passed by the package; the endpoint defaults to the constant `https://inject.socketlabs.com/api/v1/email`. `send` checks the credentials and the message, posts with `fetch` and `AbortSignal.timeout`, retries a timeout and a `429`, `500`, `502`, `503` or `504` (the SDK never retried a `429`; no `Retry-After`), and rejects with a `SocketLabsSendError` unless the answer is `Success`. The error of `fetch` itself is dropped: its text holds the whole header value, the API key included.
- `socketLabsMessage.mts` — `buildBasicMessage(message: ISocketLabsMessage): ISocketLabsBasicMessage`. The `BasicMessage` data fields, a key absent when it has no value, a `TypeError` for a set field that is not a string.
- `socketLabsRequest.mts` — `credentialsOutcome`, `messageOutcome` (the SDK's validator, in its order) and `buildInjectionRequest` (headers and JSON body; the key goes in `Authorization: Bearer` when it is `<20>.<40>`, else in the body).
- `socketLabsResponse.mts` — `parseInjectionResponse(status, text): ISocketLabsOutcome`: only a `200` is read; `ErrorCode` against a closed list of the names the API sends; the `Warning` rule; the receipt and the address results.
- `SocketLabsSendError.mts` — the rejection: an `Error` with `result?.name`, `transactionReceipt` and `addressResults`.
- `withDefined.mts` — an object without its `undefined` values, so an absent field is an absent key.
- `ISocketLabsBasicMessage.mts`, `ISocketLabsOutcome.mts` — type-only, excluded from coverage and mutation like the other `I*.mts` files.

### `IEmailContent`

Type-only interface `{ subject: string; textBody: string; htmlBody: string }`, excluded from coverage and mutation like the other `I*.mts` files.

## `files/` — image re-encode & MIME sniffing

### `reEncode`

**Import:** _internal — not exported_

**Signature:**
```ts
type AvailableFormatInf = 'jpeg' | 'png' | 'webp' | 'avif'

export interface IReEncodeOptions extends IReEncodeLimits {
	webpLossless?: boolean | undefined
	mode?: number | undefined
}

export async function reEncode(
	filePath: string,
	ext: keyof FormatEnum | AvailableFormatInf,
	quality = 100,
	options: IReEncodeOptions = {}
)
```

Re-encodes an image file to `ext` via `sharp` and returns the new file path. It swaps the extension in `filePath` (`replaceExtension`) to compute `finalFilepath`, then, in a turn of a module-level limiter (`createLimiter(Math.min(4, availableParallelism()), 'Too many images are waiting to be re-encoded')`, called with `maxWaiting`), reads the source into a `Buffer`, and runs `sharp(input, { limitInputPixels: maxPixels }).rotate().jpeg/png/webp/avif(...).toFile(finalFilepath)` depending on `ext`. `rotate()` without an angle applies the EXIF orientation (it is `autoOrient()`, and also exists in `sharp` releases older than 0.34, which the open-ended `sharp` peer range allows). No call asks `sharp` to keep metadata, so the output has no EXIF, XMP, IPTC or ICC profile and is in sRGB. `jpeg`/`png` use `{ quality, progressive: true }`; `webp` uses `{ quality, lossless: webpLossless }` (default `true`); `avif` uses `{ quality, lossless: true }`. `maxPixels` defaults to 50 331 648, that is 8192 × 6144, the full-resolution file of most 50 MP sensors (48 MP files of 8064 × 6048 pass too; a 51 MP medium-format file of 8256 × 6192 = 51 121 152 pixels is over it and needs a `maxPixels` of at least its pixel count). The limit of `sharp`, 268 402 689, let a 3.5 MB PNG take 2.6 GB; even at the default one image takes up to about 2.1 GB (see `docs/code/files.md`). `maxWaiting` defaults to 100. The limiter is one `createLimiter` per process for images, separate from the one of `files/reEncodePdf`: the two lines share no place and no waiting call. The WebP encode of one image is stopped after `timeout` milliseconds, default 120 000 (`DEFAULT_TIMEOUT`, above the 71.5 s of the slowest run measured: a JPEG of 4.3 MB with 8192 × 6144 pixels of random noise, lossless WebP, on a busy host): `limitTime` hands the pipeline to `sharp`'s own `timeout`, so the work really stops and the place goes to the next call, with no `Promise.race`. Measured, it stops the WebP encode and does not interrupt a JPEG or a PNG output. `maxOutputBytes` (no default) is checked after the write (`refuseOversizeOutput`: `fs.stat`, then `fs.rm` and a plain `Error` that the `catch` below turns into the one error; when the output is the source file, the `Buffer` that was read is written back into it instead of the `fs.rm`, so a refused in-place call leaves the caller's file with its bytes, mode and owner), and `mode` creates the output with that mode before `sharp` writes into it (`createOutput`, exclusively, so a file or a link already at the path refuses the call; a failed call can leave the empty file it created, and the caller removes it, as `uploadTempImage` does). Any `sharp` failure, a pixel count over `maxPixels` included, is captured via `Sentry.captureException` and re-thrown as a plain `Error('Error processing the image')`. A call that finds `maxWaiting` others waiting is refused with `Error('Too many images are waiting to be re-encoded')` before the file is read, and is not reported to Sentry. If the original file's extension differs from `ext`, the source file is `fs.unlink`ed afterward (failure there is captured and re-thrown as `throwInternalError()`).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path to the source image on disk |
| ext | keyof FormatEnum \| AvailableFormatInf | Target format; only `'jpeg' \| 'png' \| 'webp' \| 'avif'` are actually handled |
| quality | number | Encode quality, default `100` |
| options.webpLossless | boolean | WebP only, default `true` |
| options.maxPixels | number | `sharp` `limitInputPixels`; default 50 331 648 |
| options.maxWaiting | number | Calls that may wait for a turn of the limiter; default 100 |
| options.timeout | number | Milliseconds the work on one image may take, the wait for a turn not counted; default 120 000, 1 to 3 600 000 |
| options.maxOutputBytes | number | Largest result in bytes; no default. A larger result is removed and the call refused; when the output is the source file, the source is written back as it was |
| options.mode | number | Mode of the output file, created before `sharp` writes into it, with `wx`: a file or link already at the path refuses the call (the source file itself, when it is the output, keeps its mode); no default. Private: not an option of `reEncodeTo*` |

**Returns:** `Promise<string>` — the new file path (`finalFilepath`), with the original extension replaced by `ext`.

**Throws:** Plain `Error('Error processing the image')` if `sharp` fails, the image is over `maxPixels`, the work takes longer than `timeout` for a WebP output (a JPEG or a PNG output is not interrupted) or the result is over `maxOutputBytes`; `Error('Too many images are waiting to be re-encoded')` for a full line; `throwInternalError()` if the post-conversion `unlink` of the original file fails. The options are not validated here: `reEncodeToJpeg`, `reEncodeToPng`, `reEncodeToWebp` and `uploadTempImage` check them first.

**Notes:** The type signature admits any `keyof FormatEnum`, but the if/else chain only encodes `jpeg`/`png`/`webp`/`avif` — passing any other format key silently writes nothing, yet the function still proceeds to unlink the original file (if extensions differ) and returns a path to a file that was never written. Callers must restrict `ext` to the four handled values.

### `replaceExtension`

**Import:** _internal — not exported_

**Signature:**
```ts
export function replaceExtension(filePath: string, ext: string)
```

Swaps the last extension of the file name in a path (`ext` without the dot). A path whose file name has no dot comes back unchanged, whatever dots its folder names hold. Used by `reEncode`, and by `uploadTempImage` to find the output file it must delete after a failure.

### `assertWholeNumber`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertWholeNumber(value: number, name: string, max: number = Number.MAX_SAFE_INTEGER)
```

Throws `TypeError('Invalid <name>: expected a whole number from 1 to <max>')` unless `value` is an integer in that range. It guards the limits of `storeUploadAsTemp`, `uploadTempImage` (through `assertImageLimits` for `maxPixels`, `maxWaiting`, `timeout` and `maxOutputBytes`), `createS3Client`, `getObjectToFile` and `presignPutUrl`: a `NaN` or a `0` would switch such a check off (`sharp` reads `limitInputPixels: 0` as no limit).

### `IReEncodeLimits`

Not private: the type-only interface `{ maxPixels?, maxWaiting?, timeout?, maxOutputBytes?: number | undefined }` lives in `src/files/IReEncodeLimits.mts` and is exported as `@axiumine/koa-utils/files/IReEncodeLimits`, because `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp` name it in their signatures (a public `.d.mts` must not reach into `dist/private`). It is documented in `docs/code/files.md`. The private `IReEncodeOptions` extends it, and `assertImageLimits` and `assertReEncodeOptions` take it, each through a relative `import type` from `../../files/IReEncodeLimits.mjs` (the way `private/pdf/resolvePdfOptions` imports `IReEncodePdfOptions`).

### `assertImageLimits`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertImageLimits({ maxPixels, maxWaiting, timeout, maxOutputBytes }: IReEncodeLimits)
```

Throws `TypeError('Invalid maxPixels: ...')`, `TypeError('Invalid maxWaiting: ...')`, `TypeError('Invalid timeout: ...')` or `TypeError('Invalid maxOutputBytes: ...')` (`assertWholeNumber`, 1 to `Number.MAX_SAFE_INTEGER`, except `timeout`: 1 to 3 600 000, the most `sharp` takes as whole seconds) for a limit that is given and is not a whole number in that range; an `undefined` is skipped. Zero and `NaN` are refused because they would switch a limit off (`sharp` reads `limitInputPixels: 0` and a time limit of 0 seconds as no limit). Used by `uploadTempImage` and `assertReEncodeOptions`.

### `assertReEncodeOptions`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertReEncodeOptions(options: IReEncodeLimits)
```

The check of the third argument of `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp`, before the file is read: `assertKnownKeys(options, ['maxPixels', 'maxWaiting', 'timeout', 'maxOutputBytes'], 'options')` (`TypeError('Unknown key in options: <key>')`, so a misspelt limit does not pass in silence and the default applies unnoticed), then `assertImageLimits`.

### `limitTime`

**Import:** _internal — not exported_

**Signature:**
```ts
export function createLimitTime(): (image: Sharp, timeout: number) => Sharp
export const limitTime: (image: Sharp, timeout: number) => Sharp
```

Puts the time limit of an image re-encode on a `sharp` pipeline: `image.timeout({ seconds: Math.ceil(timeout / 1000) })`, which `sharp` takes as whole seconds from 1 to 3600 (zero is no limit, so the rounding is `ceil`: 1 to 999 ms must not become 0). `sharp` stops the work itself when the time is up, which a `Promise.race` against a timer would not do. Measured, it stops the WebP encode and does not interrupt a JPEG or a PNG output (see `docs/code/files.md`). `timeout` is in `sharp` from 0.29.2 and the peer range has no floor: where the method is missing the pipeline is returned as it is and one `console.warn` per function built says that the limit is not in force. The flag lives in the closure of `createLimitTime()`, so a spec builds its own; `limitTime` is the one `reEncode` uses, one per process. Covered by `test/private/files/limitTime.spec.mts` (a spy on the prototype of a pipeline sees the seconds) and, with the real encoder stopping, by `test/private/files/reEncode.options.spec.mts`.

### `outputFile`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function createOutput(finalFilepath: string, mode: number, inPlace: boolean): Promise<void>
export async function refuseOversizeOutput(finalFilepath: string, maxOutputBytes: number, original?: Buffer): Promise<void>
```

The two steps of `reEncode` that touch the output file.

`createOutput` makes the output exist, with `mode` (the `umask` masks it), before `sharp` writes into it: `sharp` writes over a file that is there and keeps its mode (measured with `sharp` 0.35.5, libvips 8.18.7), while a file it creates itself gets `0666` minus the `umask`. A new output (`inPlace` false) is created with the flag `wx` (`fs.writeFile(path, '', { mode, flag: 'wx' })`), which fails with `EEXIST` when anything is at that path: a regular file, a symlink, a dangling symlink. So a file planted in the folder cannot keep its own mode and owner under the name of the output, and `sharp` is never aimed through a planted link at another file; the `EEXIST` goes through the `catch` of `reEncode` (`Error('Error processing the image')`, the cause to Sentry), and the planted file or link is left as it was. When the output is the source file (`inPlace` true, the file is the caller's and exists) the flag is `a`, which appends nothing: the file keeps its content and its mode. `mode` is passed only by `uploadTempImage`, so the public `reEncodeTo*` functions never reach this step.

`refuseOversizeOutput` stats the written file and, when it is over `maxOutputBytes`, throws a plain `Error`, which `reEncode` turns into `Error('Error processing the image')`. A new output is removed first (`fs.rm`). When the output is the source file, `original` is the `Buffer` that `reEncode` read before `sharp` wrote over it, and it is written back (`fs.writeFile(path, original)`), so the caller's file ends with the bytes it had before the call, in the same file, with the same inode, mode and owner (writing into a file that exists changes its content only; the modification time changes). Writing back is the smaller of the two ways that were open: a sibling staging file renamed over the source would be a new file and would have to copy the mode and the owner. The write is not atomic: a crash between the `sharp` write and the end of the write-back leaves the re-encoded or a cut file, as the in-place call always could.

### `assertFileMode`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertFileMode(value: number, name: string)
```

`assertWholeNumber(value, name, 0o777)`: a file mode is a whole number from 1 to 511. Zero would make a file nobody can read, and a value above `0o777` sets the setuid, setgid or sticky bit. Used by `storeUploadAsTemp` (`mode`) and, through `assertTempMode`, by `uploadTempImage` and `uploadTempPdf` (`tempMode`).

### `assertTempMode`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertTempMode(value: number, name: string)
```

The check of `tempMode` in `uploadTempImage` and `uploadTempPdf`: `assertFileMode`, and then `TypeError('Invalid <name>: the owner needs read and write access, so the mode must include 0o600')` unless `(value & 0o600) === 0o600`. It is one rule for both uploaders, a decision and not a limit of every call: the process that stores the upload is its owner, `uploadTempImage` always writes (the WebP is created with the same mode) and `uploadTempPdf` writes the file in place when `reEncode` is asked, while a PDF stored without `reEncode` is only read and would work with fewer bits. One rule keeps the options of the two uploaders alike, and the refusal comes before the upload is read and names the option, instead of showing up half way through a call as an error that does not. Group and other bits are free. `storeUploadAsTemp` does not use it: its `mode` stays a plain `assertFileMode`.

### `assertAllowedExtensions`

**Import:** _internal — not exported_

**Signature:**
```ts
export const SAFE_EXTENSION: RegExp // /^\.[a-z0-9]{1,16}$/
export function assertAllowedExtensions(value: unknown, name: string)
```

`SAFE_EXTENSION` is the shape of extension that `storeUploadAsTemp` keeps in the stored name (a dot and 1 to 16 lower-case letters or digits, tested after lower-casing). `assertAllowedExtensions` throws `TypeError('Invalid <name>: expected a non-empty array of lower-case extensions such as [\'.jpg\']')` unless `value` is an array with at least one entry and every entry is a string of that shape: an empty list would refuse every upload, and an entry such as `'.JPG'` could never match.

### `scanSockets`

**Import:** _internal — not exported_

**Signature:**
```ts
export function createScanSockets(): {
	watch: (scanner: unknown) => void
	closing: <T>(work: () => Promise<T>) => Promise<T>
}
export const scanSockets: ReturnType<typeof createScanSockets>
```

Makes a virus scan close the sockets it opened. `clamscan` hands the caller no handle to the connection it opens (`scanFile` returns only a result) and, when the daemon never answers, only half-closes it (`end()`, never `destroy()`), so a daemon that accepted the connection and stays silent kept one descriptor open per scan that was given up. The two functions:

- `watch(scanner)` replaces the member `_initSocket` of the instance `NodeClam.init` resolved with (an own member that shadows the one of the prototype). `_initSocket` is the private method of `clamscan` that opens the connection and answers a promise of the connected socket; it is `private` in the types of `clamscan` and is read by name. The replacement calls the original, bound to the instance, with the same arguments, and when it is called inside a `closing` call the socket belongs to that call. The socket is taken when Node creates it: `watch` joins the `net.client.socket` channel of `node:diagnostics_channel` (once, at the first scanner it wraps, never at import, and it never leaves), on which Node announces every `net.createConnection` and `tls.connect` socket before it connects, and only what is announced during the synchronous run of the `_initSocket` call is taken (a `Promise` executor runs synchronously, and `clamscan` creates its socket in it), so a socket that anything else opens meanwhile is not touched. The socket the call answers with is taken too, for a scanner that opens it some other way. A call outside any scan (the `ping` of the init is made before `watch`) is answered as it was, and its socket is left alone. The call that owns a socket is found through `AsyncLocalStorage`, read before the first `await`, so two scans at once never touch each other's sockets. Where the scanner has no function `_initSocket` (a `clamscan` that renamed or dropped it, a stub in a spec, or an `init` that resolved with a value that is not an object), `watch` changes nothing and one `console.warn` per function built says that a scan which gives up cannot close its socket; the flag lives in the closure of `createScanSockets()`, so a spec builds its own, and `scanSockets` is the one `scanVirus` uses, one per process.
- `closing(work)` runs `work` (one scan) with a record of the sockets it opens, and when `work` has settled, whether it answered, failed or hit the deadline of `withDeadline`, destroys every one of them, a socket that is still connecting included. A socket that is still connecting is destroyed with an error (`The virus scan is over`) and a connected one without: `clamscan` settles its `_initSocket` call only through the 'error' listener of the socket, and until it settles, `scanFile` keeps the read stream it opened for the file (TCP mode), and its file descriptor, open. A socket that has no 'error' listener of its own gets an empty one first, so that the error cannot crash the process. A socket that comes after that moment is destroyed too: one that a call makes after the scan ended is destroyed in a microtask after Node announced it (never inside the announcement: Node is still in `connect()`, a `net` socket destroyed there is revived by it and a `tls` one crashes the process), and one that is handed over after that moment (a scanner that opens it some other way) is destroyed as soon as it is handed over, and the scanner still receives it.

What it does not reach: the `ping` that `NodeClam.init` makes, a `scanFile` that the caller runs on the instance outside `scanVirus`, and a `clamscan` with no `_initSocket`. Taking the socket only when `_initSocket` answers would miss one that is still connecting at the deadline, because the daemon does not accept: the answer never comes, `clamscan`'s own socket timeout (the same value as the deadline) rejects the call and only `end()`s the socket, and it would stay open. It adds no import of `clamscan` (`watch` takes the scanner as an `unknown` value), so `peer-reach.json` does not change.

`test/private/files/scanSockets.spec.mts` covers it with a fake scanner (timing under control, two scans at once that open their sockets after an await, a socket that stays unanswered, one that connects to a server started after the scan ended, and a `net` and a `tls` socket made after the scan ended), and has two specs that fail when the installed `clamscan` no longer has `_initSocket` on its prototype or Node no longer announces a `net` and a `tls` client socket on `net.client.socket`. `test/files/uploadClamd.spec.mts` runs the real `clamscan` against `test/helpers/fakeClamd.mts` on a unix socket and on TCP and checks that the socket of a scan given up is destroyed, and against `test/helpers/blockedListener.mts` (a listener of a worker thread with a backlog of 1 whose thread is blocked, so that it never accepts and the queue fills) that a socket still connecting at the deadline is destroyed and that the read stream `clamscan` opened for the file is destroyed too.

### `destroySocket`

**Import:** _internal — not exported_

**Signature:**
```ts
export function destroySocket(socket: Socket): void
```

Destroys a socket of a virus scan that is over; `scanSockets` uses it for every socket it closes. A socket that is still connecting (`socket.connecting`) is destroyed with `Error('The virus scan is over')`, and a connected one without an error. The error matters because `clamscan` settles its `_initSocket` call only through the `'error'` listener of the socket: a socket destroyed without an error only emits `'close'`, the call stays pending, and in TCP mode `scanFile` keeps the read stream it opened for the file, and its file descriptor, open. An `'error'` that nothing listens to crashes the process, so a connecting socket that has no `'error'` listener (a scanner that opens its socket some other way) gets an empty one (`socket.once('error', …)`) before it is destroyed; the listener `clamscan` adds is enough, and nothing is added then. Covered by `test/private/files/scanSockets.spec.mts` (the error, the empty listener, no extra listener, a connected socket without an error, a handed-over and a late socket) and, with the real `clamscan` and a daemon that never accepts, by `test/files/uploadClamd.spec.mts`, which checks that the read stream of the file is destroyed.

### `assertFolder`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertFolder(value: unknown, name: string)
```

Throws `TypeError('Invalid <name>: expected the path of a folder')` for anything but a non-empty string. `storeUploadAsTemp` (`dir`) and `uploadTempImage` (`tempDir`) use it: `path.join('', name)` is relative to the working folder of the process.

### `copyStreamToFile`

**Import:** _internal — not exported_

**Signature:**
```ts
export function copyStreamToFile(
	source: NodeJS.ReadableStream,
	target: WriteStream,
	filePath: string,
	maxFileSize: number
): Promise<void>
```

The copy loop of `storeUploadAsTemp`: pipes the upload `source` into the write stream `target` of `filePath`, counting the bytes. It resolves when `target` closes with the file complete. It rejects, after removing `filePath`, with `Error('File size exceeds the limit of <maxFileSize> bytes')` when the count passes the limit, with the error of `target` or of `source` when either fails, and with `Error('Upload stream closed before the end')` when `source` closes without `end` and without an error (`pipe` ends `target` on `end` only, so that case left the promise pending for ever). A `source` that is destroyed already when it is handed over has emitted its `error` and `close` and would never be heard: it is not started, `target` is destroyed at once with the error `source` was destroyed with (`errored`), else with that same `Error`, and a destroyed `source` that had ended is left to `pipe` as before. The single settle point is the `close` of `target`; every failure only records its cause and stops the streams. After a failure `source` is released: its counting `data` listener is removed (the clean-up of `pipe` resumes a source that still has a `data` listener, which then reads to its end) and `destroySource` destroys it; a source that cannot be destroyed is left paused. Covered by `test/private/files/copyStreamToFile.spec.mts`, and through `storeUploadAsTemp` by `test/files/storeUploadAsTemp.spec.mts` and `test/files/storeUploadAsTemp.source.spec.mts`.

### `destroySource`

**Import:** _internal — not exported_

**Signature:**
```ts
export function destroySource(source: NodeJS.ReadableStream)
```

Calls `source.destroy()` when the stream has one, so that what its owner keeps for it (the spool file of a `graphql-upload` stream) is freed; a stream without `destroy` (the type `NodeJS.ReadableStream` allows one) is left alone. Used by `copyStreamToFile` after a failure and by `storeUploadAsTemp` when `createWriteStream` throws. It adds no listener of its own: a stream can emit `error` while it is destroyed (it was destroyed with one, or its own clean-up fails), so a caller that destroys a stream that nothing listens to yet adds an `error` listener first, as `storeUploadAsTemp` does there (`copyStreamToFile` has its own).

### `_validateMimeType`

**Import:** _internal — not exported_

**Signature:**
```ts
export const _validateMimeType = async (filePath: string, allowedMimeTypes: string[]): Promise<string> => { ... }
```

Validates a file's real MIME type via its magic number (not its extension or declared `Content-Type`), using a dynamic `import('file-type')`. Detects the type with `fileTypeFromFile(filePath)`; if detection fails, returns `''`. If the detected MIME type is in `allowedMimeTypes`, returns the detected file extension (`fileType.ext`); otherwise returns `''`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path to the file to sniff |
| allowedMimeTypes | string[] | Whitelist of acceptable MIME type strings |

**Returns:** `Promise<string>` — the detected extension if the MIME type is allowed, else `''` (used as a falsy "rejected" sentinel by callers such as the public `validateMimeType`).

### `assertNoTraversal`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertNoTraversal(value: string, name: string)
```

Rejects a path-traversal attempt in a value that gets interpolated into a filesystem path: throws `Error(`Invalid ${name}: path traversal`)` if `value` (split on `/` or `\`) contains a literal `..` segment. Deliberately narrow — it still allows separators, so a legitimate multi-segment value such as `2026/07` keeps working; a stricter `path.basename()` would close more but would silently rewrite `2026/07` to `07` and break published consumers. Used by `moveFileStaticDomain`, `moveTempFile`, and `moveImageFile`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| value | string | The caller-supplied value to check |
| name | string | Parameter name, used in the error message |

**Returns:** `void`.

**Throws:** `Error` — if `value` contains a `..` path segment.

## `glb/` — GLB sanitiser internals

Internal modules behind `files/sanitiseGlb`, `files/sanitiseGlbFile` and `files/checkGlbContainer` (public reference: `docs/code/files.md`). Never exported. The stages run in a worker thread: `sanitiseGlb` and `sanitiseGlbFile` check the call on the main thread (`resolveGlbCall`, the type of the input), then take a place of `inGlbTurn` and hand the bytes and the policy to `runSanitiseGlb`, which starts `sanitiseGlbWorker`; `sanitiseGlbPipeline` is the stages themselves, and the one function the thread runs. Every function that reads the hostile JSON takes it as `IJsonObject` (`Record<string, unknown>`) and reads it through the helpers of `jsonAccess`, so a wrong type, a missing key or a prototype name (`constructor`, `__proto__`) is an empty list or `0`, never a throw. Every check returns `IGlbReason[]` and fills the shared `IGlbStats`.

| Module | Role |
|---|---|
| `jsonAccess` | `isObject`, `listOf`, `isCount` (a non-negative safe integer number), `countOf` (`isCount` value, else 0), `field` (own-property read only), `itemOf` (the object at an `isCount` index only: a fraction or a string is no position), `childOf`. The one place that indexes by a key from the file. |
| `glbReason` | `limitReasons(limit, label, value, max)` (a value equal to `max` passes), `MAX_REASONS = 20`, `tooLargeReason`. |
| `glbStats` | `emptyStats(inputBytes)` (all zero) and `rejected(reasons, stats)`, which cuts the list to `MAX_REASONS`. |
| `glbExtensions` | `GLB_FORBIDDEN_EXTENSIONS` (`KHR_interactivity`) and `GLB_SUPPORTED_EXTENSIONS` (the defaults plus `KHR_lights_punctual` and `KHR_materials_variants`: the names glTF Transform can rewrite). |
| `resolveGlbPolicy` | Merges options over `GLB_POLICY_DEFAULTS` and validates: unknown key, a limit that is not a positive safe integer, `textureQuality` outside 1 to 100 and a non-array list are `TypeError`; a name outside the supported list is `RangeError`. A limit that is not given follows another: `maxAccessorBytes` follows `maxBufferBytes`, `maxImageBytes` follows `maxBytes`, and `maxOutputBytes` is twice `maxBytes` (at most `Number.MAX_SAFE_INTEGER`). The known keys are the keys of `GLB_POLICY_DEFAULTS`, `maxJsonObjects` and `maxScenes` among them. |
| `resolveGlbCall` | `resolveGlbCall(options)` splits the options of the call from the policy: `timeout` (default 30 000, a whole number from 1 to 2 147 483 647) and `maxWaiting` (default 100, a whole number from 1) are taken out, the rest goes to `resolveGlbPolicy`. Returns `{ policy, timeout, maxWaiting }`. The two options are not policy members, so the policy that goes to the thread and the names a refusal reports stay the limits only. |
| `parseGlbJson` | `parseGlbJson(chunk, maxObjects)`: strict UTF-8 decode, then the depth bound (`exceedsJsonDepth`, 64 levels, `JSON_INVALID` "the JSON chunk is nested deeper than 64 levels"), then the count bound (`countJsonObjects` against `maxObjects`, `LIMIT_EXCEEDED` with `limit: 'maxJsonObjects'`), then `JSON.parse`, and the result must be an object (`JSON_INVALID` otherwise) holding no number that is not finite (`hasNonFiniteNumber`, `JSON_INVALID` "the JSON chunk holds a number outside the range of a double"). Depth and count are measured before the parse, so a hostile chunk never becomes a deep or a huge structure in memory (4 MiB of `[` parses to about 170 MiB, and 1 390 000 empty objects in 4 MiB took the thread of Node 24 down with a fatal out-of-memory error), and before any recursive consumer: the Khronos validator recurses on arrays and overflows its stack, outside any `try`, about 8000 levels down. |
| `hasNonFiniteNumber` | `hasNonFiniteNumber(value)`: true when a number anywhere in the parsed JSON value is not finite. `JSON.parse` turns `1e400` into `Infinity`, which the Khronos validator cannot read: it throws `Infinity.toInt()` from an async callback outside any `try`, which ends the host process (every integer-typed field of the file reaches it, `componentType`, `target`, `wrapS`, `textures[].source` and the node `children` included, and `checkGlbIntegers` reads only some of them). An explicit stack, so no recursion; the children of a value are pushed one by one, because spreading a multi-million element array into `push` overflows the call stack. Values of `undefined`, strings, booleans and `null` are skipped. The walk covers the whole value, `extras` included, because the check cannot tell which fields the validator reads as indices (and a validator of another version may read others); a file with `1e400` inside `extras` was accepted before this check and is refused now. |
| `exceedsJsonDepth` | `exceedsJsonDepth(text, max)`: true when the text nests arrays and objects deeper than `max` levels, the outermost being level 1. Built on `scanJsonBrackets`: it keeps the depth and stops the walk at the first bracket that passes `max`. Exact for valid JSON, only a bound for text that is not JSON (the parser refuses that anyway). |
| `scanJsonBrackets` | `scanJsonBrackets(text, visit)` walks JSON text once and calls `visit` with each `[`, `{`, `]` and `}` that is outside a string, in order; `visit` returning `true` stops the walk. One pass over the characters with a small state (in a string, after a backslash), no recursion, no allocation per level, nothing parsed. Brackets inside strings and escaped quotes do not count. The one scanner of file text: `exceedsJsonDepth` and `countJsonObjects` are built on it. |
| `countJsonObjects` | `countJsonObjects(text)`: the number of `[` and `{` outside strings, that is every array and object the parser and the validator will build, whatever the collection is called. It bounds the work and the memory that no count of the policy sees: a flat list of 1 390 000 empty texture `samplers`, `skins`, `cameras`, `bufferViews` or `buffers` (about 3 bytes each) stays inside the 4 MiB JSON limit. Its default limit `maxJsonObjects` is 100 000. |
| `checkGlbIntegers` | Every size, offset and index listed under Fields that is present and is not a non-negative safe integer number is a `JSON_INVALID` reason with the pointer of the field (`/accessors/3/count`), at most `MAX_REASONS`. Run first, because `countOf` and `itemOf` turn such a value into `0` or an empty object while the glTF reader coerces `"100000"` or `[7]` to a number and allocates or resolves it: the limits saw `0`, the reader a real size. Fields: `accessors[]` `count`, `byteOffset`, `sparse.count`, `sparse.indices.byteOffset`, `sparse.values.byteOffset`; `buffers[]` `byteLength`; `bufferViews[]` `buffer`, `byteOffset`, `byteLength`, `byteStride` and the same four of `extensions.EXT_meshopt_compression` plus `count`; `images[]` `bufferView`; `nodes[]` `mesh`; `meshes[].primitives[]` `mode`, `indices`, `attributes.POSITION`. A field that is missing is fine; a step that is not an object leaves nothing to read. |
| `checkGlbUris` | Any `uri` on a buffer or an image: `URI_DATA` for `data:` (any case), else `URI_EXTERNAL`; pointer `/<collection>/<i>/uri`. An empty `uri` counts. |
| `checkGlbExtensions` | The union of `extensionsUsed`, `extensionsRequired` and the keys of the root `extensions`: forbidden first, then not in the allowlist. An entry that is an object or an array is read as the label `<not a name>` and refused as `EXTENSION_NOT_ALLOWED`: `String()` on it would run a `toString` that the file chose (`{"toString":0}` throws) or recurse on a nested array. A number, a boolean and `null` keep their JSON text. |
| `checkGlbNodeDepth` | `longestChain(nodes)` and `checkGlbNodeDepth(json, policy)`: the depth of the node hierarchy (nodes on the longest chain through `children`, 0 without nodes, 1 without children) against `maxNodeDepth`. An explicit stack, a height per finished node and a set of the nodes on the stack: linear in nodes plus edges, a chain of 100 000 nodes and a ladder of diamonds with 2^60 paths both finish at once. A `children` entry that is not an index of the file is no edge (the validator reports it). A node that is its own descendant (a loop, also a self reference) makes `longestChain` return `{ loop }`, the index of a node on the loop, and `checkGlbNodeDepth` refuses it as `VALIDATOR_ERROR` (message "nodes[i] is part of a node loop (NODE_LOOP)", pointer `/nodes/i`, the code the validator's own `NODE_LOOP` has) whatever the limit, and not as a limit. A loop is refused here and not left to the validator because no depth measured on a file with a loop bounds the validator's walk: it follows `children` from a scene root with a visited set, so its recursion is as deep as the longest path it finds through the loops, and a depth that skips the edges closing a loop under-counts it (spec: 90 nodes in a row, each with a side chain of 100 that ends at the node above it, 9090 nodes, depth 190 with the loop edges skipped, overflow the validator's stack when the scene lists the last of the 90). A file with more nodes than `maxNodes` is not measured (it is refused for the count, and a 4 MiB chunk of empty nodes would cost a million map entries). Run in `inspectGlbJson`, before the validator and the reader. |
| `checkGlbSceneRoots` | `checkGlbSceneRoots(json)`: a scene whose `nodes` list repeats an earlier entry gives one `VALIDATOR_ERROR` reason (message "scenes[i].nodes[j] repeats an earlier entry (DUPLICATE_ELEMENTS)", pointer `/scenes/i/nodes/j`), for the first repeat of the file only. The validator reports the repeat as `DUPLICATE_ELEMENTS`, but it walks the whole subtree below the node again for every entry (a root of 10 000 nodes listed 20 000 times, 119 KB, keeps the loop busy for about 9 s), so the file is refused from the JSON, with the code the validator's message has. One `Set` per scene, linear in the entries. **Not optional:** `validateKhronos` asks the validator for 20 000 messages, every repeat is one message, and the same file that the validator gave up on after 22 ms at a limit of 100 messages runs for about 9 s at 20 000 (measured on `gltf-validator` 2.0.0-dev.3.10, 119 KB). The check is what keeps that limit affordable; drop it only together with the limit. A node that is the root of several scenes, or a child of several parents or roots, is not checked here and stays a cost: the validator walks the subtree below such a node once per root and refuses the second parent only afterwards (5000 roots over one child with 4900 leaves, 163 KB, 1.2 to 1.6 s; the same roots in 20 scenes, 617 KB, 23 to 29 s). Run in `inspectGlbJson`, before the validator and the reader. |
| `checkGlbCounts` | Nodes, scenes (`maxScenes`), meshes, materials, textures (images count against `maxTextures`), animations, accessors; `checkGlbAccessors` (biggest `count`, the sum of `sparse.count` and the bytes of all accessors together against `maxAccessorBytes`; an unknown `type` counts as 16 components and an unknown `componentType` as 8 bytes); `checkGlbBuffers` (declared bytes plus `count * byteStride` of every `EXT_meshopt_compression` view, because the decoder allocates that up front). |
| `checkGlbGeometry` | Triangles and vertices per node instance, with a per-mesh memo, for modes 4, 5 and 6; an indexed primitive counts its index accessor. A mesh that no node instances (also one that a node names with an index that is no position) is counted once after the nodes: the validator and the reader walk its primitives all the same. |
| `IImageSize`, `readImageHeader`, `readJpegSize`, `readKtx2Size` | `detectImageFormat` (magic number) and `readImageSize` (width and height from the header, `null` for a cut or malformed header or a side of 0 or 2^31 and over; the `DataView` reads that run past the end are caught). PNG needs an `IHDR` of 13 bytes first; JPEG walks segments to a start-of-frame marker; WebP reads `VP8 `, `VP8L` and `VP8X`; KTX2 needs 1 to 32 levels (the specification allows 0 only for formats that are not block-compressed) and a plain 2D header: `pixelDepth` 0, `layerCount` 0 or 1, `faceCount` 1 (`KHR_texture_basisu` allows nothing else, and the size limits read width and height only, so a header with depth, layers or cube faces would claim a texture far over them). The data format descriptor, key/value data and global data ranges and every level must end inside the file (BigInt sums: a 32 or 64 bit offset and length that wrap are no escape). Each level's `uncompressedByteLength` is bounded from the KTX 2.0 specification: with no supercompression it is at most `byteLength` (the specification says equal), with BasisLZ it is 0, with Zstandard, ZLIB or any other scheme it is at most 32 bytes (the largest texel of any `vkFormat`) times the texels of the level (each side the header's, halved per level, rounded down, at least 1). A viewer sizes the inflate buffer from this field, so 2^63 is the same texture bomb as a header with layers. All of these give `null`, so `IMAGE_UNREADABLE`. |
| `checkGlbImages` | Reads each embedded image from the BIN chunk and checks the format against the claimed `mimeType`, each side against `maxTextureSide`, the pixel total against `maxTexturePixels` and the byte total against `maxImageBytes` (each image counted, shared views included); fills `stats.maxTextureSide`. An image with a `uri` is left to `checkGlbUris`. |
| `inspectGlbJson` | Runs the checks above in a fixed order (integers, uris, extensions, counts, node depth, scene roots, accessors, buffers, geometry, images). |
| `validateKhronos` | `gltf-validator` through a replaceable `validate` argument (the tests pass fakes); `maxIssues: 20000` (messages of every severity share that list, so 100 let a hundred warnings push an error out of it), severity 0 becomes `VALIDATOR_ERROR` (up to 20), a crash `VALIDATOR_FAILED`, a counted error with no message a generic reason. A report is cut short when `truncated` is true or the list holds 20000 messages (a validator without the flag is not read as complete). A cut-short report with no error is not a pass and not yet a refusal: the file is validated again with `ignoredIssues` set to the distinct codes of the first list (a skinned mesh with a zero-weight joint gives one warning per vertex component, 10 000 empty unused nodes give 20 000 infos), and only a second report that is still cut short is refused as `VALIDATOR_ERROR` ("the glTF Validator stopped at 20000 issues and did not check the whole file"): the messages of the kinds the first list did not hold reach 20000 together, in whatever mix of kinds. The second run needs a `gltf-validator` that supports `ignoredIssues` (the peer range `>=2.0.0-0 <3` allows older prereleases): one that does not ignores the option, so the second report is as cut short as the first and the file is refused, never accepted. An error listed or counted by either run is reported as an error. The two reasons that do not come from a message (`VALIDATOR_FAILED`, the cut-short `VALIDATOR_ERROR`) are built per call: a reason reaches the caller in `result.reasons`, and one the caller edits must not change the next result. At most two runs; the same function checks the output in `verifyGlbOutput`, so the output gets the same protection. The library has no types: `src/types/gltf-validator.d.ts`. |
| `glbIo` | A silent glTF Transform `WebIO` with only the allowed extensions registered and the meshopt decoder and encoder ready. |
| `stripExtras` | `setExtras({})` on the root and on every property reachable from the graph, and `delete asset.extras`: `asset` is a plain object that glTF Transform reads (`copyright` and `extras`) and writes back as it is, so `setExtras` does not reach it. `asset.copyright` is kept. A morph target name that is not a string becomes the index of its target (`String(index)`): the reader names a target from `extras.targetNames` of its mesh, any JSON the validator does not check, and the writer writes `extras.targetNames` again from the names, so without this step an object or array in that list went through; a string name stays, as the names of all other objects do. |
| `reEncodeImage`, `reencodeTextures` | `sharp` decode and encode in the same format (PNG lossless, JPEG progressive, WebP lossy at `textureQuality`), `limitInputPixels` of `maxTextureSide` squared and `failOn: 'warning'` so a cut file is refused, not repaired. A texture that fails is `IMAGE_DECODE_FAILED`; KTX2 passes through. |
| `rewriteGlb` | Read (a meshopt failure is `MESHOPT_DECODE_FAILED`, any other read error `READ_FAILED`), `stripExtras`, `prune` (with `keepLeaves`, `keepAttributes` and `keepSolidTextures`, so empty nodes, unused attributes and solid-colour textures stay), `reencodeTextures`, mark meshopt required when it was used, write. The whole write phase is in one `try`: a throw from any of those steps (the meshopt encoder asserts on a `TRIANGLES` primitive whose index count is not a multiple of 3, which the validator only warns about) is `REWRITE_FAILED` with a fixed message, never a throw and never the text of the error. |
| `verifyGlbOutput` | The written file through the validator (errors, and a report still cut short after the second run, become `OUTPUT_INVALID`) and through `io.readBinary` again. |
| `sanitiseGlbPipeline` | `sanitiseGlbPipeline(bytes, policy)`: the stages in their order (container, JSON, inspect, validate, rewrite, the size of the output against `maxOutputBytes`, verify the output) and the result. It does not copy `bytes` and checks nothing of the call; it is what the worker thread runs, and what the in-process specs call. The size check (`limitReasons('maxOutputBytes', 'the sanitised file', ...)`) comes right after the write, before `verifyGlbOutput` reads the new file once more. |
| `postSanitised` | `postSanitised(port, { bytes, policy })`: runs the pipeline and posts the result on `port`, with the `ArrayBuffer` of an accepted `glb` in the transfer list (a rejection has nothing to transfer). Takes the port as an argument so that a spec can pass a stand-in: c8 sees nothing of what runs inside a thread. |
| `sanitiseGlbWorker` | The worker entry: `postSanitised` on `parentPort` and `workerData`. No logic of its own. Listed as an entry in `knip.config.js` because only a `new URL(..., import.meta.url)` names it. |
| `runSanitiseGlb` | `runSanitiseGlb(bytes, policy, timeout)` starts `sanitiseGlbWorker` through `runInWorker` with `{ maxOldGenerationSizeMb: 256 }` and the copy of the bytes, and answers the result of the thread. A `WorkerLimitError` (the heap limit, or `timeout`) becomes a rejected result, `OUT_OF_MEMORY` or `TIMEOUT`, with the stats of a file that never reached a stage (`inputBytes` only); a validator that ran out of stack (`isStackOverflow`: an `Error` with the message `Stack Overflow` and a `dartException` property, which a node chain of about 40 000 levels causes when `maxNodeDepth` and `maxNodes` are raised past their defaults) becomes `VALIDATOR_FAILED`, matched this narrowly so that no other error of the thread is taken for it; any other error is thrown as it is, because nobody judged the file. Also exports `inGlbTurn`, the one line of this module: `createLimiter(Math.min(4, availableParallelism()), 'Too many GLB files are waiting to be sanitised')`, separate from the PDF and the image lines. |

Rules that the tests pin: the first stage that finds a problem ends the run; a hostile file does not throw out of the stages (the one error that a file can cause in the thread, the validator's stack overflow, is mapped to `VALIDATOR_FAILED` in `runSanitiseGlb`); `sanitiseGlb` works on a private copy of its input, made at the call, before the call waits (an exactly sized `Uint8Array` that owns its buffer from offset 0, because glTF Transform reads from offset 0 of the underlying buffer and a pooled `Buffer` or a view would fail, and because a structured clone of a view sends its whole buffer); the worker gets the policy and a copy of the bytes, and posts the result with the output buffer in the transfer list; a texture no material uses is pruned and therefore never decoded; the `gltf-validator` peer range is `>=2.0.0-0 <3` because every release is a `2.0.0-dev.*` prerelease.

## `pdf/` — PDF re-encode internals

Internal modules behind `files/reEncodePdf` (public reference: `docs/code/files.md`). Never exported. `mupdf` is imported for its types, and loaded with `await import('mupdf')` by `rewritePdf` only.

| Module | What it does |
|---|---|
| `resolvePdfOptions` | `resolvePdfOptions(options)` checks the options and answers `{ strip, timeout, maxWaiting, linkSchemes }`: the set of categories to remove (`TPdfStrip`), the time limit in milliseconds, the number of calls that may wait for a turn and the list of schemes a URI address may have to stay, defaults applied (`['http', 'https', 'mailto']`). `linkSchemes` must be an array of strings that each match `^[a-z][a-z0-9+.-]*$` (lower case, no colon), else `TypeError('Invalid reEncode.linkSchemes: ...')`; a sparse array (`new Array(3)`, `['https', , 'http']`) is refused too, because the list is copied with `Array.from` first and a hole reads as `undefined` there (`every` would skip it); an empty array is allowed. `uploadTempPdf` forwards its `reEncode` object through it, so the key list and the check live once. |
| `pdfStripRules` | The tables: action type (`/S`) → category, annotation `/Subtype` → category (any other one but `Link` is `annotations`), keys removed from any dictionary, from the catalog, from its name trees and from the trailer. |
| `assertObjectCount` | `assertObjectCount(declared, size)` throws `Error('The PDF declares too many objects')` when the file declares more objects than `maxObjects(size)` allows. `stripPdf` calls it with `countObjects()` before each object it walks, the first one included: MuPDF takes every number up to the declared size as an object, free entries included, and a Flate table of free entries is about 1000:1, so 31 KB declared 8 million objects (2.6 to 2.8 GB and 10 s for one worker); and the count grows when MuPDF rebuilds the table (an object with a wrong offset, then an `N 0 obj` far out in the file), so a count read once proves nothing. The check bounds the table and the number of objects the walk visits, not what they hold: the memory of MuPDF is bounded by `limitWasmMemory` and the values the walk reads by `createValueCounter` (see `docs/code/files.md`). A limit on the heap of the thread alone would not do: the table is in the memory of the WebAssembly module. |
| `maxObjects` | `maxObjects(size)` answers the number of objects a file of `size` bytes may declare: 10 000 plus one for each 4 bytes, 500 000 at most. The densest real files measured hold one object per 70 bytes. `assertObjectCount` refuses above it and `limitWasmMemory` sizes its budget from it: a file the count lets in is refused for its memory only when it needs more than the 512 MiB ceiling of that budget (some 500 000 objects together with millions of values, a plain file of about 106 MB, or a file of some 60 to 80 MB with tens of thousands of objects). |
| `limitWasmMemory` | `limitWasmMemory(size)` makes every `WebAssembly.Memory.prototype.grow` of the thread refuse, with a `RangeError`, a growth that takes the total grown since the call over a budget, and answers `{ exceeded(), release() }`. The budget is 128 MiB, plus 32 bytes for each byte of the file (`size`), plus 1 KiB for each object the file may declare (`maxObjects`) and 256 bytes for each value it may hold (`maxValues`), and never more than a ceiling of 512 MiB: about 300 MiB for a file of 31 KB, 385 MiB for 100 KB and 512 MiB from 200 KB on. The ceiling is what no padding can raise: the sum grows with the size of the file, which a hostile file chooses, and without the ceiling 5 MB of random bytes made it 1.7 GiB (one thread took up to 1.8 GB, four 6.9 GB). The ceiling bounds the module only: measured (Node 26.13.1), one thread took up to 1.03 GiB of the process and four at once up to 3.6 GiB, refused files included (budget 4.5 GiB for four: `docs/code/files.md` has the files). A file is refused for its memory whatever it holds from about 106 MB when it has a few objects (105.5 MB passes), and from some 60 to 80 MB when it has tens of thousands (10 000 pages of one image: 72.4 MB passes, 78.4 MB is refused), the file being held several times and each object costing memory too. The ceiling is applied at the first refused growth, not at the total: the module asks for the room it needs and up to a fifth more, asks again for less when that is refused, and one refusal refuses the file even when the smaller request is granted, so a plain file of 106.0 MB, granted 496 MiB in all, is refused. A flat 128 MiB plus 32 bytes for each byte refused well-formed, object-dense files that were written by a program (100 000 annotations in a 2.4 MB file took 215 MiB against 201 MiB): measured on files of the densest kind (annotations and structure elements in compressed object streams, up to 251 000 objects in one file, and 3.4 million values, in 211 000 objects, in another), a re-encode took at most 840 bytes for each object and 250 for each value, the module growing in jumps, so below the ceiling the sum leaves room for them (497 483 objects in 6 MB took 377 MiB, a flat budget is 313 MiB). A file that the limits of objects and values let in and that needs more than the ceiling is refused for its memory. The module of Emscripten that MuPDF is built with grows its memory through that method and answers a refusal with a failed allocation, which MuPDF raises as an `Error` (or reads as a damaged file, for a table it cannot hold). It bounds what a small hostile file can ask of MuPDF (8 million declared objects, a chain of cross-reference sections, an object of millions of dictionaries) before anything counts it, and sees what a limit on the heap of the thread (`resourceLimits`) does not. The method is replaced on the prototype, so it is for a thread that runs nothing else with a memory, and `rewritePdf` awaits nothing between the call and `release`. A process started with `--frozen-intrinsics` freezes `WebAssembly`: the call then throws `Error('The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only')` (the `TypeError` is its `cause`) and replaces nothing, so every re-encode is refused there rather than run with no bound on a hostile file. A spec runs it on the installed `mupdf`, so a version that grows its memory some other way fails the suite. |
| `createValueCounter` | `createValueCounter(size)` answers a function (`TCount`) that counts one value, or `weight` of them when called with one, and throws `Error('The PDF holds too many values')` at the first call that takes the total over `maxValues(size)`. `stripPdf` makes one for each walk and passes it down to every read of the entries of a dictionary or an array: MuPDF hands each value to JavaScript as a wrapper of about 130 bytes, and an array of millions of names is a few kilobytes of a compressed file (29 KB held 10 million: 1.1 GB). `createUriCheck` and `readNameOrString` call it with a weight for a string they read whole. |
| `maxValues` | `maxValues(size)` answers the number of values a walk may read in a file of `size` bytes: 500 000 plus 4 for each byte, 4 000 000 at most. The densest real files hold 0.07 values for each byte. `createValueCounter` refuses above it and `limitWasmMemory` sizes its budget from it. |
| `createScriptUriCheck` | The reader of the `/URI` value of an action, and the one script rule built on it (the file keeps its name; the list of schemes is `createUriRemovalCheck`). `createUriCheck(base, count, decide)` answers the function of one walk: it reads `base` (the `/URI` `/Base` entry of the catalog) once, hands both of its readings to `decide(base)`, and answers `(uri) => boolean`, true when the action is to be removed, the same decision for every address. Every address is read **once for both questions** (script and list): as bytes (every control character stays as written) and as text (a string in UTF-16 or UTF-8 is decoded, and one with a byte order mark reads as no scheme in its bytes), so `decide` gets two readings, `IReading` `{ address, hasScheme }`: the address with control characters and white space taken out and the case ignored, and whether the address as written starts with lower case letters and a colon (a scheme of its own). `scriptDecision` is the rule of `javascript:`: an address with a scheme of its own is a script address when it starts with `javascript:`; one without is read the way a viewer builds it, base first (`createJoinCheck(base, prefix)`), so `/Base (javascript)` with `/URI (:alert(1))` is a script address. MuPDF tells a scheme of its own the same way (`fz_is_external_link`, and asks for one letter more): an `https:` action of a file whose `/Base` starts like a script address stays, a scheme in upper case or after a space does not count as one, which keeps the check on the side of removing. A name is read once, as a name (it is read as well as a string, fail closed: `/URI /javascript#3Aalert#281#29`; MuPDF answers `asName()` for a name and `asByteString()` for a string only); a value that is neither is no address and no base. A string of more than 64 KiB (bytes, counted before the test) is copied out of MuPDF once, as bytes, and is not decoded, lower-cased or searched: it is the constant `TOO_LONG` (compared by identity): it reads as a script address and fails every list of links, and as a base it makes every address with no scheme of its own fail (fail closed). Each further copy of a string of 230 MiB took memory that neither the heap limit nor the limit of the WebAssembly module sees: one thread peaked at 1.5 GB, and 0.8 GB with one copy. Each read is counted before anything is done with it: `count` is called with the number of bytes divided by 64, so a string of megabytes that is read again for each action cannot go on (an action that thousands of objects of one reference each lead to is visited once for each of them, and a string written inside it was read each time: 2000 aliases of a 40 KB address ended by the value limit, not by the timeout). The base is read, counted and normalized once, and nothing of it is copied again for each action (a counted spec pins it). An address that is an indirect object is read, and counted, once for each object number, so a string of megabytes that thousands of actions share is read once; an object that holds only a reference to the string is another number. One function for each walk, with the counter of that walk. |
| `createUriRemovalCheck` | `createUriRemovalCheck(base, count, schemes, removesScripts)` answers the function `stripPdf` asks for every URI action: true when the address is **not** on the list `linkSchemes` (the allow-list, default `http`, `https`, `mailto`), or when it runs a script and `removesScripts` (`strip.javaScript`) is set. It is `createUriCheck` with a `decide` of its own. An address with a scheme of its own (lower case letters and a colon, as written) stays only when that scheme is listed. One without is joined to the `/Base` (`createJoinCheck` for each listed scheme) and must pass that way, and must also pass as it stands: a viewer that does not join the base reads `HTTPS://example.example` or `ht tps://example.example` as an address of its own, so when the address has a scheme once what a viewer skips is taken out, that scheme must be listed too (`x-app+v2.1` is a scheme: letters, digits, `+`, `.`, `-`). Fail closed: the bytes reading and the text reading must both pass and a string whose bytes start with a byte order mark (`þÿ`, `ÿþ` or `ï»¿` read as latin1: UTF-16 in either order, or UTF-8; what a viewer skips in front of it is taken out first) is removed before any `/Base` is joined, whatever the `/Base` is (`hasMark`: its bytes show no scheme, so a listed web `/Base` would otherwise join it as a relative address), an address that starts with two separators (`\\host\share`, `//host/share`) is removed whatever the base is, an address or a base of more than 64 KiB (`TOO_LONG`) is removed, and so is an empty one, one that is neither a string nor a name, and an action with no address, unless the `/Base` is a listed web address: the address then reads as the `/Base` alone, the way a viewer builds it (with no `/Base` it is removed). `javascript` is removed unless it is listed, and removed even when listed while `removesScripts` is set. Ten addresses that 11.0.0 kept (`tel:`, `file:///`, `file://host/share`, `smb:`, the two network paths `\\host\share` and `//host/share`, `javascript.example/x`, `xjavascript:`, `javascript:` and `ftp:`) are pinned in `test/private/pdf/rewritePdf.linkSchemes.spec.mts`. |
| `createAnnotationStripper` | `createAnnotationStripper(strip, count)` answers the function that takes the removed annotations off the `/Annots` list of a dictionary and empties them (a structure tree can still reference them). A list that is an indirect object is cleaned once for each object number that points at it: without that, many direct dictionaries (a few bytes each) that point at one list of thousands of entries would walk it once each. An object that holds only a reference to the list (an alias) is another number, so a list with many aliases is cleaned once for each of them, as the walk of the objects already visits it once for each (the timeout is the bound there). `count` is called for each entry read, and for each annotation taken off a list with a weight of `ceil(entries after it / 4096)`: MuPDF moves those entries (about 0.025 ns each, against 0.4 us for the read of a value), so a list of dead entries in front of kept ones, which is quadratic, is charged for and refused after some 49 000 removals (300 000 dead entries in front of 300 000 kept ones: 49 371 removals, 0.97 s). An entry with no entry after it costs no weight, only its read. The subtype is read as a name or as a string and counted (`readNameOrString`). One function for each walk of the document. |
| `readNameOrString` | `readNameOrString(object, count)` answers the text of a name or of a string, and an empty text for any other value (a missing entry included). MuPDF answers `asName()` for a name only and `asString()` for a string only, so a rule that reads one kind only is bypassed by writing the other: `/S (URI)` is read like `/S /URI`. That is hardening that fails closed, not what a viewer is known to do (the specification asks for a name), and a change from 11.0.0, which read names only. `stripPdf` reads `/S` through it and `createAnnotationStripper` reads `/Subtype` through it. Each read is counted, as `createUriCheck` counts its own: the entry behind a reference is read each time something points at it, and 60 MiB behind 1 000 `/S` entries (a file of 67 KB) held a worker for the whole `timeout`, decoded 1 000 times without being counted. A name is at most 4 095 bytes (MuPDF cuts a longer one when it reads the file) and counts 1 for each 64 characters; a string is copied out of MuPDF once, as bytes, and counts 1 for each 64 bytes; `count` is not called for a read under 64, which is every ordinary type. A string of more than 64 bytes is no type (the longest, `RichMediaExecute`, takes 34 bytes in UTF-16): it is not decoded and reads as empty, whatever its first bytes say. The count may throw, and then nothing is decoded. |
| `pdfDictionary` | `clearDictionary(dictionary, count)` removes every entry, and counts the work: MuPDF deletes a key by searching the dictionary, so a dictionary of 200 000 keys took 32 s to clear. The keys are read first (1 each), then each removal counts `ceil(keys / 64)`, 1 at least: a dictionary of tens of keys counts as it did, and one of 200 000 hits the value limit after a thousand or so removals, in less than a second. `visitDictionaries(root, visit, count)` walks the dictionaries written inside an object, without following references and without recursion, and keeps in its list only the dictionaries and arrays: a name, a number or a string holds nothing to visit. `count` is called for each entry read. |
| `createRebuildProbe` | `createRebuildProbe(pdf)` puts a mark in the catalog (`getTrailer().get('Root')`: a random key with a random string, an UUID each) and answers `wasRebuilt()`, which reads the mark back, takes it off the catalog and tells whether it is gone. MuPDF reads the objects from the file again when it rebuilds its table, and a mark that exists in memory only is lost then. The mark cannot go in the trailer: `getTrailer()` of a file with a cross-reference stream answers a copy each call, so a mark put there is always lost and every file would count as rebuilt (a spec reads it on such a file). `wasRepaired()` of MuPDF is not used because it stays true once it flips, which cannot tell a second rebuild from the first. |
| `stripPdf` | `stripPdf(document, strip, size, linkSchemes)`: removed annotations are taken off the `/Annots` list of every dictionary that has one (`createAnnotationStripper`), so a page that the root `/Count` leaves out is cleaned too; removed actions are emptied wherever they are (the type `/S` is read as a name or as a string), and a URI action whose address is not on `linkSchemes`, or is a `javascript:` one while `javaScript` is stripped (`createUriRemovalCheck`, the address read with the catalog `/Base` in front of it), is one of them, `links` or not; an action that `strip.actions` leaves in place is cleared at its first visit and so is read once however many objects lead to it; keys go by the tables. Every entry of the cross-reference table is read first, once each, before any rule runs (the load pass: an object stream that MuPDF cannot load to its end answers null to the first read of an object it kept before the broken one, and the object to the next, and so does every read of a rule through a reference to such an object, the type of an action, the subtype of an annotation, a list of annotations, an address, the names of the catalog, so without the load pass a rule would read null and do nothing, and take an annotation read as null off its list), an entry that answers null is read once more in that pass, and every entry is then visited with one read; the number of objects is checked against `size` (`assertObjectCount`) before each, and the values read are counted (`createValueCounter`). MuPDF rebuilds the document from the bytes of the file when it meets an object whose offset is wrong, and what was removed before would be back: the load pass reads every object before any rule runs, so that rebuild comes inside it, where nothing is removed yet (34 shapes of damaged files were tried and every one was rebuilt there, and came out clean after one walk). The walk plants a mark all the same (`createRebuildProbe`) and runs again, once, when the mark is gone after it, over the document as MuPDF holds it then: a safeguard for a rebuild after the load pass, which no known file causes, so that every rebuilt file pays a second walk and only call counts and a simulated rebuild pin it (no content spec can tell one walk from two). A file that is rebuilt again during the second walk is refused with `Error('The PDF was rebuilt again while it was cleaned')`; MuPDF 1.28.6 repairs a document once at most (ten shapes of damage were tried), so a spec reaches that refusal by simulating it. A rebuilt file costs a second walk, and the load pass adds a read of each object to each walk (a damaged file of 954 KB took 68 ms against 34 to 36 ms intact, 62 to 63 ms before the load pass; 68 real files took 5% longer in all); a file that is not rebuilt is walked once. The bounds above are checked in each walk. |
| `rewritePdf` | `rewritePdf(bytes, strip, linkSchemes)`. Sets the memory limit (`limitWasmMemory`: an `Error('The PDF needs too much memory')` when a growth was refused, whether MuPDF raised an error or went on without the memory, and the limit is taken off before it returns or throws), opens the bytes, refuses a password protected file and one without pages, strips (which refuses a file that declares too many objects or holds too many values, `assertObjectCount` and `createValueCounter`, or is rebuilt again in the second walk), saves with `garbage=yes,compress,encrypt=none,objstms` (the last one packs the objects that are not streams into compressed object streams and renumbers nothing) and answers the new bytes. Unreferenced objects leave the file and the other objects keep their numbers. `garbage=compact` is left out because its renumbering copies an object that has more than one reference and whose dictionary holds a reference, and the copy loses its stream: with the extra reference `mupdf` 1.28.6 leaves on every object handed to JavaScript, images (one with a soft mask, for example) left the file whenever none of `javaScript`, `embeddedFiles` and `metadata` was stripped. `deduplicate` renumbers too, and it, `clean` and `sanitize` each changed how pages of real files render. |
| `runInWorker` | `runInWorker(script, workerData, timeout, resourceLimits)` runs a script once in a worker thread, with `resourceLimits` on the heap of JavaScript of the thread (`reEncodePdf` gives it 256 MB of old generation: the walk's wrappers live there; the memory of the WebAssembly module is not part of it, `limitWasmMemory` bounds that one), and answers its one message, then ends the thread; rejects with the error it throws, when it ends without a message, when it takes longer than `timeout` ms, or with `Error('The worker needs more memory than it may take')` (the error of the thread, `ERR_WORKER_OUT_OF_MEMORY`, is its `cause`) when it needs more of the heap than its limit. The last two are `WorkerLimitError`s (exported from the same module), an `Error` with `limit: 'time'` or `'memory'` and the messages above, so that a caller can tell a limit from a fault of the thread: `reEncodePdf` lets both through, and the GLB sanitiser turns both into a refusal of the file. It settles only once the thread is gone (a failing `terminate()` aside). `runInWorker` is used by the PDF and the GLB threads and lives under `pdf/`. |
| `rewritePdfWorker` | The worker entry: `rewritePdf` on `workerData`, the result posted back. No logic of its own, so that every rule is tested in the test process. |

## `s3/` — deadline and file-stream helpers

Internal modules behind `putObject`, `headObject`, `deleteObject` and `getObjectToFile` (public reference: `docs/code/s3.md`). Neither imports `@aws-sdk/client-s3`, so neither adds a peer to a subpath.

| Module | What it does |
|---|---|
| `abortOptions` | `abortOptions(limits, ownSignal?)` answers the second argument of `client.send` for one call: `{ abortSignal }`, a signal that aborts when `limits.signal` does, when `limits.timeoutMs` have passed since the call to `abortOptions` (`AbortSignal.timeout`), or when `ownSignal` does (`AbortSignal.any` joins them). It answers `undefined` when none of the three is set, so a call without a limit hands the SDK no options at all (see `sendArguments`); the one exception is `putObject` with a file stream, whose `sendFileStream` always passes its own signal as `ownSignal`, so its options are never `undefined`. `timeoutMs` must be a whole number from 1 to 2147483647 (the longest delay of a Node.js timer; a longer one fires at once): `TypeError('Invalid timeoutMs: expected a whole number from 1 to 2147483647')` otherwise, and `null` is refused, not ignored. A `signal` that is not an `AbortSignal` is the `TypeError` of `AbortSignal.any`. Exports the types `ICallLimits` (`signal`, `timeoutMs`, the two fields the four inputs share) and `ISendOptions`. |
| `sendFileStream` | `sendFileStream(send, limits, body)` runs `send(options)` for a request whose body is a `fs.ReadStream` and races it against the stream. It first builds the options (an invalid `timeoutMs` is a `TypeError` before anything else), then throws the error of the stream (`body.errored`), or `Error('The file stream was destroyed or read to its end before the call')`, for a stream that is destroyed or has ended, and sends nothing. Then it listens for the `error` event and for a `close` that comes before the end of the stream; the first of them rejects the call with the error of the stream (`Error('The file stream was closed before it was read to its end')` when it has none) and aborts the `AbortController` whose signal is part of the options, so the SDK destroys the socket. The listeners come off in a `finally`. The rejection of the request that lost the race is never unhandled, because `Promise.race` has subscribed to it. It does not destroy the stream: `putObject` does, in its own `catch`. |
| `sendArguments` | `sendArguments(options)` answers the arguments that follow the command in `client.send(command, ...sendArguments(options))`: an empty list for `undefined`, `[options]` otherwise. `headObject`, `deleteObject`, `getObjectToFile` and `putObject` call `client.send` that way, so a call without a limit hands the SDK the command alone, not an explicit `undefined` as a second argument. |
| `destroyQuietly` | `destroyQuietly(stream)` attaches a no-op `error` listener to a stream the call owns, and then destroys it. The listener is never removed. A stream destroyed while it is still opening (a file that does not exist) emits its `error` after the call has rejected and taken its own listener off, and an `error` event with no listener is an uncaught exception that ends the process. `putObject` calls it on the failure path and in the 5 second timer, `getObjectToFile` for the body it destroys when it is done. |

## `graphQL/Consts`

Shared user-facing error copy for internal error paths.

| Name | Value | Used for |
|---|---|---|
| `ERR_MISCONFIGURED` | `'We have misconfigured some services. Our technicians are already fixing the problem. Please try again later.'` | Generic "our fault" message for internal/config failures |
| `ERR_OOPS` | `'Oops'` | Short generic error title |

**Import:** _internal — not exported_ (both).

## `graphQL/models/MongoDB/private/UserAdminKoaUtils`

The Mongoose model backing admin-panel logins, parallel to the (public-schema-adjacent) `UserBase` model but stored in its own `userAdmin` collection.

### `IInfoUserAdminForLogin`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IInfoUserAdminForLogin {
	_id: Types.ObjectId
	login: {
		password: string
		lastLogin?: Date
	}
	account: {
		email: {
			valid: boolean
		}
		rememberMe?: boolean
		disabled?: boolean
		deleted?: boolean
	}
}
```

The narrow projection shape returned by `infoUserAdminForLogin` — just enough fields to run the login-authorization check.

### `IUserAdminKoaUtilsSchema`

**Import:** _internal — not exported_

**Signature:**
```ts
interface IUserAdminKoaUtilsSchema {
	_id: Types.ObjectId
	login: { _id?: boolean; email: string; password: string; firstLogin?: Date; lastLogin?: Date }
	account: {
		_id?: boolean
		email: { _id?: boolean; valid: boolean; dateLastReq?: Date; requestTimes?: number; hash?: string; newEmailTmp?: string }
		rememberMe?: boolean
		registrationDate: Date
		accountValidDate?: Date
		newsletter?: boolean
		resetDateReq?: Date
		disabled?: boolean
		deleted?: boolean
	}
	personalData: { _id: false; name: string; surname: string }
	__v?: number
}
```

Full document shape for the `userAdmin` collection.

**Notes:** `account.disabled` is `{ type: Boolean, required: false }`, matching the interface. It was `{ type: String }` through 5.0.3, which carried the same defect documented for `UserBase` in `docs/code/graphql-models.md`: Mongoose cast a stored boolean `false` to the truthy string `'false'` on the hydrated read `infoUserAdminForLogin` performs, so `_finalizeLoginCheck` locked out admins who were explicitly not disabled and mailed them an "account disabled" notice. Stored strings are not repaired by the schema change — run `scripts/migrate-account-disabled-to-boolean.mjs`, which covers the `userAdmin` collection as well as `user`. The script is not in the npm package: get the copy at tag `v12.0.0` or later (raw URL and `git clone --depth 1 --branch v12.0.0` in [graphql-models.md](./graphql-models.md); older tags lack its compare-and-set write). Do not confuse these document flags with the Redis session flags (`redData?.disabled`/`redData?.deleted`), which really are strings and are truthy for `'true'` and `'false'` alike.

### `UserAdminKoaUtils` (default export)

**Import:** _internal — not exported_

**Signature:**
```ts
UserAdminKoaUtilsSchema.index({ 'login.email': 1 }, { unique: true })

const UserAdminKoaUtils = model<IUserAdminKoaUtilsSchema>('UserAdminKoaUtils', UserAdminKoaUtilsSchema)
logIndexFailures(UserAdminKoaUtils, 'UserAdminKoaUtils')
export default UserAdminKoaUtils
```

The compiled Mongoose model, collection name `userAdmin`. The schema declares one index, a unique one on `login.email` (12.0.0), so that two admin rows cannot share a login address; MongoDB refuses to build it over duplicates, and `logIndexFailures` writes one `console.error` line per index it refuses (see `logIndexFailures`). The admin model has no sparse `newEmailTmp` index, because no flow reads the admin collection by it. Used by `infoUserAdminForLogin` and `updateAdminLoginStats` to read/write admin login state.

`login.password` and `account.email.hash` are `select: false`, and the schema's `toJSON` deletes the same two paths (the model has no reset slot). A query that needs one names it; `infoUserAdminForLogin` lists `login.password` in its projection. `toObject` is unchanged. Same limits as `UserBase`: a select of the parent object, `aggregate`, `populate`, the raw driver and `doc.get(...)` are not covered; see [`UserBase`](./graphql-models.md#userbase).

## `graphQL/schema/context/`

Koa context shape interfaces used to type internal handlers.

### `IContextLog`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IContextLog {
	method: string
	url: string
	state: { user: { id: string } }
	request: { body?: { operationName: string } }
	status: number
}
```

Minimal shape of a Koa `ctx` needed to log a request (method, URL, authenticated user id, GraphQL operation name, response status).

### `IContextVerifyEmail`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IContextVerifyEmail {
	params: { email: string; hash: string }
	redirect(value: string): void
}
```

Shape of the Koa `ctx` for the email-verification route: route params (`email`, `hash`) plus the `redirect` method used to send the browser to `EMAIL_CHECK_LINK` (or a success page) once the `handleIf*` chain and `enableEmailAccess` have run.

## `graphQL/schema/mutations/` — login-check pipeline

Internal building blocks consumed by the public login mutations (`loginRememberme`, `login4Ever`, `loginAdmin`). All Mongo-writing functions here take a `mongoose.ClientSession` and are meant to run inside the caller's `session.withTransaction(...)`.

### `_buildLoginStatsUpdate`

**Import:** _internal — not exported_

**Signature:**
```ts
import { ILoginSetPaths } from '@lib/db/login/ILoginSetPaths.mjs'
import { ILoginUnsetPaths } from '@lib/db/login/ILoginUnsetPaths.mjs'

export function _buildLoginStatsUpdate(lastLogin: null | Date, rememberMe: boolean)
```

Pure helper that builds the `$set`/`$unset` payload shared by `updateAdminLoginStats` and `updateLoginStatsRememberme`. Always sets `login.lastLogin` to `new Date()`. Sets `login.firstLogin` to the same timestamp only when `lastLogin === null` (i.e. this is the user's first login). Sets `account.rememberMe = true` when `rememberMe` is truthy, otherwise adds `account.rememberMe` to `$unset` (value `1`) to remove the field entirely.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| lastLogin | null \| Date | The user's previously recorded last-login date, or `null` if this is their first login |
| rememberMe | boolean | Whether the "remember me" flag should be persisted |

**Returns:** `{ dbSet: ILoginSetPaths, dbUnset: ILoginUnsetPaths }` — ready to spread into a Mongoose `updateOne`'s `$set`/`$unset`. Both are the public dotted-key types (`docs/code/lib-db.md`), so the helper needs no `@ts-expect-error` for its `'login.lastLogin'`-style keys.

### `_finalizeLoginCheck`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface ILoginUserShape {
	_id: Types.ObjectId
	login: { password: string; lastLogin?: Date }
	account: { email: { valid: boolean }; disabled?: boolean; deleted?: boolean }
}

export async function _finalizeLoginCheck(user: ILoginUserShape, uEmail: string, password: string)
```

Shared authorization logic for both the regular and admin login mutations, called after the user row has been fetched. Checks, in order: (1) `user.account.email.valid` — must be `true`; (2) `compareHashAsync(password, user.login.password)` — must match; (3) `user.account.deleted` — must be falsy; (4) `user.account.disabled` — must be falsy (and if disabled, first sends an "account disabled" notice via `new SocketLabsLib().accountDisabled(uEmail)`). Every failure path throws the **same** `throwForbiddenError()` (403) regardless of which check failed, so a caller cannot distinguish "wrong password" from "unverified email" from "disabled account" by status alone — this is intentional (timing/enumeration protection, same spirit as the `signUp` 409-vs-privacy tradeoff documented in `CLAUDE.md`).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| user | ILoginUserShape | The fetched user projection (from `infoUserForLogin` or `infoUserAdminForLogin`) |
| uEmail | string | The email used to attempt login (used only for the disabled-account notification) |
| password | string | Plaintext password submitted by the caller |

**Returns:** `Promise<{ userId: Types.ObjectId, lastLogin: Date | null }>` — `userId` is `user._id`; `lastLogin` is `user.login.lastLogin ?? null`.

**Throws:** `throwForbiddenError()` (403) — if the email is unverified, the password doesn't match, the account is deleted, or the account is disabled.

### `infoUserForLogin`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function infoUserForLogin(email: string, session: ClientSession): Promise<IInfoUserForLogin>
```

Fetches the minimal login-check projection (`_id`, `login.password`, `login.lastLogin`, `account.email.valid`, `account.deleted`, `account.disabled`) from `UserBase` by `login.email`, inside `session`. `login.password` is `select: false` in the schema, so it is in the row only because the projection names it.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Email to look up (`login.email`) |
| session | ClientSession | Mongoose session the read participates in |

**Returns:** `Promise<IInfoUserForLogin>` (type imported from `@models/MongoDB/UserBase.mjs`).

**Throws:** `throwUnauthorizedError()` (401) — if no user matches `email`.

### `infoUserAdminForLogin`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function infoUserAdminForLogin(email: string, session: ClientSession): Promise<IInfoUserAdminForLogin>
```

Same projection/behavior as `infoUserForLogin`, but reads from `UserAdminKoaUtils` (the `userAdmin` collection) for the admin login flow.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Email to look up (`login.email`) |
| session | ClientSession | Mongoose session the read participates in |

**Returns:** `Promise<IInfoUserAdminForLogin>`.

**Throws:** `throwUnauthorizedError()` (401) — if no admin user matches `email`.

### `infoUserForLoginSQL`

**Import:** _internal — not exported_

**Signature:**
```ts
export type InfoUserForLoginSQL = { id: number; password: string; valid: boolean; deleted: boolean; disabled: boolean }

export async function infoUserForLoginSQL(email: string): Promise<InfoUserForLoginSQL>
```

MariaDB/SQL equivalent of `infoUserForLogin`: runs `SELECT id, password, valid, deleted, disabled FROM user WHERE email=:email` via `sequelize.query` with a parameterized `:email` replacement (safe from SQL injection).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Email to look up |

**Returns:** `Promise<InfoUserForLoginSQL>` — the first matching row.

**Throws:** `throwErrorWrongUserInput("L'utente non esiste")` (Italian: "the user does not exist") — if the query returns zero rows.

### `checkUserLoginAuthorization`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function checkUserLoginAuthorization(uEmail: string, password: string, session: ClientSession)
```

Orchestrates the regular (non-admin) login check: `infoUserForLogin(uEmail, session)` then `_finalizeLoginCheck(user, uEmail, password)`. Delegates all validation/throw behavior to those two.

**Returns:** `Promise<{ userId: Types.ObjectId, lastLogin: Date | null }>` (see `_finalizeLoginCheck`).

**Throws:** `throwUnauthorizedError()` (via `infoUserForLogin`) or `throwForbiddenError()` (via `_finalizeLoginCheck`).

### `checkUserAdminLoginAuthorization`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function checkUserAdminLoginAuthorization(uEmail: string, password: string, session: ClientSession)
```

Admin equivalent of `checkUserLoginAuthorization`: `infoUserAdminForLogin(uEmail, session)` then `_finalizeLoginCheck(user, uEmail, password)`.

**Returns:** `Promise<{ userId: Types.ObjectId, lastLogin: Date | null }>`.

**Throws:** `throwUnauthorizedError()` or `throwForbiddenError()` (same as above, against the `userAdmin` collection).

### `setLastLoginSQL`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function setLastLoginSQL(id: number): Promise<boolean>
```

MariaDB equivalent of the Mongo `updateLoginStats*` helpers: runs `UPDATE user SET lastlogin = :timestamp WHERE id = :id` (timestamp formatted `YYYY-MM-DD HH:MM:SS`) via `sequelize.query` with `id`/`timestamp` passed as `replacements`. On success returns `true`; on any thrown error, captures it via `Sentry.captureException` and returns `false` — **the error is swallowed, not rethrown**, so callers must check the boolean return rather than relying on a catch.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| id | number | Numeric user id (SQL row) |

**Returns:** `Promise<boolean>` — `true` on success, `false` on any DB error (logged to Sentry, not thrown).

**Notes:** Same parameterized-`replacements` pattern as `infoUserForLoginSQL`: the query is built with named placeholders (`UPDATE user SET lastlogin = :timestamp WHERE id = :id`) and `id`/`timestamp` are passed via `sequelize.query`'s `replacements` object, never interpolated into the SQL string.

### `issueLoginSession`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function issueLoginSession(ctx: IContextLogin, userId: Types.ObjectId, stamp: string): Promise<string>
```

Creates the login session of an authenticated user and returns its access token: generates an access token and a refresh token (uuid v4 each) and an `accessTokenExpiry()` (1800 to 5459 seconds), stores them with `setRedisLoginSession(userId, { accessToken, accTokenExp, refreshToken, stamp })`, then sets the refresh cookie with `setLoginCookies(ctx, refreshToken)` (named by `REFRESH_COOKIE_HOST_PREFIX`: `refresh_token`, or `__Host-refresh_token`, see `lib-core.md`). A bad value of that variable throws a plain `Error` first, before the first Redis write (`refreshCookieMode()` is called at the top), so no session is stored with no cookie. `stamp` is the user's mark as the login transaction read it (`ensureLoginStamp`), taken from the last run of the transaction callback. Both hashes carry it. Never read the mark again here: a revoke that landed after the transaction read it must leave this session stamped with the older mark, dead at its first use. The cookie is set only after the Redis write succeeded; a failed write throws `throwInternalError()` (see `setRedisLoginSession`) and sets no cookie. `loginRememberme`, `login4Ever` and `loginAdmin` call it once per login, **after** their transaction has committed. The MongoDB driver re-runs a `withTransaction` callback when the commit fails with a `TransientTransactionError`, so a session created inside the callback would be created once per run: one token pair and one `Set-Cookie` header each, with the earlier Redis keys left behind, and a commit that finally failed would still leave a live session and a cookie behind a `500`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| ctx | IContextLogin | The Koa context; `cookies.set` is used, and `request.header.cookie` when there is one (`setLoginCookies`, under `REFRESH_COOKIE_HOST_PREFIX=migrate`) |
| userId | Types.ObjectId | The authenticated user's Mongo `_id` |
| stamp | string | The user's mark, from `ensureLoginStamp` |

**Returns:** `Promise<string>` — the new access token.

**Throws:** `throwInternalError()` — when `setRedisLoginSession` fails. A plain `Error` that names `REFRESH_COOKIE_HOST_PREFIX` when the variable holds an unknown value, before anything is written.

### `setRedisLoginSession`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function setRedisLoginSession(
	id: Types.ObjectId,
	tokens: { accessToken: string; accTokenExp: number; refreshToken: string; stamp: string }
): Promise<void>
```

Writes both halves of a login session into Redis. Builds `keyAccess = ${prefix}access:${accessToken}` and `keyRefresh = ${prefix}refresh:${refreshToken}`, where `prefix` is `redisKeyPrefix()` (read before the `try`: an unset `REDIS_KEY` throws a plain `Error` that names it, before any key is built), then writes `{ id, stamp }` under `keyAccess` with `EXPIRE accTokenExp` (seconds) and `{ id, stamp, access: accessToken }` under `keyRefresh` with `EXPIRE REFRESH_TOKEN_EXPIRY` (imported from `@lib/tokens.mjs`). Each key goes through [`storeRedisSessionKey`](#storeredissessionkey), so its hash and its TTL are one `MULTI`/`EXEC`; the two keys are written in parallel. The `access` field of the refresh hash is the link from a refresh session to the access token issued with it: `logout` reads it to revoke that token, and `refresh` writes it again at each rotation. If any step throws, the original error is reported to Sentry first, then **both** keys are deleted (best effort: a cleanup `del` that fails is ignored and cannot replace the original error) before re-throwing `throwInternalError()`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| id | Types.ObjectId | The logged-in user's Mongo `_id` |
| tokens.accessToken | string | The newly generated access token (uuid) |
| tokens.accTokenExp | number | Access-token TTL in seconds (1800 to 5459, the jittered value from `accessTokenExpiry()`) |
| tokens.refreshToken | string | The newly generated refresh token (uuid) |
| tokens.stamp | string | The user's mark, written as the field `stamp` of both hashes |

**Returns:** `Promise<void>`.

**Throws:** `throwInternalError()` — if either `MULTI`/`EXEC` write fails; both Redis keys are deleted first.

**Notes:** Confirms the `${REDIS_KEY}access:<uuid>` / `${REDIS_KEY}refresh:<uuid>` key convention from the agent rule file; calls `loadEnv()` at module load (`dotenv.config()` when `dotenv` is installed) to ensure `process.env.REDIS_KEY` is populated.

### `storeRedisSessionKey`

**Import:** _internal — not exported_

**Signature:**
```ts
export function storeRedisSessionKey(key: string, data: Record<string, string>, ttlSeconds: number)
```

Writes one session hash and its TTL as a single transaction: `redisClient.multi(key).hSet(key, data).expire(key, ttlSeconds).exec()`, under the `REDIS_COMMAND_TIMEOUT` deadline (`withRedisDeadline`, below): when Redis does not answer in time the promise rejects with `Redis did not answer in <n> ms`. A hash can therefore never exist without its expiry: a dropped connection or a killed process between two separate `hSet` and `expire` commands used to leave `access:<uuid>` / `refresh:<uuid>` with no TTL for good, outside `volatile-*` eviction. One call per key, because on a Redis cluster the two session keys sit in different slots and cannot share a transaction; the key is also passed to `multi()` as the routing argument of the cluster client (the single-node client ignores it). Returns the promise of `exec()`, which rejects if the connection fails or any command of the transaction answers an error (node-redis `MultiErrorReply`). **Redis requirement:** the Redis user, and any proxy in front of Redis, must be allowed to run `MULTI` and `EXEC`. Without them `exec()` rejects, so every login (`setRedisLoginSession`) and every `refresh` answers `500`, with no fallback; only `logout` falls back to a plain `DEL` (see [`deleteRefreshSession`](#deleterefreshsession)). Every value of `data` must already be a string: from the npm client package `redis` (node-redis) 4.2 on (5.x and 6.x included) only numbers are stringified and the encoder throws a `TypeError` for anything else, an `ObjectId` included (node-redis 4.0 and 4.1 called `toString()` on every value, so they never failed), so callers convert first (`setRedisLoginSession` does `id.toString()`, `refresh` stringifies every field).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| key | string | The full Redis key, `REDIS_KEY` prefix included |
| data | Record<string, string> | The hash fields, every value a string |
| ttlSeconds | number | TTL in seconds, set in the same transaction |

**Returns:** the promise of the `exec()` call.

**Used by:** `setRedisLoginSession` (login) and `refresh`.

### `deleteRefreshSession`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function deleteRefreshSession(refreshKey: string): Promise<unknown>
```

Deletes a refresh session hash and returns the value of its `access` field, the access token issued with it. One `MULTI`: `redisClient.multi(refreshKey).hGet(refreshKey, 'access').del(refreshKey).exec()`, so the field is read before the hash goes. The access lookup is optional, revoking the refresh session is not: if the `MULTI` is refused (a Redis ACL user that may not run `MULTI`, `EXEC` or `HGET`, or a proxy without transaction support), `exec()` rejects, the error is reported to Sentry and the hash is deleted with a plain `redisClient.del(refreshKey)`, as `logout` did before it read the `access` field. What the server ran before the rejection depends on the refusal: if `HGET` is refused, `EXEC` answers `EXECABORT` and nothing in the transaction runs; if `MULTI` itself is refused, no transaction is open, so the `HGET` and the `DEL` run at once, un-queued, and `EXEC` then fails (the plain `DEL` finds the key already gone and answers 0); if `EXEC` is refused, the transaction is discarded whole, and the plain `DEL` ends the session (it answers 1). A missing `HGET` reaches this function only behind a guard that does not call `HGET`: the refresh guard `authenticatedAuthorizationHandler`. `authenticatedLogoutHandler` runs an `HGET` of its own (the refresh hash, then the access token sent), so a user without `HGET` is refused there with `NOPERM` and `logout` never runs. Either way the result is `undefined` (the `HGET` reply, if it ran, is discarded with the rejected `exec()`), so the access token that hash named stays valid until its own TTL. The `MULTI` runs under the `REDIS_COMMAND_TIMEOUT` deadline (`withRedisDeadline`): one that does not answer in time takes the same road as a refused one, the plain `del`, so a hung Redis can make this wait up to the deadline plus the plain `del`, which has no bound on its reply (the client's timeout covers only the wait before the write). The reply is Redis data, not a trusted value: the caller has to validate it (`logout` accepts a v4 uuid only) before it becomes a key.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| refreshKey | string | The full Redis key, `REDIS_KEY` prefix included; also the routing argument of the cluster client |

**Returns:** `Promise<unknown>` — the `access` field (a string, or `null` when the field is absent) when the `MULTI` ran, `undefined` after the fallback.

**Throws:** nothing of its own. It rejects only when the fallback `del` rejects too; `logout` swallows that and reports it to Sentry. It does not read `REDIS_KEY` itself: the caller passes the full key (`logout` reads `REDIS_KEY` before its `try`, so an unset variable never reaches this function).

**Used by:** `logout`.

### `ensureLoginStamp`

**Import:** _internal — not exported_ (`src/private/graphQL/schema/mutations/ensureLoginStamp.mts`)

**Signature:**
```ts
export async function ensureLoginStamp(userId: Types.ObjectId): Promise<string>
```

The user's mark for a login, ensured under a deadline: `withDeadline(ensureUserStamp(userId), 3000, 'Redis stamp read timed out')`. The three login resolvers call it inside the Mongo transaction, after the credentials were checked and before the `lastLogin` write. Redis is not left to wait for ever while the transaction is open, and no write lock is held yet. A failure or a timeout rejects, so the login answers `500` and writes no stats, no session and no cookie. A seed mark may be left: by a Redis user without `MULTI`, whose `SETNX` and `EXPIRE` run un-queued, or by a chain that runs after the deadline. It is harmless: the mark is only a seed. The callback can run more than once, and each run calls it again. The deadline does not stop the command; a late ensure (`SETNX`, `EXPIRE`, `GET`) only seeds a mark or renews its TTL, and a late revoke only ends sessions, so none of them revives a session.

**Parameters:** `userId` (`Types.ObjectId`), the account that is logging in. **Returns:** `Promise<string>`, the current mark.

### `readRefreshState`

**Import:** _internal — not exported_ (`src/private/graphQL/schema/mutations/readRefreshState.mts`)

**Signature:**
```ts
export function readRefreshState(ctx: IContextRefresh): { oldRefresh: string; userId: string; stamp: string }
```

The 499 check of the `refresh` resolver, moved out to keep `refresh.resolve` inside the complexity and 50-line caps. Throws `throwRefreshTokenRequired()` (499) unless `ctx.state.user` exists, `refreshToken` is a non-empty string, `id` is an ObjectId or a string whose text is exactly 24 hexadecimal digits (any case), and `stamp` is a non-empty string. The id is read structurally and `toString()` is never called, here or later in `refresh` (the access hash is built from a copy of `ctx.state.user` that leaves `id` out of the stringification, and `id` comes from the text returned here): a string is taken as it is, anything with a `toHexString()` method is read through it, and the text is lower-cased and tested against `/^[0-9a-f]{24}$/`; `0`, `false`, `{}`, `[]`, `''`, a string of 23 or 25 digits, an object whose `toHexString()` returns `zz` or something that is not a string, all get the 499. The pattern is written out in this file, with no `mongoose` import, so that `refresh` does not add `mongoose` to its runtime reach in `peer-reach.json`. Returns the key of the session being rotated, the user id as 24 lower-case hex digits (which `refresh` writes into both new hashes), and the stamp the successor inherits. Of this package's middleware only `authenticatedAuthorizationHandler` sets all three. A missing or empty `stamp` gets the same 499: a successor without a stamp would be a legacy session, valid again after a revoke.

### `updateAdminLoginStats`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function updateAdminLoginStats(id: Types.ObjectId, lastLogin: null | Date, rememberMe: boolean, session: ClientSession)
```

Applies `_buildLoginStatsUpdate(lastLogin, rememberMe)`'s `$set`/`$unset` to `UserAdminKoaUtils` via `updateOne({ _id: id }, ..., { session, runValidators: true })`.

**Returns:** `Promise<void>`.

### `updateLoginStats4ever`

**Import:** _internal — not exported_

**Signature:**
```ts
import { ILoginSetPaths } from '@lib/db/login/ILoginSetPaths.mjs'

export async function updateLoginStats4ever(id: Types.ObjectId, lastLogin: null | Date, session: ClientSession)
```

Login-stats updater for the "log in forever" (`login4Ever`) flow against `UserBase`. Always sets `login.lastLogin`; sets `login.firstLogin` too when `lastLogin === null` (the `$set` payload is typed `ILoginSetPaths`). Unlike `updateLoginStatsRememberme`/`updateAdminLoginStats`, it has **no `rememberMe` handling** — it does not touch `account.rememberMe` at all, since the "4ever" flow has no remember-me toggle.

**Returns:** `Promise<void>`.

### `updateLoginStatsRememberme`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function updateLoginStatsRememberme(id: Types.ObjectId, lastLogin: null | Date, rememberMe: boolean, session: ClientSession)
```

Applies `_buildLoginStatsUpdate(lastLogin, rememberMe)`'s `$set`/`$unset` to `UserBase` via `updateOne({ _id: id }, ..., { session, runValidators: true })`. Mirrors `updateAdminLoginStats` but against the regular user collection.

**Returns:** `Promise<void>`.

### `readSignUpState`

**Import:** _internal — not exported_ (`src/private/graphQL/schema/mutations/readSignUpState.mts`)

```ts
export interface ISignUpState { valid: unknown; disabled: unknown; deleted: unknown }

export async function readSignUpState(uEmail: string, session: ClientSession): Promise<ISignUpState | null>
```

The reader `signUp` uses for an address that may already be registered, in the transaction. A `.lean()` `findOne` by `login.email` with a projection of exactly `account.email.valid`, `account.disabled` and `account.deleted` (built from `DEFAULT_VERIFY_EMAIL_PATHS`), so it needs none of the `select: false` secrets. It returns `null` when no row holds the address, otherwise the three values **raw**: a lean read bypasses Mongoose casting, so an un-migrated string `'false'` is a truthy string here, as in every other reader of the flags, and `signUp` never coerces it. A missing parent (`account`, `account.email`) reads as `undefined`. The public `userExist` keeps its signature and its `boolean` answer; this is a separate private reader so that `signUp` can tell a confirmed or flagged row from a plain unconfirmed one.

## `lib/access/Constants`

**Import:** _internal — not exported_ (both).

| Name | Value | Description |
|---|---|---|
| `SALT_ROUNDS` | `14` | Bcrypt cost factor used by the access flow. Matches the intentional `SALT_ROUNDS=14` referenced in `CLAUDE.md` — do not lower it. |
| `EMAIL_CHECK_LINK` | `'/x/email-check'` | Redirect path baked into the `.message` of every `Error` thrown by the guard chain below — `handleBadDB` included, which threw a hardcoded `/x/error` through 5.6.1 (consumed by the `routerVerifyEmail` Koa router as a redirect target, not surfaced as a GraphQL error). One target for every rejection is what keeps the route from answering differently for a known and an unknown address. |
| `MAX_PENDING_ROWS` | `100` | Most rows `emailChangeHashVerify` examines for one pending address. One row more is read, to tell "exactly 100" from "more than 100". Used by `findPendingChangeRow` and by `findOwnerBeyondCap`. |
| `MAX_WRONG_HASH_MAILS` | `5` | Most wrong-hash mails one registration or email change gets: a mail is sent only while the strike this attempt makes (`requestTimes + 1`) is at most this. Shared by `handleIfHashBad` and the email-change handlers. It limits mail only: no count of wrong hashes disposes of anything. |

## `lib/access/db/` — email-verification & reset-password DB writes

All internal. Since 5.3.0 every one of them is a **factory** — `createXxx(model, paths)` returns the bound helper — plus a `UserBase`-bound default built with `DEFAULT_RESET_PWD_PATHS` / `DEFAULT_VERIFY_EMAIL_PATHS` from `@lib/access/accessPaths.mjs`. The signatures below are those of the *bound* helpers, which is what every existing caller imports; the paths quoted are the defaults. Four bound helpers are **default exports** — `confirmNewEmail`, `deleteUserByEmail`, `removeResetReq`, and `updatePassword` (defined in `updatePasswordDb.mts`, where file name and export name differ); the rest are named exports. Each module also exports a `T*` alias (`TGetResetPwd`, `TSaveResetReq`, …) so the resolvers can take the helper as a typed dependency.

The public entry point for binding them to another model is [`createResetPwdFlow` / `createVerifyEmailFlow`](./lib-access.md); do not build a second set of bindings by hand.

Reads walk the configured dotted paths out of the `.lean()` documents with `readPath`, writes build their `$unset` payloads with `buildUnset`, and projections are assembled with `buildProjection` — all three in `lib/access/pathTools.mts`:

| Symbol | Signature | Description |
|---|---|---|
| `readPath` | `(source: unknown, path: string) => unknown` | Walks a dotted path. Any missing or non-object link yields `undefined` rather than throwing, so the callers' `typeof x === 'undefined'` guards read a wrong path exactly like a projection that left the field out. Falsy stored values (`false`, `0`) are preserved. |
| `buildUnset` | `(paths: readonly string[]) => Record<string, ''>` | Maps each path to `''`, the value Mongo's `$unset` expects. The list is always the caller's `*Clear` list, never derived from the fields that were written. |
| `buildProjection` | `(paths: readonly string[]) => string` | Joins the paths into a `.select()` string, always prefixed with `_id`. |


| Symbol | Signature | Description |
|---|---|---|
| `createAbandonUser` (`abandonUser.mts`) | `({ model, paths, mode, deletedValue }: ICreateAbandonUserArgs) => TDeleteUserByEmail` | Factory only — no bound default, since the default policy *is* `deleteUserByEmail`. Picks the writer the disposal guard runs: `mode: 'delete'` returns `createDeleteUserByEmail(model, paths)`; `'soft-delete'` returns a writer doing `updateOne({ [paths.email]: email }, { $set: { [paths.deleted]: value } }, { runValidators: true })`, where `value` is `deletedValue` — called if it is a function, so a timestamp column gets the time of its own write — defaulting to `true`; `'keep'` returns a no-op resolving `undefined`. The writer takes an optional second argument `reason?: TAbandonReason` (the guard passes `'expired'`; `'strikes'` is a kept member that nothing passes any more, and is treated as `'expired'`); both `'delete'` and `'soft-delete'` build their filter through [`buildAbandonFilter`](#buildabandonfilter) from it, so a guard only disposes of a row that still matches what it judged. Nothing is `$unset` alongside the tombstone: derived unset lists break a required-members subdocument, which is `verifyClear`'s whole reason for being caller-supplied. Reached from [`createVerifyEmailFlow`](./lib-access.md)'s `onAbandon`. |
| `buildAbandonFilter` (`abandonFilter.mts`) | `(paths: IVerifyEmailPaths, email: string, reason: TAbandonReason \| undefined) => Record<string, unknown>` | The filter the default disposal writers run. With no `reason` (a direct `flow.deleteUserByEmail(email)` call) it is `{ [paths.email]: email }`, as it always was. With any reason (`'expired'`, and `'strikes'`, which is treated as `'expired'`) it adds `[paths.valid]: { $ne: true }` and `[paths.dateLastReq]: { $lt: <3 days ago> }`, the test `handleIfMoreThan3DaysPassed` makes. There is no filter on the strike counter: a wrong hash never disposes of a row. A guard decides from a snapshot it read before the write, so a row re-armed (`setEmailHash` resets the counter and the date), re-created or activated in between no longer matches and is not disposed of by a decision made about its predecessor. The operators are wrapped in `mongoose.trusted()`: `MongoDBConnect` turns on `sanitizeFilter`, which would otherwise rewrite `{ $ne: true }` into `{ $eq: { $ne: true } }`, a filter that matches nothing, and no abandoned row would ever be disposed of. |
| `guardCustomWriter` (`abandonUser.mts`) | `(writer: TDeleteUserByEmail, paths: IVerifyEmailPaths) => TDeleteUserByEmail` | Wraps the `deleteUserByEmail` a consumer passes to `createVerifyEmailFlow`. Each call of the wrapper `(email, reason)` calls the consumer's writer as `writer(email, reason, buildAbandonFilter(paths, email, reason))`: the third argument is the object the built-in writers pass to `deleteOne` / `updateOne` for that address and reason (the address alone when `reason` is `undefined`), built again at each call, operators wrapped in `mongoose.trusted()`. A third argument of the caller of the wrapper is dropped, never passed on, so a caller cannot widen the filter. It returns what the writer returns, so a rejection reaches the guard as before. The wrapper is the one writer the flow builds: the guards run it and `flow.deleteUserByEmail` returns it, not the consumer's function. The package cannot make the consumer's function use the filter: a writer that ignores it still disposes of whatever it builds itself, by address, as it did before the argument existed. |
| `confirmNewEmail` (default) | `(_id: ObjectId, email: string) => Promise<...>` | Finalizes an email-change: `$set`s `login.email` to the new address and `$unset`s every path in `emailChangeClear` — by default `account.email.hash`/`dateLastReq`/`requestTimes`/`newEmailTmp`. |
| `deleteUserByEmail` (default) | `(email: string, reason?: TAbandonReason, filter?: Record<string, unknown>) => Promise<void>` | Deletes the user document matching the filter [`buildAbandonFilter`](#buildabandonfilter) builds: `login.email` alone when called without a `reason`, plus the unverified-and-still-expired conditions when the guard passes `'expired'`. Called without a `reason`, it reports `deletedCount === 0` to Sentry (`captureMessage('[deleteUserByEmail] no document matched …', 'warning')`); called with one, matching nothing is the expected outcome of a row that changed under the guard, so nothing is reported. Either way it resolves — a guard's redirect must not depend on the delete having matched. `TDeleteUserByEmail` is `(email: string, reason?: TAbandonReason, filter?: Record<string, unknown>) => Promise<void>`: a writer you supply that takes only the address, or the address and the reason, keeps working. The built-in writers take no third argument and build their own filter; the third argument is filled only for a writer a consumer passes to `createVerifyEmailFlow` (see the `guardCustomWriter` row). `filter` is typed optional only because the type is shared with direct calls of the built-in writers; the flow always passes it, and a writer of yours must throw when it is `undefined`, because a bare `deleteOne(undefined)` deletes the first row of the collection. The filter protects only the write it is passed to: delete the row with it first and cascade only when that delete matched (`docs/code/lib-access.md`). |
| `enableEmailAccess` | `(_id: ObjectId, email: string) => Promise<void>` | Sets `account.email.valid = true`, `$unset`s every path in `verifyClear` — by default `hash`/`dateLastReq`/`requestTimes` — with `runValidators: true`, then sends the welcome email through its mailer. The write is conditional: its filter is `{ _id, [paths.valid]: { $ne: true } }` (the operator `mongoose.trusted()`, see [`buildAbandonFilter`](#buildabandonfilter)), and its result is read. When `matchedCount !== 1` — another request with the same valid link activated the row first, or the row was removed between the guard chain's read and this write — it throws `Error(EMAIL_CHECK_LINK)` before any mail, so the router redirects as for any other refused link and only the request that flipped the flag sends the welcome. The send happens after the update has committed, so a welcome that rejects or throws (for example `sendWelcome` rejecting with the 500 because `APP_DOMAIN` is not an absolute `http(s)` URL) is reported to Sentry (`captureException`) and swallowed: the function still resolves, `routerVerifyEmail` still redirects to `/x/registration-done`, and only the welcome mail is lost. An error from the `updateOne` itself still rejects. `createEnableEmailAccess(model, paths, mailer)` takes the mailer as a third parameter (`IVerifyEmailMailer`, [`verifyEmailMailer`](./lib-access.md#verifyemailmailer)); the bound default passes `defaultVerifyEmailMailer`, i.e. SocketLabs. This is the `enableEmailAccess` step in the `routerVerifyEmail` auth-flow cheat sheet. |
| `getResetPwd` | `(session: ClientSession, email: string) => Promise<{ _id, resetDateReq, resetHash, name } \| null>` | Looks up password-reset state (`account.resetDateReq`, `account.resetHash`, `personalData.name`, plus the `account.deleted` / `account.disabled` flags) via a `.lean()` read. Returns `null` for a deleted or disabled account — the same answer an unknown address gets, so `resetPwd` sends nothing and still returns `true`, and `updatePassword` answers the same `403`. The flags are read raw, as in `assertVerifyEmailAllowed`: `.lean()` bypasses Mongoose casting, so an un-migrated `'false'` is a truthy string and blocks the reset (the fix is `scripts/migrate-account-disabled-to-boolean.mjs` (not in the npm package: take it at tag `v12.0.0` or later, see [graphql-models.md](./graphql-models.md)), not a coercion here). `resetHash` is populated only when `resetDateReq` is defined **and** the stored hash is a **non-empty** string; any other case yields `null`, never a coerced value and never a fallback to `account.email.hash`. A stored `''` is no secret, and [`matchesStoredToken`](#matchesstoredtoken) already refuses it by shape (it is neither a 50-character raw token nor a 43-character digest); the non-empty check here is defence in depth for a consumer's injected reader, which can hand the compare a record this reader would have mapped to `null`. The "reset pending, hash gone" orphan state must fail closed. Returns `null` if no user matches. Note that `resetHash === null` is the ordinary state for any account that has simply never requested a reset, not an error condition — `updatePassword` therefore answers it with the same `403` it gives an unknown address (a `500` there was an enumeration oracle, fixed after 5.1.1) and reports to Sentry only a record where a reset is pending but its hash is unusable (see [`assertResetAllowed`](#assertresetallowed)). |
| `incReqTimes` | `(_id: ObjectId) => Promise<UpdateWriteOpResult>` | `$inc`s `account.email.requestTimes` by 1 (`runValidators: true`). |
| `removeResetReq` (default) | `(session: ClientSession, email: string) => Promise<UpdateWriteOpResult>` | `$unset`s every path in the flow's `resetClear` list, by `email` — by default `account.resetDateReq`/`account.resetHash`, and nothing under `account.email.`. The list is **caller-supplied, not derived** from the pair `saveResetReq` writes: a layout holding the request in one required-members subdocument can only be cleared by unsetting the container, since unsetting a member leaves a document that fails validation and the write is rejected. Passes **no** options object: an email matching no document is a no-op. It used to pass `{ upsert: true }`, which inserted a row keyed by `login.email` instead, and since `updateOne` runs no validators that row satisfied none of the schema's required fields. |
| `saveResetReq` | `(session: ClientSession, _id: Types.ObjectId, now: Date, hash: string) => Promise<void>` | `$set`s `account.resetDateReq = now` and `account.resetHash = tokenDigest(hash)` (`runValidators: true`); `hash` is the raw token that goes into the mail, the row stores only its digest. Never writes `account.email.hash`: that slot belongs to the verification flows, and clobbering it here broke pending activation links. Catches errors and rethrows via `throwMongoDBErrors(e)`, the caught value as it is. |
| `setEmailHash` | `(session: ClientSession, userId: Types.ObjectId) => Promise<string>` | Generates a token via `emailHash()`, `$set`s `account.email.hash` to `tokenDigest(token)`, resets `account.email.requestTimes = 1`, sets `account.email.dateLastReq = now` (`runValidators: true`); returns the generated raw token, the only copy, for the mail. `updateOne` rejects on a driver or validator error, so a returned hash means the write was accepted; a `userId` that matches no document is not an error and the hash is still returned. |
| `updatePassword` (default, file `updatePasswordDb.mts`) | `(session: ClientSession, _id: mongoose.Types.ObjectId, password: string) => Promise<UpdateWriteOpResult>` | Hashes `password` via `hash(password, SALT_ROUNDS)` and `$set`s `login.password` and, in the same `$set`, `paths.valid` (default `account.email.valid`) to `true` (`runValidators: true`): the reset link proves the inbox, so a reset also verifies the address. `paths.valid` of `undefined` writes the password only. It never writes the activation slot (`account.email.hash`, `requestTimes`, `dateLastReq`). Note the default export is named `updatePassword`, not `updatePasswordDb` — the file name and the export name differ. Imported by the public mutation `updatePassword` (`src/graphQL/schema/mutations/updatePassword.mts`). |
| `userData4VerifyEmail` | `(uEmail: string) => Promise<user projection>` | `.lean()` read of `_id`, `account.email.hash/valid/dateLastReq/requestTimes`, `account.deleted/disabled` by `login.email` — the projection is built from the same path map the guard chain reads through, so a field cannot go missing from one and not the other. If no user matches, throws a plain `Error(EMAIL_CHECK_LINK)` (not a GraphQL error) and reports **nothing**: the route is unauthenticated and unthrottled, an unknown address is ordinary input (a typo, a scanner, a bot), and the `User <address> not exist` event it used to send let anyone spend the consumer's Sentry quota and plant text of their choosing in its monitoring data. A real fault on a real account is still reported, by `handleBadDB`. |

### `buildAbandonFilter`

**Import:** _internal — not exported_ (`src/private/lib/access/db/abandonFilter.mts`)

**Signature:**
```ts
export function buildAbandonFilter(
	paths: IVerifyEmailPaths,
	email: string,
	reason: TAbandonReason | undefined
): Record<string, unknown>
```

The filter the default disposal writers (`deleteUserByEmail`, and `abandonUser` in `'delete'` and `'soft-delete'` mode) pass to `deleteOne` / `updateOne`. Without a `reason` it is `{ [paths.email]: email }`. With a reason it adds `[paths.valid]: { $ne: true }` and `[paths.dateLastReq]: { $lt: <3 days ago> }` (the same date arithmetic as `handleIfMoreThan3DaysPassed`). Any reason other than `'expired'` is treated as `'expired'`: `'strikes'` is kept in `TAbandonReason` so that consumer code still compiles, but nothing passes it, and no filter tests the strike counter. A guard decides from a snapshot it read before the write, so a row re-armed, re-created or activated in between no longer matches and survives, while the guard still throws. The three operators are wrapped in `mongoose.trusted()` because `MongoDBConnect` turns on `sanitizeFilter` (see the table row above). Only `email` is request data, and it stays a plain string. A writer a consumer passes to `createVerifyEmailFlow` receives the same object, built for its call, as its third argument (`guardCustomWriter`).

The keys are computed (`paths.valid`, `paths.requestTimes`, …) and come from the `paths` map fixed when the flow is built. They are built here and handed to the model as one object, so the Semgrep rule `dynamic-filter-key`, which matches a computed key written inline in a model call, does not see them. The rule `dynamic-filter-key-helper` sees these two: it matches a computed key written at the top level of the object literal that a `return` hands back, or inside a spread of a ternary in that literal (`...(c ? { [k]: v } : {})`), when the `return` sits inside a named function (a declaration, a method, or a function bound to a `const` or a property; the name and the caller do not matter), so each of the two `return` statements here carries a `nosemgrep` comment that says where the keys come from. It does not match a returned conditional (`return c ? { [k]: v } : {...}`), `Object.assign`, a spread of a literal (`...{ [k]: v }`), a spread of `c && {...}`, an object filled by index (`f[k] = v`) or built in a variable and returned by name, a computed key nested below the top level (`{ a: { [k]: v } }`), or a `return` outside any named function (a callback at module top level, an IIFE); a filter built in one of those shapes is not reported. A `nosemgrep` comment covers its whole statement, so a computed key added inside one of these two objects is not reported again: review any edit to this function by hand (`docs/security.md`, section 8).

## `lib/access/` — verification guard chain (`handleIf*`, `handleBadDB`)

`routerVerifyEmail` no longer calls these guards directly. It fetches the user via `userData4VerifyEmail`, then delegates the whole check to `assertVerifyEmailAllowed(user, email, hash)` (`src/private/lib/access/assertVerifyEmailAllowed.mts`), which is the function that actually calls the guards below in sequence — `handleIfEmailAlreadyValid`, `handleBadDB`, `handleIfHashBad`, `handleIfAccountDeleted`, `handleIfAccountDisabled`, `handleIfMoreThan3DaysPassed` — and returns the user's `_id` once every guard has passed. The router then calls `enableEmailAccess` on that id. On failure the guards all throw a plain `Error` whose `.message` is a redirect path (`EMAIL_CHECK_LINK = '/x/email-check'`, now `handleBadDB` included) rather than a `GraphQLError`; the router is expected to catch it and redirect using `e.message`. Maintainers adding a new guard must preserve this convention — including the target: a guard with its own redirect path tells an unauthenticated caller which branch it hit.

Every guard that mails does so through an injected `IVerifyEmailMailer` ([`verifyEmailMailer`](./lib-access.md#verifyemailmailer)) rather than constructing `SocketLabsLib` inline, and the bound defaults pass `defaultVerifyEmailMailer` — SocketLabs behind a **15-minute per-address, per-template debounce**. Three of these guards (`handleIfEmailAlreadyValid`, `handleIfAccountDeleted`, `handleIfAccountDisabled`) have no counter of their own and are reachable from an unauthenticated GET, so through 5.6.1 they mailed the address once per request.

**The mail is detached.** All five mailing guards send it through [`notify`](#notify) instead of awaiting it. Awaiting made an unknown address answer at once and a registered one wait for an HTTP send with a long timeout and retries, so the response time told an unauthenticated caller which addresses have an account (`resetPwd` closed the same oracle by not awaiting, and says so). The database writes stay awaited — the strike in `handleIfHashBad` and the disposal in `handleIfMoreThan3DaysPassed` — which leaves a residual gap of about one database write. The order is: already valid, bad database, hash, deleted, disabled, 3-day. The flag guards stay behind the hash check, so nobody without the link can make the package mail the "disabled" notice, and they sit in front of the only guard that still disposes of a row, so a deleted or disabled pending address is never freed by an expired link and a soft-deleted tombstone is not written and mailed again by every probe. What is left is the strike: a wrong hash on an unverified account, flagged or not, still writes the counter, and a right hash on an unverified, unflagged account with a link older than 3 days still writes the disposal. Only an unknown address, a verified one, and a flagged one reached with the right hash have no such write, so a caller timing requests closely can still tell an unverified account that is struck from an unknown address (the same order as the ~millisecond `resetPwd` accepts; see R6 in [security.md](../security.md)). What is gone is the mail provider's latency. A mailer that rejects, throws before it returns a promise, or never settles no longer changes the redirect either: a registered address used to answer `/x/error` while the provider was down and `/x/email-check` otherwise.

### `assertVerifyEmailAllowed`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IVerifyEmailUser {
	_id: Types.ObjectId
	account: {
		email: { hash?: string; valid: boolean; dateLastReq?: Date; requestTimes?: number }
		deleted?: boolean
		disabled?: boolean
	}
}

export interface IAssertVerifyEmailAllowedDeps {
	paths: IVerifyEmailPaths
	handleIfEmailAlreadyValid: THandleIfEmailAlreadyValid
	handleIfHashBad: THandleIfHashBad
	handleIfAccountDeleted: THandleIfAccountDeleted
	handleIfAccountDisabled: THandleIfAccountDisabled
	handleIfMoreThan3DaysPassed: THandleIfMoreThan3DaysPassed
}

export const createAssertVerifyEmailAllowed:
	(deps: IAssertVerifyEmailAllowedDeps) => (user: unknown, email: string, hash: string) => Promise<Types.ObjectId>

export const assertVerifyEmailAllowed: TAssertVerifyEmailAllowed   // UserBase-bound default
```

Runs every guard that must pass before an email-verification link is honored, in this order — already valid, bad database, hash, deleted, disabled, 3-day — against the projection `userData4VerifyEmail` returns. The flag guards (deleted, disabled) stay behind the hash check, so nobody without the link can make the package mail the "disabled" notice, and they come before the 3-day guard, the only one that still disposes of a row, so a flagged pending address is never freed by an expired link. `dbHash` passed to `handleIfHashBad` is always the value stored on the account (`paths.hash`, by default `account.email.hash`: the digest of the token, or the raw token of a link issued by 11.0.0 or earlier), never the one supplied in the URL. Enabling the account is deliberately not done here — the caller (`routerVerifyEmail`) does it on the returned id, so that irreversible side effect can't be reordered ahead of a guard.

Since 5.3.0 the document is read through `paths` with `readPath` rather than by fixed property access, and the guards that write to the database are injected — that is what lets the same chain serve any account layout. All five `handleIf*` guards are dependencies now: the mail-only ones used to be hard imports, each constructing its own SocketLabs client, so no caller could reach those branches without mailing for real. `handleBadDB` stays a direct import — it writes nothing and mails nobody. The guard order changed in 12.0.0 (see above); the values passed to each are unchanged. `IVerifyEmailUser` is still exported, now purely as documentation of the shape the default paths project; the parameter itself is typed `unknown`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| user | unknown | The projection returned by `userData4VerifyEmail`, read through `paths`. `IVerifyEmailUser` documents its shape under the default paths |
| email | string | The email from the verification URL |
| hash | string | The hash from the verification URL |

**Returns:** `Promise<Types.ObjectId>` — `user._id`, once every guard has passed.

**Throws:** Whatever the first failing guard throws (see the table below).

**Notes:** `user.account.deleted` and `user.account.disabled` are passed to the deleted and disabled guards **raw**. `userData4VerifyEmail` reads with `.lean()`, so Mongoose casting never runs and these are exactly what the driver found on disk. They are real booleans only once `scripts/migrate-account-disabled-to-boolean.mjs` (not in the npm package: take it at tag `v12.0.0` or later, see [graphql-models.md](./graphql-models.md)) has been through the database; on un-migrated rows a stored `'false'` is a truthy string and blocks the account. That is deliberate — the flags are not coerced here, because the fix belongs in the data.

| Symbol | Signature | Description |
|---|---|---|
| `handleBadDB` | `(requestTimes?: number, dateLastReq?: Date) => void` | Invariant guard: if either argument is `undefined` (a hash present without `requestTimes`/`dateLastReq` should never happen), logs via `Sentry.captureMessage('[handleBadDB] DB ERROR', 'error')` and throws `Error(EMAIL_CHECK_LINK)`. Through 5.6.1 it threw a hardcoded `'/x/error'` instead, which made a corrupt record on a **real** account distinguishable from an unknown address: the same URL answered `/x/error` for one and `/x/email-check` for the other, an account-existence oracle out of an unauthenticated GET. The distinction is kept in Sentry, where it belongs. |
| `handleIfAccountDeleted` | `(email: string, deleted: boolean = false) => Promise<void>` | If `deleted`, detaches `mailer.accountDisabled(email)` (see [`notify`](#notify)), then rejects with `Error(EMAIL_CHECK_LINK)`. `accountDisabled`, not a deleted-specific template — `SocketLabsLib` has none, and this is what it has always sent. |
| `handleIfAccountDisabled` | `(email: string, disabled: boolean = false) => Promise<void>` | Same pattern as `handleIfAccountDeleted`, gated on `disabled`. |
| `handleIfEmailAlreadyValid` | `(uEmail: string, valid: boolean) => Promise<void>` | If `valid`, detaches `mailer.emailAlreadyValid(uEmail)` (see [`notify`](#notify)), then rejects with `Error(EMAIL_CHECK_LINK)`. Ties into the `signUp` "already valid" email + 409 dual-path behavior documented in `CLAUDE.md`. |
| `handleIfHashBad` | `({ uId, uEmail, hash, requestTimes = 0, dbHash }: IHandleIfHashBadArgs) => Promise<void>` | Single destructured object argument (`IHandleIfHashBadArgs = { uId: mongoose.Types.ObjectId; uEmail: string; hash: string; requestTimes?: number | undefined; dbHash?: string | undefined }`). If `hash` does not match `dbHash` (through [`matchesStoredToken`](#matchesstoredtoken): a stored digest is compared with the digest of `hash`, a stored raw 50-character token is compared with `hash` itself, in constant time; an `undefined`, **empty** or any other `dbHash` never matches, so a stored `''` is no secret a link can supply by carrying `''`, and a stored digest sent back as `hash` is refused): increments the stored request counter via `incReqTimes(uId)` (awaited), then, only while the strike this attempt makes (`requestTimes + 1`) is at most `MAX_WRONG_HASH_MAILS` (5), detaches the wrong-hash notice (see [`notify`](#notify)): `mailer.wrongHashNotice(uEmail)` when the mailer has it, else `mailer.wrongHash(uEmail, strike)`; then throws `Error(EMAIL_CHECK_LINK)`. No number of wrong hashes disposes of the registration: the counter only measures. A `hash` that is not a string (a direct call; the route and the GraphQL argument pass strings) is a wrong hash too: this guard owns that case, because `prepareToken` would throw a `TypeError` for it. |
| `handleIfMoreThan3DaysPassed` | `(uEmail: string, dateLastReq: Date = new Date()) => Promise<void>` | Computes "3 days ago" and compares timestamps via `StringLib.isoToTimestamp`; if `dateLastReq` is older than 3 days, detaches `mailer.hashReqTooOld(uEmail)` (see [`notify`](#notify)), **disposes of the account** through the writer it was built with — `writer(uEmail, 'expired')`, awaited — then throws `Error(EMAIL_CHECK_LINK)`. |

**Import (all rows above):** _internal — not exported_.

**Notes:** every `handleIf*` guard is a factory with a `UserBase`-bound default of the same name. What each takes:

| Factory | Dependencies |
|---|---|
| `createHandleIfHashBad` | `(incReqTimes, mailer)` |
| `createHandleIfMoreThan3DaysPassed` | `(deleteUserByEmail, mailer)` |
| `createHandleIfEmailAlreadyValid` | `(mailer)` |
| `createHandleIfAccountDeleted` | `(mailer)` |
| `createHandleIfAccountDisabled` | `(mailer)` |

`handleBadDB` is the only one that is not a factory — it neither writes nor mails. The writer the disposal guard is built with carries the collection *and* the field paths, so nothing a guard fires touches `user` unless that is the model it was bound to.

The three mail-only guards return `Promise.reject(new Error(EMAIL_CHECK_LINK))` / `Promise.resolve()` rather than being `async` functions: they no longer await anything, and the contract (a `Promise<void>` that rejects) is unchanged.

`handleIfMoreThan3DaysPassed` disposes of the account as a side effect of the guard failing, and with the default `onAbandon: 'delete'` there is no recovery path once it fires. (Through 11.x a second guard, `handleIfTooMuchRequestsTimes`, did the same on the fifth wrong hash; it was removed, because anybody who knew an address could delete its pending sign-up with five requests, and the hash is 250 random bits and needs no counter.) Since that writer is whatever [`createVerifyEmailFlow`](./lib-access.md#abandonment-policy--onabandon-deletedvalue-deleteuserbyemail) was given, the guard cannot tell a delete from a tombstone from a no-op — and must not: it still throws regardless, so disposal never decides whether the link is honoured. Do not add a branch here that inspects the policy.

`mailer` is a **required** parameter on all five factories, not optional with a default. These modules are internal, every call site is in this repository, and an optional mailer would let a new caller silently fall back to the process-wide throttle it did not ask for.

### `emailChangeHandlers`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IVerifyContext {
	deps: IEmailChangeHashVerifyDeps
	user: unknown
	uId: Types.ObjectId
	uEmail: string
	mailer: IVerifyEmailMailer
	hashMatches: boolean
}

export async function loadVerifyContext(
	deps: IEmailChangeHashVerifyDeps,
	mailer: IVerifyEmailMailer,
	uEmail: string,
	hash: string
): Promise<IVerifyContext | null>
export async function handleHashMismatch(ctx: IVerifyContext): Promise<boolean>
export async function handleValidHash(ctx: IVerifyContext): Promise<boolean>
```

The lookup and the two branch handlers of [`emailChangeHashVerify`](./graphql-mutations.md#emailchangehashverify), kept in their own module so that file stays under the FTA score target. `loadVerifyContext` bundles the context of the row that `findPendingChangeRow` (`src/private/lib/access/findPendingChangeRow.mts`, moved out of this module to keep it inside the FTA score target; it resolves `{ row, hashMatches }` or `null`) reads: the `.lean()` read, `find({ [paths.newEmailTmp]: uEmail }).select(projection).limit(101).lean()`, of the rows whose `paths.newEmailTmp` equals the (already trimmed and lowercased) email, with the projection built from the same path map the handlers read (`paths.hash`, `dateLastReq`, `requestTimes`, `deleted`, `disabled`). Nothing in the package keeps `newEmailTmp` unique, so two accounts can hold the same pending address; reading only the first row judged the second owner's valid link against the first one's hash, struck the first row and mailed its owner a warning, and the second owner could never confirm. So the candidates are read and the row whose stored hash matches the submitted `hash` — through [`matchesStoredToken`](#matchesstoredtoken), in constant time, and never matching a missing, empty or malformed stored hash — becomes the context (`hashMatches: true`); when none matches, the first row in `_id` order is used (`hashMatches: false`), so a wrong hash still strikes a real row. The submitted hash is deliberately kept out of the query: a filter on it is a non-constant-time compare, and a wrong hash would match no row and strike nobody. At most 100 rows are examined (`MAX_PENDING_ROWS`; an honest address has one or two); the 101st row is read only to tell "exactly 100" from "more than 100". The query has no sort. `UserBase` declares a sparse index on `account.email.newEmailTmp`, so on the default model the read is an index read. A model without such an index (an own model, `autoIndex` off, or an index the server refused) still scans the collection, and a `.sort({ _id: 1 })` on top of it would make the server walk the whole `_id` index and fetch every document, which is slower than the scan, on an anonymous route. That scan costs what the old `findOne` cost for an address nobody holds and, unlike it, does not stop at the first match for a pending address (it looks for up to 101 rows). The rows read are put in `_id` order in memory instead ([`compareById`](#comparebyid), a byte-wise compare of the id's text, no locale), so the row struck on a miss and the row confirmed when two rows hold the same hash never depend on the server's natural order. Up to the cap every row holding the address is read and compared; only past the cap does the server's order decide which 100 are examined, and the outcome there is the fail-closed one below whichever they are. Past 100 the outcome is loud and fails closed, so that enough squatters on one address cannot push the owner's row past a silent cut and hide it from its own valid hash: it is reported through `Sentry.captureMessage('[emailChangeHashVerify] one pending address is held by more rows than the cap', 'warning')` (a fixed text, never the address), and a hash that matches none of the 100 examined rows is judged against no row at all, so nothing is struck, nobody is mailed, nothing is confirmed and the answer is `null`. A hash that matches an examined row is still honoured, since the hash proves its owner. **The owner's link wins over the cap too**: past the cap, when no examined row matches, [`findOwnerBeyondCap`](#findownerbeyondcap) looks the row up by its token, so nobody can lock the real owner out by squatting the address on more than 100 accounts, and the context is built on the row it finds (`hashMatches: true`, then the normal valid-hash path). Whoever holds no valid token still gets `null`, with the Sentry signal and nothing struck or mailed. The submitted hash is digested once per request (`digestSecret`), however many rows are compared, and each row is compared against that digest (`safeEqualToDigest`, see [`safeEqualSecret`](#safeequalsecret)): `hash: String!` has no length cap, so digesting it again for each of up to 100 rows would have multiplied the work an anonymous caller can cause by the number of rows. The function resolves `null` when no row holds the address, or in that over-the-cap case, otherwise the bundle of `deps`, the lean document, its `_id`, the email, the mailer and `hashMatches`. `handleHashMismatch` throws `throwInternalError()` when `requestTimes` is absent, otherwise awaits `incReqTimes(uId)`, detaches the optional `wrongHashNotice(uEmail)` through [`notify`](#notify) (picked with [`optionalNotice`](#optionalnotice); it carries no count, because this flow has no lockout and a count of attempts remaining would be false), or, for a mailer without that member, `wrongHash(uEmail, requestTimes + 1)` — the strike this attempt makes, as `handleIfHashBad` sends — and returns `false`. The mail is skipped when the strike is above 5 (`MAX_WRONG_HASH_MAILS`; the older message builder refuses a count over 5 by throwing); this flow has no lockout, so the counter keeps climbing and the owner has been warned five times by then. `handleValidHash` throws `throwInternalError()` when `dateLastReq` is absent, then applies the 3-day, deleted, disabled and email-taken checks in that order before calling `confirmNewEmail`; its two notifications (`emailChangeRequestTooOld`, or `hashReqTooOld` for a mailer without that member; and `accountDisabled`) are detached the same way. The email-taken check and `confirmNewEmail` are two operations, so two pending changes for one address can both pass the check: the unique index on the login address then refuses the second write with a duplicate key, which [`isDuplicateKeyError`](#isduplicatekeyerror) recognises and `handleValidHash` answers `false`, as for the sequential "address taken" case. Any other error of the write goes on to the caller. Without the index both writes succeed. A mailer that rejects or throws can therefore no longer leave an unhandled rejection: through 11.0.0 the un-awaited `wrongHash` past 5 strikes ended the Node process on the first wrong hash after the 15-minute debounce lapsed. `deps` is imported from the mutation as a type only, so there is no runtime cycle.

### `notify`

**Import:** _internal — not exported_ (`src/private/lib/access/notify.mts`)

**Signature:**
```ts
export function notify(send: () => Promise<unknown>): void
```

Runs `send` detached: `Promise.resolve().then(send).catch((e) => Sentry.captureException(e))`, through the Sentry facade. The caller never waits for the mail and never sees it fail. `send` runs in a microtask, so a synchronous throw from a consumer mailer (its constructor reads the environment) becomes the same rejection a failed send gives, and one `.catch` covers both; a promise that never settles holds nothing. Used by the five mailing verify-email guards and by the two notifications and the wrong-hash warning of `emailChangeHandlers`. A bare `void mailer.x()` is not equivalent: the rejection is unhandled, and Node ends the process on an unhandled rejection by default.

### `optionalNotice`

**Import:** _internal — not exported_ (`src/private/lib/access/optionalNotice.mts`)

```ts
export function optionalNotice(
	mailer: IVerifyEmailMailer,
	pick: (m: IVerifyEmailMailer) => ((email: string) => Promise<unknown>) | undefined
): ((email: string) => Promise<unknown>) | undefined
```

Reads one optional member of a mailer at call time (`registrationPending`, `wrongHashNotice`, `emailChangeRequestTooOld`). It returns `undefined` when the mailer lacks it, so the caller falls back to the older method; when the mailer has it, it returns a function that calls it on the mailer, so a class whose method reads `this` keeps working. The member is chosen by a selector callback and not by a name string, so no property is read by a computed key. Used by `signUp` (`registrationPending`), `handleIfHashBad` and the email-change handlers (`wrongHashNotice`), the email-change handlers (`emailChangeRequestTooOld`), and by `throttleMailer` to decide whether to offer a debounced version.

### `findOwnerBeyondCap`

**Import:** _internal — not exported_ (`src/private/lib/access/findOwnerBeyondCap.mts`)

```ts
export async function findOwnerBeyondCap(
	deps: IEmailChangeHashVerifyDeps,
	uEmail: string,
	submitted: IPreparedToken,
	projection: string
): Promise<unknown>
```

Finds the row of the owner of an email-change link when more than `MAX_PENDING_ROWS` (100) rows hold the pending address and none of the examined ones matched. Resolves the row, or `undefined` when no row holds the submitted token. `findPendingChangeRow` (see [`emailChangeHandlers`](#emailchangehandlers)) calls it only past the cap and only for a submitted token (a `hash` that is not a string never gets here). Two reads, in this order, each `find({ [paths.newEmailTmp]: uEmail, [paths.hash]: stored }).select(projection).limit(100).lean()`, which is an index read of the address filtered by one equality on the token slot:

1. by `stored` = the digest of the submitted token (`prepared.tokenDigest`), the shape every token the package writes has;
2. only when the first found nothing **and** the submitted text is exactly 50 characters of `[0-9a-v]` (`isLegacyToken`): by `stored` = the submitted text itself, for a row written before the upgrade (11.0.0 and earlier stored the raw token).

`stored` is always a string this package computed, never the submitted value as it stands, so the filter holds no operator and needs no `mongoose.trusted`. A digest sent back as the token (43 characters of base64url) is not of the legacy shape and is never put in a filter raw; it is digested, and the digest of a digest matches nothing. A row the database returns is a candidate and nothing more: it goes through [`matchesStoredToken`](#matchesstoredtoken) (constant time, a stored value of any other shape never matches) before it is trusted, the first in `_id` order wins, and the caller then runs the normal valid-hash path on it (3 days, deleted, disabled, address free). The two reads share one filter line (in `readByStoredValue`), which carries a computed key and so one `nosemgrep: koa-utils.nosql-injection.dynamic-filter-key` comment; the hand-written counts of that rule in `.semgrep/koa-utils.yml` and `docs/security.md` follow the number of suppressions in `src/`. The cost is up to two more reads of the rows that hold the address for an anonymous caller who sends a wrong hash for a polluted address; the pollution is the abnormal case and is already reported to Sentry. Specs: `test/graphQL/schema/mutations/emailChangeHashVerify.spec.mts` (a model double that applies the filter) and `test/graphQL/schema/mutations/emailChangeHashVerify.mongod.spec.mts` (a real `mongod`, 140 rows on one address, the owner's row last).

### `isDuplicateKeyError`

**Import:** _internal — not exported_ (`src/private/lib/isDuplicateKeyError.mts`)

```ts
export function isDuplicateKeyError(e: unknown): boolean
```

`true` when `e` is a MongoDB duplicate-key error (`E11000`): `errorResponse.code === 11000` on the error itself, or `parent.errorResponse.code === 11000` on the error it wraps. `e` is `unknown` and read defensively, because a `catch` can receive any value: `undefined`, `null`, a string, a number or an object with neither field answers `false` and never raises a `TypeError`; the code must be the number `11000`, not the string. It is the one test shared by [`throwIfMongoErr`](./lib-datasource-errors.md) (a duplicate key is a 409) and `handleValidHash` (a duplicate key on the login address is the answer `false`), so the two cannot disagree on what counts as one. It lives under `private/lib`, so it is not a subpath of the package.

### `logIndexFailures`

**Import:** _internal — not exported_ (`src/private/lib/logIndexFailures.mts`)

```ts
export function logIndexFailures(model: IIndexEvents, label: string): void
```

Listens to the `index-single-done` event of a Mongoose model, which Mongoose emits once per declared index with `(error, fields, options, name)`, and writes one `console.error` line for each index whose `error` is set. Mongoose swallows the failure of an automatic index build (`init().catch(noop)`) and its model-level `index` event carries only the first error, so without this the application starts, without a unique index, in silence. `UserBase` and `UserAdminKoaUtils` call it with their own name as `label`.

The line is `[koa-utils] <label>: the index <key as JSON> <declared options as JSON> was not built (<codeName> <code>): <hint> The application keeps running without this index until the cause is removed and it restarts.` The hint is fixed per code: `11000` "rows already hold the same value for this key: remove the duplicates, then restart."; `85` "an index with this key and these options already exists under another name: drop it, then restart."; `86` "an index with this name already exists with another key or other options: drop it, then restart."; anything else "the server refused the build.". An error with no numeric `code` is reported as `(no error code)`, and one with a `code` but no `codeName` as `(error <code>)`. **The error message is never logged**: the text of an `E11000` names the duplicate value, which is a login address. It does not use Sentry (a model that imported it would carry `@sentry/node` into every subpath that reaches the model). Specs: `test/private/lib/logIndexFailures.spec.mts` (an `EventEmitter` double, every message verbatim) and `test/graphQL/models/MongoDB/userIndexes.mongod.spec.mts` (a real `mongod`: duplicates, 85, 86).

### `compareById`

**Import:** _internal — not exported_ (`src/private/lib/access/compareById.mts`)

```ts
export function compareById(a: unknown, b: unknown): number
```

Comparator for `Array.prototype.toSorted` / `sort` over two lean rows: `Buffer.compare` of the UTF-8 bytes of `String(readPath(row, '_id'))`. For an ObjectId that is its 24 lower-case hex digits, so the order is the numeric order of the id (time first, then the counter). It answers `0` only for two equal ids, and it involves no locale, so the order is the same on every host. A row with no `_id` reads as the text `undefined`, which sorts after every ObjectId. [`loadVerifyContext`](#emailchangehandlers) uses it to put the at most 101 rows of one pending address in `_id` order in memory instead of asking the server to sort them, which on a collection with no index on `account.email.newEmailTmp` would walk the whole `_id` index.

### `parseStoredDate`

**Import:** _internal — not exported_ (`src/private/lib/access/parseStoredDate.mts`)

**Signature:**
```ts
export function parseStoredDate(value: unknown): Date | null
```

Reads a stored `resetDateReq` as a `Date`, or `null` when there is no usable one: `undefined`, a stored `null`, and anything that does not parse (an Invalid Date, a string that is not a date, `NaN`, a boolean, an object). A `Date` or a parsable string is read as such; a **number** is epoch milliseconds, which is what Mongoose stores when a consumer's own layout types the column as `Number`. `assertResetAllowed` and `resetPwd` treat `null` as "no valid request on record". Comparing the elapsed minutes of an Invalid Date instead is `NaN`, and every `>` or `>=` test on `NaN` is `false`: a reset link never expired and the 10-minute throttle never re-armed.

## `lib/access/` — constant-time compare and reset core

Four internal helpers behind the hash checks, and the transform that keeps the secrets out of a serialised user. None is exported; `package.json` `exports` has no entry for them.

### `safeEqualSecret`

**Import:** _internal — not exported_ (`src/private/lib/access/safeEqualSecret.mts`)

**Signature:**
```ts
export const safeEqualSecret = (a: unknown, b: unknown): boolean => { ... }
export const digestSecret = (value: string): Buffer => { ... }
export const safeEqualToDigest = (expected: Buffer, stored: unknown): boolean => { ... }
```

Constant-time equality of two secret strings. `===` stops at the first differing character, so response time tells an attacker how long a guessed prefix is. Here both sides are hashed with SHA-256 first, which gives two 32-byte buffers whatever the input lengths (`timingSafeEqual` throws on unequal lengths, and a length check would leak the secret's length), and `node:crypto`'s `timingSafeEqual` compares the digests. The digest is taken over the UTF-16 code units (`utf16le`), not UTF-8: UTF-8 turns every lone surrogate into U+FFFD, so two different strings could otherwise share a digest and compare equal.

For two strings the result is exactly `a === b`. It fails closed: if either side is not a string (an unset stored hash, a field read off a `.lean()` document, `null`) the result is `false`, `undefined` against `undefined` included. Used by `verifyIntrospectionCode` (the `x-introspectioncode` header). The three token readers (`handleIfHashBad`, `assertResetAllowed`, `emailChangeHandlers`) no longer call it: they go through [`matchesStoredToken`](#matchesstoredtoken), which uses `digestSecret` and `safeEqualToDigest` (below). Its `a === b` semantics are pinned, `''` against `''` being `true`; `matchesStoredToken` refuses a stored empty hash by its shape before any compare, and `getResetPwd` and `assertResetAllowed` refuse it too: `''` is no secret, and the GraphQL `hash: String!` argument accepts it. Wrong guesses stay as they were: `handleIfHashBad` and `emailChangeHashVerify` bump the strike counter, `updatePassword` answers 403 without one — the reset hash carries 250 bits from `crypto.randomBytes`, so guessing it is not feasible.

`digestSecret` and `safeEqualToDigest` are the two halves of `safeEqualSecret`, split for a caller that compares one submitted value with several stored ones. `safeEqualSecret` digests both sides on every call, and the submitted side's length is the requester's to choose (`hash: String!` has no length cap), so comparing it with each of N rows would hash it N times in one anonymous request. `digestSecret(value)` is the SHA-256 over the UTF-16 code units, taken once; `safeEqualToDigest(expected, stored)` digests the stored value the same way and runs `timingSafeEqual` on the two 32-byte digests, and answers `false` for a stored value that is not a string. The verdict is the one `safeEqualSecret(submitted, stored)` gives (`safeEqualSecret` is now built on them). [`matchesStoredToken`](#matchesstoredtoken) uses the pair, so a read of up to 100 rows digests the submitted hash once (in `prepareToken`); the stored hashes are database values and are digested once per compared row.

### `matchesStoredToken`

**Import:** _internal — not exported_ (`src/private/lib/access/matchesStoredToken.mts`)

**Signature:**
```ts
export interface IPreparedToken {
	raw: string
	digest: Buffer
	tokenDigest: string
	tokenDigestHash: Buffer
}
export function prepareToken(raw: string): IPreparedToken
export function matchesStoredToken(prepared: IPreparedToken, stored: unknown): boolean
export function isLegacyToken(value: unknown): value is string
export function isDigestToken(value: unknown): value is string
```

The one compare of a stored activation, email-change or reset token. `prepareToken(submitted)` runs once per request: it hashes the submitted text (`digestSecret`, SHA-256 over the UTF-16 code units), takes the 43-character base64url text of that digest (`tokenDigest`, the same string [`tokenDigest()`](./lib-access.md#tokendigest) returns), and hashes that text too. `matchesStoredToken(prepared, stored)` is then called once per stored value, and the shape of the stored value picks the branch:

|Stored value|Compared as|
|---|---|
|exactly 50 characters of `[0-9a-v]` (a raw token written by 11.0.0 or earlier)|the digest of the submitted text against the digest of the stored text, which is `===` in constant time|
|exactly 43 characters of `[A-Za-z0-9_-]` (a `tokenDigest`)|the digest text of the submitted token against the stored text, in constant time|
|anything else: `''`, `undefined`, `null`, another length, another alphabet, not a string|no match, and no compare is made|

An empty submitted token never matches, whatever is stored (not even `tokenDigest('')`), and no compare is made for it either.

Both compares go through `safeEqualToDigest`, so each is one `timingSafeEqual` over two 32-byte buffers. `matchesStoredToken` never hashes the submitted text (`prepareToken` did, once), so a read of up to 100 rows costs one hash of what the caller sent plus one hash of each stored value, and the submitted side's length, which the requester chooses, does not multiply.

**Never loosen this.** A stored digest is never compared with the submitted text as it stands, here or in a database query. If it were, whoever reads a digest out of a database copy could submit that digest as the token. `handleIfHashBad`, `assertResetAllowed` and `emailChangeHandlers` call nothing else to compare a token slot, and each has a spec that plants a digest and submits the same digest. A raw token of any other shape than the 50-character one no longer verifies. The package never wrote one, and a consumer that writes its own tokens stores `tokenDigest(token)`.

`prepareToken` throws a `TypeError` for a value that is not a string, a `Buffer`, a `Uint8Array` or a `DataView` included (the hash would take their bytes as they are). The route that reaches it passes a string (a URL segment or a `String!` argument). A reader that must answer a non-string value as a wrong hash owns that case and checks `typeof` before it calls `prepareToken`: `handleIfHashBad` (a strike, the wrong-hash notice, `EMAIL_CHECK_LINK`), `assertResetAllowed` (403) and `loadVerifyContext` of `emailChangeHandlers` (no row matches, so `handleHashMismatch` strikes and mails, and the answer is `false`) all do, as before digests: all three readers guard, so a consumer's direct call with a non-string `hash` is a wrong hash and never a `TypeError`.

### `omitSecretPaths`

**Import:** _internal — not exported_ (`src/private/lib/access/omitSecretPaths.mts`)

**Signature:**
```ts
export function createOmitSecretPaths(
	secretPaths: readonly string[]
): (doc: unknown, ret: Record<string, unknown>, options?: unknown) => Record<string, unknown>
```

Builds the `toJSON` transform of the two user schemas. Each dotted path (such as `login.password` or `account.email.hash`) is split at its last dot, the parent is read out of the plain object Mongoose is serialising with `readPath`, and the leaf is deleted when the parent is an object. A missing parent (a document loaded with a partial projection has no `login`, no `account` or no `account.email`), a `null` parent and a parent that is not an object are skipped: nothing is created and nothing throws, so the transform serialises any shape a query can return. It returns `ret`, or the object a global `toJSON` transform returned when it returned one, as Mongoose expects. `toObject` has no transform and keeps every field. Mongoose runs a schema-level transform once per serialised root document, so a sub-document serialised on its own (`doc.login`, `doc.account`, `doc.account.email`) still prints its secret; a spec per model pins that limit.

A schema-level `toJSON` option replaces the global one in Mongoose's option merge, so a transform the consumer set with `mongoose.set('toJSON', { transform })` would silently stop running on these models. The transform chains it: the global option is read at call time (`mongoose.get('toJSON')`); when its `transform` is a function it runs first with `(doc, ret, options)` and what it returns replaces `ret` (an `undefined` result keeps `ret`, as Mongoose does); the secret paths are deleted last, from what will be returned, so a consumer's transform that mutates `ret` or returns a copy that holds no Mongoose document (`ret`, a copy of `ret`, `doc.toObject()`, a JSON round trip) cannot bring a secret back. A transform that returns Mongoose internals defeats it (`doc._doc`, a spread of it (`{ ...doc._doc }`), or any object that holds `doc.login`, `doc.account` or `doc.get('account')`): the secrets sit on sub-documents whose getters live on the prototype, the delete does not reach them, and they stay in the output. That is a documented limit pinned by a spec (`UserBase.spec.mts`); no deep copy is made, because it would change what `doc.toJSON()` returns. A `transform` that is not a function (`true`, `false`, a string) is ignored.

### `assertResetAllowed`

**Import:** _internal — not exported_ (`src/private/lib/access/assertResetAllowed.mts`)

**Signature:**
```ts
export function assertResetAllowed(resetPwd: IResetPwdRecord | null, hash: string): asserts resetPwd is IResetPwdRecord
```

The checks `updatePassword` ran inline, extracted in the same order: no record → 403; `resetHash === null` or `resetHash === ''` → 403, and, **only when `resetDateReq` is defined** (a reset is pending and its hash is gone or empty: real corruption), `Sentry.captureMessage('[updatePassword] reset pending but no usable resetHash')`; `resetDateReq === null` (an explicit `null` stored in the document, which `getResetPwd` passes through) → `Sentry.captureMessage('[updatePassword] resetHash set but resetDateReq missing')` and 403; hash not matching per [`matchesStoredToken`](#matchesstoredtoken) (a stored digest against the digest of `hash`, a stored raw 50-character token against `hash`, a digest sent back as `hash` refused) → 403; stored date that [`parseStoredDate`](#parsestoreddate) cannot read, or a link older than 60 minutes (`DateLib.minElapsed`) → 403. Every rejection is the same `throwForbiddenError()`, so the caller cannot tell the cases apart.

The empty-hash refusal is here as well as in `createGetResetPwd` (which already maps a stored `''` to `null`) on purpose: `createUpdatePasswordMutation` takes an injectable `getResetPwd`, and this function is the compare itself, so a consumer reader that returns `resetHash: ''` is refused here with the Sentry message above, before any compare. `matchesStoredToken` would also match nothing against `''`, by shape.

With `resetDateReq` undefined, `resetHash === null` is the ordinary state of nearly every account (`getResetPwd` reads the hash only when a date is stored), and this mutation is anonymous, so it reports nothing there: through 11.0.0 each such call sent the plaintext address to Sentry, which let a caller looping over a leaked address list burn the consumer's quota, bury the real faults and hand real users' addresses to a third party. The two messages are fixed and carry no address; a consumer's alert rule that matched the old text (`no usable resetHash for <address>`) needs the new one. The `uEmail` parameter is gone, since nothing but those reports used it. An unparsable stored date fails closed like a missing one: `NaN` is never over the limit, so the old `new Date(String(x))` made a stored number or string a link that never expired.

### `applyPasswordReset`

**Import:** _internal — not exported_ (`src/private/lib/access/applyPasswordReset.mts`)

**Signature:**
```ts
export async function applyPasswordReset(
	deps: IApplyPasswordResetDeps,
	session: ClientSession,
	input: IApplyPasswordResetInput
): Promise<{ name: string; id: Types.ObjectId }>
```

The transaction body of `updatePassword`, moved out of the resolver file only to keep it inside the complexity budget. Reads the record through `deps.getResetPwd(session, uEmail)`, runs `assertResetAllowed(resetPwd, hash)`, writes the new password through `deps.updatePasswordDb` (a falsy result throws `throwInternalError()`, 500, and skips the cleanup), clears the request through `deps.removeResetReq`, and then, when `deps.revokeSessions` is defined, runs the first revoke as the last step: `runRevoke(deps.revokeSessions, resetPwd._id)`, under the 3000 ms deadline. A rejection or a timeout propagates, so the transaction aborts (password unchanged, link valid). It returns the account holder's name for the post-commit confirmation mail and the account `_id` for the second revoke. `IApplyPasswordResetDeps` has the same three members as the public `IUpdatePasswordDeps`, and `revokeSessions?: TRevokeSessions | undefined`; the resolver turns `false` into `undefined` before it gets here, so `undefined` means "no revoke" and the default adapter arrives as a function. The callback can run again, and every run revokes again, so the function must be idempotent.

## `lib/access/` — the per-user session mark

The private half of the revocation helpers (the public half is `revokeUserSessions`, `ensureUserStamp`, `readUserStamp` and `isStampCurrent`, see [lib-utilities.md](./lib-utilities.md#session-revocation-the-per-user-mark)). `sessionStamp.mts` is the one the three public `lib/Redis` files import, so it does not import `mongoose`: it takes its user id structurally (`string | { toHexString(): string }`), and the `.d.mts` of those subpaths names no peer. The peer-reach spec fails if a `lib/Redis` subpath reaches `mongoose` (the `mongoose` entry of `PEER_SCOPE` does not allow it).

### `sessionStamp`

**Import:** _internal — not exported_ (`src/private/lib/access/sessionStamp.mts`)

**Signature:**
```ts
export const STAMP_TTL_SECONDS: number // REFRESH_TOKEN_EXPIRY + 86400 = 7862400
export const SESSION_STAMP_DEADLINE_MS = 3000
export function userStampKey(userId: string | { toHexString(): string }): string
export function newStamp(kind: 's' | 'r'): string
```

`userStampKey` returns `<REDIS_KEY>stamp:<24 lower-case hex digits>`; `REDIS_KEY` is read at call time through `redisKeyPrefix()`, after the id check, and an unset variable throws a plain `Error` that names it (never the key `undefinedstamp:<id>`). The text is lower-cased first, so `'ABC...'` and the `ObjectId` of the same bytes give one key, and a text that is not 24 hexadecimal digits (23 or 25 digits, a non-hex digit) throws `TypeError('userId must be an ObjectId or a string of 24 hexadecimal digits')`. It does not reuse `parseSessionUserId`, which needs `mongoose`. `newStamp` returns `kind` followed by `randomBytes(16).toString('hex')`: `'s'` for a seed, `'r'` for a revoke mark, always random, never a counter. `STAMP_TTL_SECONDS` is the life of the mark; `SESSION_STAMP_DEADLINE_MS` is the longest a Redis call that runs inside a Mongo transaction, or after a commit, may stay pending.

### `assertAccessStamp`

**Import:** _internal — not exported_ (`src/private/lib/access/assertAccessStamp.mts`)

**Signature:**
```ts
export async function assertAccessStamp(redData: Record<string, string>, userId: Types.ObjectId): Promise<void>
```

Used by `authenticatedResourceHandler`, after the blocked check and the id parse. One `GET` of the user's mark (`readUserStamp`), then `isStampCurrent(redData['stamp'], mark)`; throws `throwAccessTokenExpiredOrDeleted()` (498) when it is false. The check lives here and not in the handler because the handler's arrow function is at the complexity cap of 10. The answer is the same 498 as for an expired token, so a caller cannot tell a revoked session from an unknown one.

### `requireRefreshStamp`

**Import:** _internal — not exported_ (`src/private/lib/access/requireRefreshStamp.mts`)

**Signature:**
```ts
export async function requireRefreshStamp(redData: Record<string, string>, userId: Types.ObjectId): Promise<string>
```

Used by `authenticatedAuthorizationHandler`. `ensureUserStamp(userId)`, then `isStampCurrent(redData['stamp'], mark)`; throws `throwRefreshTokenExpiredOrDeleted()` (498) when it is false, and returns the mark. The mark is ensured, not just read: a legacy session of a user with no mark gets a seed, so the successor session it makes carries a stamp and its lineage is stamped from then on. No deadline: it is not inside a Mongo transaction.

### `defaultRevokeSessions`

**Import:** _internal — not exported_ (`src/private/lib/access/defaultRevokeSessions.mts`)

**Signature:**
```ts
export function createDefaultRevokeSessions(
	load?: () => Promise<{ revokeUserSessions: (userId: string | { toHexString(): string }) => Promise<void> } | null>
): TRevokeSessions
export const defaultRevokeSessions: TRevokeSessions
```

The default `revokeSessions` of the reset flow. `redis` is an optional peer and `revokeUserSessions` imports it, so the adapter loads it at call time: the default loader is `() => importOptional('redis', () => import('@lib/Redis/revokeUserSessions.mjs'))`. That is why `updatePassword` and `createResetPwdFlow` can import the adapter statically and still load `redis` only lazily (`redis.lazy` in `test/__snapshots__/peer-reach.json`, found by the lazy walk of `peerReach.spec.mts`). When the loader answers `null` (`redis` not installed) the adapter does nothing, because no session of this package can exist without `redis`; the reset still succeeds. It is not silent: the first time one adapter meets `null` it calls `Sentry.captureMessage` (through `@private/lib/sentry.mjs`) and `console.warn` once, with one text: the `redis` peer is not installed, so the sessions of this account were not ended by the password reset; install `redis` and call `RedisConnect()` in this process, or pass `revokeSessions: false` (or your own function) to `createResetPwdFlow` / `createUpdatePasswordMutation`. The flag lives in the closure of `createDefaultRevokeSessions`, so a spec gets a fresh adapter, and the default `defaultRevokeSessions` is one adapter, so one report per process. Any other load failure is rethrown, and so is a failure of `revokeUserSessions` (the caller aborts the reset). The loader is a parameter so a spec can cover the `null` branch without uninstalling `redis`; `test/private/lib/access/defaultRevokeSessions.spec.mts` also runs it on a copy of `dist/` without `redis` (`test/helpers/isolatedDist.mts`).

### `revokeSessionsStep`

**Import:** _internal — not exported_ (`src/private/lib/access/revokeSessionsStep.mts`)

**Signature:**
```ts
export async function runRevoke(revoke: TRevokeSessions, id: Types.ObjectId): Promise<void>
export async function revokeAfterCommit(revoke: TRevokeSessions | undefined, id: Types.ObjectId): Promise<void>
```

`runRevoke` is one revoke call under the 3000 ms deadline (`withDeadline(revoke(id), 3000, 'revokeSessions timed out')`): it rejects when `revoke` rejects or is still pending at the deadline. The call itself is not stopped; a late `SETEX` ends sessions, which is the safe direction. Inside a Mongo transaction the rejection aborts it (`applyPasswordReset`). `revokeAfterCommit` is the second revoke of a reset: `undefined` skips it; otherwise it runs `runRevoke` and sends any failure to `Sentry.captureException` without throwing. `updatePassword` calls it after the commit and before the mail.

## `lib/access/parseSessionUserId`

**Import:** _internal — not exported_

**Signature:**
```ts
export function parseSessionUserId(id: unknown): Types.ObjectId | undefined
```

The user id of a Redis session hash, as a Mongoose `ObjectId`, or `undefined` when the hash holds no usable id. Only a value of type `string` that is exactly 24 hex digits (`/^[0-9a-f]{24}$/i`, either case) is accepted; the result is `new Types.ObjectId(id)`, whose hex form is lower case. The parameter is `unknown` and `typeof id === 'string'` is checked before the pattern, because `RegExp.test` coerces its argument: an array, a `Buffer` or a `String` object whose text is 24 hex digits would match and then make the constructor throw.

It exists because the constructor is too lenient to take a Redis value as it comes. `new Types.ObjectId(undefined)` generates a fresh random id, so a hash without an `id` field would pass as a user that exists nowhere; a non-hex string throws a `BSONError` (a 500 instead of a 498); and on bson 6 and older a 12-character string is read as raw bytes. Used by `authenticatedResourceHandler` (answers `throwAccessTokenExpiredOrDeleted`) and `authenticatedAuthorizationHandler` (answers `throwRefreshTokenExpiredOrDeleted`) after their `isSessionBlocked` check, so a blocked hash without `id` still gets `403`. See [`koa-middleware.md`](./koa-middleware.md).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| id | unknown | The `id` field of the hash, as `redisClient.hGetAll` returned it (a string in practice; a stub or a client with another type mapping may hand over anything) |

**Returns:** `Types.ObjectId | undefined` — `undefined` for `undefined`, `null`, any other value that is not a string (a number, an array, a `Buffer`, a `String` object, an object with a `toString`), the empty string, a string of any other length, a string with a non-hex digit, and a string with leading or trailing whitespace or a newline. Never throws.

## `lib/assertKnownKeys`

`assertKnownKeys(value, known, name)` throws `TypeError('Invalid <name>: expected an object')` for a non-object and `TypeError('Unknown key in <name>: <key>')` for a key outside `known`. Used by `scanVirus`, `storeUploadAsTemp`, `uploadTempImage`, `uploadTempPdf`, `resolvePdfOptions`, `createS3Client` and `createPool`, so a misspelt option never passes in silence.

## `lib/withDeadline`

`withDeadline(work, milliseconds, message)` answers what the promise `work` answers, or rejects with `Error(message)` when it has not settled in time; the longest delay is the one a Node.js timer takes (2147483647 ms). It does not stop the work. `files/scanVirus` wraps every call to `clamscan` in it.

## `lib/redisKeyPrefix`

**Import:** _internal — not exported_ (`src/private/lib/redisKeyPrefix.mts`)

**Signature:**
```ts
export const redisKeyPrefix = (): string
```

The one reader of `REDIS_KEY`, the prefix of every key the package builds. It reads `process.env` at each call, never at import, and answers the value as it is: an empty string is a real value (no prefix). An unset variable throws a plain `Error` whose message names the variable and nothing else (`[Redis] REDIS_KEY is not set. Set it to a key prefix such as "app:" (an empty string means no prefix).`), where the old code interpolated the text `undefined` into the key. It is called by `RedisConnect` (first, before a socket opens), `authenticatedResourceHandler`, `authenticatedAuthorizationHandler`, `authenticatedLogoutHandler` (after the cookie is verified), `logout` and `refresh` (before the `try`, so the throw is not swallowed by its `catch`), `setRedisLoginSession` (before the `try`) and `userStampKey` (after the id check). The module imports nothing, so it adds nothing to the runtime reach of any subpath in `peer-reach.json`.

## `lib/readCookiePair`

**Import:** _internal — not exported_ (`src/private/lib/readCookiePair.mts`)

**Signature:**
```ts
export interface ICookiePair {
	token: string | undefined
	signature: string | undefined
	tokenCount: number
	signatureCount: number
}

export function readCookiePair(header: string, name: string): ICookiePair
```

The one place that reads the signed refresh cookie from the raw `Cookie` header; `verifySignedRefreshToken` calls it through `readRefreshCookiePair` (below) with the name that `REFRESH_COOKIE_HOST_PREFIX` picks, and both `authenticatedAuthorizationHandler` and `authenticatedLogoutHandler` reach it through that function. It splits the header on `;`, then each pair on `=` (the value is the text up to the next `=`, as the parser read it before), and looks at two names only, `name` and `<name>.sig`, each into its own variable: a cookie named `__proto__` or `constructor` changes nothing, because no object is keyed by a client-chosen name. `token` and `signature` are the last value of each name (`undefined` when absent); `tokenCount` and `signatureCount` count the cookies of each name, counted by name, so an empty value (`name=`) or a name with no `=` counts as present. The function refuses nothing: `verifySignedRefreshToken` answers 401 (`Duplicate Refresh Cookie`) when either count is above 1. Names are case sensitive and matched whole (`refresh_token2` is not `refresh_token`). Only spaces and tabs are stripped around a pair, as RFC 6265 allows, never `String.prototype.trim()`: that also strips U+00A0 and the other Unicode spaces, and Node decodes the bytes of a header as latin1, so a cookie named `<0xA0>__Host-refresh_token`, which a browser does not treat as `__Host-` and a sibling subdomain can therefore set, would be read as the `__Host-` pair. A name that starts with any other white space is another name and counts for neither of the two.

The same file holds three more functions for the `__Host-` name. `isCompletePair(pair)` is `true` when both counts are above 0 (both names occur; an empty value counts). `carriesHostPair(header)` is `true` when the header, `undefined` for a request with none, holds a complete `__Host-refresh_token` pair: `setLoginCookies` uses it as its proof that this browser and this proxy handle the new name. `readRefreshCookiePair(header, mode)` returns the pair of `readCookiePair` plus the `name` it was read under: mode `off` reads `refresh_token`; `host` reads `__Host-refresh_token` only, whatever else the header holds; `migrate` reads `__Host-refresh_token` when its pair is complete and `refresh_token` otherwise, so a half `__Host-` pair does not hide the old one. The caller refuses a count above 1 of the picked pair and checks the signature over `<name>=<token>`.

## `lib/refreshCookieMode`

**Import:** _internal — not exported_ (`src/private/lib/refreshCookieMode.mts`)

**Signature:**
```ts
export const REFRESH_COOKIE_NAME = 'refresh_token'
export const REFRESH_COOKIE_HOST_NAME = '__Host-refresh_token'
export type TRefreshCookieName = typeof REFRESH_COOKIE_NAME | typeof REFRESH_COOKIE_HOST_NAME
export type TRefreshCookieMode = 'off' | 'migrate' | 'host'
export function refreshCookieMode(): TRefreshCookieMode
```

The two names of the refresh cookie, and the reader of the switch `REFRESH_COOKIE_HOST_PREFIX`. Every site that names the cookie takes the name from here: `setLoginCookies`, `clearRefreshCookies`, `verifySignedRefreshToken` (through `readCookiePair`), and, as a type, `ICookies` and `TCookieRefreshToken` (which stay type-only files, with no runtime code). `refreshCookieMode()` answers `'off'` for an unset, empty or `false` variable, `'migrate'` for `migrate` and `'host'` for `true`; any other value, compared exactly (`TRUE`, ` true`), throws a plain `Error` that names the variable and does not carry the value (`REFRESH_COOKIE_HOST_PREFIX must be unset, empty, 'false', 'migrate' or 'true'`). It reads `process.env` at each call and keeps nothing: a module-level constant would be frozen by the module cache and read before the importers ran `loadEnv()`. The module imports nothing, `loadEnv` included, so it adds nothing to the runtime reach of any subpath in `peer-reach.json`. It is called when `authenticatedAuthorizationHandler(keys)` and `authenticatedLogoutHandler(keys)` are created (a bad value stops the app at start), and at each use, before anything is written or swallowed: in `verifySignedRefreshToken`, before the `try` of the `logout` mutation (its `catch` ignores errors), and before the first Redis write of `issueLoginSession` and of `refresh`.

## `lib/clearRefreshCookies`

**Import:** _internal — not exported_ (`src/private/lib/clearRefreshCookies.mts`)

**Signature:**
```ts
export function clearRefreshCookies(ctx: { cookies: ICookies }, mode: TRefreshCookieMode): void
```

Expires the refresh cookie in the browser: `ctx.cookies.set(<name>, '', refreshTokenOptions)`, which Koa turns into a `Set-Cookie` with an empty value and an expiry in 1970, plus the `.sig` cookie when the app has keys (the `.sig` of an expired cookie keeps a value, only its expiry matters). Mode `off` expires `refresh_token` only, in exactly one call, as before the variable existed. `migrate` and `host` expire `__Host-refresh_token` first and then `refresh_token`, because the browser may hold either pair. The caller passes the mode it read before anything was written: the `logout` mutation reads it before its `try`, `authenticatedLogoutHandler` on its `204` path. The headers are pinned on a real Koa app in `test/koa/refreshCookie.koa.spec.mts`; a browser was not run.

## `lib/createLimiter`

`createLimiter(size, refusal)` answers `inTurn(task, maxWaiting)`, which starts `task` when fewer than `size` are running and otherwise queues it, first come first served. The place is freed whether the task resolves or rejects. With `maxWaiting`, a call that finds that many queued is rejected with `Error(refusal)` and its task never runs; without it the queue has no bound. Three modules build one per process, and the three lines are separate: `files/reEncodePdf` caps its worker threads and the line behind them (`Too many PDF files are waiting to be re-encoded`), `private/files/reEncode` caps the image decodes and the line behind them (`Too many images are waiting to be re-encoded`), and `private/glb/runSanitiseGlb` caps the GLB worker threads and the line behind them (`Too many GLB files are waiting to be sanitised`). All use `Math.min(4, availableParallelism())` places, but a full line does not refuse a file of another kind. `files/sanitiseGlb` and `files/sanitiseGlbFile` share the GLB line.

## `lib/assertNoLoneSurrogate`

**Import:** _internal — not exported_ (`src/private/lib/assertNoLoneSurrogate.mts`)

**Signature:**
```ts
export function assertNoLoneSurrogate(email: string): void
```

Throws `throwErrorWrongUserInput('Email contains invalid characters')` (400 `Bad Request`) when `email` holds an unpaired UTF-16 surrogate (`/\p{Cs}/u`: a pair reads as one code point and passes). One check for the two places that need it: `checkEmailLen` runs it last, after the empty and the length checks, so the order of the three errors is unchanged; and the link builders of the mail library (`confirmationLink`, through `encodeEmailSegment`, and `resetConfirmationHashMessage`) run it on the address, because `encodeURI` and `encodeURIComponent` throw `URIError` on such a string and a consumer can call `SocketLabsLib` with an address no resolver has checked. It checks nothing else: no emptiness, no length, no syntax.

## `lib/checkEmailSyntax`

**Import:** _internal — not exported_ (`src/private/lib/checkEmailSyntax.mts`)

**Signature:**
```ts
export function checkEmailSyntax(email: string): void
```

The syntax gate `signUp` runs on the normalised address, after `checkEmailLen` and before a session is opened or a password hashed. Passes when `email` is `local@domain`: exactly one `@`, both parts non-empty, and in neither a whitespace character (`\s`, Unicode spaces included), a control character (`\p{Cc}`) or one of `,` `;` `<` `>`. Otherwise throws `throwErrorWrongUserInput('Email format is invalid')` (400 `Bad Request`). Deliberately not RFC 5322: it refuses what no mail provider takes and what turns an address into a list or a header (`a@b.com,c@d.com`, `<a@b.com>`, a line break), and accepts every address that is merely unusual (`a#b@x.com`, `john+tag@x.com`, `o'brien&co@x.com`, `root@localhost`). A quoted local part (`"a b"@x.com`) or a second `@` inside quotes is refused, by that rule. The regex is anchored and has no nested quantifier, so its cost is linear in the length. Not a public subpath: no `exports` entry, no consumer import; the other resolvers that take an address keep `checkEmailLen` alone.

## `lib/importOptional`

**Import:** _internal — not exported_ (`src/private/lib/importOptional.mts`)

**Signature:**
```ts
export async function importOptional<T>(specifier: string, load: () => Promise<T>): Promise<T | null>
```

Loads an optional peer dependency. `load` is the caller's own `() => import('pkg')`, so the specifier stays a literal at the call site; `specifier` repeats the name for the error match. Resolves `null` only when the resolver reports that `specifier` itself is not installed: `code` is `ERR_MODULE_NOT_FOUND` or `MODULE_NOT_FOUND` **and** the error names `specifier`. How it names it depends on the resolver. Node and webpack quote it in the message (`'<specifier>'`). Yarn Plug'n'Play does not (its message reads `... tried to access dotenv (a peer dependency) but it isn't provided ...`), so a PnP error is recognised by its own fields: `pnpCode` is `MISSING_PEER_DEPENDENCY` or `UNDECLARED_DEPENDENCY` **and** `data.dependencyName === specifier`. Once `pnpCode` is one of those two, `dependencyName` decides and the message is not read; a PnP error for another package, with no `data`, or with another `pnpCode` and no quoted name is rethrown. Through 11.0.0 only the quoted-name match existed, so under PnP an absent `dotenv` or `@sentry/node` crashed the import of every module that loads the two facades. Every other failure is rethrown unchanged, including the same code raised for a *different* package: an installed peer that cannot load one of its own dependencies is a broken install, not an absent peer, and must not be hidden. Used by the `loadEnv` and `sentry` facades.

## `lib/loadEnv`

**Import:** _internal — not exported_ (`src/private/lib/loadEnv.mts`)

**Signature:**
```ts
export function loadEnv(loader: { config(): unknown } | null = dotenv): void
```

The one place the package touches `dotenv`, which is an optional peer. The module awaits `importOptional('dotenv', () => import('dotenv'))` at top level, once, and `loadEnv()` calls `config()` on the result (the argument-less `dotenv.config()` the package always ran), or does nothing when `dotenv` is not installed. The 13 modules that used to call `dotenv.config()` now call `loadEnv()` at module scope, after their imports, so the environment file is still read when the module is evaluated and still after its siblings have loaded. Without `dotenv` nothing is read and nothing fails: `process.env` must already hold the values. Top-level `await` is safe because every `exports` entry has only the `import` and `types` conditions, so a CommonJS `require()` cannot load the package (`ERR_PACKAGE_PATH_NOT_EXPORTED`). The `loader` parameter exists for tests (`null` stands for "not installed").

## `lib/sentry`, `lib/createSentryClient`, `lib/ISentryClient`

**Import:** _internal — not exported_ (`src/private/lib/sentry.mts`, `createSentryClient.mts`, `ISentryClient.mts`)

**Signatures:**
```ts
// sentry.mts
export const captureException: typeof import('@sentry/node').captureException
export const captureMessage: typeof import('@sentry/node').captureMessage
export const withScope: <T>(callback: (scope: Scope) => T) => T

// createSentryClient.mts
export function createSentryClient(sdk: ISentryClient | null): ISentryClient
```

The one place the package touches `@sentry/node`, which is an optional peer. `sentry.mts` awaits `importOptional('@sentry/node', () => import('@sentry/node'))` at top level and exports the three calls the package makes, under the SDK's own names and signatures. The 24 modules that reported to Sentry swapped only the import line (`import * as Sentry from '@private/lib/sentry.mjs'`); every `Sentry.captureException(...)` call kept its shape and stays synchronous, so its order against the `throw` or `return` after it, and against the `withScope` callback in `scanVirus`, is unchanged. With the SDK installed the exports **are** the SDK functions (the same references), so a consumer's `Sentry.init()` governs them exactly as before. Without it `createSentryClient(null)` returns a no-op client: both capture calls return the empty string (no event exists), and `withScope` runs its callback once, with a scope whose every method is a chainable no-op, and returns the callback's result. That scope answers `undefined` for `then`, so an `async` callback that returns it cannot hang. Nothing is reported and nothing fails when `@sentry/node` is absent.

## `lib/makeBodyJson`

**Import:** _internal — not exported_

**Signature:**
```ts
export function makeBodyJson(message: string, description: string)
```

Tiny helper for building a raw JSON response body outside the GraphQL layer (e.g. from a plain Koa router handler). Equivalent to `JSON.stringify({ message, description })`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| message | string | Short message field |
| description | string | Longer description field |

**Returns:** `string` — the JSON-stringified `{ message, description }` object.

## `lib/verifyIntrospectionCode`

**Import:** _internal — not exported_

**Signature:**
```ts
export const verifyIntrospectionCode = (headerValue: string | undefined): boolean => { ... }
```

Environment-gated, then a constant-time check of the `x-introspectioncode` header against `process.env.INTROSPECTION_CODE`.

The **first** statement calls [`isIntrospectionBypassAllowed()`](./lib-core.md#isintrospectionbypassallowed) and returns `false` when it refuses — before `INTROSPECTION_CODE` is read at all. Outside `NODE_ENV` `'development'` and `'test'` the header therefore does nothing, even with the secret correctly configured and the header byte-for-byte correct. The gate lives here rather than in the three calling middlewares deliberately: gating at the call sites would leave the primitive itself ungated for any future direct caller. It is an allowlist and must not be rewritten as `NODE_ENV !== 'production'` — see `isIntrospectionBypassAllowed` for why the negated form fails open.

Past the gate, the comparison runs through [`safeEqualSecret`](#libaccess--constant-time-compare-and-reset-core): both sides are hashed with SHA-256 and the 32-byte digests are compared with `node:crypto`'s `timingSafeEqual`. There is no length check before the compare, so the time taken does not depend on whether, or by how much, the header's length differs from the secret's (an early return on a length mismatch would tell a caller how long `INTROSPECTION_CODE` is). Fails closed: if `INTROSPECTION_CODE` is unset or empty it returns `false` before the compare, and `safeEqualSecret` answers `false` for a `headerValue` that is not a string. A header of any other length, multi-byte characters included, is simply a non-match and never throws. The result for every input is the one `headerValue === INTROSPECTION_CODE` would give. Guards against the previous call-site pattern of comparing against the *interpolated* `` `${process.env.INTROSPECTION_CODE}` ``, which coerced an unset variable to the literal string `'undefined'` and let a client satisfy the check by sending that exact header value with no real secret configured. Used by three middlewares to allow an introspection bypass: `authenticatedResourceHandler`, `authenticatedAuthorizationHandler`, and `authenticatedLogoutHandler`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| headerValue | string \| undefined | The `x-introspectioncode` header value from the incoming request |

**Returns:** `boolean` — `true` only if `NODE_ENV` is `'development'` or `'test'`, `INTROSPECTION_CODE` is set and non-empty, and `headerValue` equals it exactly; `false` otherwise.

## `lib/PostgreSQL/` — internals of the PostgreSQL kit

**Import:** _internal — not exported_

Helpers behind [`lib-postgres.md`](./lib-postgres.md). None is a public subpath; the public files import them through `@private/lib/PostgreSQL/*.mjs`.

| Module | Exports | Role |
|---|---|---|
| `readField` | `readField(value, key): unknown` | `Reflect.get` on an object, `undefined` for `null` and every primitive and function. Behind `sqlstateOf`, `constraintNameOf`, `errorNameOf` and `errorCodeOf`. |
| `errorCodeOf` | `errorCodeOf(error): string \| undefined` | The string `code` of an error (`ECONNREFUSED`, `28P01`), or `undefined`. Becomes the `code` of a `DbConnectError` and the `errorCode` field of the pool's log lines. |
| `civilCalendar` | `MIN_YEAR` (1), `MAX_YEAR` (9999), `daysFromCivil`, `civilFromDays`, `isCivilDate`, `pad` | Proleptic Gregorian calendar in whole days since 1970-01-01 (Howard Hinnant's algorithms, public domain); no `Date`. The parsers use it. |
| `ICivilDate` | type `ICivilDate` | `{ year, month, day }`, `year` astronomical. |
| `poolUrlSecrets` | `poolUrlSecrets(url, requireTls): string[]` | Checks the pool URL (scheme, host, no fragment, `sslmode` / `sslrootcert` once each, a `sslrootcert` that is an absolute path as `isAbsolutePath` reads it, no `%` anywhere in the query because pg-connection-string pre-encodes a URL with a space or a bad `%` escape and then reads `%2F` as three characters, no C0 control character or U+007F anywhere and no leading or trailing space (the same pre-encode keeps what the URL parser deletes or strips; a value that is not a primitive string, a `String` object, a `URL`, an array, an object with a `toString` or `undefined`, is `URL_INVALID` too and is never read through `toString`), and `sslmode=verify-full` when `requireTls` is `true`) and returns the strings to scrub from a driver message: the URL and the password, raw and percent-decoded, longest first. The scrub relies on the driver never writing the password into a message: after its own pre-encode (a space or an invalid `%` escape in the URL) the driver can derive a third form of the password (`a%4Ab%41` becomes `a%4AbA`) that is not in the set. Throws `DbConnectError` `URL_INVALID`. |
| `scrubSecrets` | `scrubSecrets(text, secrets): string` | Replaces each secret with `[REDACTED]`, in the order given. |
| `assertPoolOptions` | `assertPoolOptions(options): void` | The `TypeError` range checks of `createPool`: `max`, `applicationName`, `connectTimeoutMs` (1 to 2147483647, the most a timer takes), `keepAliveInitialDelayMs`, `checkoutTimeoutMs` when given (greater than `connectTimeoutMs`, which `createPool` has already set to `DEFAULT_CONNECT_TIMEOUT_MS`, 5000, when the caller gave none; at most 2147483647; the text names `5000 by default` when `connectTimeoutByDefault` is `true`), and `requireTls` (a boolean or missing), in that order. |
| `assertPoolKeys` | `assertPoolKeys(options: unknown): void` | The first check of `createPool`: `assertKnownKeys` over the keys of `ICreatePoolOptions`. The list is a `Record<keyof ICreatePoolOptions, true>`, so a new option does not compile until it is listed. Throws `TypeError('Invalid options: expected an object')` or `TypeError('Unknown key in options: <key>')`, so a misspelt `requireTLS` cannot leave `requireTls` at its default. |
| `connectAndCheck` | `connectAndCheck(client, connect, settings): Promise<void>` | The driver's connect then `SHOW timezone` (must be `UTC`), inside one deadline, raced against the `error` event of the client (`watchClientErrors`): pg-pool puts its own listener on a client only after this resolves. On failure counts, logs the closed reason, ends the client without awaiting it, then destroys its socket (`client.connection?.stream?.destroy()`), and rejects with a `DbConnectError`. The listener is off again when it settles. The watch is made before the timer is armed, so a client that is not an `EventEmitter` (no `on` or no `removeListener`) rejects with a `TypeError`, before the connect is started, and leaves no timer. The count and the log line are made by `reportConnectFailure`. What the pool does with that rejection is described in `lib-postgres.md`, `createPool`, points 3 and 6. |
| `watchClientErrors` | `watchClientErrors(client): IClientWatch` | Puts one `error` listener on the client. `dropped` rejects with the first error; `stop()` removes exactly that listener. Throws a `TypeError` when the client has no `on` or no `removeListener` (`assertEmitter` checks both before either is called), so no listener is attached that could not be taken off. |
| `assertEmitter` | `assertEmitter(client): void` | Throws `TypeError('the Client of the driver must be an EventEmitter: it needs on and removeListener')` unless `client.on` and `client.removeListener` are both functions. Called by `watchClientErrors` and by the constructor of the checked client. |
| `reportConnectFailure` | `reportConnectFailure(failure, counterName, settings): void` | Counts `counterName` and logs `warn` `database connection refused` with the closed `reason` of the `DbConnectError` and its short `errorCode` when it has one. Used for a failed connect and a client that cannot be built (`db_pool_connect_failures_total`) and for a checkout timeout (`db_pool_checkout_timeouts_total`). |
| `hideConnectionString` | `hideConnectionString(pool): void` | Makes `pool.options.connectionString` non-enumerable when the pool has an `options` object that owns it (value, writable and configurable unchanged), so a pool that is logged or serialised by default enumeration does not print the URL with its password; `showHidden`, `%o`, `Object.getOwnPropertyNames` and `Reflect.ownKeys` still reach it. Best effort through `Reflect.defineProperty`: frozen or sealed options, or a non-configurable `connectionString`, are left as they are and nothing throws. `createPool` calls it on the pool it makes. |
| `checkedClient` | `checkedClient(Base, settings): IClientConstructor` | The subclass of the driver's `Client` whose `connect` calls `connectAndCheck`, in promise and callback form. Its constructor runs the driver's own, and a throw out of it (node-postgres reads the `sslrootcert` file there) is counted, logged and replaced by a `DbConnectError` `CONNECT_FAILED` with the short code of the error and no text; then `assertEmitter` checks the client. |
| `checkedPool` | `checkedPool(Base, settings): IPoolConstructor` | The subclass `CheckedPool` of the driver's `Pool` that `createPool` returns an instance of. Its `connect`, in promise and callback form, maps the plain `Error` of the checkout timer (`timeout exceeded when trying to connect`, exact class and text) to `DbConnectError` `CHECKOUT_TIMEOUT`, counted under `db_pool_checkout_timeouts_total`, and turns a synchronous throw out of the driver's `connect` into a rejection, or into the error of the callback (a `null` callback is the promise form, as in the driver). A throw of the callback itself is not caught. It also overrides the `newClient(pendingItem)` of pg-pool, which pg-pool calls for a request that waited: when the driver cannot build the client, the pool is pulsed again on the next tick (scheduled first, so that a callback of the request that throws cannot keep the next request from being served), the item is answered once with `callback(error, undefined, noop)` unless its `timedOut` is `true`, and nothing is counted or logged, because the error is the `DbConnectError` that `checkedClient` already counted and logged. A driver pool with no `newClient` gets one `warn` line (`POOL_NEW_CLIENT_MISSING`) for each pool and keeps the old behaviour. |
| `quoteName` | `quoteName(name): string` | A plain name or `schema.name` with each part in double quotes (`"Sales"."Orders"`), the form the catalog functions read without folding the case. The parts have passed `isRoleName`, so none holds a quote. `missingObject` and `missingColumn` bind the schema and the table that way. |
| `IClientShape`, `IClientWatch`, `IClientConstructor`, `IConnectCallback`, `IConnectSettings`, `IReportSettings`, `IPoolShape`, `IPoolConstructor`, `IPoolConnectCallback`, `IPendingItem` | types | The members of the driver client the subclass uses (`connect`, `query`, `end`, `on` / `removeListener` for `error`, and the optional `connection.stream` that a failed connect destroys), the handle `watchClientErrors` returns (`dropped`, `stop`), the constructor, the callback form, the deadline / logger / counter bundle (`IConnectSettings` extends `IReportSettings`, the logger and the counter alone), and the same for the pool: the `connect` and `newClient` of the driver's `Pool` that `checkedPool` overrides, the optional `_pulseQueue`, the pending item pg-pool passes to `newClient` (`callback`, `timedOut`), its constructor and the callback form. |
| `txSettings` | `txSettings(options): ITxSettings` | The `TypeError` checks of `withTx` in the order isolation, lock timeout, retry count, then the defaults applied and the two opening statements built (`BEGIN ...`, `SET LOCAL lock_timeout = <digits>`). |
| `TX_BEGIN_STATEMENTS` | `ReadonlyMap<ITxIsolation, [readWrite, readOnly]>` | The closed table of `BEGIN` texts. A `Map`, so a key that is not an entry (`toString`) finds nothing. |
| `txHandle` | `txHandle(client, state): ITx` | The frozen handle of one attempt, with the one member `query`. Refuses with `DbTxError` `HANDLE_CLOSED` once `state.open` is false, and remembers the first failed statement. |
| `runTxBody` | `runTxBody(client, settings, fn, state): Promise<T>` | The body of one attempt: `BEGIN`, `SET LOCAL lock_timeout`, `fn` with its handle, then `COMMIT`. Closes the handle before the commit. Throws the first failed statement when the server turns `COMMIT` into `ROLLBACK` (or `DbTxError` `COMMIT_ROLLED_BACK`). Sends no `ROLLBACK` itself. |
| `runTxAttempt` | `runTxAttempt(pool, settings, fn): Promise<T>` | One attempt around `runTxBody`: checks out a connection, listens to its `error` event, sends `ROLLBACK` for any throw (a failed rollback does not hide the original error), releases the connection (destroyed after a client error or a failed rollback). |
| `runTxWithRetries` | `runTxWithRetries(pool, settings, fn, retries): Promise<T>` | The retry loop, as a recursion: 55P03 ends it, 40001 and 40P01 are retried after `settings.retryDelay` until `retryMax`, anything else is rethrown. |
| `txFailure` | `txFailure(settings, reason, sqlstate, attempts): Error` | Counts and logs the failure that ends the loop and returns what `settings.errors.internal(reason)` builds. |
| `ITxSettings`, `ITxHandleState` | types | The options after the checks, and what a handle shares with its attempt. |
| `internalFailure` | `internalFailure(sink, counterName, message, fields): TError` | Counts `counterName` (when the sink has a counter), logs `message` with `fields` at `error` level, and returns `sink.errors.internal(fields.reason)`, in that order. Shared by `mapDbError` and `guardVersion`. |
| `IInternalSink` | `IInternalSink<TError, TName>` | The factory's `internal`, a logger with `error`, and an optional counter over the names it emits. |
| `mapTypedError` | `mapTypedError(error, options): TError \| undefined` | Step 2 of `mapDbError`: `DbParseError`, `DbConnectError` and `DbTxError` to their internal reasons; `undefined` for any other value. |
| `mapViolation` | `mapViolation(error, sqlstate, options): TError` | Step 3 of `mapDbError`: the row of the table for the constraint name built with `errors.make`, or `CONSTRAINT_UNMAPPED`, `CONSTRAINT_INTERNAL` or `DETAILS_NOT_SUPPLIED`. |
| `constraintDetails` | `constraintDetails(entry, supplied): Record \| null \| undefined` | The details of a row: the fixed ones plus the listed keys that the caller supplied (own keys only; `undefined` value is missing). `undefined` for a row with no details, `null` when a listed key is missing. |
| `constraintField` | `constraintField(name): { constraint?: string }` | The log field for a constraint name, with no key when there is none. |
| `assertVersionGuardInput` | `assertVersionGuardInput(input): void` | The `TypeError` checks of `guardVersion` in the order field, expected, entity. |
| `versionText` | `versionText(value): string \| undefined` | A version column value as text: a safe integer, or a string of 1 to 19 digits; `undefined` for anything else. |
| `rolePlan` | `rolePlan(options: unknown): IRolePlan` | Reads the options of `assertRole` into a plan, or throws `RoleAssertionError` `INVALID_EXPECTATION`. Nothing here touches the pool. Every field is checked as it is read, because a caller from plain JavaScript may pass anything; the role is handed to the error as it came and printed as `?` unless it is a plain name. |
| `roleCheckOf` | `roleCheckOf(grant: unknown): IRoleCheck \| undefined` | One entry of `expectedGrants` into a check, or `undefined` for a wrong shape: a schema (a plain name with `USAGE` or `CREATE`), a function (`schema.name` with `EXECUTE`), a column grant (a column privilege with a non-empty list of plain names) or a relation (the table privileges). |
| `isRoleName`, `isQualifiedName`, `isOneOf`, `isNameList` | `(value: unknown) => boolean` guards | A plain identifier (letter or `_`, then letters, digits, `_`, `$`, at most 63), `schema.name` of two of them, a string in a list (case counts), and an array of plain identifiers. |
| `ROLE_PRIVILEGES`, `ROLE_ATTRIBUTES` | constants | The privileges accepted per kind of object, and the five attribute flags of the identity row with their reasons, in the order they are tested. |
| `ROLE_CATALOG_SQL` | `{ identity, ownsObjects, memberships, grant: { schema, function, relation, columns } }` | The fixed catalog statements of `assertRole`. Names and privileges are bound as `$1`, `$2`, `$3`, never in the text. A spec holds a golden copy of every text. |
| `checkRoleOnClient` | `checkRoleOnClient(pool, plan): Promise<IRoleAssertion>` | Checks out one connection, runs `runRoleChecks` on it and releases it: destroyed (`release(true)`) if it emitted `error` or failed in the middle of a query, returned if it only failed an assertion. The `error` listener is removed before the release. |
| `runRoleChecks` | `runRoleChecks(client, plan): Promise<number>` | The checks in order (role name, the five attributes, ownership, memberships, `session_user`, each grant); throws the first failure as a `RoleAssertionError`; answers the number of grants checked. |
| `membershipOutsider` | `membershipOutsider(client, allowed): Promise<string \| undefined>` | The first role, by code unit, that the role is a member of and `allowed` does not list. Sorted here so the reported name does not depend on the collation of the database. |
| `missingGrant`, `missingObject`, `missingColumn` | `(client, check) => Promise<IRoleAssertionSubject \| undefined>` | What a check finds missing, as a subject; `undefined` when held. An object check passes only on exactly one row whose `held` is the boolean `true`; a column check names the first listed column with no row or no `true`. The schema and the table are bound as quoted identifiers (`quoteName`), so their case counts; a function name is bound as it is, and the subject names the object as the caller wrote it. |
| `catalogRows`, `catalogRow`, `catalogText`, `catalogFlag` | catalog readers | The rows of a statement (a `TypeError` without a list), exactly one row that is an object, a value that must be text, a value that must be a boolean. A malformed answer throws, which `assertRole` reports as `CHECK_FAILED`, never as a pass. |
| `roleFailureSubject` | `roleFailureSubject(error: unknown): IRoleAssertionSubject` | The `code` of a failure that is not an assertion: the closed reason of a `DbConnectError`, or the string `code` of any other object; an empty subject otherwise. |
| `IRolePlan`, `IRoleCheck`, `IRoleObjectCheck`, `IRoleColumnCheck`, `IRoleRow` | types | The validated options, one expected grant after its shape was checked, and one row of a catalog answer. |
| `postgresState` | `postgresState: IPostgresState` | The registry of the clock slots, read once when the module loads. It finds the frozen registry that an earlier copy of the package put on `globalThis` under `POSTGRES_STATE_KEY` and uses it, makes it (read-only, not enumerable, configurable) when this is the first copy, and throws `DbStateError` `LAYOUT_MISMATCH` for any other value: another layout, an object without one, `null`, a number, text, a function. The one thing that all copies of the package share. |
| `POSTGRES_STATE_KEY`, `POSTGRES_STATE_LAYOUT` | `Symbol.for('@axiumine/koa-utils/postgres-state')`, `1` | The key of the registry and its layout number. The layout changes only when the shape of the registry or of a slot changes in a way an older copy cannot read. A spec holds both as golden values. |
| `clockSlot` | `clockSlot(tx: object): IClockSlot` | The slot of a transaction handle, made empty on first use (`locked`, `instant`, `pending`, `read`), kept in `postgresState.slots`. Private on purpose: its fields bypass the write guard of the clock, so no consumer needs it; `lockTaken` and `createDbClock` are the doors. |
| `clockInstant` | `clockInstant(rows): number` | The instant from the rows of the clock statement: exactly one row with a text `ms` (else `BAD_RESULT`), through the `int8` parser, then a safe-integer check (else `UNSAFE_INSTANT`). |
| `clockStatement` | `clockStatement(seam: unknown): string` | The statement a clock runs: `CLOCK_SQL` without a seam; with one, the checks in order (an object, a non-empty `statement`, a boolean `allowed`, `allowed` true) and the statement. Not allowed is `DbClockError` `SEAM_REFUSED`. |
| `lockOrderPlan` | `lockOrderPlan(spec: unknown): ILockOrderPlan` | Checks a lock-order spec and copies it into maps: one order per mode, the rank of each helper in each mode it names (numbered from 1), the default order, the helper names. A `TypeError` for a spec that would leave the order silently off. Every lookup is a `Map` or `Set`, so a name such as `__proto__` is never a key by accident. |
| `admitLock` | `admitLock(plan, state, helper): ILockAdmission \| undefined` | The check of one request: unknown helper (`TypeError`), a helper with no rank in the mode (`MODE_REQUIRED` in the default mode, `NOT_IN_MODE_ORDER` in another, or `undefined` with the check off), a lower rank than the recorded one (`RANK_INVERSION`), else `{ rank }`. Records nothing. |
| `rankCheckOption` | `rankCheckOption(value: unknown): boolean \| undefined` | A `rankCheck` option as given, or a `TypeError` when it is neither a boolean nor missing. |
| `IPostgresState`, `IClockSlot`, `ILockOrderPlan`, `IModeOrder`, `IHelperRank`, `ITrackerState` | types | The registry, one slot, a checked spec, the order of one mode with the rank each helper takes in it, and what a tracker knows about one transaction. |
