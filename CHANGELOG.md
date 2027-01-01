# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Security

- Development dependencies only (no change to the published package): the lockfile moves to patched `mongodb`, `minimatch` and `semver`; `mongodb-memory-server-core` is resolved to `mongodb` `~7.10`.

### Changed

- Qodana token in CI (no change to the published package): `qodana.yml` reads it from Infisical with the job's GitHub OIDC token instead of the `QODANA_TOKEN` repository secret.
- Qodana in CI (no change to the published package): the tests run in their own job, `Coverage for Qodana`, which has no `id-token`, and the scan job gets only the coverage report, as an artifact.
- Mutation testing (no change to the published package): `yarn mutation` builds `dist/` and `dist-test/` before Stryker runs, so results of an earlier run are reused. The initial test run has a 15 minute limit, and CI runs it twice a week.
- CI runners (no change to the published package): every job runs on the self-hosted CI server (label `runner4`), Dependabot pull requests included. A fork's pull request still runs on `ubuntu-24.04`, and `scorecard.yml` and the npm publish job stay GitHub-hosted.
- Repository branch flow (no change to the published package): `main` is the only long-lived branch and changes only through pull requests; `dev` and `staging` are gone. A pull request runs no CI of the repository. The full CI (tests, coverage, CodeQL, Semgrep, Qodana, dependency audit, Trivy) runs when a tag `vX.Y.Z` is pushed, and `release.yml` publishes only after a green tag run of `ci.yml`, `codeql.yml`, `semgrep.yml` and `qodana.yml`. Every job runs on a self-hosted runner except `scorecard.yml` and the npm publish job. This replaces the three-branch flow of the entry below.
- Repository branch flow (no change to the published package): work lands on `dev` through squash-merged pull requests; `staging` and `main` change only through merge-commit promotion pull requests (`dev` → `staging` → `main`). Contributors branch from `dev`; see `CONTRIBUTING.md`.
- `release.yml` accepts a green `qodana.yml` push run on the same tree as the tagged commit, because a promotion merge commit on `main` is a new commit with the tree of the `staging` tip.
- The Semgrep image of `semgrep.yml` and `release.yml` moves from 1.169.0 to 1.190.0 (tag and digest; no change to the published package). The canaries (27 must-fire, 15 must-not-fire, 3 known-gap) and the scan of `src/` with the custom rules and the registry packs give the same result with both versions; `.mts` is still not a target of Semgrep, so the shadow tree stays.

## 12.0.0 — 2026-12-02

Fixes the defects a security audit of 11.0.0 found in the session flow, the Koa auth middleware, the verify-email, email-change and password-reset flows, `signUp` and its mails, the core helpers, the GLB sanitiser, the PDF and image re-encode, the upload helpers, the S3 functions, the PostgreSQL kit and the legacy data sources. **Many behaviours change and several changes are breaking (marked "Breaking"): read "Changed" before upgrading.** In short: `refresh` needs a refresh session, a committed password reset now ends every session of the account and `revokeUserSessions` ends the sessions of any user (the Redis user needs new commands on a new key family, see "Upgrading from 11.x: session revocation" in `docs/security.md`), logins and refresh need a Redis user that may run `MULTI` and `EXEC`, images and PDFs get limits that refuse very large or very dense files, a GLB gets limits on nesting, on the depth of its node hierarchy and on the size of its output, and the GLB sanitiser runs in a worker thread (it throws a busy error when its line is full, and refuses a file that needs too much memory or time), `createS3Client` and the image re-encode functions refuse options they do not know, and the MariaDB data source reads `MARIADB_RETRY` and `MARIADB_TIMEOUT` differently.

### Added

- `REDIS_CONNECT_TIMEOUT`, `REDIS_COMMAND_TIMEOUT` and `REDIS_OFFLINE_QUEUE`. `RedisConnect` waits at most `REDIS_CONNECT_TIMEOUT` milliseconds for `connect()` (default 30000, `0` waits for ever, digits only); `REDIS_COMMAND_TIMEOUT` (default 5000, `0` for none, digits only, a value above 2147483647 cut at it) is the `commandOptions.timeout` of the client (of the cluster, at its own level), which bounds only the wait of a command in the client queue before it is written, not the wait for the reply to a command already sent; it is also the deadline around the three `multi().exec()` chains of the package (`storeRedisSessionKey`, `deleteRefreshSession`, `ensureUserStamp`), which does cover the reply (node-redis 6.3.x and earlier put no timeout on a chain); `REDIS_OFFLINE_QUEUE=false` (exactly) sets `disableOfflineQueue`, so a plain command sent while the socket is down fails at once with `ClientOfflineError` (the three chains fail at once only from @redis/client 6.4.0; before that they end at the next socket error or at the deadline). The package sets no `commandsQueueMaxLength`, `socketTimeout` or capped reconnect strategy. `RedisDisconnect` also works on a node-redis 4.x client, which has no `close` (it uses `quit`), and its error line carries the cause, as the `RedisConnect` listener does. See `docs/code/data-sources.md`.
- Opt-in `__Host-` name for the refresh cookie (audit finding B-34). The environment variable `REFRESH_COOKIE_HOST_PREFIX`, read at each call: unset, empty or `false` (the default) keeps the name `refresh_token`, and then every `Set-Cookie` header and every read is exactly what it was without the variable. `migrate` is the passage: login and `refresh` set `__Host-refresh_token`, and the old `refresh_token` pair too (with the same value) until the request carries a complete `__Host-` pair, then the old pair is expired; the guards read the `__Host-` pair when both of its names occur, otherwise the old pair. `true` sets and reads `__Host-refresh_token` only (a `refresh_token` pair in the request is ignored) and expires the old pair at login and refresh. `logout` and the `204` path of `authenticatedLogoutHandler` expire both pairs under `migrate` and `true`. A browser accepts a `__Host-` cookie only from the host itself, over TLS, with `Path=/` and no `Domain`, so a sibling subdomain can no longer plant or overwrite it (L28 of `docs/security.md`); your proxy must add `Secure` to `__Host-refresh_token` and to `__Host-refresh_token.sig`, the clearing headers included, because the package keeps `secure: false` in source. Any other value of the variable is a plain `Error` that names it: thrown when `authenticatedAuthorizationHandler(keys)` and `authenticatedLogoutHandler(keys)` are created, and at each use (`verifySignedRefreshToken`, the `logout` mutation before its `try`, and `refresh` and `issueLoginSession` before their first Redis write). Not breaking while the variable is unset. With `true`, code of yours that names the cookie (a custom login that sets it, a route, a log filter or a firewall rule) must use the new name; `setLoginCookies` is the way to set it. The signature of a pair is made and checked over the name of that pair. Types: the key of `ICookies.set` and `ICookies.get` and the keys of `TCookieRefreshToken` now include `__Host-refresh_token` (and its `.sig` in the latter); `IContextLogin` gains an optional `request.header`, which `setLoginCookies` reads under `migrate`. Docs: `docs/security.md` (L28, section 8 of the upgrade page: what the name does not stop, the proxy rules, the check before `true`, the order of the switch, and what a return to unset costs). The specs prove the headers on a real Koa app and walk a model cookie jar through the modes; the browser side was not run.
- `lib/db/login/ILoginSetPaths` and `lib/db/login/ILoginUnsetPaths`: types for the `$set` and `$unset` payloads of a login update, written with dotted keys (`'login.lastLogin'`, `'login.firstLogin'`, `'account.rememberMe'`). Each key changes one field only. The package's own login writers use them.
- `lib/escapeHtml`: `escapeHtml(value: string | number): string`, the encoder the package uses for every value in the HTML part of its own mails, now public. It maps `&`, `<`, `>`, `"` and `'` to `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;` and leaves everything else as it is. It is correct for HTML text and for a quoted attribute value, in both quote styles, and not for a URL (a `javascript:` scheme survives it), an unquoted attribute value, or the inside of `<script>`, `<style>` or an inline event handler. Use it in place of `StringLib.cleanHtml` (which only strips complete `<...>` spans) and around the arguments of `StringLib.makeLink`; `cleanHtml`, `cleanHtmlUndefined` and `makeLink` themselves are unchanged. It loads no peer.
- `graphQL/models/MongoDB/log/LogThrowObjectId` and `graphQL/models/MongoDB/log/LogStatsGraphqlObjectId` (with the types `ILogThrowObjectIdSchema` and `IStatsGraphqlObjectIdSchema`): the log models with `u` typed as an ObjectId, the type of every user id this package produces. The fields are those of `LogThrow` and `LogStatsGraphql`. Each has its own model name (`LogThrowObjectId`, `LogStatsGraphqlObjectId`) and its own collection (`logThrowObjectId`, `logStatsGraphqlObjectId`), so it never shares a collection with the Number model and never raises `OverwriteModelError`. `LogThrow` and `LogStatsGraphql` are unchanged, with their `u` as a Number and their collections `logThrow` and `logStatsGraphql`: pick the pair by the import path, nothing is migrated. Both new models load `mongoose`, like the old ones.
- `sanitiseGlb` and `sanitiseGlbFile`: a limit `maxNodeDepth` (default 256), the depth of the node hierarchy, counted in nodes on the longest chain through `children`.
- `sanitiseGlb` and `sanitiseGlbFile`: two limits that count what the heap of the thread pays for, `maxJsonObjects` (default 100 000: every array and object in the JSON chunk, counted on the text before it is parsed) and `maxScenes` (default 32). Both refuse as `LIMIT_EXCEEDED` with the name of the limit.
- `reEncodePdf` and `uploadTempPdf` (`reEncode`): option `linkSchemes`, the schemes an address of a URI action may have to stay in the file, in lower case and without the colon (default `['http', 'https', 'mailto']`). A misspelt value (not a list, an upper case name, a colon) throws a `TypeError` before the file is read.
- New reject code `REWRITE_FAILED` in `GLB_REJECT_CODES`: glTF Transform could not write the clean copy of a file that passed every check.
- New reject codes `OUT_OF_MEMORY` and `TIMEOUT` in `GLB_REJECT_CODES`: the worker thread of the sanitiser needed more of its 256 MB of heap, or took longer than the `timeout` of the call. Code that switches over the whole list must handle both.
- `sanitiseGlb` and `sanitiseGlbFile`: a limit `maxOutputBytes`, the size of the sanitised file (default twice `maxBytes`, 64 MiB with the defaults of `GLB_POLICY_DEFAULTS`). A result over it is refused as `LIMIT_EXCEEDED` (`limit: 'maxOutputBytes'`); `sanitiseGlbFile` deletes the file then, as for every refusal, and never replaces it with a refused result.
- `sanitiseGlb` and `sanitiseGlbFile`: two options of the call, `timeout` (default 30 000 ms, counted from the start of the thread) and `maxWaiting` (default 100, the calls that may wait for a turn). They are not members of the policy. The types `IGlbCallOptions` and `ISanitiseGlbOptions` (`Partial<IGlbPolicy> & IGlbCallOptions`) are exported from `files/sanitiseGlb`.
- `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp`: a third argument `options` with `maxPixels` (default 50 331 648) and `maxWaiting` (default 100). A misspelt key, `null`, or a value that is not a whole number from 1 throws a `TypeError` before the file is read.
- `uploadTempImage`: option `maxWaiting` (default 100), the number of uploads that may wait for a turn to be re-encoded.
- `files/IReEncodeLimits`: the type of the options above, a type-only subpath that loads no peer.
- `uploadTempImage`, `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp`: option `timeout` (milliseconds, default 120 000, a whole number from 1 to 3 600 000), see Changed, and option `maxOutputBytes` (no default, a whole number from 1): a result over the cap is removed and the call is refused with `Error('Error processing the image')` (`Error('Error storing image')` from `uploadTempImage`, which also removes the upload). When the output is the source file (its extension already is the target one, `reEncodeToJpeg('photo.jpeg', 100, { maxOutputBytes })`) the source is written back as it was, same file, mode and owner, and nothing is removed. The check runs after the file is written, so it bounds what is kept, not the disk used while the file is written. A 4.3 MB JPEG of noise became a 63 MB lossless WebP; `webp: { lossless: false, quality: 85 }` is the recipe for a smaller file.
- `storeUploadAsTemp`: option `mode` (a whole number from 1 to 511, `0o777`), the mode of the stored file, and option `allowedExtensions` (a non-empty array of lower-case extensions such as `['.jpg', '.png']`): an upload with any other extension is refused with `Error('Invalid file extension')` before the upload is opened, so no byte is read and no file is written. Both are opt in; without them nothing changes.
- `uploadTempImage` and `uploadTempPdf`: option `tempMode` (a whole number from 1 to 511 that includes `0o600`: a mode without the read or the write bit of the owner, such as `0o444`, is a `TypeError` naming `tempMode`; one rule for both functions, although a PDF stored without `reEncode` is only read), handed to `storeUploadAsTemp` as `mode`. `uploadTempImage` creates the WebP with the same mode before `sharp` writes into it, exclusively (`wx`): a file or a link that is already at the path of the WebP refuses the call and is not written to; `uploadTempPdf` rewrites the file in place, which keeps the mode. **A mode that `clamd` cannot read makes it refuse every upload when it reads the file by path** (the unix socket, the default): `0o600` when `clamd` runs as another user than your service, `0o640` when its user is not in the file's group, and `scanVirus` then fails closed with `SCAN_FAILED` for each upload. A `clamd` reached over TCP does not need to read the file. The default mode is unchanged, for that reason.
- `lib/Redis/revokeUserSessions`: `revokeUserSessions(userId)` ends every session of a user that was issued before the call, access and refresh, with one `SETEX` of a fresh random mark (`<REDIS_KEY>stamp:<id>`). It needs no list of session keys, deletes none and is idempotent. Call it after you write `disabled` or `deleted` on an account: nothing in the package notices that flag. `userId` is an `ObjectId` or 24 hexadecimal digits in any case; anything else is a `TypeError` before Redis is called. Loading it loads `redis`.
- `lib/Redis/ensureUserStamp`: `ensureUserStamp(userId)` creates the user's mark when it is absent, renews its TTL and returns it, in one `MULTI` on one key (`SETNX`, `EXPIRE`, `GET`). For a login of your own that writes its own `access:` and `refresh:` hashes: write the result as the field `stamp` of both. The JSDoc and `docs/code/lib-utilities.md` give the two orders that are safe against a concurrent password reset. Loading it loads `redis`.
- `lib/Redis/readUserStamp`: `readUserStamp(userId)` answers the current mark, or `null`. One `GET`. For a guard of your own. Loading it loads `redis`.
- `lib/access/isStampCurrent`: `isStampCurrent(sessionStamp, mark)`, the pure check of a session against the mark. A stamped session is valid only while its stamp equals the mark (an absent mark never matches), a legacy session with no stamp is valid while the mark is absent or a seed. It reaches no peer.
- `createResetPwdFlow` and `createUpdatePasswordMutation` take `revokeSessions?: TRevokeSessions | false`. Omitted is the package default (`revokeUserSessions`), `false` is none, a function is yours and receives the account `_id`. `TRevokeSessions` is exported from `lib/access/accessPaths`. The function runs at least twice per reset, so it must be idempotent and fast; each call is cut off after 3 seconds.
- `ctx.state.user.stamp` (type `stamp?: string | undefined` in `IContextAuthenticatedResource` and `IContextRefresh`), and the field `stamp` in the `access:` and `refresh:` Redis hashes: the copy of the user's mark that the session was issued with. `stamp` is a reserved field name.
- `createPool`: option `checkoutTimeoutMs` (a whole number greater than `connectTimeoutMs`, at most 2147483647), the `connectionTimeoutMillis` of the driver. It bounds a checkout that waits behind a full pool, which otherwise waits for ever. Not set by default. When `connectTimeoutMs` is not given its bound is `DEFAULT_CONNECT_TIMEOUT_MS` (5000), so a value of 5000 or less needs a smaller `connectTimeoutMs` too. A checkout that times out rejects with a `DbConnectError` with the reason `CHECKOUT_TIMEOUT` (below). A request that waited in the queue can reach this timeout while its connect is still running; its connect then either fails on its own deadline (counted and logged) or finishes, and the client goes idle in the pool with nothing counted or logged.
- `DbConnectError` reason `CHECKOUT_TIMEOUT`, the last entry of `DB_CONNECT_REASONS`, and the counter name `db_pool_checkout_timeouts_total` in `IPoolCounterName`. The pool `createPool` returns is an instance of a subclass of the driver's `Pool` whose `connect` (promise and callback form, so `pool.query` too) maps the driver's plain `Error` of the checkout timer (`timeout exceeded when trying to connect`, exact class and text, nothing else) to it, counts it under the new name (not under `db_pool_connect_failures_total`, so that a saturated pool is not read as a failing database) and logs `warn` `database connection refused` with that reason. A spec reads the installed pg-pool and fails when the text is not there any more. A `switch` over `IDbConnectReason` that was exhaustive needs a case for it. `IPoolCounterName` has a third name, so a `counter` typed with only the two older names, or a `Record<IPoolCounterName, ...>` written with two keys, no longer compiles: type it as `IPoolCounter` or `(name: string) => void`. A lookup keyed by name must handle `db_pool_checkout_timeouts_total`, which is emitted only when `checkoutTimeoutMs` is set.
- `createPool`: option `requireTls` (default `false`). When `true`, a URL that does not carry `sslmode=verify-full` (none, `disable`, `no-verify`, `require`, `prefer`, `verify-ca`, any other value) is refused with `DbConnectError` `URL_INVALID`, whatever the host: there is no exemption for a loopback host, so a service that runs without TLS in development passes `requireTls: !isDev`. A value that is neither a boolean nor missing is a `TypeError`.
- `putObject`, `headObject`, `deleteObject` and `getObjectToFile`: the input takes `signal` (an `AbortSignal`) and `timeoutMs` (a whole number of milliseconds from 1 to 2147483647). `timeoutMs` bounds the whole call, counted from the moment the function is called, the retries and, for `getObjectToFile`, the transfer of the body included; `signal` ends it when it aborts. An abort before the answer rejects with an error whose `name` is always `AbortError`: when the reason of the abort is an `Error` (always so for `timeoutMs`, whose reason is a `TimeoutError`, and for `abort()` with no argument, a `DOMException`) the message is `Request aborted` and `cause` is that reason, and for any other reason, such as `abort('stop')`, the message is the reason as text and there is no `cause` (that is the SDK's behaviour: match on `err.name` and read `signal.reason`); an abort while `getObjectToFile` reads the body rejects with an `Error` `aborted` (code `ECONNRESET`) and removes the file. A value that is not valid is a `TypeError` before anything is sent. With neither field the call sends what it sent before. `docs/code/s3.md` has the table of what a caller sees.
- `lib/access/tokenDigest`: `tokenDigest(token)` returns the SHA-256 of the UTF-16LE bytes of a token (not of its UTF-8 text: a digest made from the UTF-8 text does not match, so call `tokenDigest` and never compute it yourself) as 43 characters of base64url. It throws a `TypeError` for anything that is not a string, a `Buffer`, a `Uint8Array` or a `DataView` included, and an empty token never verifies, not even against the stored digest of `''`. It is the value a token slot stores (`account.email.hash`, `account.resetHash`). A consumer that writes its own tokens into those slots stores `tokenDigest(token)` and mails the token.
- `IVerifyEmailMailer` has two optional members, `registrationPending(email)` and `wrongHashNotice(email)`, and `SocketLabsLib` has the matching methods of the same names (`socketLabsVerifyEmailMailer` implements both). A mailer that does not have them stays valid: `signUp` falls back to `emailAlreadyValid` and `handleIfHashBad` to `wrongHash(email, strike)`. `throttleMailer` offers each one only when the mailer it wraps has it, debounced under its own key kind (`registrationPending:<address>`, `wrongHashNotice:<address>`), so a custom mailer without them is unchanged. `registrationPending` tells an unconfirmed address that somebody tried to register it again and that the way to finish is the password reset of the site, which also confirms it; it never mentions the activation link. `wrongHashNotice` is the wrong-hash mail without a count of attempts remaining. A mailer that is derived from one that already has `wrongHashNotice` (one built by spreading `socketLabsVerifyEmailMailer`, or an instance or a subclass of `SocketLabsLib`) has it too, so the activation route and `emailChangeHashVerify` now call `wrongHashNotice` and no longer call a `wrongHash` you overrode: override `wrongHashNotice` as well.
- `IVerifyEmailMailer.emailChangeRequestTooOld(email)` (optional) and `SocketLabsLib.emailChangeRequestTooOld` (subject "Email change link expired"): the notice an email-change confirmation gets when its link is older than 3 days. It says that the link has expired and that the address was not changed, and never speaks of the activation link or of registering again, which `hashReqTooOld` does. `emailChangeHashVerify` sends it, and a mailer without the member gets `hashReqTooOld` as before. `throttleMailer` offers it only when the mailer it wraps has it, debounced under its own key kind (`emailChangeRequestTooOld:<address>`); `socketLabsVerifyEmailMailer` implements it. A mailer derived from one that has it (a spread of `socketLabsVerifyEmailMailer`, an instance or a subclass of `SocketLabsLib`) has it too, so an overridden `hashReqTooOld` is no longer called for an email change: override `emailChangeRequestTooOld` as well.
- `lib/db/ensurePendingRegistrationTtl`: `ensurePendingRegistrationTtl(model, { paths, expireAfterSeconds })` makes MongoDB delete a registration nobody activated, with a partial TTL index (`pendingRegistrationTtl`) on the `dateLastReq` path for the rows whose `valid` path is `false`. **Off unless you call it, once, at start-up.** A pending row used to stay for ever when its link was never clicked. It refuses a life that is not a whole number of seconds, is over 2147483647 or is 3 days (259200) or less, the life of the activation link (`RangeError`), and a `valid` or `dateLastReq` path that is not a non-empty string (`TypeError`, before any database call), and reports an index on the same key or under the same name with other options with an `Error` that names it, changing nothing (drop it and call again to change the life). A second call with the same options is a no-op (`{ created: false }`), also on a collection created with a default collation, which the server lists on every index: the wanted options carry that collation, so it is not read as another option. **The server deletes the row whatever `onAbandon` says**: a flow set to `'keep'` or `'soft-delete'` loses its pending rows, and a pending row flagged `disabled` or `deleted` goes with them (the index tests `valid` only). On a collection that already holds old pending rows the first build is followed within about a minute by the deletion of all of them, which cannot be undone: count them first (`docs/code/lib-db.md` has the query). `Model.syncIndexes()` drops this index. A new subpath, `./lib/db/ensurePendingRegistrationTtl`; it loads no peer at import (`mongoose` appears in its `.d.mts` only).
- `IResetPwdPaths.valid` (`valid?: string | undefined`, default `account.email.valid`) and `DEFAULT_RESET_PWD_PATHS.valid`: the flag a password reset sets (see Changed). `undefined` writes nothing.

### Changed

- **Breaking:** `REDIS_KEY` must be set. An unset variable is a plain `Error` that names it (`[Redis] REDIS_KEY is not set. Set it to a key prefix such as "app:" (an empty string means no prefix).`), thrown at each of the places that build a key (the resource and refresh guards, the logout guard, `logout`, `refresh`, the login session write, `userStampKey` and so `revokeUserSessions`, `ensureUserStamp` and `readUserStamp`) and first in `RedisConnect`; before, an unset variable put the text `undefined` in every key (`undefinedaccess:<uuid>`). Three things follow. `RedisConnect` refuses to start without `REDIS_KEY`, a consumer that uses `redisClient` only as a cache included: give it any value, or an empty one. An empty `REDIS_KEY=` is a real value and means no prefix. A deployment that ran with it unset holds all its keys under the prefix `undefined`, so after the upgrade every user logs in again unless you set `REDIS_KEY=undefined`, which keeps every session and every mark. `logout` reads the prefix before its `try`, so the error reaches the app and is not swallowed into a `true` that leaves the session alive.
- **Breaking:** `RedisConnect` no longer waits for ever. When `connect()` has not finished after `REDIS_CONNECT_TIMEOUT` ms (default 30000), it reports the timeout to Sentry once, destroys the client (`destroy()`, or `disconnect()` on a 4.x client) and throws `{ message: '[Redis] FAIL: Unable to connect to the database', shutdown: true }`, the object the MariaDB connect throws. A caller that treated any throw as a bug now gets that object after 30 s: handle it as the other connect helpers (log and exit). With a single client this is also how a wrong password, an unreachable host, or a DNS or TLS failure ends, because node-redis retries and `connect()` does not reject; the cause is in the `Redis Client Error` lines and the first Sentry report only. `REDIS_CONNECT_TIMEOUT=0` restores the old wait. A rejection that is not the timeout propagates unchanged: a second call on an open client (`Socket already opened`), a client closed meanwhile, and on a cluster a failed discovery of the root nodes.
- **Breaking:** A Redis command now stops waiting in the client queue after `REDIS_COMMAND_TIMEOUT` ms (default 5000) when it has not been written yet (node-redis 5.6.0 and later; during a reconnect, for instance), and each of the three `multi().exec()` chains of the package stops waiting for its reply after the same time and rejects with `Redis did not answer in <n> ms`. The timeout does not bound the wait for the reply to a plain command already sent (the guards' `HGETALL` and `GET`, `readUserStamp`, the plain `del` of `logout`): a server that stops answering after the write leaves it pending, as before 12.0.0; only `socket.socketTimeout`, which the package does not set, would bound it. The deadline of a chain cuts the wait, not the command: the command can still run on the server. `REDIS_OFFLINE_QUEUE=false` is opt-in and changes nothing while unset.
- **Breaking (Sentry):** the `error` listener of `RedisConnect` still logs every client error, but reports to Sentry only the first error of an outage (node-redis emits one about every 2 seconds while Redis is down). It reports again after `ready` (`node-ready` for a cluster) or a new `RedisConnect` call. A dashboard or alert that counted one event per attempt now sees one per outage.
- **Breaking:** `refresh` now answers `499` (`Token Required`) and does nothing else unless `ctx.state.user` exists, its `refreshToken` is a non-empty string, its `id` is an ObjectId or a string of exactly 24 hexadecimal digits (see the entry on the `id` below) and its `stamp` is a non-empty string. Of the middleware in this package only `authenticatedAuthorizationHandler` sets all three. A guard of your own in front of `refresh` must set `ctx.state.user.stamp` to the mark it validated the session against (`ensureUserStamp`, then `isStampCurrent`). A route that ran `refresh` behind `authenticatedResourceHandler`, `authenticatedLogoutHandler` or no guard now gets `499`. Before, behind `authenticatedResourceHandler` it issued a 90-day refresh session from a bare access token, and behind `authenticatedLogoutHandler` or the `x-introspectioncode` bypass it failed with a raw `TypeError`. A consumer's own middleware must set the real user id.
- **Breaking:** `refresh` accepts only a real user id. In `readRefreshState` the id is read as text without calling `toString` (a string as it is, an ObjectId or anything with a `toHexString()` method through that method), lower-cased, and must be exactly 24 hexadecimal digits. Anything else (`''`, `0`, `false`, `{}`, `[]`, `'xyz'`, 23 or 25 digits, an object whose `toHexString()` gives `zz`) answers `499` (`throwRefreshTokenRequired`) before anything is written. Before, only `undefined` and `null` were refused: a wrong id wrote two junk hashes and a cookie that the package's own guards then answered with `498`, and an object whose `toString` threw escaped as a raw error. Both new hashes now carry the lower-case text, so one user never has two spellings, and `refresh` never calls `toString` on the id (the access hash is built from a copy of `ctx.state.user` without `id`, which is set from that text). Breaking only for a guard of your own that sets another `ctx.state.user.id` shape; the package's own guards set an ObjectId. The check imports no `mongoose`, so the runtime reach of `refresh` in `peer-reach.json` does not change.
- **Breaking:** A refresh token works once (audit finding B-07). After both new hashes are written, `refresh` deletes the old refresh key and checks the reply: only the call whose `DEL` answered `1` sets the cookie. Any other call (two tabs that refresh with one cookie at the same instant, or a refresh that a finished `logout` overtook) deletes its own two new keys (best effort), sets no cookie and answers `498` (`throwRefreshTokenExpiredOrDeleted`). That is an expected outcome and is not reported to Sentry. A test of yours that stubs `redisClient.del` for `refresh` must make it resolve `1`: any other reply, `undefined` and `0` included, is read as a lost race and answers `498`. Through 11.0.0 both calls succeeded and two live lineages came out of one cookie. What a client must do: let one tab refresh at a time (the Web Locks API or a `BroadcastChannel`), or try the refresh once more after a short wait before it treats the session as ended. A client that reads a `498` from `refresh` as the end of the session now logs out the second of two simultaneous tabs. Not closed: a `logout` whose delete of the old refresh entry runs after the winning refresh's `DEL` (it arrives after the refresh, or it passed its guard before the `DEL`) finds no entry, answers `204` (the handler) or `true` (the mutation), and does not end the successor session (see `docs/security.md`, R2 and L26).
- **Breaking:** A request that carries more than one `refresh_token` cookie, or more than one `refresh_token.sig`, now answers `401` (`Duplicate Refresh Cookie`) in `verifySignedRefreshToken`, and so in `authenticatedAuthorizationHandler` and in `authenticatedLogoutHandler`, before the signature is checked (audit findings B-31 and B-34). Through 11.0.0 the last cookie won, so a cookie planted by a sibling subdomain for the parent domain could replace the real one. Breaking for a browser that carries duplicates today: it can neither refresh nor log out through the package until the stray cookie is removed at the client or at the proxy, or expires (a cookie left over from a change of path expires at most 90 days after the package set it; one planted from a sibling subdomain lasts as long as its planter chose, and the package cannot shorten it). A lone planted pair is not stopped by this (see L28 of `docs/security.md`, which also says what a proxy rule for the cookie `Path` needs).
- **Breaking (type only):** `accessTokenOptions` and `refreshTokenOptions` no longer carry `expirationDate: 0`. It is not an HTTP cookie attribute, the cookies library ignored it, and it never reached a `Set-Cookie` header, so no cookie changes. Code that reads `refreshTokenOptions.expirationDate` stops compiling. The optional `expirationDate` member stays in the options type of `ICookies`, so a consumer's own object or mock still compiles.
- `refresh` leaves `ctx.state.user` untouched. The new refresh hash is `{ id, access, stamp }`, as at login, and the new access hash no longer carries the previous `access` token or the `refreshToken`. A field a consumer added to the refresh hash reaches the access hash of the first rotation only: the rotated refresh hash holds just `id`, `access` and `stamp`, so the access hash made by the next `refresh` no longer has it, unless the consumer writes it to the new refresh hash again. The old refresh key is deleted through `buildPrefixedRedisKey`: a `refreshToken` that is a bare uuid (hand-wired context) is now prefixed, so the real session is deleted; a prefixed token behaves as before.
- **Breaking:** Login and `refresh` write each session hash and its TTL in one `MULTI`/`EXEC`. Tests that stub `redisClient.hSet` and `expire` must now stub `redisClient.multi`. The Redis user, and any proxy in front of Redis, must be allowed to run `MULTI` and `EXEC`: without them login and `refresh` answer `500`, with no fallback.
- **Breaking:** A committed password reset now ends every session of the account, on every device, the one that did the reset included. `updatePassword` revokes twice: as the last step of the transaction (a failure aborts the reset: password unchanged, link still valid, `500`) and after the commit, before the confirmation mail (a failure goes to Sentry and the answer is still `true`). Pass `revokeSessions: false` to `createResetPwdFlow` to keep the old behaviour, or your own function. The bound `updatePassword` export for `UserBase` takes no option: a consumer of it that must opt out (a process that never calls `RedisConnect()`) uses `createResetPwdFlow({ model: UserBase, revokeSessions: false }).updatePassword`. `createUpdatePasswordMutation` takes the same option, but its reader and writers are internal, so only a consumer that brings its own can call it.
- **Breaking:** The Redis user needs the commands of its role on `<REDIS_KEY>stamp:*`, in addition to `access:*` and `refresh:*`: resource service `+hgetall +get`; login `+multi +exec +hset +expire +del +setnx +get`; refresh (guard and resolver) the login set plus `+hgetall`; logout `+hget +multi +exec +del` (`+multi +exec` are new: a logout user without them still ends the refresh session through a plain `DEL`, reported to Sentry at every logout, and the access token that the refresh hash names stays valid until its own TTL); a caller of `revokeUserSessions`, the reset flow included, `+setex`. Without them login, refresh and the resource middleware answer `500`. The maintainers test this package against Redis 8 only; older servers are not tested. The client is the npm package `redis` (node-redis), not the server: 6.3.1 is the version in this repository's `devDependencies`, and the peer range `<7` also allows 4.x and 5.x; only 4.7.1 and 5.12.4 of the npm client package `redis` were run, against the specs only, not against a real server (see L27 of `docs/security.md`). No Lua, `WATCH` or `SCAN`.
- **Breaking:** Every authenticated request makes one more Redis round trip, a `GET` of the user's mark after the `HGETALL`, and login and refresh make one more transaction (`MULTI` of `SETNX`, `EXPIRE`, `GET`). The `GET` is not cached, on purpose. It must reach the primary: do not set `useReplicas` on a cluster client.
- **Breaking:** With `redis` installed, `updatePassword` needs `RedisConnect()` called in its process, and the same `REDIS_KEY` and Redis as the process that serves the sessions. Without `+setex`, or without a connection (`RedisConnect()` not called in that process), every reset answers `500` and changes nothing, and so does an unset `REDIS_KEY`; with another `REDIS_KEY` that is set, or another Redis instance, the reset succeeds and ends no session, and nothing reports it. Pass `revokeSessions: false`, or your own function, if that process does not hold the package's Redis sessions (a split deployment). With `redis` not installed the default revoke does nothing, and reports once to Sentry (`captureMessage`) and to `console.warn` that the sessions of the account were not ended.
- **Breaking:** The default revoke needs the account `_id` to be an `ObjectId` or 24 hexadecimal digits. A model with another `_id` type makes every reset answer `500` and change nothing (the first revoke is the last step of the transaction, so its `TypeError` aborts it and the writes before it roll back): pass your own `revokeSessions`, or `false`.
- **Breaking:** A custom `revokeSessions` runs at least twice per reset: inside the transaction, again after the commit, and once more for every re-run of the transaction callback. Make it idempotent and fast.
- **Breaking:** The session hashes gain the field `stamp`, and `ctx.state.user` gains `stamp`. `stamp` is a reserved field name.
- **Breaking:** A login of your own that writes its own `access:` and `refresh:` hashes and uses this package's middleware must call `ensureUserStamp` and write `stamp` into both hashes, in one of two orders. Recipe A, for a login that does not write the user document: read only the `_id` by email, call `ensureUserStamp`, read and verify the credentials, write both hashes. Recipe B, what the package logins do: inside one MongoDB transaction, read and verify the credentials, call `ensureUserStamp`, write the user document (for example `login.lastLogin`), and write both hashes after the commit. Recipe A depends on the second revoke of a reset: if it fails, a session made between the first revoke and the commit keeps the old password alive; Recipe B does not. Otherwise, after the first revoke of that user, every new session of that user answers `498`.
- **Breaking:** A guard of your own that reads the `access:` or `refresh:` hashes must call `readUserStamp` and `isStampCurrent`, or it keeps accepting revoked sessions. A custom refresh guard must also set `ctx.state.user.stamp`: `refresh` answers `499` unless it is a non-empty string.
- **Breaking:** Login now touches Redis inside the MongoDB transaction: the three login mutations read the user's mark after the credentials and before the `lastLogin` write, under a 3000 ms deadline. If Redis is down or hangs, the login answers `500` before `lastLogin` is written. Before, a Redis failure happened after the commit and left `lastLogin` updated.
- **Breaking:** An access token issued before a revoke stops working at once, not at its TTL.
- **Breaking:** A spec that stubs `redisClient` for the middleware must also stub `get` (the resource handler reads the mark) or `multi` (the refresh guard ensures it).
- **Breaking:** During a rolling deploy, a node still on 11.x does not enforce a revoke: it ignores the mark, writes sessions with no `stamp` and drops the stamp of a session it refreshes. After a revoke the new nodes reject those sessions and the old nodes accept them. Finish the roll-out before you rely on a revoke. The same holds for any other service or guard of yours that reads the same Redis and does not run `isStampCurrent`.
- **Breaking:** A new Redis key family, `<REDIS_KEY>stamp:<id>` (one string of about 33 characters per user who logged in, refreshed or was revoked in the last 91 days, TTL 7862400 s). A tool that lists or cleans Redis by prefix must expect it. The mark is part of the validity of every session of its user: if it is evicted, expires or is lost in a failover or a restore, every stamped session of that user answers `498` and the user logs in again, and a legacy session (no `stamp`) whose revoke mark is lost is valid again until its own TTL. Size `maxmemory` for the marks and use `noeviction`: every `allkeys-*` and `volatile-*` policy can evict a mark.
- **Breaking:** Four new subpaths (see Added). `lib/Redis/revokeUserSessions`, `lib/Redis/ensureUserStamp` and `lib/Redis/readUserStamp` load `redis` at import. `graphQL/schema/mutations/updatePassword` and `lib/access/createResetPwdFlow` load it at call time, through a call-time `import()` (`test/__snapshots__/peer-reach.json` lists them under `redis.lazy`); a bundler follows that `import()`, so mark `redis` external if it is not installed.
- `logout` also deletes the access token named by the `access` field of the refresh hash, so a stale or missing `Authorization` header no longer leaves the live access token valid. It runs `MULTI` with `HGET` and `DEL` on the refresh key (the Redis user needs `HGET` too). If Redis refuses that `MULTI` (an ACL user without `MULTI` or `EXEC`, or a proxy without transactions), `logout` reports the error to Sentry and falls back to a plain `DEL` of the refresh key, so the refresh session is still revoked and only the paired access token is not. A user without `HGET` is refused earlier, by the `HGET` of `authenticatedLogoutHandler` itself: it gets `NOPERM` before `logout` runs and nothing is deleted. The fallback covers a missing `HGET` only behind a guard that does not call `HGET` (`authenticatedAuthorizationHandler`). `logout` clears the cookie before any Redis call and still never throws.
- `loginRememberme`, `login4Ever` and `loginAdmin` create the Redis session and the cookie after the transaction commits, inside the `try`. If Redis fails after the commit the call answers `500` and `lastLogin` stays updated; before, the update rolled back. The read of the user's mark (see below) is the one Redis call that stays inside the transaction: if it fails, the call answers `500` before `lastLogin` is written.
- The previous access token stays valid until its own TTL after a `refresh`, unless the user is revoked (`revokeUserSessions`, or a password reset), which ends it at once. It stays valid by design: ending it at rotation would end the token of every other open tab on each refresh, and a `logout` ends the token sent with the call and the one paired with the current refresh session, not an earlier one. The documentation said both tokens were rotated, and now says this. The docs for `refresh`, `logout`, `throwRefreshTokenRequired`, the README and the architecture page were corrected, and now state the Redis `MULTI`/`EXEC` requirement.
- `authenticatedLogoutHandler`: `x-introspectioncode` (development and test only) now stands in for a missing refresh cookie only. Before, it also skipped the whole handler when `Authorization` was missing, even with a cookie present; now the cookie is verified and the session handled. A junk cookie sent with the code and no `Authorization`, which was accepted, now fails with the error of the cookie check: 499 when `refresh_token` or its signature is missing, 401 when the signature is wrong.
- `authenticatedResourceHandler` and `authenticatedAuthorizationHandler` answer the 498 of an expired session for a Redis session hash whose `id` is not a string of exactly 24 hex digits (see Security).
- `emailChangeHashVerify` trims the address and checks its length with `checkEmailLen`: an empty address, or one longer than 255 characters, now answers `400`. It still has no lockout.
- Sentry: an unknown address on the verify-email route is no longer reported. The `updatePassword` events are now `[updatePassword] reset pending but no usable resetHash` and `[updatePassword] resetHash set but resetDateReq missing`, with no address, and an account that never asked for a reset reports nothing. New event: `[emailChangeHashVerify] one pending address is held by more rows than the cap`. Update any alert rule that matched the old text.
- `TDeleteUserByEmail` takes an optional second argument, `reason` (`'expired'`, type `TAbandonReason` in `lib/access/accessPaths`; the member `'strikes'` is kept so that consumer code still compiles, but nothing passes it any more, and a reason other than `'expired'` is treated as `'expired'`). A writer that takes only the address keeps working; a writer with its own second positional parameter now receives the reason and no longer type-checks, so wrap it as `(email) => mine(email)`. A default writer called with a reason that matches nothing no longer warns in Sentry.
- A consumer mailer used by the verify-email guards or the email-change flow must not rely on finishing inside the request: it is called after the guard has answered.
- A model double or wrapper passed to the access flows (`TAccessModel`, which is `Model<any>` and so not checked by the compiler) must now provide `find(filter).select(projection).limit(n).lean()` resolving an array, which `emailChangeHashVerify` calls (it calls no `.sort()`), and an `updateOne` whose result carries `matchedCount`, which `enableEmailAccess` reads (activation needs exactly 1). A double built only for `findOne`, `updateOne`, `countDocuments` and `deleteOne` fails with a `TypeError` in `emailChangeHashVerify`, and one whose `updateOne` resolves nothing makes every activation fail. The expected shapes are listed in `docs/code/lib-access.md`.
- **Breaking: the user models declare indexes, and MongoDB builds them at the first start after the upgrade.** `UserBase` declares a unique index on `login.email` and a sparse one on `account.email.newEmailTmp`; the admin model (`userAdmin`) declares the unique one on `login.email`. Two parallel `signUp` calls for one address now give one row (one answers `true`, the other `409`), where 11.x could insert both and leave two rows with one address, and every lookup by `login.email` is an index read. `emailChangeHashVerify` reads the pending address through the sparse index (only rows that hold a pending change are in it) instead of scanning the collection. Mongoose builds what a schema declares when the model first connects (`autoIndex` is on in `MongoDBConnect`). **A database that already holds two rows with one login address refuses the unique index (`E11000`, code 11000), and so does an index of the same key and the same options under another name (`IndexOptionsConflict`, 85) or of the same name with another key or other options (`IndexKeySpecsConflict`, 86)**: the plain `{ 'account.email.newEmailTmp': 1 }` index that earlier notes advised (named `account.email.newEmailTmp_1`), or a unique index of your own under another name. Mongoose does not throw: the application starts without the index, and the package writes one `console.error` line per index that failed (`[koa-utils] UserBase: the index {"login.email":1} {"unique":true} was not built (DuplicateKey 11000): …`; it never contains an address and is not sent to Sentry). The automatic build is the only one that never throws: `UserBase.init()`, `createIndexes()` and `ensureIndexes()` (and the same calls on the admin model) reject with the server's error (11000, 85 or 86) when the build is refused, and `syncIndexes()` rejects for duplicates (for 85 and 86 it does not reject: it takes an index of the same key and options under another name as the declared one, and drops and rebuilds a plain index of the same name). A start-up that awaits one of them must catch that, or the duplicates must be resolved before the upgrade. Before you upgrade: find the duplicates (`db.user.aggregate([{ $group: { _id: '$login.email', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }])`, and the same on `db.userAdmin`), resolve each by hand (the package does not choose which row stays), and drop an index that would conflict (`db.user.dropIndex('account.email.newEmailTmp_1')`). After a refusal, fix the cause and restart, or run `await UserBase.createIndexes()` once. With `autoIndex: false` call `await UserBase.createIndexes()` at start-up. `docs/code/graphql-models.md` ("Indexes") has the steps for a consumer, and `docs/security.md` L21 the residual risk.
- **Breaking: `emailChangeHashVerify` answers `false` when the unique index refuses the write.** The "address is free" check and `confirmNewEmail` are two calls, so two pending changes for one address could both pass the check. With the unique index the second write fails with a duplicate key (`errorResponse.code` 11000, on the error or on its `parent`), and the mutation now answers `false`, as it does for the sequential "address taken" case; before, the error went through to the caller. Any other error of the write still goes to the caller. A `confirmNewEmail` of your own that throws a duplicate key gets the same answer. The private test for a duplicate key is shared with `throwIfMongoErr`.
- `signUp` (each explained under Fixed): the "account already valid" notice to a registered address is debounced, one mail per address per 15 minutes per process, so a test that calls `signUp` twice for one registered address sees one mail; the verification mail is sent after the transaction commits, and a send that fails no longer rolls the account back with a 500: the unverified account is kept and `signUp` answers `true`; an address that is not `local@domain` is refused with 400 `Email format is invalid`; a registered address gets one of two notices and a 409, and a row is never changed; an `APP_DOMAIN` that is not an absolute `http(s)` URL answers 500 before any write, so a test that calls `signUp` with a stubbed `sendEmailVerify` must set `APP_DOMAIN` to one (see the entries below).
- **Breaking: `throwIfNotValidEnumValue` no longer accepts the member names of a numeric enum.** `throwIfNotValidEnumValue(Status, 'blocked')` with `enum Status { active, blocked }` passed because TypeScript adds reverse mappings to the enum object; it now throws 400 `Wrong enum value`. The numbers, and the values of string enums, are unchanged, and values are still compared as `Array.prototype.includes` compares them (a `NaN` member still matches `NaN`, `0` still matches `-0`).
- **Breaking, for TypeScript:** `tryCatchRethrow` takes `unknown` (it was `GraphQLError | Error`) and `throwMongoDBErrors` takes `unknown` (it was `IMongoDBError`), like `throwIfMongoErr`, which already read its argument defensively because a `catch` can receive any value. The runtime is unchanged: the same values give the same answers. A caller keeps compiling, and can now pass `e` as it is and drop the cast and its import (the package itself no longer casts at its eight call sites). Two kinds of code stop compiling. (1) A stub or mock typed as `typeof tryCatchRethrow` or `typeof throwMongoDBErrors` whose parameter is narrower than `unknown` (`(e: Error) => ...`, `(e: IMongoDBError) => ...`) is refused with TS2322 under `strictFunctionTypes`, which `strict` turns on (without it the stub still compiles): widen its parameter to `unknown`. (2) Code that reads a member of `Parameters<typeof tryCatchRethrow>[0]` or `Parameters<typeof throwMongoDBErrors>[0]`, or of the first argument of a spy on either function (`spy.args[0][0].message`, `spy.firstCall.args[0].message`), now gets `unknown` and is refused (TS18046 or TS2571, TS2339 without `strict`): narrow it first, for example `e instanceof Error ? e.message : ''`.
- `ILoginSet` and `ILoginUnset` are deprecated: their nested `login` object makes Mongoose write or unset the whole `login` sub-document (deleting `login.email` and `login.password`), and `rememberMe` is stored at `account.rememberMe`. Use the new `ILoginSetPaths` and `ILoginUnsetPaths`.
- `DevStatsGraphQLCalls`: the `_id` of a `list` item is assigned by Mongo when you leave it out (`auto: true`). An explicit `_id` is still kept and `null` is still refused.
- `scripts/migrate-account-disabled-to-boolean.mjs` writes each value only if the field still holds what it read. A document that changed while the script ran is left alone, listed by `_id`, and the exit code is 2: run the script again. The default is still a dry run that writes nothing.
- Documentation only: `StringLib.cleanHtml`, `cleanHtmlUndefined` and `makeLink` are not an XSS defence; `LogThrow.u` and `LogStatsGraphql.u` are numbers and cannot hold the ObjectId user ids (`LogThrowObjectId` and `LogStatsGraphqlObjectId` can, see Added); `UserBase` documents carry `login.password`, `account.email.hash` and `account.resetHash` unless you project them out (limits L19 to L21 in `docs/security.md`). The package now has 314 subpath exports.
- **Breaking: `NumLib.parseFloatFixed` is strict.** It returns `NaN` unless the whole input is one plain number: an optional sign, digits, and at most one decimal part of `.` or `,` with digits on both sides, blanks allowed at either end (`/^\s*[+-]?\d+(?:[.,]\d+)?\s*$/`). Through 11.0.0 it turned every comma into a dot and read what `parseFloat` could, so `'1.234,56'` gave `1.234` (a factor 1000 off), `'1,2,3'` gave `1.2`, `'12abc'` gave `12`, `'1e3'` gave `1000` and `'1e400'` or `'Infinity'` gave `Infinity`; all of these now give `NaN`, and so does a number beyond the range of a double written out in digits, so the result is `NaN` or a finite number. What a consumer must change: strip a unit or a percent sign before the call (`'12px'`, `'50%'`, `'3,5 kg'` gave a number and now give `NaN`), remove or handle thousands separators yourself (a lone `'1.234'` is still read as 1.234, not 1234, because only a locale can say that the dot groups), and treat `Number.isNaN(result)` as the only failure test; a Mongoose `Number` path assigned the result refuses a `NaN` with a cast error, where it used to store the wrong number. A number with no digit on one side of the separator (`'.5'`, `'-.5'`, `',5'`, `'5.'`, `'5,'`) gave a number and now gives `NaN`: add the missing digit (`'0.5'`, `'5'`) before the call. `'3,14'`, `'3.14'`, `'-42'`, `'+7'` and `' 12 '` are unchanged, and a value that is not a string still throws a `TypeError`.
- The migration script `scripts/migrate-account-disabled-to-boolean.mjs` is not in the npm package (the tarball holds `dist/`, `LICENSE`, `README.md` and `package.json`). The docs that name it now say how to get it: the raw file at tag `v12.0.0` of the repository (`https://raw.githubusercontent.com/Axiumine/koa-utils/v12.0.0/scripts/migrate-account-disabled-to-boolean.mjs`) or `git clone --depth 1 --branch v12.0.0 https://github.com/Axiumine/koa-utils.git`. Only the copy at that tag or later has the compare-and-set write, so do not take it from an earlier tag. Documentation only: `files` and the release workflow are unchanged.
- **Breaking: a GLB whose node hierarchy is deeper than `maxNodeDepth` (256) is now refused with `LIMIT_EXCEEDED` (`limit: 'maxNodeDepth'`).** Deep scene graphs from some CAD exports need a higher limit; keep it in the low thousands at most, because the validator's time grows with the depth (in the worker thread 5000 levels took about 3 s and 9000 about 10 s).
- **Breaking:** `sanitiseGlb` and `sanitiseGlbFile` run every stage in a worker thread that the call starts and ends, like `reEncodePdf`: at most four at once (one per core on a smaller machine), `maxWaiting` calls waiting behind them, a heap limit of 256 MB for the thread, and a `timeout`. Every call now costs about 70 to 80 ms and 21 MB for the thread (the same 1.4 KB file took about 1 ms on the main thread), also a small file. Under the Node permission model the process needs `--allow-worker`. The worker files (`private/glb/sanitiseGlbWorker.mjs`, and `private/pdf/rewritePdfWorker.mjs` for `reEncodePdf`) are resolved from the location of their own module at call time, so `@axiumine/koa-utils` must stay in `node_modules` (mark it external in esbuild, rollup or ncc): a single-file bundle has no such file, and the call throws an `Error` with the code `MODULE_NOT_FOUND` (`sanitiseGlbFile` deletes the upload then). The GLB peers (`@gltf-transform/*`, `gltf-validator`, `meshoptimizer`, `sharp`) are loaded in the thread, at each call: a peer that is not installed is an `ERR_MODULE_NOT_FOUND` error at the first call, not at import, and `sanitiseGlbFile` deletes the file then, as it does for every error of the sanitiser. A file that needs more than 256 MB of heap is refused as `OUT_OF_MEMORY`, also when it is valid, and no option raises that limit. A file still busy at the `timeout` is refused as `TIMEOUT`, which a host under load can also cause; the time is the `timeout` of the call. **The heap limit of the thread is not a guarantee, and on Node 24 it missed shapes that 11.0.0 accepted:** in the thread, a flat list of 1 390 000 empty `samplers` ended the whole process with V8's fatal out-of-memory error (exit code 134) on every Node 24 tried (24.11.1, 24.12.0, 24.14.0, 24.18.0, 24.21.0, 24.22.1, one run each), and 500 scenes over one root of 10 000 nodes did on 24.11.1, 24.14.0 and 24.22.1; Node 22.22.1, 26.13.0 and 26.13.1 refused both as `OUT_OF_MEMORY` (24.12.0, 24.18.0 and 24.21.0 refused the 500 scenes too). No value of the limit was a guarantee: with the two counts raised, five runs for each value (64, 128, 192, 256 and 384 MB), the samplers ended the process in 5, 0, 3, 5 and 5 runs on 24.14.0 and in 4, 0, 3, 5 and 5 runs on 24.22.1, the 500 scenes in 0, 0, 0, 4 and 0 runs on 24.14.0 and in 0, 0, 0, 5 and 0 runs on 24.22.1, and Node 26.13.1 refused both in every run at every value. Node's callback for a heap near its limit does run in the thread; on the V8 of Node 24 the thread is not stopped before V8 fails the allocation. `maxJsonObjects` and `maxScenes` (below) refuse those shapes before the heap is used; no Node version is safe from a single allocation that large (a worker with the same limit parsing a text of 6 million `{}` ended the process on 22.22.1, 24.14.0, 24.22.1 and 26.13.1). A host on Node 24 that takes GLB uploads from a source it does not trust keeps `maxJsonObjects`, `maxScenes` and `maxJsonBytes` at their defaults or lower, bounds the memory of the process from outside and is ready for it to end.
- **Breaking:** a GLB whose JSON holds more than `maxJsonObjects` (100 000) arrays and objects, or more than `maxScenes` (32) scenes, is refused as `LIMIT_EXCEEDED`. 11.0.0 accepted both on the main thread (a flat list of 1 390 000 empty `samplers`: about 2.7 s and 1.7 GiB; 500 scenes over one root of 10 000 nodes: about 2.4 s and 1.9 GiB). The widest legitimate file measured (10 000 nodes, 1000 meshes, 5000 accessors, 500 materials) holds 37 512; raise the limit per call if the product needs more, knowing what the count is for.
- **Breaking, for TypeScript:** `IGlbPolicy` gains required members (`maxNodeDepth`, `maxOutputBytes`, `maxJsonObjects`, `maxScenes`), and `IGlbLimitName`, which follows its keys, gains the same names. A complete `IGlbPolicy` object literal, or a `Record<IGlbLimitName, ...>`, no longer compiles: spread `GLB_POLICY_DEFAULTS` or add the keys. A `Partial<IGlbPolicy>` (the type of the options) is not affected.
- **Breaking:** `reEncodePdf` and `uploadTempPdf` remove a URI action whose address does not start with a scheme of `linkSchemes` (default `http`, `https`, `mailto`), also when `strip.links` is off, which kept every address that was not a script through 11.0.0. `file:`, `smb:`, `tel:`, `ftp:`, a network path (`\\host\share`, `//host/share`), a relative address with no `/Base`, and an action with no address (an empty one, or a value that is neither a string nor a name: it reads as the `/Base` alone, so it stays only when that is a listed web address) go. An address is judged the way a viewer builds it: with no scheme of its own it follows the `/Base` of the catalog, and it must also pass as it stands (`HTTPS://` and `ht tps://` are read as `https:`; a base that is not a web address takes away the addresses with no scheme of their own, and a base that is too long to be read does too); a string written in UTF-16 (either order) or UTF-8 with a byte order mark is removed whatever the `/Base` is, because its bytes show no scheme (a listed web `/Base` would join it as a relative address) and the specification asks for an ASCII string. `javascript:` goes unless `linkSchemes` names `javascript`, and goes even then while `strip.javaScript` is on. The clickable area stays and does nothing. `strip.links` still removes every address.
- **Breaking:** `sanitiseGlb` and `sanitiseGlbFile` throw `Error('Too many GLB files are waiting to be sanitised')` when `maxWaiting` calls already wait; the file is not looked at. `sanitiseGlbFile` deletes the file first, as `uploadTempPdf` does for a full PDF line, so the upload is not left on disk. A caller that treated only misuse as a throw answers a busy response for this error. The line is separate from the PDF line and the image line. `sanitiseGlb` also throws the error of the thread when it is neither limit nor the stack overflow of the validator, and `Error('The worker stopped without a result (exit code N)')` when the thread ends without a result. With `maxNodeDepth` and `maxNodes` raised far past the defaults, a node chain of 40 000 levels overflows the stack of the validator and is refused as `VALIDATOR_FAILED`, not thrown.
- **Breaking:** The sanitised GLB is bounded by `maxOutputBytes`. A file that the 11.x line accepted and that grows past twice its input (a model of palette PNG textures, or lossy textures saved under quality 50, near the 32 MiB input limit; geometry and textures at quality 90 do not grow) is refused as `LIMIT_EXCEEDED` now: raise `maxOutputBytes` for it.
- **Breaking:** `checkGlbGeometry` counts a mesh that no node instances once, in `maxTriangles` and `maxVertices` and in `stats.triangles` and `stats.vertices`. It counted nothing before. A file with unused meshes that were over a limit together, and were accepted, is refused as `LIMIT_EXCEEDED`; the numbers in `stats` of an accepted file with unused meshes are higher. A mesh that a node names with an index that is not a position in `meshes` is not instanced, so it counts once as well. The writer prunes such meshes after the validator and the reader have walked them, which is why they count.
- A GLB whose node hierarchy has a loop is refused from the JSON, before the validator, as `VALIDATOR_ERROR` (message `nodes[i] is part of a node loop (NODE_LOOP)`, pointer `/nodes/i`). A scene whose `nodes` list names a node twice is refused the same way (`DUPLICATE_ELEMENTS`, pointer `/scenes/i/nodes/j`); that check is not optional, because the validator is now asked for 20 000 messages.
- **Breaking:** A GLB whose JSON is nested deeper than 64 levels is refused as `JSON_INVALID`. So is a GLB that holds a number outside the range of a double (`1e400`) anywhere, `extras` included (a separate change: such a file was accepted before when the number sat only in `extras`), and a count, size, offset or index that is present and is not a non-negative integer (string, fraction, `null`, array), with a `pointer`.
- A GLB declaring a non-string `extensionsUsed` or `extensionsRequired` entry is refused as `EXTENSION_NOT_ALLOWED`.
- The Khronos validator is asked for 20 000 messages instead of 100. A report that reaches that is validated again with the kinds of message that filled the list ignored; a file whose second report is still cut short is refused as `VALIDATOR_ERROR`.
- A KTX2 image whose header declares depth, more than one layer or faces other than one, or whose level declares more `uncompressedByteLength` than the KTX 2.0 specification allows for its supercompression scheme, or whose data format descriptor, key/value data, supercompression global data or a level reaches past the end of the image, is refused as `IMAGE_UNREADABLE`.
- The sanitised GLB no longer carries `asset.extras` (`asset.copyright` is kept). A morph target name that is not a string (an object, an array or a number in `extras.targetNames` of a mesh) is replaced by the index of the target; a string name is kept.
- `sanitiseGlbFile` deletes the file and rethrows the original error when the sanitiser throws or the write of the clean copy fails.
- **Breaking:** A PDF re-encode refuses a file that declares more objects than its size allows (10 000 plus one for each 4 bytes, 500 000 at most), that holds more values than its size allows (500 000 plus 4 for each byte, 4 000 000 at most; a string counts 1 for each 64 bytes, and removing the entries of a large dictionary or taking annotations off a long list is counted too), that makes MuPDF ask for more memory than 128 MiB plus 32 bytes for each byte of the file, plus 1 KiB for each object and 256 bytes for each value it may hold, and 512 MiB at the most, or that needs more than 256 MB of the heap of its worker thread. The messages are `The PDF declares too many objects`, `The PDF holds too many values`, `The PDF needs too much memory` and `The worker needs more memory than it may take`; the file is left as it was, and `uploadTempPdf` shows `Error storing pdf`. A plain file of about 106 MB, and a file of some 60 to 80 MB with tens of thousands of objects, are refused for their memory (the ceiling is applied at the first refused growth, so the sizes move by some megabytes); an extremely dense file, millions of values under 5 MiB, is refused for the heap. The refusal for memory reaches only `reEncodePdf` on very large files and `uploadTempPdf` with a `maxFileSize` of 50 MB or more; the refusals for objects, values and heap reach any file that exceeds them, small ones included.
- **Breaking, for a process started with `--frozen-intrinsics`:** the PDF re-encode refuses every file (`The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only`) instead of running with no memory limit.
- `strip.javaScript` (default `true`) also removes a URI action whose address is `javascript:`, whatever `strip.links` says, also when the address is built from the `/URI` `/Base` of the catalog. Whether other addresses stay is `linkSchemes` (below). An address or `/Base` string of more than 64 KiB is copied once, not decoded, and read as a script address, so the action goes (hardening that fails closed: no link is that long).
- The type of an action (`/S`) and the subtype of an annotation (`/Subtype`) are read as a name or as a string (hardening that fails closed; 11.0.0 read names only), so `/S (Launch)` is removed and `/Subtype (Widget)` is a form field, like the ones written as names. A string of more than 64 bytes there is no type: it is not decoded, and the action or annotation is not classified by it. Every such read is counted among the values, 1 for each 64 characters or bytes (an ordinary type costs nothing), so a string of megabytes behind thousands of references is refused, not decoded again for each.
- The annotation rules (`multimedia`, `embeddedFiles`, `forms`, `annotations`) now apply to every `/Annots` list of the file, not only to the pages the root `/Count` reaches.
- Every object is read once before any rule runs (the load pass), and a file that MuPDF rebuilds (an object with a wrong offset) is walked a second time as a safeguard, and refused (`The PDF was rebuilt again while it was cleaned`) if it is rebuilt again. The load pass adds about 5% to the time of a re-encode of ordinary files.
- **Breaking:** `uploadTempImage`, `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp` refuse an image of more than 50 331 648 pixels by default (`maxPixels`). That is 8192 x 6144, the full-resolution file of most 50 megapixel sensors; 48 megapixel files (8064 x 6048) pass too, while a 51 megapixel medium-format file (8256 x 6192 = 51 121 152 pixels) needs a `maxPixels` of at least its pixel count. Before, the limit was the one of `sharp`, 268 402 689 pixels. An image between 50 331 649 and 268 402 689 pixels, accepted before, is now refused (`Error processing the image`; `Error storing image` from `uploadTempImage`). Pass `maxPixels` to keep accepting it; a value above the default is used as it is.
- **Breaking:** Image re-encodes run at most four at once in a process (one per core on a smaller machine), in a line of their own, separate from the PDF one. The others wait, `maxWaiting` of them at most (default 100). A call that finds the line full is refused with `Too many images are waiting to be re-encoded`, and its file is left as it was (`uploadTempImage` throws `Error storing image` and deletes the upload, and only after the upload was stored and scanned). The refusal is not reported to Sentry. Before, neither the number at once nor the line had a bound, and no call was refused. Pass a larger `maxWaiting` to keep queueing.
- **Breaking:** The third argument of `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp` is validated, so a call that hands the function over as a callback no longer works: `paths.map(reEncodeToPng)` passes the array as `options`, fails to compile (`TS2345`) and rejects at run time with `TypeError: Unknown key in options: 0`, where before the index became `quality` and the array was ignored. Write `paths.map((file) => reEncodeToPng(file))` instead, and the same for the other two.
- **Breaking:** The WebP encode of one image is stopped after `timeout` milliseconds, default 120 000, in `uploadTempImage` and `reEncodeToWebp` (`reEncodeToJpeg` and `reEncodeToPng` take the option too, see below). Before there was no time limit, and a 4.3 MB JPEG of 8192 x 6144 pixels of random noise held a place for 30 s to 71.5 s (lossless WebP, depending on the load of the host). A WebP encode that needs longer is refused with `Error('Error processing the image')` (`Error('Error storing image')` from `uploadTempImage`): pass a larger `timeout`, up to 3 600 000, to keep accepting it. The limit is handed to `sharp`'s own `timeout` as `Math.ceil(timeout / 1000)` whole seconds, so `sharp` stops the work and the place goes to the next call (no `Promise.race`). It is checked about once a second from the moment `sharp` opens the input, and the wait for a place is not counted. **A JPEG or a PNG output is not interrupted** (measured with `timeout: 1000` on images of noise: the lossless and the lossy WebP encode were stopped after about a second at 12, 50 and 96 megapixels, a JPEG output took 0.4 s, 1.7 s and 4.0 s, a PNG output 7.8 s, 18.4 s and 33.7 s): `reEncodeToJpeg` and `reEncodeToPng` are bounded by the content only. A `sharp` older than 0.29.2 has no such method: the image is re-encoded without a limit and one `console.warn` per process says so. The default bounds one call, not the drain of a full line (100 waiting calls at 120 s each, four at a time, can take about 50 minutes): lower `timeout`, and rate limit.
- `storeUploadAsTemp` keeps the extension of the client file name in the stored name only when it is a dot followed by 1 to 16 lower-case letters or digits (`/^\.[a-z0-9]{1,16}$/`, tested after lower-casing). Any other extension (a space, a control character, a bidirectional override, `<script>`, a NUL byte, more than 16 characters) is left out and the stored name is the UUID alone; `a.tar.gz` is stored as `<uuid>.gz`. A consumer that moved the stored file into a folder that is served with its client extension no longer gets an odd one there; one that relied on an odd extension in the stored name gets a name without it, which `validateExtension` refuses as before. A NUL byte in the client file name no longer makes `createWriteStream` throw.
- `storeUploadAsTemp` destroys the stream of an upload it refuses instead of reading it to its end (see Fixed): when that stream is the HTTP request itself the client sees a connection reset, not an error response.
- **Breaking:** `createS3Client` now refuses an option it does not know with a `TypeError` (`Unknown key in options: <key>`), and options that are not an object with `Invalid options: expected an object`. A misspelt `forcePathstyle` or `socketTimout`, or any extra key, used to be ignored, and the default stayed in force without a word. **This can break a caller at runtime: an object that extends `IS3ClientOptions` and is passed on whole must stop passing the extra keys.** An option set to `undefined` is still the same as leaving it out.
- `putObject` destroys a file stream given as `body` when the upload fails, and rethrows the error of the SDK as before. The stream cannot be used again after a failure: passing it to `putObject` again is refused at once, so a retry needs a new `fs.createReadStream`. A successful upload does not destroy the stream at once, as before, and a string or bytes body is not affected; a stream still open 5 seconds after a worked upload is destroyed (see below).
- `createPool`: `connectionString` of the returned pool is no longer enumerable (see Fixed). Code that copies `pool.options` with a spread or `Object.assign` and builds a client or pool from the copy must copy `pool.options.connectionString` too, or the copy connects with the driver defaults and the `PG*` variables.
- **Breaking, MariaDB:** only an error raised while a connection is opened is retried (refused, host not found or not reachable, invalid connection, connect timeout). A duplicate key, a data error, a syntax error, a deadlock and a connection lost while a statement runs are thrown on the first attempt. `AccessDeniedError` and `ConnectionAcquireTimeoutError` are not retried either. Before, every failing query was run again up to `MARIADB_RETRY` times. A rejection that is not an `Error` (a consumer hook such as `beforeQuery` that rejects with `undefined` or `null`) is not retried and reaches the caller as it is, after one attempt.
- **Breaking, MariaDB:** `MARIADB_RETRY` is the total number of attempts. Only a value made of decimal digits counts; unset, empty or anything else (`5s`, `1e3`, `0x10`, `-2`, `3.5`, spaces around the number) is read as unset and gives 5. `0` and `1` give one attempt, no retry. Before, `0` gave 5, and the value was read like `parseInt`: `5s` was 5, `1e3` was 1 (retry off) and a negative value gave one attempt. Write the plain number; a deployment that relied on a prefix or a negative value now gets 5 attempts.
- **Breaking, MariaDB:** `MARIADB_RETRY` is capped at 30 attempts (about 15 s of back-off): a value above 30, up to 9007199254740991, gives 30. A larger number is too large to be exact, so it is read as unset and gives 5, like any malformed value. The back-off has no ceiling, so 100 attempts meant 3.5 hours of waiting for every query against a database that is down. A consumer that sets `MARIADB_RETRY` above 30 gets 30 attempts and must not rely on a longer wait; to cover a longer outage, retry in the application or start the process again.
- **Breaking, MariaDB:** the retry `timeout` (3000 ms) is removed. Sequelize no longer abandons a running query at 3 s without cancelling it. The wait for a free connection ends at the pool `acquire` time (20 000 ms). The back-off between attempts has no ceiling, so the total retry time grows with `MARIADB_RETRY` (about 0.5 s at 5 and 15 s at 30), `MariaDBConnect` included, which is why `MARIADB_RETRY` is capped at 30.
- **Breaking, MariaDB:** `MARIADB_TIMEOUT` (ms) now limits the statements of every connection. When it is set, each connection the pool opens first runs `SET max_statement_time=<seconds>` (sent through `initSql`, so the driver waits for the answer), and the server aborts a statement that runs longer. Only a value made of decimal digits and above 0 counts (`5000`); unset, empty, `0` or anything else (`30s`, `1e3`, `-5`, `1.5`, spaces around the number) means no limit and nothing is sent. Before it was passed as `requestTimeout`, which the mariadb driver ignores, so it did nothing. It needs a server that has `max_statement_time` (MariaDB, run on 12.3.4; MySQL 8.4 does not have it): a server without it rejects the `SET`, so every connect fails as a `ConnectionError` (retried like any connect failure) and `MariaDBConnect` throws `{ shutdown: true }`, after one `console.error` line that says the server refused `SET max_statement_time` and may not have the variable (a constant text: no driver message, host or user). Leave the variable unset on such a server.
- `MARIADB_TIMEOUT` above 31 536 000 000 ms (31 536 000 s, one year, the largest `max_statement_time` of MariaDB) is sent as that maximum: `SET max_statement_time=31536000`. A server in the default `sql_mode` clamps a larger value with warning 1292, but a strict `sql_mode` (`STRICT_ALL_TABLES`, `TRADITIONAL`) refuses the `SET` with errno 1231, which failed every connect and ended in `MariaDBConnect` throwing `{ shutdown: true }`. A value that worked still works, and one that failed now connects. Not breaking.
- An unset or empty `POSTGRESQL_USER`, `_PWD`, `_HOST`, `_DBNAME` and `MARIADB_DBNAME`, `_USER`, `_PWD`, `_IP` is passed to the driver as unset, never as the string `'undefined'`. `pg` now falls back to `PGUSER`, `PGPASSWORD`, `PGHOST`, `PGDATABASE` and its defaults. An unset or empty `MARIADB_DBNAME` still fails at boot, as it did in 11.0.0 (there the string `'undefined'` was sent as the database and the handshake was refused): `MariaDBConnect` now checks the name before it connects, logs `[MariaDB] MARIADB_DBNAME is not set`, reports the error to Sentry and throws `{ shutdown: true }`. Importing the module does not throw.
- An unset or invalid `POSTGRESQL_IDLE_TIMEOUT` now keeps the 10 s idle timeout of `pg-pool`, so idle pooled clients are closed after 10 s. Before the value was `NaN` and they were never closed. `0` still switches the eviction off.
- The `'error'` listeners of `pgClient` and `redisClient` log the cause after the fixed text, as a second `console.error` argument: the message of the error, else the messages of the errors an `AggregateError` holds (a Redis connect to `localhost` with the port closed), else its `code`, else its `name`. An `Error` from another realm (a `vm` context, a Jest sandbox) is read the same way. A value that is not an `Error` logs `not an Error`. Connection settings are never logged.
- **Breaking:** the default `'notification'` listener that `PostgreSQLClientConnect` adds to `pgClient` no longer logs or reports the payload of a `NOTIFY`. It logs the channel and `payload length <n>` to the console and reports the channel and `payloadLength` to Sentry (`extra: { channel, payloadLength }`, where `payload` was). A payload often carries a whole row (`row_to_json(NEW)::text`), so personal data reached the log and a third party. Whoever read payloads from the console or from Sentry must register their own `'notification'` listener on `pgClient` before calling `PostgreSQLClientConnect`, which adds its listener only when none is registered. Each `NOTIFY` is still one Sentry warning.
- **Breaking:** The activation, email-change and reset tokens are stored as digests. `registerNewUser`, `setEmailHash` and `saveResetReq` write `tokenDigest(token)` to `account.email.hash` and `account.resetHash`; the mail still carries the token, and `registerNewUser` and `setEmailHash` still return it. A consumer that mails a token it read back from the database has nothing to mail: it must mint a new one. A consumer that writes its own tokens into those slots must store `tokenDigest(token)`, because a stored value that is neither a 43-character digest nor a raw 50-character token (`[0-9a-v]`) now matches nothing. A token stored raw by 11.0.0 or earlier still verifies until it expires (3 days for an activation or email-change token, 60 minutes for a reset); a digest submitted as the token is refused. There is no migration script. The digest is the SHA-256 of the UTF-16LE bytes of the token, base64url (43 characters): a SHA-256 of the UTF-8 text does not match, so call `tokenDigest` and never compute it yourself. **Roll-out and rollback:** a node still on 11.x compares the raw token of the link with the stored digest, so every activation or email-change link minted by 12.x is a wrong hash there (a strike, a wrong-link mail and, at the fifth strike, the disposal of the pending registration, deleted by default) and a reset link answers 403; a rollback to 11.x does the same to every 12.x token until it expires (3 days for an activation or email-change token, 60 minutes for a reset). Tokens stored by 11.x still verify on 12.x. Finish the roll-out before a token is issued, and do not roll back while 12.x links are pending (see "Upgrading from 11.x" in `docs/security.md`, step 9).
- **Breaking:** `login.password`, `account.email.hash` and `account.resetHash` are `select: false` in `UserBase`, and `login.password` and `account.email.hash` in the admin model. A query that does not name one of them no longer returns it, `.lean()` included. Add `.select('+login.password')`, or list the path in an inclusive projection. The package's own readers (`infoUserForLogin`, `infoUserAdminForLogin`, `getResetPwd`, `userData4VerifyEmail`, the email-change lookup) name them, and a spec runs each against a real `mongod`. A query of your own that read a secret off an unprojected row now finds it missing.
- **Breaking:** The `toJSON` of `UserBase` and of the admin model leaves out the same paths, so `JSON.stringify(doc)`, `ctx.body = doc` and `res.json(doc)` no longer print a hash, a digest or a token, and a document loaded with only some of `login`, `account` and `account.email` serialises without error. `toObject()` is unchanged. A consumer that read the hash out of `toJSON()` must read it from `toObject()`. Mongoose runs a schema-level transform once per serialised root document, so a sub-document serialised on its own (`doc.login`, `doc.account`, `doc.account.email`) still prints its secret. A `toJSON` transform you set globally with `mongoose.set('toJSON', { transform })` still runs on these models: the schema option would replace it, so the model chains it (it runs first, and the three paths are deleted from what it returns, so a transform that mutates `ret` or returns a copy that holds no Mongoose document (`ret`, a copy of `ret`, `doc.toObject()`, a JSON round trip) cannot bring a secret back; a transform that returns Mongoose internals defeats the delete and the secrets stay in the output: `doc._doc`, a spread of it (`{ ...doc._doc }`), or any object that holds `doc.login`, `doc.account` or `doc.get('account')`. A limit, pinned by a spec).
- **Breaking:** A wrong hash no longer disposes of a registration. The fifth wrong hash used to delete the pending sign-up (or tombstone it, or leave it, by `onAbandon`), which let anybody who knew an address delete its pending sign-up with five requests; the hash is 250 random bits and needs no counter. The verify-email route still counts a wrong hash (`account.email.requestTimes`) and mails the user, but only while the strike is at most 5, and nothing disposes of the row except a link older than 3 days. A consumer loses: the five-strike disposal (a registration now ends only by the 3-day expiry, so code that relied on the fifth wrong hash to free an address must not); the `tooMuchVerifyRequests` mail, which no guard sends any more (the method stays on `IVerifyEmailMailer` and `SocketLabsLib`, so a mailer still compiles); the reason `'strikes'`, which `deleteUserByEmail` and the `onAbandon` writers never receive any more (`TAbandonReason` keeps the member, and any reason other than `'expired'` is treated as `'expired'`, so a custom writer that branched on `'strikes'` has a branch that never runs); and the "attempts remaining" count in the wrong-hash mail of the activation route (it uses the new optional `wrongHashNotice` when the mailer has it, else `wrongHash(email, strike)`, which still counts down; a mailer derived from `socketLabsVerifyEmailMailer` or `SocketLabsLib` has `wrongHashNotice` too, so an overridden `wrongHash` is no longer called there: override `wrongHashNotice` as well). The expired-link mail (`hashReqTooOld`) now also tells a user whom the site answers that the address is already registered to try the password reset of the site, or to contact the site if that does not help. The reset is a way back under `onAbandon: 'keep'` (the pending row stays and a reset confirms the address). Under `'soft-delete'` the tombstone (`account.deleted`) blocks sign-up (409), activation and the password reset until you clear the flag or handle the row yourself, so the mail promises nothing more there. The internal guard `handleIfTooMuchRequestsTimes` is deleted.
- The guards of the verify-email route run in a new order: already valid, bad database, hash, deleted, disabled, 3-day. The flag guards stay behind the hash check, so nobody without the link can make the package mail the "disabled" notice, and they now come before the only guard that disposes of a row: a disabled or deleted pending address is no longer freed by an expired link, and a soft-delete tombstone is no longer written and mailed again by every probe. A wrong hash on a flagged unverified account still counts a strike.
- `signUp` checks `APP_DOMAIN` before it writes anything. When it is not an absolute `http(s)` URL (unset, empty, no scheme, a `javascript:` URL, a user name or password in it) no link of the deployment can work, so `signUp` answers 500 `Internal Server Error` before a session opens: no row, no password hash, no mail. Sentry gets the fixed text `[signUp] APP_DOMAIN is not an absolute http(s) URL: sign-up refused before any write`, never the value. Through the previous entries of this release a bad `APP_DOMAIN` committed the unverified account and answered `true`; the check runs after the password check, so a short password still answers 400. `new SocketLabsLib()` still never throws. A consumer test that stubs `sendEmailVerify` without setting `APP_DOMAIN` now gets the 500.
- `signUp` for an address that is already registered never changes the row and still answers 409 on every call. It reads the row with a new private reader (the public `userExist` keeps its signature) and, after the transaction has ended, sends one notice: a row that is verified, or has `disabled` or `deleted` truthy, gets the "already valid" notice; an unconfirmed, unflagged row gets the "registration not completed" notice (`registrationPending`), which says the address is not confirmed and that the way to finish is the password reset of the site, and never names the activation link. A mailer that fails goes to Sentry and never turns the 409 into a 500. The way back for a user whose activation mail never came is the password reset.
- **Breaking: a password reset verifies the address.** `updatePassword` sets `paths.valid` (`account.email.valid` by default) to `true` in the same write as the new password. The reset link proves the inbox exactly as the activation link does, so a user whose activation mail never came, or whose pending registration somebody else made, can finish by resetting the password: through 11.x the reset succeeded and every login still answered `403`. Only `account.email.valid` is written. A reset never reads or writes `account.email.hash`, `requestTimes` or `dateLastReq`, so an old activation link is refused afterwards as already valid and changes nothing, and a `deleted` or `disabled` pending account is still refused like an unknown address. A reset link can now activate an account, and an account that could not log in now can. No data to migrate; reset hashes already minted keep working. **A flow built with `createResetPwdFlow` and its own layout must set the path**: `paths` is a plain spread over the defaults, so a layout that overrides `email` but not `valid` still writes `account.email.valid` (only `strict: true`, the default, drops the field; a non-strict schema stores a stray field, and a schema with `strict: 'throw'` (`StrictModeError`) or a collection validator that forbids unknown fields refuses every reset, answered 500 with the password unchanged). Pass the path of your own verified flag, or `valid: undefined` to write the password only. **Activation by reset does not call `IVerifyEmailMailer.sendWelcome` or any other activation step**, so a consumer that does work on activation must handle the reset path too. The `createResetPwdFlow` JSDoc and `docs/code/lib-access.md` say so.
- **Breaking:** `login4Ever`, `loginAdmin` and `loginRememberme` no longer report a failed login to Sentry. Each had its own `Sentry.captureException(e)` in the `catch`, so every unknown address, wrong password, and unverified, deleted or disabled account (the `GraphQLError` answers `401` and `403`) was one Sentry event, which anybody could produce with a wrong login, and a real fault was two events (the resolver's and `tryCatchRethrow`'s). The `catch` now calls `tryCatchRethrow` only: a `GraphQLError` is answered and not reported, and any other error that is not a MongoDB duplicate key or a `[Validator]` message is reported once. Nothing changes in the answers. If you alert on those events, or count failed logins in Sentry, they stop: use the proxy or the access log for failed logins. A real fault in a login now shows as one event, not two.
- `deleteUserByEmail` of `createVerifyEmailFlow`: your writer is now called as `(email, reason, filter)`. `filter` is the guarded filter the built-in writers run (the address alone when the call carries no reason, otherwise also not yet verified and last requested before 3 days ago, operators marked with `mongoose.trusted`), so a writer that passes it to a Mongoose `deleteOne` or `updateOne` removes only a row that is still in the state the guard judged. `TDeleteUserByEmail` gains an optional third parameter, so a writer written as `(email)` or `(email, reason?)` still compiles and runs, but it ignores the filter and still deletes by address: the package cannot make a function use it. The filter protects only the write it is passed to: a cascade that runs before that write is not covered, so delete the row with the filter first and cascade only when it matched (`docs/code/lib-access.md` has the recipe). `filter` is typed optional only because the type is shared with direct calls; the flow always passes it, and a writer must throw when it is `undefined`. `flow.deleteUserByEmail` is now the wrapper that adds the filter, not your function, and a third argument given to it is dropped. A spec of yours that asserts your writer was called with exactly `(email, reason)` now sees a third argument.
- `initClamScan` logs `[ClamScan] Error` with the cause as a second argument (`console.error('[ClamScan] Error', cause)`): the `message` of the failure, or its `code` or `name` when the message is empty, and `not an Error` for a value that is no `Error`. The cause used to reach only Sentry and the rejection. It can name the socket path, or the host and port, of the daemon (`connect ECONNREFUSED 127.0.0.1:3310`). Anything that parses the line `[ClamScan] Error` as the whole of the message sees a second argument.
- `putObject` owns a file stream it is given. It rejects at once, with nothing sent, for a stream that was destroyed or read to its end already, and while the request runs it listens for the `error` and an early `close` of the stream: a stream that fails (a file that does not exist, a directory, a read error, a destroy) aborts the request and the call rejects with the error of the stream itself (`ENOENT`, `EISDIR`, ...). Before, such a call waited for `socketTimeout` and rejected with a `TimeoutError`, so a caller that matched `TimeoutError` to detect an unreadable file must match the error of the stream. A stream that is still open 5 seconds after an upload worked is destroyed, on a timer that does not keep the process alive; the recipe that destroyed it after a grace period by hand is no longer needed, and a stream built on a descriptor of your own (`fd`) loses that descriptor with it. After a failure the call keeps a silent `error` listener on the stream it destroyed (and the destroy after 5 seconds does the same), so an error the stream emits while it is being destroyed, such as the `ENOENT` of a file that was still opening when the call failed, is dropped and does not end the process as an uncaught exception. `getObjectToFile` keeps the same listener on the body it destroys when it is done. These guarantees (the error of the stream, no uncaught exception) hold for the client of `createS3Client` and for a client of your own with `requestChecksumCalculation: 'WHEN_REQUIRED'`. On a client left on the SDK default (`WHEN_SUPPORTED`) any failure of the file stream (a missing file, a directory, an unreadable file, a read error) is forwarded to the SDK's own wrapper stream, where nothing listens, so it is an uncaught exception once the call has rejected, and it ends the process unless the application handles it. The call rejects with a `TypeError` (`ERR_HTTP_INVALID_HEADER_VALUE`, for the header `x-amz-decoded-content-length`) for a missing file and with the error of the stream (`EISDIR`, `EACCES`, ...) otherwise. An abort or `timeoutMs` on an existing file behaves as described above; with a missing file the `ENOENT` is still uncaught, whatever the call rejects with (measured with `@aws-sdk/client-s3` 3.1179.0). For any upload of a file stream use `createS3Client`, or set `requestChecksumCalculation: 'WHEN_REQUIRED'` on a client of your own.
- **Breaking:** `createPool` refuses, with `URL_INVALID`, a `sslrootcert` that is not an absolute path (it must start with `/`, have no `..` segment and no control character; the rule is POSIX, so `C:\...` is refused): a relative path, an empty value and the libpq word `system`. The driver reads a relative value, and `system`, as a file relative to the working directory of the process, and ignores an empty value, so the CA file you meant is not used (with `sslmode=require`, `verify-ca` or `verify-full` the driver verifies against the default roots of Node; with `sslmode=no-verify` it does not verify; with `sslmode=disable` there is no TLS; with no `sslmode` it reads `PGSSLMODE`). A service that passed a relative path writes the absolute one. The file is not opened when the pool is created, so a secret that is mounted later still works.
- **Breaking:** `createPool` and `databaseUrlReason` refuse a `%` anywhere in the query of the URL (`URL_INVALID`, and `url_query`). A space or a non-ASCII character in the query counts too, because the URL parser writes both as `%` escapes. pg-connection-string runs `encodeURI` over the whole URL when it holds a space or an invalid `%` escape anywhere (a password `100%` is enough), so `%2F` in `sslrootcert` stayed three characters for the driver while the check read a slash, and the absolute-path rule could be bypassed. A service that wrote `sslrootcert=%2Fetc%2Fca.crt` writes `sslrootcert=/etc/ca.crt`. A CA path with a space is written with a `+` (`sslrootcert=/etc/my+ca.crt`): the URL parser and the driver both read a `+` of the query as a space, which a spec checks against pg-connection-string. A file whose path holds a non-ASCII character or a real `+` has no accepted spelling: rename it.
- **Breaking:** `createPool` refuses a URL that holds a C0 control character (U+0000 to U+001F) or U+007F anywhere, or that starts or ends with a space, with `URL_INVALID`. The URL parser deletes a TAB, a LF and a CR wherever they are and strips the control characters and spaces at both ends; the driver does not when it pre-encodes the URL (a space or an invalid `%` escape anywhere, a password `100%` being enough). `postgres://u:100%@db.example:5432/app?ssl<TAB>mode=verify-full` passed `requireTls: true` as `sslmode=verify-full`, while the `parse()` of the driver read no `sslmode` and set no TLS (measured). `databaseUrlReason` already refused all of these, as `url_syntax`. A URL read from a file or a variable with a trailing newline must be trimmed first. A value that is not a primitive string (a `String` object, a `URL`, an array, an object with a `toString`) is refused with `URL_INVALID` too, and is never read through `toString`: a `String` object skipped the check, and `requireTls: true` then connected in clear (measured). `databaseUrlReason` answered `ok` for a `String` object and for an array of a good URL, and threw a `TypeError` for the other values; it now answers `url_syntax` for every value that is not a primitive string. An interior space (a password `p w`) is still accepted: the parser and the driver read it the same way, which a spec checks against the `parse()` of pg-connection-string for a matrix of URLs: `sslmode`, `sslrootcert` and the query keys, and the host for a plain name, an IPv4 address and an IPv6 literal. `createPool` does not check the host beyond non-empty: a host with a `%` escape or a non-ASCII character is kept as written by the URL parser and decoded by the driver, which connects and verifies with its own reading; `databaseUrlReason` refuses such a host.
- **Breaking:** `createPool` refuses a key that `ICreatePoolOptions` does not list, with a `TypeError` (`Unknown key in options: requireTLS`), and options that are not an object, before anything is created, as `createS3Client` does. A misspelt `requireTLS` from plain JavaScript used to leave `requireTls` at its default (`false`) without a word, so a security option failed open. Remove the key or correct its spelling. `ssl`, which the driver takes and this factory does not pass on, is refused the same way: it was never passed to the driver, so it gave no TLS. Set `sslmode` in the URL, and `requireTls: true` to refuse a URL that lacks `sslmode=verify-full`.
- **Breaking:** `assertRole` compares the case of a schema and a table exactly. `Sales.Orders` is the table `Orders` of the schema `Sales`: the names are bound as quoted identifiers, and PostgreSQL no longer folds them to lower case. A mixed-case name in `expectedGrants` that was held by the lower-case table the fold found now fails with `GRANT_MISSING`; write the name as it is stored. The function name and the column names were always compared exactly, and the statements are unchanged.
- `createPool` returns an instance of a subclass of the driver's `Pool`, named `CheckedPool`: `pool instanceof pg.Pool` still holds, `pool.constructor.name` is `'CheckedPool'` instead of `'Pool'`. A client the driver cannot build (an unreadable `sslrootcert` file makes the driver throw out of the `Client` constructor, with a text that names the path) is now counted (`db_pool_connect_failures_total`), logged, and replaced by a `DbConnectError` `CONNECT_FAILED` with the code of the driver's error (for example `ENOENT`, `EACCES` or `EISDIR`) and no path. It reaches the caller as a rejection of `pool.connect()` and `pool.query()`, never a synchronous throw, and that holds for a request that waited too: when a connection is removed from a full pool while requests wait, pg-pool builds the next client outside `connect`, by calling its `newClient`, and the subclass overrides `newClient` so that a client that cannot be built answers the waiting request with the error (rejected once, the counts of the pool stay right, nothing is counted twice) instead of throwing out of an event callback and ending the process. A request whose own timer has fired is left alone. A driver whose pool has no `newClient` gets the warning `database pool driver is not fully supported` (`reason: 'POOL_NEW_CLIENT_MISSING'`) once for each pool, and keeps the old behaviour. `connect(null)` is the promise form, as in the driver.
- `createPool`: the `TypeError` for a `checkoutTimeoutMs` that is not greater than `connectTimeoutMs` names the value it compares with: `(5000 by default)` when you gave no `connectTimeoutMs`.

### Deprecated

- `pgClient`, `PostgreSQLClientConnect` and `PostgreSQLClientDisconnect` of `dataSources/PostgreSQL` are marked `@deprecated`. A `pg.Client` cannot be reconnected, so after a dropped connection (restart, failover, a proxy that resets an idle socket) it stays unusable until the process restarts. Use `createPool` and `withTx` of the `lib/PostgreSQL` kit: a client of the pool is checked out for each transaction. Nothing is removed in this release. `pgPool` and `PostgreSQLPoolDisconnect` are not deprecated.

### Fixed

- `refresh` answered `500` on every call with the npm client package `redis` (node-redis) 4.2 and later (5.x and 6.x included), because the `ObjectId` user id reached `hSet`. node-redis 4.0 and 4.1 stringified every value and were not affected. These are client versions, not Redis server versions.
- A failing cleanup after a Redis error in `refresh` or a login let the raw driver message reach the client, and `setRedisLoginSession` lost the original error. The client now gets the fixed `500`, and the original error goes to Sentry.
- `refresh` set the new cookie before its last Redis step, so a failure there left a cookie for a deleted session.
- A transaction retry in a login mutation created one session and one cookie per run. A failed commit left a live session and a cookie behind a `500`.
- A crash between `hSet` and `expire` of a session could leave a hash with no TTL.
- `authenticatedLogoutHandler` no longer replaces `ctx.state`: it sets only `ctx.state.user` on the existing object, so request id, locale and tracing keys set by earlier middleware survive on logout routes. A context with no `state` object is still accepted: the handler creates it, as before.
- `authenticatedLogoutHandler`: the `Authorization` header is now optional, as the docs always said. A request with the refresh cookie and no `Authorization` header used to get 412 (`No authorization header.`) and never reached the `logout` mutation, so the session stayed in Redis and the httpOnly cookie in the browser. It now logs out and leaves `accessToken` unset.
- `authenticatedLogoutHandler`: when the refresh session is already gone, the `204` response now carries a `Set-Cookie` that expires `refresh_token` (and `refresh_token.sig` when the app has keys). Before, the request ended before the `logout` mutation and the dead cookie stayed in the browser. This path now calls `ctx.cookies.set`, so a hand-built context needs `cookies` (a Koa context always has it).
- The verify-email guards and the email-change mutation no longer end the Node process when a notification mail fails. A `wrongHash` mail for a count above 5 rejected with nothing attached to the promise; every mail is now sent detached and a failure goes to Sentry (`captureException`).
- The verify-email route no longer waits for the mail provider, so the latency of a send no longer tells a registered address from an unknown one, and a mail provider outage no longer turns the redirect into `/x/error`. A small residual remains for an account that is not yet verified: the strike write of a wrong hash (flagged or not) and the disposal write of an expired link on an unflagged account are still awaited, about one database write. An unknown address, a verified one and a flagged one reached with the right hash have no such write (see R6 in `docs/security.md`).
- `emailChangeHashVerify` judged the hash against the first account holding the pending address. It now reads the rows holding it (one query, at most 101, no sort so it costs no more than a scan), puts them in `_id` order in memory, examines at most 100, and picks the row whose hash matches, so a wrong hash strikes only a real row. The submitted hash is digested once per request, however many rows are compared, so the hashing one anonymous request causes does not grow with the number of rows. Past 100 rows on one address it reports the pollution to Sentry (fixed text, no address) and fails closed: a hash that matches none of the 100 rows examined is judged against no row (nothing is struck, mailed or confirmed, the answer is `false`); a hash that matches one of them is still honoured. The owner's link wins over the cap: when more than 100 rows hold the address and none of the 100 examined matches, the rows that hold the address and the digest of the submitted token (and, for a submitted token of exactly 50 characters of `[0-9a-v]`, the submitted text itself, for a row written before the upgrade) are read, every row found goes through the same constant-time compare and the normal valid-hash path, so nobody can lock the real owner out by squatting the address on more than 100 accounts. Whoever holds no valid token still gets `false`, with the Sentry signal and nothing struck or mailed; a stored digest sent back as the token is never accepted. It costs up to two more reads on a polluted address. Its wrong-hash mail is the optional `wrongHashNotice` (no count of attempts remaining: this flow has no lockout, so such a count would be false), or `wrongHash(email, requestTimes + 1)` for a mailer without it, and is sent only while the strike is at most 5. A mailer derived from the default one (a spread of `socketLabsVerifyEmailMailer`, an instance or a subclass of `SocketLabsLib`) has `wrongHashNotice`, so a `wrongHash` you overrode is no longer called for an email change.
- The mail debounce of the verify-email guards is keyed on the address lower-cased and trimmed, so spelling one address several ways no longer gets one mail per spelling. The verify-email route passes the lower-cased address to the guards and to `enableEmailAccess`.
- The abandonment writers (`'delete'` and `'soft-delete'`) dispose only of a row that is still unverified and still over the limit they judged: a link older than three days. A row re-armed, activated or re-created between the guard's read and the write is left alone.
- `enableEmailAccess` is conditional on the row still being unverified. Two requests with the same valid link no longer both activate and both send the welcome mail. The loser redirects to `/x/email-check`.
- An empty stored hash is no longer a secret: `updatePassword` (including with a consumer-supplied `getResetPwd` that returns `''`), the activation link and `emailChangeHashVerify` refuse a stored `''`, so sending `''` cannot reset a password, activate an account or confirm an email change.
- A stored `resetDateReq` that is `null` or does not parse as a date no longer makes a reset link immortal (`updatePassword` answers 403) or blocks the account from ever getting another link (`resetPwd` treats it as no request on record).
- `signUp`: the "account already valid" mail to a registered address now goes through the verify-email debounce: one mail per address per 15 minutes per process, keyed on the lower-cased, trimmed address, the same key the verify-email guards use. Before, every request mailed the address owner. The 409 is unchanged and is still thrown on every call. A consumer spec that calls `signUp` more than once for one registered address in one process now gets the notice only the first time: use a unique address per spec, or stub `defaultVerifyEmailMailer.emailAlreadyValid`.
- `signUp`: the verification mail is sent after the transaction commits. A transient commit retry no longer mails two links, only the last of which was valid. A send that fails (resolves `false`, or rejects) is now reported to Sentry, and `signUp` still answers `true`. A rejected send used to roll the account back with a 500. A bad `APP_DOMAIN` no longer reaches the send: `signUp` refuses it before any write (see Changed). What a failed verification mail should do to the account is not decided yet; the way back for a user whose mail never came is the password reset.
- `signUp`: an address that is not `local@domain` (no `@`, a second `@`, an empty part, whitespace, a control character, `,`, `;`, `<` or `>`) is refused with 400 `Email format is invalid`, before a session opens or the password is hashed.
- `checkEmailLen`: an address with an unpaired UTF-16 surrogate is refused with 400 `Email contains invalid characters`. It used to make the link builders throw `URIError`, which reached the client as a 500 and a Sentry event. Every resolver that calls `checkEmailLen` answers 400 now (a login with such an address gave 401 before).
- The link methods of `SocketLabsLib` that put the address in a link (`sendEmailVerify`, `sendEmailChangeVerify`, `sendEmailReset`, `sendResetPwdConfirmationHash`) reject an address with an unpaired UTF-16 surrogate with the same typed 400 as `checkEmailLen` (`Email contains invalid characters`) and send nothing, where they rejected with a raw `URIError` (no status, a 500 for the client, a Sentry event). It reached a consumer who called them with an address no resolver had checked, for example from their own email-change mutation. A bad link base still answers 500 first. `signUp` keeps both Sentry events of a failed verification mail (the exception of the mail library, then `[signUp] verification mail not sent`), by decision, and a spec pins them.
- Verification, reset and email-change links: `#`, `?` and `/` in the address are written as `%23`, `%3F` and `%2F`, so an address such as `a#b@example.com` stays in one path segment and the link reaches its route. Other addresses give the same link as before.
- `sendEmailChangeVerify`, `sendSubscriptionEmail` and `sendResetPwdConfirmationHash` strip trailing slashes from `APP_DOMAIN` where they join a path, as the verify and reset links already did. `APP_DOMAIN=https://app.example.com/` no longer gives `//check/verify-change-email/...`. Where the base itself is shown (the home links of `sendWelcome` and `sendResetPwdConfirmation`, the platform-name link of `sendSubscriptionEmail`, the "log in at" text of `sendResetPwdConfirmationHash`) it is still used as written.
- `sendResetPwdConfirmationHash`: the address and the hash in the query string go through `encodeURIComponent` (`@` kept as is). `john+tag@gmail.com` was read back as `john tag@gmail.com`, and an `&` or `#` cut the value. Ordinary addresses and hashes give the same link.
- `getRandomOTP` could never return `'999999'`; the range is now `'100000'` to `'999999'`.
- `tryCatchRethrow` and `throwMongoDBErrors` threw a raw `TypeError` and skipped Sentry when the caught value was `undefined`, `null`, a string or a plain object. They now report the value and answer with the generic 500.
- `importOptional` did not recognise the error Yarn Plug'n'Play raises for a missing optional peer, so under Plug'n'Play a missing `dotenv` or `@sentry/node` made every module that imports `loadEnv` or `sentry` fail to load.
- Saving a `DevStatsGraphQLCalls` document whose `list` item had no `_id` failed with `list.0._id: Path _id is required`, although the type and the docs said Mongo assigns it.
- `sanitiseGlb` no longer throws on a hostile `extensionsUsed` entry (`{"toString":0}`), and no longer throws when the glTF writer or the meshopt encoder fails: the file is refused as `REWRITE_FAILED`.
- `sanitiseGlbFile` no longer leaves a truncated file behind after a failed write, and no longer leaves a hostile file behind when `sanitiseGlb` throws.
- A page listed under `/Kids` that the root `/Count` leaves out kept its 3D, form, media and file attachment annotations.
- Content of a file whose cross-reference table MuPDF rebuilds in the middle of the work (an object with a wrong offset) was not removed (also on 11.0.0); it is now.
- A rule that read through a reference to an object of an object stream MuPDF cannot load to its end (the type of an action, the subtype of an annotation, a list of annotations, an address, the names of the catalog) read null and did nothing, and a legitimate annotation behind such a reference was taken off its list.
- `docs/security.md` said the line of waiting PDF re-encodes has no bound; it is bounded by `maxWaiting` (default 100) and a call that finds it full is refused. `docs/code/files.md` said `uploadTempPdf` always uses `/tmp`; it takes `tempDir`.
- `storeUploadAsTemp(upload, NaN)` is refused with a `TypeError`. `Number(process.env.UPLOAD_MAX)` of an unset variable is `NaN`, `size > NaN` is never true, and the number form had no limit at all. Every other number keeps its meaning (`0`, a negative number, `Infinity`).
- `storeUploadAsTemp` stayed pending for ever, with the partial file and an open write stream left behind, when the upload stream closed without an error: destroyed with no argument, or already destroyed when it was handed over. It now rejects with `Error('Upload stream closed before the end')`, or with the error the stream was destroyed with, and removes the file.
- `storeUploadAsTemp` read the rest of an upload that it had refused (over the limit, or after a write error) and threw it away. It now destroys the upload stream, so what its owner keeps for it is freed. A stream that is the HTTP request itself closes the connection, and the client sees a reset instead of an error response: answer from the layer that parses the upload.
- `storeUploadAsTemp` left the upload stream open when `createWriteStream` threw at once (a NUL byte in the extension of the client filename, at the time; the stored name now leaves such an extension out, and the same path is reached with a NUL byte in `dir`). It now destroys it and rejects with that error. An `error` that the stream emits while it is destroyed there is dropped, so it no longer raises an uncaught exception.
- `putObject` left the file descriptor of a `fs.createReadStream` body open when the upload failed (a refusal, a cut connection, a timeout, an abort): one descriptor for each failed upload of a file bigger than the stream buffer, until the process ran out of descriptors.
- `createPool`: a connection that drops (reset or close of the socket) between the login and the answer of `SHOW timezone` no longer raises an `error` event that nobody handles and ends the process. The checkout fails with a `DbConnectError` `CONNECT_FAILED` (with the `errorCode`) instead; `CONNECT_FAILED` now also covers a connection dropped before the session check ended. The `Client` of the driver must be an `EventEmitter`, as the one of node-postgres is, and pg-pool itself needs `on` and `removeListener` on every client. A `Client` without `on` or without `removeListener` now fails the checkout with a `TypeError` (`the Client of the driver must be an EventEmitter: it needs on and removeListener`), raised in the constructor of the checked client, before pg-pool registers the client and before a timer or a connect is started (nothing is counted or logged for it). A `Client` with no `on` made pg-pool throw `client.on is not a function` in its connect callback, an unhandled rejection; it is now the same `TypeError`, as the rejection of `pool.connect()`.
- `createPool`: a client whose connect, login or session check failed now has its socket destroyed after `client.end()`. A peer that accepted the connection and never answered used to hold the descriptor until it closed.
- `createPool`: `connectTimeoutMs` above 2147483647 throws a `TypeError`. Node turned such a value into 1 ms, so every connect failed with `CONNECT_TIMEOUT`.
- `createPool`: `connectionString` of the returned pool is non-enumerable, so the default enumeration (`util.inspect(pool)`, `console.log`, `JSON.stringify(pool.options)`, `util.format('%O', pool)`, a logger payload that holds the pool) no longer prints the URL with its password. This hides the value and does not erase it: it is still readable by name, and `util.inspect(pool, { showHidden: true })`, `util.format('%o', pool)`, `Object.getOwnPropertyNames` and `Reflect.ownKeys` still show it, as they show the hidden `password` setting of pg-pool. A copy made with `{ ...pool.options }` or `Object.assign` does not carry it, so a client or pool built from the copy connects with the driver's defaults and the `PG*` environment variables, not with the URL; copy `pool.options.connectionString` as well. The hiding never throws: a driver whose pool keeps frozen or sealed options (node-postgres does not) leaves the setting enumerable.
- `isValidHost` (and so `databaseUrlReason`): a host whose last label is hexadecimal (`0x7f000001`, `0x7f.0.0.0x1`), which a resolver reads as an address, is refused.
- `MARIADB_TIMEOUT` had no effect on the queries (see "Changed").
- `MARIADB_RETRY=0` could not switch the retry off.
- A failing MariaDB write was run again, and a deadlock inside a transaction was retried on the same connection outside the rolled-back transaction.
- A cause of a Redis or PostgreSQL client error was lost on stderr when `@sentry/node` is not installed.
- **A virus scan that gave up left its socket open.** Against a daemon that accepts the connection and never answers (stopped, deadlocked, overloaded), the scan ended at `clamdscan.timeout` with no verdict (the uploaders refused the upload as `SCAN_FAILED`; `scanVirus` without `failClosed` resolved with `scanned: false`, which is not a clean scan), but `clamscan` only half-closes its socket and has no `destroy()`, so one socket and one file descriptor stayed open per scan, for the unix socket and for TCP, until the daemon closed the connection. With a stream of uploads that fills the descriptors of the process, and then every call that needs one fails, not only the uploads. `initClamScan` now wraps the socket factory of the instance (`_initSocket`, private in `clamscan`): every socket opened during one `scanVirus` call is remembered by that call (with `AsyncLocalStorage`, so two scans at once are kept apart) and destroyed when the call ends, at the deadline included. The socket is taken when Node creates it (the `net.client.socket` channel, during the synchronous run of the `_initSocket` call), not when `clamscan` hands it over, which it does only after the connection is made: a socket that is still connecting at the deadline, because the daemon does not accept (its queue is full), is destroyed with the scan too, and with an error (a socket destroyed without one never settles the call of `clamscan`, which then keeps the read stream it opened for the file in TCP mode, and its file descriptor, open). A `clamscan` without `_initSocket` keeps the old behaviour and warns once per process; a spec of the repository fails when the installed `clamscan` loses it. A `scanFile` that you call on the instance yourself is not covered.
- `putObject` with a file stream that could not be read (a missing file, a directory, a read error, a stream destroyed before the call) held the request and the socket until `socketTimeout` (60 s by default), and the `error` event of the stream was an uncaught exception unless the caller kept a listener. The call now fails at once with the error of the stream, and listens for it while it runs. This holds for the client of `createS3Client` and for a client with `requestChecksumCalculation: 'WHEN_REQUIRED'`; a client left on the SDK default wraps the file stream, see the `putObject` entry under Changed.
- `putObject` left a file stream open, and with it a file descriptor, after an upload that worked when the connection closed before the stream was read to its end (a body of 2 MiB or more under a busy thread pool, or a service that answers 2xx without reading the body). It is now destroyed after 5 seconds.
- `dataSources/Redis.d.mts`: the declaration of `redisClient` named the five type arguments of the npm client package `redis` 6 (`RedisClusterType<{}, {}, {}, 3, {}> | RedisClientType<{}, {}, {}, 3, {}>`), so a consumer on 4.x (whose types take three) got TS2707 twice under `skipLibCheck: false`, and with `skipLibCheck: true` the handle was typed `any`; a consumer on 5.x was told RESP 3 while that client speaks RESP 2 by default. The export is now annotated with the bare `RedisClusterType | RedisClientType`, so the generics follow the defaults of the client the consumer installed. Checked in consumer projects (strict, `skipLibCheck: false`): it compiles on 4.7.1, 5.12.4, 6.3.1 and 6.4.0; on 6.3.1 and 6.4.0 `redisClient`, the replies of `hGetAll` and `get` and the reply of a `multi().exec()` chain are the same types as before. A 5.x consumer now sees the 5.x default (RESP 2 and its default modules): a variable typed `RedisClientType<..., 3, ...>` and filled from `redisClient` no longer compiles there (nothing in this package does that). No runtime change.

### Security

- The refresh cookie is read with only spaces and tabs stripped around a pair (RFC 6265), not with `String.prototype.trim()`. `trim()` also strips U+00A0 and the other Unicode spaces, and Node decodes the bytes of a header as latin1, so a cookie named `<0xA0>__Host-refresh_token`, which a browser does not treat as `__Host-` and a sibling subdomain can therefore set, was read as the `__Host-` pair: session fixation, or a lock-out, and a false proof in `migrate`. It now counts for neither pair.
- The `Error` of a bad `REFRESH_COOKIE_HOST_PREFIX` no longer carries the value (it names the variable and the accepted values only), so a secret pasted in the wrong variable does not reach a log.
- `refresh` fails closed and cannot turn a leaked access token into a 90-day refresh session behind the wrong guard (see Changed).
- A refresh token works once: two calls with one cookie no longer both get a live session (B-07), and a request with two refresh cookies is refused instead of read as its last one (B-31, B-34); both are described under Changed. What the duplicate refusal does not stop (a lone planted pair from a sibling subdomain) is L28 of `docs/security.md`.
- `logout` revokes the access token paired with the refresh session, and keeps revoking the refresh session itself when Redis refuses the transaction that reads it.
- `isSessionBlocked`, `docs/security.md` R3 and `docs/code/koa-middleware.md` now say that a flag on a session hash blocks that one session (it needs the flag on the refresh hash and on every live access hash, and a flag on an access hash alone is undone by `refresh`), that HSET on an expired key creates a hash with no TTL, and that to end every session of a user you write the account flag and call `revokeUserSessions` (see the two entries below).
- `authenticatedResourceHandler` and `authenticatedAuthorizationHandler`: a Redis session hash whose `id` is missing, empty, or not a string of exactly 24 hex digits is now refused with the 498 of an expired session (`throwAccessTokenExpiredOrDeleted` and `throwRefreshTokenExpiredOrDeleted`). Before, a hash with no `id` (for instance what an `hSet` leaves on a key that already expired, with no TTL) passed as a user with a freshly generated ObjectId, and `refresh` wrote that id into a new 90-day session. A malformed `id` threw a `BSONError` (500) instead of 498. The `disabled` / `deleted` check still runs first (403), and `x-introspectioncode` does not rescue such a hash. The package itself always writes `id`, so only code that writes session hashes by hand is affected.
- **A password reset did not end sessions (audit finding A-02).** Through 11.0.0 a committed reset left every session of the account alive, so a refresh cookie that had been stolen kept refreshing after the owner changed the password. Now a committed reset ends every access and refresh session of the account, issued before it, on every device. Each user has one mark in Redis and each session carries a copy as its `stamp`; a revoke writes a new random mark in one command and the sessions fail at their next check with the 498 of an expired token (a caller cannot tell a revoked session from an unknown one). The successor session of a `refresh` inherits the stamp of the one it replaces and `refresh` never reads the mark, so a revoke that lands after the guard leaves the successor dead at its first use, and a loop of refresh calls with one stolen cookie cannot outlive a revoke. **What is not closed:** a login of your own that writes nothing to the user document and reads the mark after the credentials can keep a session made with the old password (use Recipe B where your login can write the user document; Recipe A also depends on the second revoke of the reset, so a failed second revoke, which goes to Sentry only, can leave a session made with the old password live); the package logins rely on MongoDB's write conflict with the reset, which the specs model with a fake document, and which `yarn test:replset` ran against a one-node replica set of MongoDB 8.2.6 on 2026-12-01 for rows 10, 11a and 11b of the interleavings (no other server version, no cluster of several nodes); a session made before the upgrade has no stamp and is valid until the first revoke of its user, a reset that happened before the upgrade ended nothing (step P in `docs/security.md` removes those sessions), and a legacy session whose revoke mark is lost is valid again until its own TTL (at most 90 days for a session this package issued; a hash your own code wrote without a `stamp` and with a TTL above 91 days becomes valid again when the revoke mark of its user expires, so write a `stamp` or keep that TTL at 90 days or less), and if refreshed meanwhile becomes a renewed stamped lineage until the next revoke; a failover to a lagging replica or a restore from an older dump can lose a recent revoke; readers that do not run the check, such as a node still on 11.x, another service on the same Redis or a guard of your own without `isStampCurrent`, keep accepting revoked sessions; there is one mark per user, so no per-device revoke, and a revoke deletes no key (dead hashes expire by their own TTL); the previous access token after a `refresh`, and two overlapping `refresh` calls with one cookie (both past the guard before the first one deletes the old refresh entry), which can both succeed, are unchanged (a revoke ends both); a failed second revoke goes to Sentry only; the npm client package `redis` (node-redis) 4.x and 5.x, which the peer range `<7` allows, were not run against a real server, nor was 6.4.0 (4.7.1, 5.12.4 and 6.4.0 were run against the specs; 6.3.1 is the pinned version and was run against a real Redis 8.10.3; this is about the client, not the Redis server; the result is in L27).
- **A disabled or deleted account kept refreshing (audit finding B-04).** `refresh` reads no user, so an account disabled or deleted in your database kept its sessions and its refresh cookie, and a session that kept being used renewed itself with every `refresh` (a fresh 90 days each time), so it did not end by itself. The package cannot see your database write: close the account by writing the flag and then calling `revokeUserSessions(id)`. That is the whole fix, and it is yours to make; nothing in the package notices the flag. A process that dies between the write and the call leaves the sessions alive, so run a periodic sweep that revokes every disabled and deleted account (a revoke is one O(1) write that needs no index). Recipe in `docs/code/lib-utilities.md` and `docs/security.md`.
- **Mail amplification through `signUp`.** `signUp` is unauthenticated and mailed the owner of a registered address once per request, with no throttle: an HTTP loop was a mail bomb aimed at a third party. The notice now goes through the same debounce as the verify-email guards.
- **The account migration script could re-enable a disabled account.** It selected a document, then wrote the value it derived from that read by `_id` alone, so a flag set to `'true'` (or boolean `true`) in between was overwritten with `false`. Each write now carries the value it read in its filter.
- **A small GLB could end the host process.** A JSON chunk of 40 kilobytes nested 20 000 levels, a chain of 7000 nodes inside `maxNodes`, a node hierarchy with a loop whose walk the validator follows through the loop, and a number such as `1e400` each made the Khronos validator overflow its stack or throw outside any `try`, with no way to catch it. Each is now refused before the validator runs.
- **Padding could switch the validator off.** The validator stopped at 100 messages of any severity and reported no errors for the part it skipped, so 100 harmless infos hid an out-of-range index. A report that reaches the limit is now validated again with those kinds ignored, and the output check does the same.
- **Sizes that were not integers escaped the limits.** A string such as `"100000"` was read as `0` by the limits and as a real size by the glTF reader, which allocated for it. They are refused before any stage allocates.
- `asset.extras`, the JSON in `extras.targetNames` (it came back through the morph target names) and a KTX2 header that declared depth, layers, cube faces or an absurd inflated size passed through the sanitiser; all are now closed.
- **A small GLB could use gigabytes, block the event loop for minutes or abort the process.** A JSON chunk of 4 MiB that was a flat list of 1 390 000 empty `samplers` took about 2.7 s and 1.7 GiB of the main thread, and about 3000 scenes that name one node (121 KB) used up the default V8 heap and aborted the process. The sanitiser now runs in a worker thread with a heap limit of 256 MB, a `timeout` and a line of four threads, so each of these is a refusal (`OUT_OF_MEMORY` or `TIMEOUT`) where the heap limit catches the allocation (it did not on Node 24: see the Breaking entry on the thread, and `maxJsonObjects` and `maxScenes`, which refuse the shapes that ended the process there before the heap is used); the sanitised file is bounded by `maxOutputBytes` (a 27 KB file gave 750 KB); and a mesh that no node uses is counted once, so 2 primitives over one index accessor of 1 000 000 elements are refused before the validator, where 2000 of them kept it busy for about 5.3 s.
- **Documented limits, not changed:** the work still grows with products of counts, some of which the policy does not limit (scene roots that share a child, skins over a deep hierarchy, animation samplers or skins that share one big accessor, each a few milliseconds per object on the main thread), and the thread bounds it only at its limits: a file can use all of its `timeout` and hold its place that long, so four slow files hold every place. Pass a lower `timeout` for a source you do not trust, answer the busy error with a busy response, and rate limit the uploads.
- **A small PDF could make a re-encode take gigabytes.** A 31 KB file whose cross-reference stream declared 8 million free entries took one worker thread 2.6 to 2.8 GB and 10 s, and four at once 11 GB. A file that declares many objects, holds many values or asks MuPDF for much memory is now refused before the work is done, and a worker thread is limited to 256 MB of JavaScript heap. Measured with the limits in place: one thread takes up to 1.03 GiB and four at once up to 3.6 GiB, refused files included (another series found 4.05 GB for four): budget 4.5 GiB for four, put a memory limit around the process, and pass a lower `timeout` for sources you do not trust (time is bounded by `timeout` only, for the work MuPDF does itself).
- **A `javascript:` link survived a re-encode** with the default options.
- **Content behind a reference, or removed before a rebuild of the table, survived a re-encode** (see Fixed). Addresses of schemes that are not on `linkSchemes` (`file:`, `smb:`, a network path) are removed by default now (see Breaking); convert hostile files in a sandbox.
- **A small image could take gigabytes of memory.** A solid 16383 x 16383 PNG of 3.5 MB took 2.6 GB to re-encode to lossless WebP, a 1.6 MB JPEG with an EXIF orientation 3.4 GB, and four of them at once 10 GB, because the limit was the one of `sharp` and nothing bounded how many ran together. Both are now refused in a few milliseconds at about 110 MB, and four at once take about 120 MB. The cost is bounded, not removed: an upload under 5 MiB that stays inside the limit can still take up to about 2.1 GB (about 42 bytes per pixel), and four at once about 8.5 GB. A small host passes a lower `maxPixels` (for example 11 000 000 for about 2 GB); `docs/code/files.md` has the measurements. The WebP encode is bounded by `timeout` (default 120 000 ms, see Changed); a JPEG or a PNG output is not: before it, the image line had no timeout per image and a 4.3 MB JPEG of 8192 x 6144 pixels of random noise held a place for 30 s to 71.5 s, so a few such uploads could occupy all four places and fill the line for more than ten minutes.
- **Secrets at rest in the user model.** A copy of the database holds no working activation, email-change or reset link for a token issued by 12.x (a row written by 11.x keeps the raw token until it expires, 3 days for an activation or email-change token and 60 minutes for a reset): the slots store the digest of the token (`tokenDigest`: SHA-256 of its UTF-16LE bytes), a stored digest is never accepted as the token, and the compare is constant time. `login.password`, `account.email.hash` and `account.resetHash` are `select: false` and left out of `toJSON`, so a resolver that returned a whole unprojected row no longer printed them. A sub-document serialised on its own, a select of the parent object, `aggregate`, `populate`, the raw driver and `toObject()` are not covered (see `docs/security.md` L20).
- **A limit that stays, now stated: a pre-registered password.** The activation link of a sign-up is mailed to the inbox owner whoever signed up. Anybody who knows an unregistered address can sign it up with a password of their choice, and an owner who clicks the link they did not ask for activates a password they do not know. No password is asked at activation in this release (it needs a page in every consumer front end). `signUp` never changes an existing row, the notice a second `signUp` sends names the password reset and not the link, and the reset, which now verifies the address, sets the owner's password and, when the flow's revoke is active (the default with the `redis` peer and `RedisConnect()`; not with `revokeSessions: false`), ends every session. `docs/security.md` R5 says so.

### Notes

- Repository only, nothing changes for consumers: `yarn test:mariadb` (`scripts/mariadb-server-test.sh`) runs the new `mariadb server ` specs (`test/dataSources/MariaDB.server.spec.mts`) against MariaDB 12.3.4 and MySQL 8.4.13 in Docker. The images are pinned by digest, each server counts as ready after two `SELECT 1` in a row, and mocha runs with `--fail-zero --forbid-pending`. It needs Docker and is not run by the hooks or by CI; without its port variables the specs are pending, so `yarn test` and `yarn test:coverage` never need Docker. Run on 2026-12-01, all 19 specs passed. It showed that errno 1062 is a `UniqueConstraintError` and errno 1213 a `DatabaseError` (neither is retried), that the server ends a statement over `MARIADB_TIMEOUT` with errno 1969, that MySQL 8.4.13 refuses `SET max_statement_time` (errno 1193) so the connect fails, and that MariaDB 12.3.4 clamps a `MARIADB_TIMEOUT` above its maximum to 31 536 000 seconds with warning 1292 in the default `sql_mode` but refuses it with errno 1231 under `STRICT_ALL_TABLES` and `TRADITIONAL`, so the package now caps the value itself (see Changed). Details in `docs/code/data-sources.md`.
- Repository only, nothing changes for consumers: `tsconfig.json` `lib` gains `ESNext.Error`, which types `Error.isError`, so `errorMessage` no longer needs a local type and a cast. The `lib` entry reaches no emitted file. The MariaDB specs no longer return early when the dialect or `dist/` cannot be imported (a missing driver or a missing build fails the run), and their fake server answers any errno and SQL state and can drop the socket, which pins the filter for errno 1062, 1213 and 1969 and for a lost connection.
- `docs/security.md` has a new section, "Upgrading from 11.x: session revocation": the Redis commands per role, the rolling-deploy rule, what a reset does now, the recipes for a login or a guard of your own, step P (an optional one-time step that removes every session made before the upgrade), the sweep for disabled and deleted accounts, and step 9, the roll-out and rollback rule of the token digests. It also has the new limits L22 to L27.
- The `redis` snippet for a shared mail throttle in `docs/code/lib-access.md` now uses the node-redis options object (`{ PX, NX: true }`, with the `expiration` / `condition` form noted for the `redis` package 5.x and newer), imports `redisClient`, and cannot produce the prefix `undefined`. The positional ioredis form never throttled on node-redis.
- `docs/code/lib-access.md` and the `TAccessModel` JSDoc list the five model methods the flows call and what each must return.
- `docs/code/graphql-models.md` ("Indexes"), `docs/code/lib-access.md` and `docs/code/graphql-mutations.md` say which indexes the email-change flow needs: one on the pending-address field and a unique one on the login address. `UserBase` declares both, and the admin model only the unique one (no flow reads the admin collection by `newEmailTmp`); a model of your own must. The "address already taken" check and the confirmation are two calls, so only the unique index guarantees one account per login address. They also explain a database that holds duplicates and an index of the same key with other options.
- `docs/security.md`: R5 and R6 describe the new guarantees and their limits, L4 names the residual timing gap, and the Semgrep tally is recounted (22 raw hits, 15 findings, 14 statements and comments, with the new rule `dynamic-filter-key-helper` below).
- Repository only, nothing changes for consumers: a new Semgrep rule, `koa-utils.nosql-injection.dynamic-filter-key-helper`, flags a computed key at the top level of a returned object literal, or inside a spread of a ternary in it, in a named function (a filter built in a helper and returned, which `dynamic-filter-key` cannot see), with three must-fire canaries, one must-not-fire and one known-gap canary for the shapes it does not match (a returned conditional, `Object.assign`, an object returned by name, a key nested below the top level). The two `return` statements of `buildAbandonFilter` carry its `nosemgrep` comments in place of the review marker comment. A comment covers the whole statement, so a key added inside one of those objects is not reported again. `docs/security.md` section 8 and `docs/code/internal.md` say so.
- Set `AlertExceedsMax yes` in `clamd.conf`: by default `clamd` answers `OK` for a file over `MaxFileSize`, `MaxScanSize` or `MaxRecursion` (a nested PDF), and the package cannot tell it from a clean scan. With the setting such a file is reported as infected (`Heuristics.Limits.Exceeded.*`), and `uploadTempImage`, `uploadTempPdf` and `scanVirus` with `failClosed` refuse it as `VIRUS_FOUND`.
- Temp uploads are created with mode `0666` minus the `umask` in `/tmp`, which every local account can list. On a shared host pass `dir` or `tempDir` (`uploadTempImage` and `uploadTempPdf`) of your own, and run with a `umask` such as `027`. The files are then `0640`, so `clamd` must be in the group that owns them, or the folder needs a default ACL that gives it read access.
- A scan against a daemon that accepts the connection and never answers ends at the deadline with no verdict (the uploaders refuse it as `SCAN_FAILED`; `scanVirus` without `failClosed` resolves with `scanned: false`, which is not a clean scan), and `scanVirus` now destroys the sockets that the scan opened (see Fixed). It does so through `_initSocket`, a private method of `clamscan` (`<3`): where an installed `clamscan` has no such method, nothing is destroyed, one descriptor stays open per such scan until the daemon closes it, and one `console.warn` per process says so. A socket that is still connecting at the deadline is destroyed with the scan.
- A client that disconnects in the middle of an upload reaches `storeUploadAsTemp` as the error of the source stream (`aborted` for a raw HTTP request), not as `Upload stream closed before the end`.
- `docs/code/s3.md`: `socketTimeout` counts silence, not the whole transfer. A peer that trickles the bytes it sends (the body of a download, `getObjectToFile` with `maxBytes` included, which bounds the size and not the time) holds a call open for as long as the answer takes at that pace. An upload is bounded by the size of its body, because a peer that reads it slowly leaves the sender silent and the call fails with a `TimeoutError`. `putObject`, `headObject`, `deleteObject` and `getObjectToFile` take `timeoutMs` and `signal` to end a whole call (see Added). The page lists what each function does when it is aborted.
- `docs/code/s3.md`: the SDK tries a request that got no answer three times only when it can send the request again (a request without a body, or `putObject` with a string or bytes body). `putObject` with a file stream is tried once, so a silent service fails it after one `socketTimeout`.
- `docs/code/s3.md`: `putObject` listens for the `error` event of the stream while the call runs, so no listener of your own is needed for that long; create the stream in the step that calls `putObject`, because an `error` it emits earlier with no listener is an uncaught exception. That holds for the client of `createS3Client` and for a client with `requestChecksumCalculation: 'WHEN_REQUIRED'`, not for one left on the SDK default.
- `docs/code/s3.md`: after a success `putObject` does not destroy the stream at once, because a stream destroyed before it has ended keeps a kept-alive connection busy until `socketTimeout`, and the next requests of the client fail with a `TimeoutError`. A stream can stay open after a success when the connection is closed with the answer before the stream was read to its end (a body of 2 MiB or more sent by the client of `createS3Client` under a busy thread pool, or a service that answers 2xx without reading the whole body); a stream still open 5 seconds after the upload worked is destroyed.
- `docs/code/s3.md`: the SDK itself writes `An error was encountered in a non-retryable streaming request.` to `console.warn` when an upload with a file stream fails during the call (a missing file, a directory, a refusal by the service, a cut connection), possibly a moment after the call has rejected (the client of `createS3Client` has no `logger`). It writes nothing for a stream that is refused before the call (already destroyed or read to its end), because nothing is sent. A missing file also makes the SDK write `Are you using a Stream of unknown length as the Body of a PutObject request?`. They are the SDK's lines, not this package's.
- `createPool` forwards `sslmode` as given and does not require TLS unless `requireTls` is `true` (no `sslmode`, `disable` and `no-verify` are accepted otherwise). Pass `requireTls: true`, or run `databaseUrlReason` on the URL, when verified TLS is required. `docs/security.md` R10, L7 and TB3 say so.
- The reason the driver's `connectionTimeoutMillis` is not passed by default is corrected: its timer covers the queue wait plus the connect, and the bound on the queue would change the behaviour of a service whose requests wait.
- `docs/security.md` R14 is shorter: it states the guarantee (no password or row in an error or a log line, and no driver message in an error; a driver message reaches a log only as the `detail` of an idle-client error, with the URL and the password replaced) and points to `docs/code/lib-postgres.md`, where `createPool` points 3, 5 and 6 and "Mapping driver errors" give the detail, including what passes through unmapped (the `TypeError` for a `Client` that is not an `EventEmitter`, and the plain `Error` of an ended pool).
- `pgClient` is single-use and does not survive a connection error: a second `PostgreSQLClientConnect` call rejects with `{ shutdown: true }`. `pgPool` is no way around it, because its idle-client `'error'` listener ends the process; run the service under a process manager that restarts it.
- A failed `pgClient` connect to a host with several addresses (`localhost`) is reported as `AggregateError` without the address or the port. `pg` rejects `connect()` with it and emits no `'error'` event for it.
- The numeric `POSTGRESQL_*` variables are read like `parseInt(value, 10)`: the leading digits count, so `30s` is 30 and `1e3` is 1. A `POSTGRESQL_IDLE_TIMEOUT` above 2147483647 or below 0 acts as 1 ms, because a Node timer cannot hold it, so idle clients are closed at once.
- Repository only, nothing changes for consumers: `mongodb` is now declared in `devDependencies` (`~7.9`, together with the dev `mongoose` raised to `^9.13.1`, whose own range is `~7.9`, so the lockfile holds a single `mongodb` 7.9.1 beside the 7.5.0 that `mongodb-memory-server-core` pins; 7.8.0, which has known CVEs, is gone). `scripts/migrate-account-disabled-to-boolean.mjs` and its spec import it, and until now it resolved only because another package happened to hoist it.
- Repository only, nothing changes for consumers: the lockfile check is an allow-list. `scripts/check-lockfile-sources.sh` accepts a registry package, the root workspace and a Yarn built-in patch over a registry package, and refuses every other resolution (a URL, git, `exec:`, `file:`, `link:`, `portal:`); the pre-commit hook runs it on the staged lockfile, and the installing jobs of `ci.yml`, `qodana.yml` and `mutation.yml` run it before `yarn install` (`release.yml` is unchanged and relies on the green `qodana.yml` run of the same commit). It compares bytes, so a byte that is not valid UTF-8 cannot hide a line. The pre-commit relevance test no longer pipes into `grep -q`, which could read a long staged list as docs only. Both hooks diff with `--no-renames`, so moving a spec or a source file out of a gated path runs the gates. A pull request that changes only `docs/code/graphql-errors.md`, which a spec reads, runs the full CI. c8 and Stryker now measure the 14 `GraphQLObjectType` files of `src/graphQL/schema/types/` and `IPostgresErrorCodes`; `peerReach.spec.mts` pins `sequelize` to `./dataSources/MariaDB`.
- Repository only, nothing changes for consumers: `yarn test:replset` (`scripts/replset-test.sh`, spec `test/graphQL/schema/mutations/revokeRealReplSet.replset.spec.mts`) races each of the three package logins against a password reset on a real one-node MongoDB replica set: `mongodb-memory-server` spawns `mongod` as a child process on a random loopback port and stops it when the spec ends (no Docker, no published port, nothing left running). It is opt in: the spec is skipped unless `REPLSET_TEST=1`, so `yarn test` and `yarn test:coverage` do not run these 11 specs (`signUp.parallel.mongod.spec.mts` still starts a one-node replica set of its own in the default run), and the script is in no hook and not in CI. Run on MongoDB 8.2.6 on 2026-12-01, with MongoDB as the only real server (the Redis side was the in-memory fake of the specs): rows 10, 11a and 11b of the interleavings of `docs/security.md` L24 hold for `login4Ever`, `loginRememberme` and `loginAdmin` (a write conflict with code 112, the old password refused afterwards), and a reset of another document or of the same `_id` in another collection causes no conflict (11 specs passing). Rows 12a, 12b and 13 stay modelled in `revokeInterleavings.spec.mts`.
- Repository only, nothing changes for consumers: `yarn test:redis` runs the Redis session code against a real Redis server in Docker (`scripts/redis-server-test.sh`, spec `test/redis/redisServer.spec.mts`). The image is pinned by digest (Redis 8.10.3), an ACL file gives one user per role of the table in `docs/security.md` and five users that each lack commands of a row (`nomulti` and `noexec`: the login row without `MULTI` or `EXEC`, so without `HGET` too; `nohget`: the logout row without `HGET`; `logoutnomulti` and `logoutnoexec`: the logout row without `MULTI` or `EXEC`), and the spec is pending without `REDIS_TEST_PORT`, so `yarn test` needs no Docker. It is not run by hooks or CI. Run on 2026-12-01 with the npm client package `redis` 6.3.1: 45 specs passed on Node 24.22.1 and on Node 26.13.1; `docs/security.md` (section 1a of the upgrade page) lists what they showed. The documented role table is enough (the handshake needs no `+hello` and no `+client`), and two concurrent `refresh` calls with one cookie leave one winner. A user without `MULTI` gets the documented `500` and a working connection. `logout` ends the refresh session for a user without `MULTI` (the un-queued `DEL` of the chain does it, the fallback `DEL` answers 0) and without `EXEC` (the fallback `DEL` answers 1), but a user without `HGET` is refused by the `HGET` of `authenticatedLogoutHandler` before `logout` runs. The timeout cases ran in five child processes, with the server paused (`CLIENT PAUSE`) or the socket cut when the commands were sent: `REDIS_CONNECT_TIMEOUT` ended `RedisConnect` with the shutdown object, `REDIS_COMMAND_TIMEOUT` ended a queued plain command with `TimeoutError` and the chain of `storeRedisSessionKey` (the same `withRedisDeadline` as the other chains) with `Redis did not answer in 300 ms`, left a plain command already written to a paused server unbounded, and `REDIS_OFFLINE_QUEUE=false` failed a plain command at once and did not gate the chain.
- Fixed, no behaviour change: the comments of `authenticatedResourceHandler` and `authenticatedAuthorizationHandler`, and `docs/code/koa-middleware.md`, said that node-redis hashes come back without `Object.prototype`. Against Redis 8.10.3 the npm client package `redis` 6.3.1 answers a plain object that has it. The guards copy the reply with a spread and never relied on its prototype.
- The npm client package `redis` was run against the specs of this repository on 2026-12-01, in a copy of the tree with 4.7.1, 5.12.4 and 6.4.0 in place of the 6.3.1 of the lockfile; no Redis server ran, only the fakes. 6.4.0 passes every spec, 5.12.4 passes all but three (specs that assume `HELLO 3`, which 5.x does not send by default), and 4.7.1 fails 27 specs of the same kind (stubs of `close` and `destroy`, which 4.x lacks, reads of the cluster options, and the same `HELLO 3` specs); this repository's source does not compile against the types of 4.7.1 of the npm client package `redis` (`commandOptions`), which is the build of this repository only, not what a consumer gets. No fault of the package was found in the commands, the shutdown or the connect on any of the three, so the peer range `<7` is unchanged (no floor). What a 4.x consumer meets is the timeout: `REDIS_COMMAND_TIMEOUT` is applied only from 5.6.0 (measured on 4.7.1, 5.0.0, 5.1.1, 5.5.5, 5.5.6, 5.6.0, 5.12.4 and 6.4.0), and `REDIS_OFFLINE_QUEUE=false` ends the wait while the socket is down on all of them. The full result is L27 of `docs/security.md`. Repository only for the specs: `test/dataSources/Redis.lifecycle.spec.mts` (connect and shutdown of a real client on the fake server) and `test/dataSources/Redis.declaration.spec.mts` (the emitted declaration of `redisClient`, see Fixed) are new, and the specs that close a real client use `closeRedisClient` instead of `close()`, so they run on 4.x too.

## 11.0.0 — 2026-11-29

Fixes a memory exhaustion in the GLB sanitiser, puts a deadline on ClamAV and S3 calls, and adds options to the PDF upload. **Some behaviour of `sanitiseGlb`, `scanVirus`, `initClamScan`, the upload functions, the PDF re-encode and the S3 functions changes: read "Changed" before upgrading.**

### Added

- `sanitiseGlb` and `sanitiseGlbFile`: two limits, `maxAccessorBytes` (default: `maxBufferBytes`) and `maxImageBytes` (default: `maxBytes`).
- `createS3Client`: options `connectionTimeout` (default 10 000 ms) and `socketTimeout` (default 60 000 ms).
- `uploadTempPdf`: options `tempDir` (default `/tmp`) and `maxFileSize` (default 5 MiB).
- `reEncodePdf` and `uploadTempPdf(pdf, { reEncode })`: option `maxWaiting` (default 100), the number of calls that may wait for a worker thread.

### Changed

- A GLB whose accessors take more than `maxAccessorBytes` together, or whose images take more than `maxImageBytes` together, is now refused with `LIMIT_EXCEEDED`.
- `clamdscan.timeout` (default 60 000 ms) is now the longest `initClamScan` and each scan wait for ClamAV.
- `scanVirus(filePath, { failClosed: true })` on a ClamAV that is not initialised rejects with a `VirusScanError` (`SCAN_FAILED`) instead of a plain `Error`. `uploadTempImage` and `uploadTempPdf` therefore throw `VirusScanError` there too.
- A misspelt option of `scanVirus`, `storeUploadAsTemp` or `uploadTempImage` (`webp` included) throws a `TypeError` instead of being ignored. So does an empty `tempDir` or `dir`.
- `uploadTempImage(img, { webp: { quality } })` without `lossless` now writes a lossy WebP. Before, the output stayed lossless. Pass `lossless: true` to keep that.
- Requests of a client from `createS3Client` fail with `TimeoutError` after 60 000 ms of silence instead of waiting without end.
- `putObject` refuses a stream that is not a file stream with a `TypeError`.
- A PDF re-encode that finds `maxWaiting` calls already waiting is refused (`Too many PDF files are waiting to be re-encoded`). Before, the line had no bound.
- A re-encoded PDF packs its objects into object streams and is written as PDF 1.5 or later. Files that came with object streams are no longer written back up to twice as big.

### Fixed

- A ClamAV daemon that stopped answering, or closed the connection without a reply, left the scan and `initClamScan` pending for ever, and the uploaded file stayed in the temp folder.
- A stalled answer from the storage service left an S3 call pending for ever.
- `putObject` sent a stream of unknown length in chunks, although the documentation said it was refused.
- `tempDir: ''` and `dir: ''` wrote the upload to the working folder of the process.

### Security

- **A small GLB could use all the memory of the process.** Up to 10.0.0 `sanitiseGlb` limited each accessor and the declared buffers, never their sum. Many accessors, or many images, over the same bytes, and accessors without any data, passed every limit; the glTF reader then made one array for each. A file of 0.5 MiB could ask for gigabytes. Both sums are now checked from the JSON, before the validator and the reader run.

## 10.0.0 — 2026-11-29

Hardens the upload pipelines (virus scan, metadata, limits) and adds S3-compatible storage. Nine new `exports` keys and three new optional peer dependencies. **Some behaviour of `uploadTempImage`, `uploadTempPdf`, `scanVirus`, `initClamScan` and the image re-encoders changes: read "Changed" before upgrading.**

### Added

- `files/VirusScanError`: `VirusScanError` with `code` `'VIRUS_FOUND'` or `'SCAN_FAILED'` and the reported `viruses`.
- `scanVirus(filePath, { failClosed: true })` rejects with a `VirusScanError` unless ClamAV said the file is clean. Without the option it still resolves.
- `uploadTempImage(img, { tempDir, maxFileSize, maxPixels, webp: { lossless, quality } })`. A call without options works as before, with the differences under "Changed". `maxPixels` is passed to `sharp` as `limitInputPixels`. The WebP default stays lossless at quality 100.
- `storeUploadAsTemp(upload, { dir, maxFileSize })`. `storeUploadAsTemp(upload, maxFileSize)` works as before.
- `files/reEncodePdf`: `reEncodePdf(filePath, { strip })` writes a PDF again, in place, from its parsed objects, in a worker thread (at most four at once, each ended after `timeout`, 30 s by default). By default it removes JavaScript, other actions (a jump inside the document stays), embedded files, multimedia and metadata; `strip` switches each of these off and can also remove `links`, `forms` and `annotations`. The new file holds no earlier version, no unused object and no encryption. New optional peer `mupdf`, `<2` (AGPL-3.0-or-later), loaded only by a re-encode.
- `uploadTempPdf(pdf, { reEncode })`: `true` or `{ strip, timeout }` re-encodes the PDF after the virus scan and scans the new file too. Without the option the uploaded bytes are returned, as before.
- S3-compatible storage (Cloudflare R2): `s3/createS3Client`, `s3/putObject`, `s3/headObject`, `s3/getObjectToFile` (never writes more than `maxBytes`), `s3/deleteObject`, `s3/presignPutUrl` (content type and content length signed into the URL) and `s3/S3ObjectTooLargeError`. New optional peers `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`, both `<4`; only the `s3/` subpaths load them. Reference: `docs/code/s3.md`.

### Changed

- **`uploadTempImage` fails closed.** An infected file, and a scan that did not complete, now reject with a `VirusScanError` instead of being accepted. With `clamd` stopped, or unable to read the temp folder, every image upload is refused.
- **`uploadTempPdf` fails closed.** An infected file, and a scan that did not complete, now reject with a `VirusScanError` instead of being returned. With `clamd` stopped, or unable to read `/tmp`, every PDF upload is refused.
- **A refused upload leaves no file.** `uploadTempImage` and `uploadTempPdf` delete the stored upload, and `uploadTempImage` any partial WebP, on every failure.
- **No image metadata is kept.** `uploadTempImage`, `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp` no longer keep XMP or add an ICC profile: the output has no EXIF, XMP, IPTC or ICC data and is in sRGB. The pixels are first turned by the EXIF orientation; before, the orientation was dropped without being applied, so a rotated phone photo came out sideways.
- **`initClamScan` merges `clamdscan` field by field.** A partial `clamdscan` keeps the other defaults (`timeout: 60000`, `localFallback: false`, `multiscan: true`). With `host` or `port` and no `socket`, the default unix socket is dropped. A partial `clamdscan` without `host` or `port` now keeps the default socket, where it dropped it before: pass `socket: false` to run without it.
- `scanVirus` reports a reply without a verdict (a timeout, an unreadable answer) as `scanned: false`. Before, it came back as `scanned: true` and not infected.

### Fixed

- `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp`, given a file name without an extension inside a folder with a dot in its name, built an output path outside that folder. The output now stays at the given path.

### Security

- An upload that ClamAV reported as infected, or that was never scanned, was returned by `uploadTempImage` and `uploadTempPdf` as a normal result.
- Image metadata (XMP, which can hold a location or a name) survived the re-encode.

### Notes

- `removeInfected` does not delete an infected file when the scan goes through a unix socket or TCP: it is a flag of the ClamAV command-line scanners. A direct caller of `scanVirus` deletes the file itself.
- Without `reEncode`, the file `uploadTempPdf` returns holds the uploaded bytes. A re-encode does not turn pages into images and does not rebuild the pictures and fonts inside a PDF (`docs/security.md` L13).
- The refusal of a `PUT` with another content type or length through a presigned URL was checked against SeaweedFS, not against Cloudflare R2. Check it on your own bucket.
- **Version.** This is a major release (10.0.0): no exported symbol or `exports` key is removed or renamed and no existing peer range changes, but upload behaviour does, as listed under "Changed". Before you upgrade, check that `clamd` is running and can read the temp folder: `uploadTempImage` and `uploadTempPdf` now refuse every file it does not call clean. 9.x gets no further fixes.

## 9.3.0 — 2026-11-23

Mail to SocketLabs no longer goes through the `@socketlabs/email` SDK. The SDK's latest release, 1.4.4 (October 2023), is unmaintained and depends on `axios` `^0.21.1`, which resolves to 0.21.4 and has published high-severity advisories, so every project that used the SocketLabs sender failed `npm audit` and `yarn npm audit` and nothing could be done about it: there is no fixed SDK. `email/SocketLabsLib` and `email/createSocketLabsSender` now post to the SocketLabs Injection API with Node's built-in `fetch`. No exported symbol, signature, type or `exports` key changes, and the optional peer `@socketlabs/email` is removed.

### Removed

- The optional peer dependency `@socketlabs/email` (`peerDependencies` and `peerDependenciesMeta`), and with it the `axios` 0.21 tree. Nothing in the package imports it any more. If this package was the only reason you installed it, remove it from your project.
- `@socketlabs/email` from `devDependencies`, the `@socketlabs/email/axios` entry from `resolutions`, the ambient declaration `src/types/socketlabs-email.d.ts` and the Dependabot ignore entry for the package. `yarn.lock` no longer holds `axios` (the repository forced 1.21.0 through that `resolutions` entry; a consumer got 0.21.4), `promise-retry`, `retry`, `err-code`, `form-data`, `proxy-from-env`, `https-proxy-agent` or their small helpers.

### Changed

- No subpath reaches `@socketlabs/email` any more. `email/createSocketLabsSender` and its four type files reach no peer at all (`PEER_BUDGET` is `[]` for all five), and `email/SocketLabsLib`, `lib/access/*`, `koa/router/verifyEmail` and the mutations keep the peers they had for other reasons. The snapshot `test/__snapshots__/peer-reach.json` loses the `@socketlabs/email` entry and the README peer table loses its row.
- The built-in client (`src/private/email/socketLabsClient.mts`, not exported) sends what the SDK sent for a basic message: `POST https://inject.socketlabs.com/api/v1/email`, the key as `Authorization: Bearer <key>` when it has the `<20>.<40>` form and as `apiKey` in the JSON body otherwise, and a body of `{ serverId, messages: [ { subject, htmlBody, textBody, messageId, from, to } ] }`. It keeps the SDK's checks before a send (`AuthenticationValidationFailed`, `MessageValidationEmptySubject`, `MessageValidationEmptyMessage`, ...), its retry rule (a timeout or a 500, 502, 503 or 504 answer, up to `numberOfRetries` times, waiting 1 to 2 s, 2 to 4 s, 4 to 8 s, 8 to 10 s, then 10 s), its default timeout of 120 s, and its mapping of an answer to the `code` of `ISocketLabsSendResult`. It adds one thing to the retry rule on purpose: a 429 is retried too (see Notes). Like the SDK it does not retry another 4xx or a network error, and a 401, a 503, a 429 that outlasts the retries and a network error still come back as `UnknownError`. Wire format, mapping and the list of differences: `docs/code/email.md`.
- The message that `createSocketLabsSender` hands to `client.send` is a plain object with the data fields of the SDK's `BasicMessage` (`messageType: 'basic'`, `from`, `to`, `subject`, `textBody`, `htmlBody`, `messageId`), no longer an instance of the SDK class. A `client` written against the SDK reads the same fields, and an SDK `SocketLabsClient` passed as `client` still sends it.
- The rejection of the built-in client is a `SocketLabsSendError`, an `Error` with `result.name`, `transactionReceipt` and `addressResults`, where the SDK rejected with a `SendResponse` object. `onError` receives it by identity as before and `code` is still `rejection.result.name`. A field of `ISocketLabsMessage` that is set but is not a string makes the returned promise reject with a `TypeError` (`Invalid subject, type of 'string' was expected.`).

### Security

- The SDK printed `statusCode: <code>` with `console.log` on every failed attempt; the client logs nothing. Its errors hold no API key: `fetch` itself quotes the whole header value, the key included, in the `TypeError` it raises for an invalid header value, so the client drops that error instead of passing it on, and a spec pins it.
- The client follows no redirect (`redirect: 'error'`), so the key and the mail cannot be sent to a `Location`. The endpoint is a constant and the sender still has no `endpointUrl` or proxy option.

### Notes

- **Proxies.** `axios` read `HTTP_PROXY` / `HTTPS_PROXY` by itself; Node's `fetch` does not. If your service reaches SocketLabs through a proxy set in those variables, start Node with `NODE_USE_ENV_PROXY=1` (or `--use-env-proxy`), or the mail goes out directly.
- **429 is retried (a deviation from the SDK).** The SDK never retried a 429; this client does, with the same back-off and the same `numberOfRetries` budget as a 500, 502, 503 or 504. Reason: a 429 means SocketLabs rejected the request, so a retry cannot deliver the mail twice. A 429 that outlasts the retries is reported as before (`UnknownError`, no `result`). `Retry-After` is not read: the wait is the fixed back-off, whatever the server asks. Network errors stay unretried, because that request may have reached SocketLabs and a retry could send the mail twice; so does every other 4xx.
- **Timeout.** `requestTimeout` is now a deadline for the whole request (`AbortSignal.timeout`); the SDK's was an idle-socket timeout. A value above 24.8 days is capped at the longest delay a Node timer holds, where the SDK turned it into 1 ms.
- Other small differences, all in `docs/code/email.md`: an empty `apiKey` is `AuthenticationValidationFailed` and nothing is sent, an empty `from` is `EmailAddressValidationMissingFrom`, the `User-Agent` names this package, and the raw rejection no longer holds `result.value`, `result.message` or `responseMessage`.
- **Version.** This is a minor release (9.3.0): no exported symbol, signature, type or `exports` key changes, the removed peer was optional so no install changes for a consumer who keeps or drops it, and the wire behaviour matches the SDK except for the points above. Read these before upgrading: the proxy variables (`HTTP_PROXY` / `HTTPS_PROXY` are not read unless Node runs with `NODE_USE_ENV_PROXY=1`), the rejection that `onError` receives (a `SocketLabsSendError` instead of the SDK's `SendResponse`, so `result.value`, `result.message` and `responseMessage` are gone), the 429 retry and the no-redirect rule.

## 9.2.0 — 2026-11-23

Adds a validator and a sanitiser for GLB (binary glTF, 3D model) uploads. Nine new `exports` keys and five new optional peer dependencies; no existing export, behaviour or peer range changes, and a consumer that does not import the new subpaths installs nothing and loads nothing new.

### Added

- `files/sanitiseGlb` (`sanitiseGlb(input: Uint8Array, options?: Partial<IGlbPolicy>): Promise<IGlbSanitiseResult>`) checks an uploaded GLB and writes a clean copy. It runs, in order and stopping at the first stage that finds a problem: the container check, the JSON parse, a policy check, the Khronos glTF Validator, a rewrite through glTF Transform and a second check of the output. The policy refuses every buffer or image `uri` (relative, absolute, `file:`, remote and `data:`), `KHR_interactivity` and any extension outside an allowlist, and any number of nodes, meshes, materials, textures, animations, accessors (sparse `count` included), triangles, vertices, buffer bytes or texture sides over a limit. Texture sizes are read from the image header before anything decodes it. The rewrite drops `extras`, unknown extensions and unused data, decode-tests `EXT_meshopt_compression` data (bad data is rejected) and writes it compressed again, re-encodes PNG, JPEG and WebP textures with `sharp` (EXIF, XMP, the ICC profile and bytes hidden after the image data are gone), and writes one embedded buffer. The result is `{ accepted: true, glb, reasons: [], stats }` or `{ accepted: false, reasons, stats }`; each reason has a closed machine `code`, a `message`, and where it applies a JSON `pointer` or the `limit` that was hit. A hostile file never throws: only misuse does (`TypeError` for input that is not a `Uint8Array` or an invalid option, `RangeError` for an extension name the sanitiser cannot rewrite).
- `files/sanitiseGlbFile` (`sanitiseGlbFile(filePath, options?)`) is the same on a stored temp file: a file over `maxBytes` is refused from its size without being read, an accepted file is replaced by its sanitised bytes, a rejected file is deleted.
- `files/checkGlbContainer` is the container check alone (magic `glTF`, version 2, declared length against the real length, one JSON chunk then at most one BIN chunk, size limits) and needs no peer. Types: `files/IGlbContainer`.
- `files/validateGlbExtension` and `files/validateMimeTypeGlb`, the `.glb` and `model/gltf-binary` validators, built like the PDF ones (the file is removed before the error is thrown).
- `files/GLB_POLICY_DEFAULTS` (every limit and the extension allowlist, with safe defaults; a limit must be a positive integer), `files/GLB_REJECT_CODES` (the closed list of 22 reason codes) and the result types in `files/IGlbSanitiseResult`.
- Five new optional peer dependencies, reached only through `files/sanitiseGlb` and `files/sanitiseGlbFile`, next to `sharp`: `@gltf-transform/core`, `@gltf-transform/extensions` and `@gltf-transform/functions` (`<5`), `meshoptimizer` (`<2`) and `gltf-validator` (`>=2.0.0-0 <3`). The validator is published on npm only as `2.0.0-dev.*` prereleases, and semver does not let a plain `<3` match a prerelease, so its range names the first 2.0.0 prerelease as a floor; every release that exists satisfies it. `.github/dependabot.yml` ignores semver-major bumps of all five. Nothing is installed for you: add them with `yarn add @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions gltf-validator meshoptimizer sharp` to use the sanitiser.
- Fixtures for the tests are built in the specs with glTF Transform and `sharp`; no binary model is committed.

### Notes

- The defaults are judgement calls for a web viewer: 32 MiB per file, 500 000 triangles, 1 000 000 vertices, textures up to 2048 pixels a side. A 4K texture is rejected unless you raise `maxTextureSide`. `storeUploadAsTemp` still caps an upload at 5 MB unless you pass a bigger `maxFileSize`.
- `KHR_draco_mesh_compression` is refused: there is no Draco decoder here, so the data could not be checked. `.gltf` files with external files are refused. KTX2 textures have their header and level index checked against the limits but are not decoded.
- Not a virus scan: run `scanVirus` on the stored file as well.

## 9.1.1 — 2026-11-18

Maintainer tooling and documentation only. Nothing under `dist/` changes and the public API, `exports` and `peerDependencies` are untouched, so no consumer action is needed. The release exists so the README on npm stops describing the retired Yarn 1 registry workflow.

### Changed

- The README Build and Registry sections describe the Yarn 4 setup: `corepack enable`, `yarn hooks:install`, and the `YARN_NPM_REGISTRY_SERVER` environment variable for a private mirror. The 9.1.0 README still told contributors to run `yarn registry:mirror`, `registry:canonical` and `registry:check`, which no longer exist.
- Node 26.13.1, a security release (HTTP/2 headers are released when a stream is removed), is the toolchain Node. `.nvmrc` asked for Node 24 and now asks for `26.13.1`. Every CI job outside the two test jobs moves from a floating Node 24 to the exact pin `26.13.1`: `Dependency audit`, `Leak check`, `qodana.yml`, `mutation.yml` and both `release.yml` jobs. Node 26 ships no Corepack, so the pool jobs take Yarn from a Node 24.14.0 first and check the resulting Node version, as the Node 26 test job already did. `engines` stays `^24.14.0 || ^26.13.0`, and `Test coverage` (Node 24.14.0) and `Test coverage (Node 26.13.0)` keep testing both floors.
- Yarn 4 replaces Yarn 1 as the package manager. `package.json` pins it through `packageManager` (Yarn 4.18.1 with its sha512, enabled by Corepack), `.yarnrc.yml` sets `nodeLinker: node-modules` and the public registry, and `yarn.lock` moves to the Yarn 4 format, which records no registry host. Install is `yarn install` (`--immutable` in CI, `--immutable --mode=skip-build` in the release job). Yarn 4 never runs the root `prepare` script on install, so a maintainer runs `yarn hooks:install` once per clone; `npm publish` still runs `prepare`. The three glob-pattern `resolutions` (`**/typed-rest-client/qs`, `**/glob`, `**/minimatch`) are rewritten in the Yarn 4 syntax, which let `glob`, `minimatch` and `@isaacs/nonrecursive-glob-match` resolve to newer releases inside the same ranges; every other locked version is unchanged. `keygrip` joins `devDependencies` at its peer range: the tests and the source import it, and it only resolved under Yarn 1 because `koa` happened to hoist it. The dependency audit runs `yarn npm audit`. The pre-commit lockfile guard now rejects a Yarn 1 lockfile, a package resolved from a URL or git source, and credentials or a foreign registry in `.yarnrc.yml`.

### Removed

- `scripts/registry-rewrite.mjs`, the `yarn registry:mirror`, `registry:canonical` and `registry:check` scripts, and the `public-lockfile` CI action: a Yarn 4 lockfile names no registry host, so there is nothing left to rewrite or check. A private mirror is now opt-in through the `YARN_NPM_REGISTRY_SERVER` environment variable.
- GitNexus code-intelligence tooling is gone from the repository: the `yarn reindex` script, `.gitnexusrc`, the generated `AGENTS.md`, the six `gitnexus-*` skills under `.claude/skills/` and `.agents/skills/`, the `.gitnexus/` entry in `.gitignore` and the `.gitnexus` entry in the Stryker `ignorePatterns`. The agent rules that only existed for it are removed too: the generated block and the "reindex after every commit" rule in the root agent rule file, and the matching line in `REPO.md`. Older entries below that mention GitNexus are history and stay as written.

## 9.1.0 — 2026-11-11

Lint-debt release: every finding that the ESLint suppression baseline used to hide is fixed, and the baseline is now empty. Most changes touch no runtime behaviour. The ones that do, and the type-level changes a TypeScript consumer can see, are listed below.

**9.0.0 was never published to npm.** Its release run stopped at the Qodana gate, because the 57 findings fixed here were still open on that commit. Everything in the 9.0.0 section below, the move to AGPL-3.0-or-later and `CLA.md` included, ships in 9.1.0. A consumer goes from 8.1.0 straight to 9.1.0 and should read both sections.

### Deprecated

- `logGraphql` and `logThrow` are `@deprecated` no-ops. They built a Mongoose document and threw it away, because the `.save()` call was commented out, so nothing ever reached MongoDB. The arguments are still accepted and ignored, so existing call sites keep compiling. Importing either one no longer loads its Mongoose model, and `Function.length` is now `0`. Remove the calls, or write the document through the `LogStatsGraphql` / `LogThrow` model yourself.

### Fixed

- `verifySignedRefreshToken` reads only the `refresh_token` and `refresh_token.sig` cookies, each into its own variable. It used to copy every cookie of the request into one object under the name the client chose, so a request could pick the property that was written, `constructor` included. Valid requests behave as before.
- The PostgreSQL Sentry messages for a notification and a notice now carry the channel and the notice text. They used to print `[object Object]`, so Sentry issues for these messages regroup after the upgrade. Connect and disconnect failures stringify the error explicitly.
- `compareHashAsync` no longer wraps `bcrypt.compare` in a `try` that only rethrew. Behaviour is the same.

### Changed

- Type changes visible to a TypeScript consumer:
  - `IMongoDBError.code` is `number` (it was `MongoDBErrType`). Comparing it with a `MongoDBErrType` member still works.
  - `authenticatedResourceHandler`, `authenticatedAuthorizationHandler`, `authenticatedLogoutHandler` and `debugHandler` return `Promise<unknown>` (the result was `any`).
  - `isSessionBlocked` accepts `null` and `undefined` and returns `false` for them.
- `DateLib` and `NumLib` keep their class shape. Turning them into plain modules would be a breaking change, so the lint rule is disabled inline with the reason.
- The email-change flow keeps returning `false` where the address is not found. A throw there would tell the caller the address is unknown, so the `@fixme` tag is gone and the reason is written down in `src/graphQL/CLAUDE.md`.
- `SocketLabsLib` types its client instead of using `any`. A timed-out send is reported as failed and not retried by this class.
- Twelve inline `eslint-disable` comments, each with a reason, cover the rules that are wrong for the code they sit on. `eslint-suppressions.json` is empty.

## 9.0.0 — 2026-11-06

The license changes from GPL-3.0-or-later to AGPL-3.0-or-later, and a Contributor License Agreement is added. No source file, `exports` entry, peer range or behaviour changes, so no code in your project needs to change.

### Breaking

- **License: GPL-3.0-or-later to AGPL-3.0-or-later.** The GNU Affero General Public License adds section 13: if you modify the package and users interact with your modified version through a network, you must offer them its source. Your own application may count as a combined work that the license covers. Read `LICENSE` against how you use the package (a server-side service is the normal case here) before you upgrade. Versions up to 8.1.0 stay published under GPL-3.0-or-later; for other terms, write to dev@giovannimanzoni.com.
- **Security fixes ship only in 9.x.** The supported-versions table in `SECURITY.md` now lists 9.x alone, so staying on 8.x keeps the GPL terms and gives up fixes.

### Added

- `CLA.md`: the Contributor License Agreement. Contributors keep their copyright and license it to the maintainer, who may license the project under other terms. A new contributor accepts it once, in a comment on the first pull request; `CONTRIBUTING.md` and the pull request template say how.

### Changed

- `LICENSE` is the AGPL-3.0 text and the `license` field of `package.json` is `AGPL-3.0-or-later`. `README.md`, `CONTRIBUTING.md`, `GOVERNANCE.md`, `SECURITY.md` and `REPO.md` follow.

## 8.1.0 — 2026-11-04

A generic PostgreSQL kit under `lib/PostgreSQL/`: 125 new subpaths (284 `exports` keys in all, up from 159), no new peer dependency and no change to any existing export. Nothing in your code changes.

The kit never imports `pg`, `sequelize` or any other peer, at run time or in a `.d.mts`. The database driver is a parameter with a structural type, and the error family, the logger, the counter and the clock are passed in by the caller. `test/package/peerReach.spec.mts` asserts an empty peer budget for every new subpath.

### Added

#### Leaf pieces (39 subpaths)

- Error helpers: `sqlstateOf`, `sqlstateField`, `constraintNameOf`, `errorNameOf` read a driver error defensively and return a value only when it has the expected shape.
- Errors: `DbParseError` (with `DB_PARSE_REASONS`) and `DbConnectError` (with `DB_CONNECT_REASONS`). Neither error ever carries the offending text, the connection string or a password.
- Parsers for the text form of PostgreSQL values: `parseDate`, `parseTime`, `parseTimestamptz`, `parseInt8` (stays a string), `parseUuid` and `arrayOf`. No `Date` object is ever built. Years 1 to 9999 are accepted, `time` is `HH:mm` only, `timestamptz` becomes a UTC ISO string with milliseconds (microseconds are cut toward zero).
- Type registry: `createTypeRegistry` and `TYPE_PARSERS` build a per-pool `types` object from a driver's type table, without touching the driver's global parsers.
- `createPool`: builds a pool from a structural `IDbDriver`, validates the URL, requires the session time zone to be UTC, applies one connect deadline, counts and logs connect failures with the secrets scrubbed, and scrubs the idle-client error log. Constants: `DEFAULT_CONNECT_TIMEOUT_MS`, `DEFAULT_KEEPALIVE_INITIAL_DELAY_MS`, `REQUIRED_SESSION_TIME_ZONE`.
- `databaseUrlReason` with `isValidHost`, `isAbsolutePath` and `LOOPBACK_HOSTS`: validates a database URL against a closed allow-list and returns a reason word, never the URL. The options `expectedRole` and `allowPlainLoopback` replace any environment-name mapping.
- `IDbCounter<TName>`: a generic counter callback type; a counter over a wider name union is assignable to a narrower one.

#### Transactions (24 subpaths)

- `lib/PostgreSQL/tx/withTx`: one transaction wrapper for a node-postgres pool. It opens the transaction with a `BEGIN` taken from a closed table, sets the lock timeout with `SET LOCAL`, runs your function with a handle that has a single `query` method, and commits or rolls back. A failure with SQLSTATE `40001` (serialisation) or `40P01` (deadlock) runs the function again in a fresh transaction, up to `retryMax` times (default 2, at most 10), after a jittered wait. `55P03` (lock timeout) is not retried. When the loop gives up, the error the caller gets is built by the `errors` factory you pass (`errors.internal('TX_RETRY_EXHAUSTED')` or `errors.internal('LOCK_TIMEOUT')`), so the kit imports no error class of your application. Any other error is rethrown unchanged after the rollback.
- The handle closes with the transaction: a statement sent through a kept handle is refused with `DbTxError` (`HANDLE_CLOSED`). A failure that your function swallows is not reported as a success: when the server answers `COMMIT` with the tag `ROLLBACK`, `withTx` throws the first failed statement, or `DbTxError` (`COMMIT_ROLLED_BACK`) when none is known. A connection that emitted an error, or whose rollback failed, is destroyed instead of returned to the pool.
- `lib/PostgreSQL/tx/jitteredDelay` and `defaultRetryDelay` (a full-jitter wait of 0 to 25 ms times two to the power of the retry number minus one), the constants `DEFAULT_LOCK_TIMEOUT_MS` (3000), `MAX_LOCK_TIMEOUT_MS`, `TX_RETRY_MAX`, `TX_RETRY_MAX_CEILING`, `TX_RETRY_BASE_DELAY_MS`, `TX_ISOLATION_LEVELS`, `TX_FAILURE_REASONS`, and the types `ITx`, `ITxResult`, `ITxClient`, `ITxPool`, `ITxOptions`, `ITxIsolation`, `ITxFailureReason`, `ITxCounter`, `ITxCounterName`, `IRetryDelay`. `jitteredDelay` uses `randomInt` from `node:crypto`.
- `lib/PostgreSQL/error/DbTxError` (with `DB_TX_REASONS` and `IDbTxReason`): the closed-reason error of a misused transaction, with a fixed message and no `cause`.
- `lib/PostgreSQL/error/IDbErrorFactory`: the one error-factory port of the kit (`is`, `make`, `internal`). `withTx` reads `internal` only; the other parts of the kit read all three.

#### Error mapping and write guards (19 subpaths)

- `lib/PostgreSQL/error/mapDbError`: turns any thrown value into an error of your own family, built by the `IDbErrorFactory` you pass as `options.errors`. An error the factory recognises passes through unchanged. A `DbParseError`, `DbConnectError`, `DbTxError` or any other SQLSTATE becomes `errors.internal(reason)` with a reason from `DB_INTERNAL_REASONS`. A unique, check or foreign key violation (SQLSTATE 23505, 23514, 23503) is looked up by constraint name in a table you pass as `options.table`, and becomes `errors.make(code, details)`; the details are the ones the row fixes plus the keys the row lists and the caller supplies. An unmapped constraint is `CONSTRAINT_UNMAPPED`. The log line carries the reason, the SQLSTATE, the constraint name and the class name only, never the driver message, `detail`, `query` or `parameters`. Counters: `db_constraint_unmapped_total` and `db_error_internal_total`. The table, the factory and the logger are parameters; the logger needs only an `error` method. A table row whose code means "a defect" is recognised by `options.internalCode` (default `INTERNAL`).
- `lib/PostgreSQL/error/buildConstraintEntry`, `lookupConstraint` and the types `IConstraintEntry`, `IConstraintTable` and `IConstraintEntryBuilder`: the constraint table is plain data owned by the application; the kit ships none. `IConstraintEntryBuilder<TCode, TDetailsByCode>` is a typed view of `buildConstraintEntry` over your own closed list of codes and a map from code to details shape, so a row cannot name a key its code does not have.
- `lib/PostgreSQL/error/DB_INTERNAL_REASONS` and `IDbInternalReason`: the closed reasons that `mapDbError` and `guardVersion` pass to `errors.internal`.
- `lib/PostgreSQL/guard/assertAffected`: throws the error you pass (or a function that builds it) unless a statement affected exactly the expected number of rows; a row count the server did not report is a mismatch. It builds no error and takes no factory.
- `lib/PostgreSQL/guard/guardVersion`: after an update guarded by a `version` or `rev` column matched no row, re-reads the row with the statement you give and answers `errors.make('NOT_FOUND', { entity })`, `errors.make('STALE_VERSION')`, `errors.make('STALE_REV')` or `errors.internal('VERSION_UNCHANGED' | 'REREAD_UNREADABLE')`. An absent row and a row the actor may not see give the same answer. Types: `IVersionGuardInput`, `IVersionGuardField`, `IVersionGuardCode`, `IGuardCounter`, `IAffectedResult`, and `VERSION_GUARD_FIELDS`.

#### Role assertion (9 subpaths)

- `lib/PostgreSQL/role/assertRole`: a boot check that the database role a service is connected as is the one it expects. `assertRole(pool, { expectedRole, expectedGrants, allowedMemberships })` runs fixed, read-only catalog statements on one checked-out connection, in a fixed order, and stops at the first failure: the effective role is `expectedRole`; the role is not a superuser and has no CREATEROLE, CREATEDB, BYPASSRLS or REPLICATION attribute; it owns no object in any database of the cluster; it is a member of no role you did not allow, directly or through a chain; `session_user` is the same role (the login did not `SET ROLE`); and every grant in `expectedGrants` is held (schema, table, view, sequence, function or column level). The expected grants are a parameter, so nothing about your roles is built in. The pool is any object with `connect()` and `end()`, the `pg.Pool` from `createPool` included.
- `lib/PostgreSQL/error/RoleAssertionError` with `ROLE_ASSERT_REASONS` (twelve closed reasons: `INVALID_EXPECTATION`, `ROLE_MISMATCH`, `ROLE_SUPERUSER`, `ROLE_CREATEROLE`, `ROLE_CREATEDB`, `ROLE_BYPASSRLS`, `ROLE_REPLICATION`, `ROLE_OWNS_OBJECTS`, `ROLE_MEMBERSHIP`, `SESSION_ROLE_DIFFERS`, `GRANT_MISSING`, `CHECK_FAILED`), `IRoleAssertionReason` and `IRoleAssertionSubject`. The message is built from names that pass a shape check (anything else prints as `?`, so a connection string given by mistake as a role name is never repeated) and the error has no `cause`.
- Types: `lib/PostgreSQL/role/IAssertRoleOptions`, `IRoleGrant`, `IRolePool`, `IRoleAssertion`.

#### Clock and lock order (34 subpaths)

- `clock/createDbClock`, `clock/lockTaken`, `clock/CLOCK_SQL`, `clock/DB_NOW_SQL` and the types `IClock`, `IDbClock`, `IDbClockOptions`, `IDbClockSeam`. `createDbClock(tx, { write, seam })` binds the server time to a transaction: it is read once, in epoch milliseconds, with `read()` (asynchronous) and then `now()` (synchronous). A write transaction cannot read it before a lock helper has called `lockTaken(tx)`. The optional test seam is a statement you supply plus an `allowed` flag you compute; a seam that is not allowed is refused before the transaction is touched.
- `lock/createLockOrderTracker` and its types `ILockOrderSpec`, `ILockOrderTracker`, `ILockTrackerConfig`, `ILockTrackerOptions`, `ILockAdmission`. You give the tracker a spec (`orders`: the ordered ranks per mode, `helpers`: the rank each of your lock helpers takes in each mode, `defaultMode`); it checks the spec when it is made and answers `admit`, `record`, `track`, `configure`, `hold` and `held`. Its state belongs to the tracker object, so two trackers never share a transaction record.
- `lock/claimRowsSkipLocked`, `lock/lockedRow`, `lock/lockedRows`, `lock/uuidOf`, `lock/uuidsOf`, `lock/rowLockModeOf`, `lock/ROW_LOCK_MODES`, `lock/CLAIM_LIMIT_MAX` and the types `IRowLockMode`, `IClaimRegistry`, `IClaimRequest`. `claimRowsSkipLocked` runs a statement taken from a closed registry that the caller writes; the kit holds no lock clause. The kit exports no raw lock clause and no session-level lock.
- `error/DbClockError`, `error/DB_CLOCK_REASONS`, `error/IDbClockReason`; `error/LockOrderError`, `error/LOCK_ORDER_REASONS`, `error/ILockOrderReason`; `error/DbStateError`, `error/DB_STATE_REASONS`, `error/IDbStateReason`. A lock order violation is one of `RANK_INVERSION`, `MODE_REQUIRED`, `NOT_IN_MODE_ORDER`, `TRACKER_STARTED`; a clock error is one of `WRITE_BEFORE_LOCK`, `NOT_READ`, `ALREADY_BOUND`, `SEAM_REFUSED`, `BAD_RESULT`, `UNSAFE_INSTANT`.

### Security notes

- `assertRole` counts a catalog answer as a pass only when it is exactly what a pass looks like (a boolean `false` flag, one row with a boolean `true`); a malformed answer, a missing object, a `NULL` and a second row are failures, never passes. On any failure the pool is closed before the error is thrown. A connection that emitted an error or failed in the middle of a query is destroyed; one that only failed an assertion goes back to the pool.
- `assertRole` is a boot check with a floor, not a ceiling: it proves the listed grants are held and the dangerous attributes absent, but it does not list privileges the role has beyond your list. See `docs/security.md`, R18 and L15.
- The unit specs run against a fake catalog and pin the exact text of each statement. What the statements do on a real server is not run in this repository: only an integration test against a live PostgreSQL shows it, and you should run one with your own roles if you rely on this check.
- `createPool` scrubs the connection string and the password from its connect-failure log and from the idle-client error log. `DbParseError`, `DbConnectError` and `DbTxError` carry closed reasons and never the offending text, the connection string or a password; `DbTxError` has a fixed message and no `cause`.

### Shared state across copies of the package

The clock slot of a transaction is kept in a frozen registry on `globalThis` under `Symbol.for('@axiumine/koa-utils/postgres-state')`. Two copies of the package in one process (for example through a nested dependency) therefore see the same slot, and a lock taken through one copy is seen by the clock of the other. A copy that finds a value under that key which is not a registry of its own layout throws `DbStateError` with reason `LAYOUT_MISMATCH` while it loads, so two incompatible copies fail at start instead of splitting the state silently. Keep one version of the package installed.

### Docs

`docs/code/lib-postgres.md` is a new page (layout, policies, option tables, "Mapping driver errors", "Write guards", "Clock and locks", "Single copy of the package and shared state"). `docs/security.md` gains the requirements R14 to R20 and the limits L15 and L16.

### Upgrade notes

Nothing to do. The kit is additive: no existing export changes and no peer is added.

## 8.0.0 — 2026-11-04

All peer dependencies are now optional. Nothing in your code changes, but npm 7+ and Yarn no longer install them for you: install what the subpaths you import need.

It also adds two factories with no environment, Sentry or dotenv behind them: `koa/createKoaErrorHandler` and `email/createSocketLabsSender`.

### Breaking

- `@node-rs/bcrypt`, `@sentry/node`, `dotenv`, `graphql`, `mongoose` and `redis` are now optional peers (`uuid` is no longer a peer: tokens use `node:crypto`). Ranges are unchanged. See the matrix in README.md ("Install") for which subpath needs which peer.
- Without `@sentry/node` nothing is reported, and without `dotenv` no environment file is loaded (before, both were installed for you); the subpaths that use them no longer fail at import. Everything else fails with `ERR_MODULE_NOT_FOUND` when its peer is missing, as the optional peers always did.
- `lib/Constants` no longer exports `OBJECTID_0_OBJ` (it pulled `mongoose` into `lib/Constants`, `lib/emailHash`, `lib/checkEmailLen` and `lib/checkPwdLen`). It lives in `lib/OBJECTID_0_OBJ`; the value is the same. New export key: `./lib/OBJECTID_0_OBJ`.

### Added

- **`createKoaErrorHandler`, a Koa error middleware you configure, with no peer dependency.**
  `import { createKoaErrorHandler } from '@axiumine/koa-utils/koa/createKoaErrorHandler'` builds the middleware
  `tdwKoaErrorHandler` always was, but the status, the body and the reporting are yours:

  ```ts
  app.use(
  	createKoaErrorHandler<ParameterizedContext>({
  		statusOf: (err) => (err instanceof SyntaxError ? 400 : 500),
  		bodyOf: (_err, ctx) => ({ code: ctx.status === 400 ? 'BAD_INPUT' : 'INTERNAL' }),
  		report: (err) => console.error('request failed', err)
  	})
  )
  ```

  All four options are optional. The defaults reproduce `tdwKoaErrorHandler` minus GraphQL, Sentry and dotenv:
  `statusOf` is `err?.status || 500` (a status of `0` or `NaN` gives 500), `bodyOf` is `{ message: err?.message }`, there
  is no `report`, and `noBodyStatuses` is `[100, 101, 102, 204, 205, 304]` (replaced, not extended, by a list you pass;
  copied when the handler is created). On a throw the handler sets `ctx.status`, sets `ctx.body` unless the status read
  back from `ctx` is in `noBodyStatuses` or `bodyOf` returned `undefined`, calls `report`, then emits `'error'` on the
  app, all in one synchronous `catch` block, so `emit` listeners see the final `ctx`. The callbacks are not wrapped in
  `try`/`catch`: a throwing `report` rejects the middleware and skips the `emit`, as a throwing Sentry call always did.

  Unlike `tdwKoaErrorHandler`, a thrown `null`, `undefined`, string or number is answered with 500 and
  `{ message: undefined }` instead of a `TypeError`.

  The file imports nothing. Importing it loads no environment file, no Sentry, no `graphql` and no `koa`, in the
  runtime or in the `.d.mts`; `test/package/peerReach.spec.mts` pins that for the three new subpaths.

- Three new `exports` keys: `./koa/createKoaErrorHandler`, `./koa/IKoaErrorHandlerOptions` and
  `./koa/IKoaErrorHandlerContext` (the option and context types). `public-api.json` gains exactly those three.

- **`email/createSocketLabsSender`: a sender for one mail you composed, with no environment, Sentry or dotenv.**
  `createSocketLabsSender({ serverId, apiKey, requestTimeout?, numberOfRetries?, client?, onError? })` returns a
  function `(message) => Promise<{ ok: true } | { ok: false; code: string }>`. A failed send does not reject: it calls
  `onError` with the raw rejection (default: nothing) and resolves `{ ok: false, code }`, where `code` is the SDK's
  `result.name` (`Timeout`, `InvalidAuthentication`, `Warning`, ...) or `'UnknownError'`. Nothing else leaves the
  function: not `responseMessage`, not `addressResults`, not the raw error, which can hold recipients and a receipt.
  The message is `{ from, fromName?, to, subject, text?, html?, messageId? }`; `html` is sent as given.

  Defaults are what `SocketLabsLib` has always used: `requestTimeout` 120 s and `numberOfRetries` 3. A
  `requestTimeout` that is not finite and above 0, or a `numberOfRetries` that is not an integer from 0 to 5, throws a
  `RangeError` when the sender is created (the text never holds the API key). There is no `endpointUrl` and no proxy
  option, and `serverId` and `apiKey` are not validated: the SDK rejects bad credentials at send time. An injected
  `client` (`{ send(message): Promise<unknown> }`) replaces the SDK client and makes `serverId` and `apiKey` unused.
  There is no `try`/`catch`: a throw from a setter, from `client.send` or from `onError` rejects the returned promise.

  The subpath reaches one peer, `@socketlabs/email`, and its `.d.mts` files name none (the SDK ships no types, so the
  options are declared locally). Four type-only subpaths come with it: `email/ISocketLabsSenderOptions`,
  `email/ISocketLabsMessage`, `email/ISocketLabsSendResult` and `email/ISocketLabsClient`. `test/package/peerReach.spec.mts`
  pins all five.

### Changed

- Access and refresh tokens and the temp file names of `files/storeUploadAsTemp` come from `node:crypto` `randomUUID()` instead of `uuid` `v4()`. Same format (lowercase UUID v4), still accepted by `isValidUuidV4`.
- `lib/Constants`, `lib/emailHash` and `lib/tokens` reach no peer at all; `lib/checkEmailLen` and `lib/checkPwdLen` reach only `graphql`. A new spec (`test/package/peerReach.spec.mts`, snapshot `test/__snapshots__/peer-reach.json`) pins which subpath loads which peer, so a later change cannot widen it unnoticed.

- **`tdwKoaErrorHandler` is now a thin wrapper over `createKoaErrorHandler`.** Same file, same `exports` key, same
  name, same two parameters, and no behaviour change: GraphQL status and `description`, the Sentry capture of
  non-GraphQL errors in `NODE_ENV=development` (read on every error), the `TypeError` on a thrown `null` or `undefined`,
  and the `emit('error', err, ctx)` last. It is a plain function that returns the factory's promise instead of an
  `async` function, so it settles in the same number of microtask ticks. The three existing specs pass unchanged, and a
  new parity spec runs a frozen copy of the 7.2.0 algorithm against it over GraphQL and plain errors, in development and
  production.

- `SocketLabsLib` now sends through `createSocketLabsSender`. Behaviour is unchanged: the same `BasicMessage`
  built the same way, the same `Sentry.captureException(rejection, { extra: { detail: 'Error in sending the email' } })`
  with the raw rejection, the same boolean result, and the same `SOCKETLABS_SERVER_ID` / `SOCKETLABS_SERVER_APIKEY`
  reads in the constructor. Its 121-case spec passes unchanged.

### Migration required

If you import a subpath listed in the second column, its peer must be installed. Generated from `test/__snapshots__/peer-reach.json` (159 export keys).

| Peer | Fails with `ERR_MODULE_NOT_FOUND` when missing | Notes |
|---|---|---|
| `@node-rs/bcrypt` | 9 subpath(s): <details><summary>list</summary>`graphQL/schema/mutations/login4Ever`, `graphQL/schema/mutations/loginAdmin`, `graphQL/schema/mutations/loginRememberme`, `graphQL/schema/mutations/signUp`, `graphQL/schema/mutations/updatePassword`, `lib/access/createResetPwdFlow`, `lib/db/registerNewUser`, `lib/encryptPassword`, `lib/hash`</details> |  |
| `@sentry/node` | none | skipped silently when not installed; used by 30 subpath(s) |
| `@socketlabs/email` | 14 subpath(s): <details><summary>list</summary>`email/SocketLabsLib`, `email/createSocketLabsSender`, `graphQL/schema/mutations/emailChangeHashVerify`, `graphQL/schema/mutations/login4Ever`, `graphQL/schema/mutations/loginAdmin`, `graphQL/schema/mutations/loginRememberme`, `graphQL/schema/mutations/resetPwd`, `graphQL/schema/mutations/signUp`, `graphQL/schema/mutations/updatePassword`, `koa/router/verifyEmail`, `lib/access/createResetPwdFlow`, `lib/access/createVerifyEmailFlow`, `lib/access/resetPwdMailer`, `lib/access/verifyEmailMailer`</details> |  |
| `clamscan` | 3 subpath(s): <details><summary>list</summary>`files/scanVirus`, `files/uploadTempImage`, `files/uploadTempPdf`</details> |  |
| `dotenv` | none | skipped silently when not installed; used by 25 subpath(s) |
| `file-type` | none | fails at first call, not at import; used by 5 subpath(s) |
| `fs-extra` | 10 subpath(s): <details><summary>list</summary>`files/moveFileStaticDomain`, `files/moveImageFile`, `files/moveTempFile`, `files/uploadTempImage`, `files/uploadTempPdf`, `files/validateJpgPngExtension`, `files/validateJpgPngMimeType`, `files/validateMimeType`, `files/validateMimeTypeImages`, `files/validatePdfExtension`</details> |  |
| `graphql` | 72 subpath(s): <details><summary>list</summary>`email/SocketLabsLib`, `files/reEncodeToJpeg`, `files/reEncodeToPng`, `files/reEncodeToWebp`, `files/uploadTempImage`, `graphQL/schema/GraphQLInput/GraphQLInputLogin`, `graphQL/schema/mutations/emailChangeHashVerify`, `graphQL/schema/mutations/login4Ever`, `graphQL/schema/mutations/loginAdmin`, `graphQL/schema/mutations/loginRememberme`, `graphQL/schema/mutations/logout`, `graphQL/schema/mutations/refresh`, `graphQL/schema/mutations/resetPwd`, `graphQL/schema/mutations/signUp`, `graphQL/schema/mutations/updatePassword`, `graphQL/schema/types/DeleteType`, `graphQL/schema/types/DoneType`, `graphQL/schema/types/FindOneAndUpdateType`, `graphQL/schema/types/LoginAppType`, `graphQL/schema/types/LoginType`, `graphQL/schema/types/MidNameType`, `graphQL/schema/types/OnlyIdType`, `graphQL/schema/types/RefreshType`, `graphQL/schema/types/RetStatusMexType`, `graphQL/schema/types/RetStatusType`, `graphQL/schema/types/SaveType`, `graphQL/schema/types/SidNameType`, `graphQL/schema/types/SidNomeType`, `graphQL/schema/types/UpdateResultType`, `graphQL/throw/throwAccessTokenExpiredOrDeleted`, `graphQL/throw/throwAccessTokenRequired`, `graphQL/throw/throwAlreadyDone`, `graphQL/throw/throwAlreadyTakenError`, `graphQL/throw/throwConflictError`, `graphQL/throw/throwErrorWrongUserInput`, `graphQL/throw/throwForbiddenError`, `graphQL/throw/throwGoneError`, `graphQL/throw/throwGraphQLError`, `graphQL/throw/throwInternalError`, `graphQL/throw/throwMethodNotAllowedError`, `graphQL/throw/throwMissingMalformedInvalidToken`, `graphQL/throw/throwNotAcceptableError`, `graphQL/throw/throwNotFoundError`, `graphQL/throw/throwNotImplementedError`, `graphQL/throw/throwPaymentRequiredError`, `graphQL/throw/throwPreconditionFailedNoAuthCookie`, `graphQL/throw/throwPreconditionFailedNoAuthHeader`, `graphQL/throw/throwRefreshTokenExpiredOrDeleted`, `graphQL/throw/throwRefreshTokenRequired`, `graphQL/throw/throwRefreshTokenSignatureRequired`, `graphQL/throw/throwTooManyRequestsError`, `graphQL/throw/throwUnauthorizedError`, `graphQL/throw/throwUnprocessableContentError`, `graphQL/throw/throwUnsupportedMediaTypeError`, `koa/customFormatErrorFn`, `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedAuthorizationHandler/verifySignedRefreshToken`, `koa/middleware/authenticatedLogoutHandler`, `koa/middleware/authenticatedResourceHandler`, `koa/router/verifyEmail`, `koa/tdwKoaErrorHandler`, `lib/MariaDB/throwSqlErrors`, `lib/MongoDB/throwIfMongoErr`, `lib/MongoDB/throwMongoErrors`, `lib/access/createResetPwdFlow`, `lib/access/createVerifyEmailFlow`, `lib/access/resetPwdMailer`, `lib/access/verifyEmailMailer`, `lib/checkEmailLen`, `lib/checkPwdLen`, `lib/throwIfNotValidEnumValue`, `lib/tryCatchRethrow`</details> |  |
| `keygrip` | none | types only: `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedAuthorizationHandler/verifySignedRefreshToken`, `koa/middleware/authenticatedLogoutHandler` |
| `koa` | none | types only: `koa/logRequestToDb`, `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedLogoutHandler`, `koa/middleware/authenticatedResourceHandler`, `koa/middleware/debug`, `koa/tdwKoaErrorHandler` |
| `mariadb` | none (loaded by name, or by another peer) | |
| `mongoose` | 25 subpath(s): <details><summary>list</summary>`dataSources/MongoDB`, `graphQL/models/MongoDB/UserBase`, `graphQL/models/MongoDB/log/DevStatsGraphQLCalls`, `graphQL/models/MongoDB/log/LogGlobalError`, `graphQL/models/MongoDB/log/LogStatsGraphql`, `graphQL/models/MongoDB/log/LogThrow`, `graphQL/schema/mutations/emailChangeHashVerify`, `graphQL/schema/mutations/login4Ever`, `graphQL/schema/mutations/loginAdmin`, `graphQL/schema/mutations/loginRememberme`, `graphQL/schema/mutations/resetPwd`, `graphQL/schema/mutations/signUp`, `graphQL/schema/mutations/updatePassword`, `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedResourceHandler`, `koa/router/verifyEmail`, `lib/OBJECTID_0_OBJ`, `lib/access/createResetPwdFlow`, `lib/access/createVerifyEmailFlow`, `lib/db/log/hitStat`, `lib/db/log/logGlobalError`, `lib/db/log/logGraphql`, `lib/db/log/logThrow`, `lib/db/registerNewUser`, `lib/db/userExist`</details> | types only: `graphQL/schema/context/IContextAuthenticatedResource`, `graphQL/schema/context/IContextRefresh`, `graphQL/schema/interfaces/IFindAndUpdate`, `graphQL/schema/mutations/refresh`, `koa/middleware/authenticatedAuthorizationHandler/verifySignedRefreshToken`, `koa/middleware/debug`, `lib/access/accessPaths` |
| `pg` | 1 subpath(s): <details><summary>list</summary>`dataSources/PostgreSQL`</details> |  |
| `redis` | 9 subpath(s): <details><summary>list</summary>`dataSources/Redis`, `graphQL/schema/mutations/login4Ever`, `graphQL/schema/mutations/loginAdmin`, `graphQL/schema/mutations/loginRememberme`, `graphQL/schema/mutations/logout`, `graphQL/schema/mutations/refresh`, `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedLogoutHandler`, `koa/middleware/authenticatedResourceHandler`</details> |  |
| `reflect-metadata` | none (loaded by name, or by another peer) | |
| `sequelize` | none (loaded by name, or by another peer) | |
| `sequelize-typescript` | 1 subpath(s): <details><summary>list</summary>`dataSources/MariaDB`</details> |  |
| `sharp` | 4 subpath(s): <details><summary>list</summary>`files/reEncodeToJpeg`, `files/reEncodeToPng`, `files/reEncodeToWebp`, `files/uploadTempImage`</details> |  |

## 7.2.0 — 2026-11-01

Email links are now built only on an `http(s)` base, and a failed welcome mail can no longer break an activation that
already succeeded. One effect is visible from outside: a deployment whose `APP_DOMAIN` is unset, empty or has no scheme
gets an HTTP 500 on every send that carries a link (see below), where it used to mail a dead link.

No exported symbol, public method signature, `package.json` `exports` key or peer range changes. This is the second
release published through `release.yml`, with the same provenance bundle as 7.1.1.

### Security

- **A link base that is not an `http(s)` URL is refused instead of being placed in an email link.** 7.1.1 HTML-escaped
  `linkBase` but did not look at its scheme, so a per-call `linkBase` of `javascript:...`, `data:...`, `vbscript:...` or
  a scheme-relative `//host` was emitted as the target of the link in the HTML part. The same held for `APP_DOMAIN`,
  which every other link in `SocketLabsLib` is built on.

  The check runs on the URL the WHATWG parser returns, not on a string prefix, so `JaVaScRiPt:`, ` javascript:` and
  `java<TAB>script:` are caught like `javascript:`. A base passes only if it parses to `http:` or `https:`, has no user
  name or password (`https://good@evil.example` goes to `evil.example`), and holds no control character, whitespace or
  backslash (the parser would strip or rewrite them, and the base is emitted as written). A valid base is used exactly
  as given, so every mail sent before is byte-for-byte the same.

  A refused base makes the send reject with the existing `throwInternalError()` (HTTP 500, title `Internal Server
  Error`, description `Error reported to Dev Team.`); nothing is built or sent. It covers the `linkBase` argument of
  `sendEmailVerify` and `sendEmailReset` (and `createResetPwdMailer`), and `APP_DOMAIN` for `sendEmailChangeVerify`,
  `sendWelcome`, `sendSubscriptionEmail`, `sendResetPwdConfirmation` and `sendResetPwdConfirmationHash`. `APP_DOMAIN` is
  checked when a link is built, not in the constructor, so `new SocketLabsLib()` still succeeds.

  Observable change: a deployment whose `APP_DOMAIN` is unset, empty or has no scheme (`example.com`) used to mail a
  link that went nowhere (`undefined/check/...`); it now gets the 500 on every send that carries a link. Set
  `APP_DOMAIN` to `https://your.host`. No exported symbol, signature or `package.json` `exports` key changes. Limit L11
  of `docs/security.md` is narrowed to the header and footer fragments.

  The welcome mail of the email-verification link is the one send that does not surface this 500. `sendWelcome` used to
  be unable to reject (the send helper swallows transport errors and returns `false`), and `enableEmailAccess` calls it
  after the account is already activated and the link spent. A rejection there would have redirected the user to
  `/x/error` for an activation that worked, with no link left to retry. `enableEmailAccess` now catches a rejection or
  throw from the mailer, reports it to Sentry and resolves, as `updatePassword` does for its confirmation mail; the
  verification link still redirects to `/x/registration-done` and only the welcome mail is lost. An error from the
  database write itself still rejects.

## 7.1.1 — 2026-10-31

Three weaknesses fixed, one of them a documented limit. Secret hashes were compared with `===`, `StringLib.cleanHtml`
used a quadratic regex, and `SocketLabsLib` put caller-supplied values into email HTML without escaping them.

No exported symbol, public method signature, `package.json` `exports` key or peer range changes. One effect is visible
from outside: the HTML part of the library's emails now carries escaped text (see below). If you escaped values
yourself, as limit L11 advised through 7.1.0, stop: `name`, `err`, the OTP, the ids, the subject, `PLATFORM_NAME` and the
per-call `linkBase` are now escaped by the library, so your escaping would be applied twice.

### Security

- **Secret hash comparisons are now constant-time.** The reset hash in `updatePassword`, the activation hash in
  `handleIfHashBad` and the email-change hash in `emailChangeHashVerify` were compared with `===` / `!==`, which returns
  at the first differing character, so response time could reveal how much of a guessed hash was right. They now go
  through an internal helper that hashes both sides with SHA-256 and compares the digests with `crypto.timingSafeEqual`.

  There is no observable behaviour change besides timing: a wrong or missing hash still answers 403 (`updatePassword`)
  or bumps the strike counter and mails the warning (activation, email change), and a right hash still passes. A
  missing stored hash never matches, even against a missing input. The
  hashes carry 250 bits from `crypto.randomBytes`, so guessing one is not feasible even with a timing signal; this
  closes the side channel as defence in depth. `updatePassword` still has no strike counter.

- **`StringLib.cleanHtml` and `cleanHtmlUndefined` no longer use a quadratic regex (ReDoS, CWE-1333).** On input with
  many `<` and no `>` the old regex took about 1.9 s for 80,000 characters. They now use a linear scanner. The output is
  identical to the old regex for every string, non-string input still throws `TypeError` as before, and the public
  signatures are unchanged.

- **`SocketLabsLib` HTML-escapes every value it places in an email's HTML part.** This closes known limit L11 of
  `docs/security.md`, where `name`, the `err` of `alertDevTeam`, the OTP, the ids of `sendEmailPostReported`, the
  platform name, the subject in `<title>` and the title of `getHtmlHeader` went into the HTML unescaped. `&`, `<`, `>`,
  `"` and `'` are escaped by one helper; links are escaped as `href` values and as link text. The plain-text part and
  the subject line are unchanged.

  ⚠️ Observable change, HTML part only: a name, message, code or link containing `&`, `<`, `>`, `"` or `'` now appears
  escaped in the HTML source (mail clients render it as typed). For example the legacy reset link of
  `sendResetPwdConfirmationHash` reads `&amp;hash=` and `&amp;email=` in the `href` and in the link text.
  `getHtmlHeader(title)` now escapes `title`, and so does `PLATFORM_NAME`: pass plain text, not pre-escaped text. L11
  stays open only for what you configure: the constructor header and footer fragments are still inserted as given, and
  `linkBase` is escaped for HTML but its scheme and target are not validated.

### Internal

- New private modules, none of them exported: `private/lib/access/safeEqualSecret`, `assertResetAllowed` and
  `applyPasswordReset` (the reset checks and transaction body moved out of `updatePassword`),
  `private/lib/access/emailChangeHandlers` (the lookup and branch handlers of `emailChangeHashVerify`), and
  `private/email/*` (the `SocketLabsLib` copy builders and the one `escapeHtml` helper). `SocketLabsLib` is now a thin
  dispatcher. The moves keep the order of checks and side effects, the error responses and the Sentry messages as they
  were. The TypeScript-`private` members of `SocketLabsLib` (`fixName`, `htmlHeader1`, `htmlHeader2`, `sendEmail`,
  `StringObj`) are gone from the class and its `.d.mts`, and the `mailer` option of `resetPwd` is now typed
  `IResetPwdMailer | undefined` (a widening). Specs pin the constant-time compare at each call site.

- Quality gates added since 7.1.0, all dev-only: code-size caps, an ESLint suppression ratchet, FTA complexity scores,
  Knip, type-coverage, and Stryker mutation testing with a 100% score gate. The FTA cap is now 50 (it was 64). The
  unused `tsx` devDependency was removed.

## 7.1.0 — 2026-08-28

The Redis connection scheme is now configurable. `dataSources/Redis` hard-coded `redis://` for cluster root nodes and
passed `REDIS_URL` to `createClient` unexamined, so a deployment that wanted TLS had no supported way to ask for it and
no way to notice when it silently did not get it. The new `REDIS_TLS` flag makes the choice explicit and, once enabled,
refuses to start on a plaintext URL rather than downgrading quietly.

The flag is opt-in and off by default: with `REDIS_TLS` unset the client behaves byte-for-byte as it did in 7.0.0, so
this release needs no configuration change.

### Added

- **`REDIS_TLS` — require TLS for the Redis connection.** Enabled only by the exact string `true`; unset, empty, `1`,
  `TRUE` and `yes` are all read as off. The match is deliberately exact, because `Boolean(process.env.REDIS_TLS)` would
  read a stored `false` as true and `!== 'false'` would read an unset variable as true — both force TLS on a deployment
  whose operator never asked for it.

  | `REDIS_TLS` | Single client (`REDIS_URL`) | Cluster (`REDIS_IS_CLUSTER=1`) |
  | --- | --- | --- |
  | unset / anything but `true` | `REDIS_URL` passed through untouched | root nodes `redis://host:port`, `defaults.socket.tls` false |
  | `true` | `REDIS_URL` must use the `rediss:` scheme, or module load throws | root nodes `rediss://host:port`, `defaults.socket.tls` true |

  With the flag on, a non-`rediss://` `REDIS_URL` throws at import time, before a socket is opened:

  ```
  [Redis] REDIS_TLS is enabled but REDIS_URL is not set — a rediss:// URL is required.
  [Redis] REDIS_TLS is enabled but REDIS_URL is not a valid URL — a rediss:// URL is required.
  [Redis] REDIS_TLS is enabled but REDIS_URL uses scheme "redis:" — rediss:// required.
  ```

  It fails closed rather than rewriting `redis://` to `rediss://`. A silent upgrade would hide the misconfiguration
  until the TLS handshake failed, against a host that may not be the intended one; refusing at startup turns it into a
  single unmissable error. The scheme is compared through `new URL().protocol`, the same way node-redis compares it, so
  an upper-case `REDISS://cache:6379` is accepted.

### Changed

- **Cluster mode now sets `defaults.socket` as well as the root-node scheme.** node-redis uses `rootNodes` only to
  discover the cluster topology and does not inherit their socket configuration for the connections it then opens to
  the discovered nodes, so a `rediss://` scheme on `rootNodes` alone would have left every real cluster connection on
  plaintext. `defaults.socket` is `{ tls: true }` when the flag is on and `{ tls: false }` otherwise, which is what
  node-redis already defaulted to — no behaviour change with the flag off.

### Internal

- Three new private modules back the flag, none of them exported: `private/dataSources/isRedisTlsRequired` (the single
  `process.env` read, evaluated per call so the ESM module cache cannot freeze it), `private/dataSources/redisNodeUrl`
  (one cluster root-node URL) and `private/dataSources/resolveRedisUrl` (the standalone-client gate). The scheme
  decision lives in `redisNodeUrl` rather than inline in `Redis.mts` because the whole `createCluster` arm is excluded
  from coverage — inlining it would have parked that arm's one security-relevant decision outside the 100% gate.

## 7.0.0 — 2026-08-14

`src/files/uploadTempImage.mts` shipped a function whose name did not match its own file or its `package.json` export
key: the module `./files/uploadTempImage` exported `uploadTemp`. Every other uploader in the package follows the
file-name convention (`uploadTempPdf.mts` exports `uploadTempPdf`), and the mismatch was carried in `REPO.md` and
`docs/code/files.md` as a standing note readers had to be warned about. This release makes the name match the file.

It is a major bump because renaming an exported symbol breaks every consumer importing the old binding, even though
nothing about the upload pipeline's behaviour changed.

### Breaking

- **`@axiumine/koa-utils/files/uploadTempImage` now exports `uploadTempImage`, not `uploadTemp`.**

  The export key (`./files/uploadTempImage`), the signature `(img: Promise<IFileUpload>) => Promise<IUploadTemp>`, the
  pipeline steps and the thrown `Error('Error storing image')` are all unchanged, so the only edit a consumer needs is
  the imported binding:

  ```ts
  // 6.0.0
  import { uploadTemp } from '@axiumine/koa-utils/files/uploadTempImage'
  // 7.0.0
  import { uploadTempImage } from '@axiumine/koa-utils/files/uploadTempImage'
  ```

  No alias is kept under the old name. A consumer that upgrades without renaming reads `undefined` off the module —
  TypeScript catches it at build time, but a plain-JS consumer only fails when the upload is actually called, not at
  import time.

### Changed

- CI only, no effect on the published package. `.github/workflows/qodana.yml` passes the linter to
  `JetBrains/qodana-action` as `--linter jetbrains/qodana-js:2026.2` instead of
  `--linter,jetbrains/qodana-js:2026.2`. The action deprecated the comma-separated `args` format and warns that it will
  be removed in a future version; the linter itself is unchanged and still matches `linter:` in `qodana.yaml`, which is
  what `.githooks/pre-commit` reads.

- CI only, no effect on the published package. `actions/checkout` and `actions/setup-node` bumped from `v4` to `v5`.
  Both `v4` majors declare `runs.using: node20`, which GitHub is retiring on its runners, so the runner was forcing them
  onto Node 24 and warning on every run; `v5` is the first major of each that declares `node24` natively. This is the
  runtime of the actions themselves — `node-version: 24` for the build and the `engines` requirement for consumers are
  unrelated and unchanged.

## 6.0.0 — 2026-08-11

`verifyIntrospectionCode` had no environment gate. The comparison itself was sound — `timingSafeEqual`, fails closed on
an unset or empty `INTROSPECTION_CODE` — but nothing stopped it running in production, so the `x-introspectioncode`
header skipped authentication under **every** `NODE_ENV`. A leaked or guessed `INTROSPECTION_CODE` was a full
authentication bypass on three middlewares against a live database.

This release is a major bump because closing that hole is, by construction, a behaviour break: deployments that relied
on the bypass outside development stop being able to use it.

### Security

- The `x-introspectioncode` bypass is now refused unless `process.env.NODE_ENV` is exactly `'development'` or `'test'`.

  The check is the **first** statement of `verifyIntrospectionCode`, before `INTROSPECTION_CODE` is read at all — a
  correctly configured secret and a byte-for-byte correct header still return `false` in any other environment. It sits
  inside `verifyIntrospectionCode` rather than in the three middlewares that call it (`authenticatedResourceHandler`,
  `authenticatedLogoutHandler`, `authenticatedAuthorizationHandler`), so no direct caller of the primitive can reach an
  ungated comparison.

  ⚠️ The gate is an **allowlist**, not `NODE_ENV !== 'production'`. The two forms differ only on unrecognised values,
  and the negated form fails *open* on exactly the inputs most likely to be wrong: an unset or empty `NODE_ENV` is the
  ordinary failure of a container runtime, and `'Production'`, `'prod'` and `'staging'` are the ordinary failures of a
  deploy script. Under the allowlist a mislabelled environment loses a development convenience; under the denylist it
  opens authentication in production, silently. Do not "simplify" it to the negated form.

### Added

- New export `@axiumine/koa-utils/lib/isIntrospectionBypassAllowed`, carrying `isIntrospectionBypassAllowed()`.

  The gate as a standalone predicate — no arguments, returns `true` only under `NODE_ENV` `'development'` or `'test'`.
  Consumers were already maintaining their own copy of exactly this condition; the bypass is only coherent while the
  library and the app agree on which environments may use it, so it is published rather than kept internal.
  `verifyIntrospectionCode` calls it instead of repeating the comparison.

### Breaking

- **`x-introspectioncode` no longer authenticates anything outside `NODE_ENV=development` and `NODE_ENV=test`.**

  Concretely, these `NODE_ENV` values stopped working and now refuse the header even when `INTROSPECTION_CODE` is set
  and the header matches it:

  | `NODE_ENV` | 5.9.0 | 6.0.0 |
  |---|---|---|
  | `development` | bypass honoured | bypass honoured |
  | `test` | bypass honoured | bypass honoured |
  | `production` | bypass honoured | **refused** |
  | `staging` (or any other custom name) | bypass honoured | **refused** |
  | unset | bypass honoured | **refused** |
  | `''` (empty) | bypass honoured | **refused** |
  | `Production`, `PRODUCTION`, `prod` | bypass honoured | **refused** |
  | `Development`, `TEST`, `Test` (case variants) | bypass honoured | **refused** |

  The failure is the ordinary unauthenticated one for each middleware, not a new error: `498 Invalid Token` from
  `authenticatedResourceHandler` and `authenticatedAuthorizationHandler`, `412 Precondition Failed` from
  `authenticatedLogoutHandler`.

  **Unset `NODE_ENV` is the migration hazard, not `production`.** A container image that never exports `NODE_ENV` reads
  as "not on the allowlist", so a service that used the bypass in an environment nobody thought of as production loses
  it at upgrade. Fix it by setting `NODE_ENV=development` (or `test`) where the bypass is genuinely wanted — not by
  widening the allowlist.

  If a service needs privileged access in production, that is an authentication problem and needs a credential, not a
  header that skips the check.

## 5.9.0 — 2026-08-05

The same problem 5.8.0 fixed for the verification link, now for the reset link. Additive throughout — every existing
caller keeps the behaviour it had — but it takes three signatures to reach the place where the choice can be made.

`sendEmailReset` built its link from `APP_DOMAIN`, read once in the `SocketLabsLib` constructor. One process serving two
front-ends therefore mailed every account the same host: a customer asking for a password reset was sent to the operator
panel, which cannot complete the reset. Fixing only `sendEmailVerify` would have been worse than fixing neither — an
account that confirmed its address on one front-end and then reset its password on another would have been sent to two
different sites for two halves of the same login.

### Added

- `SocketLabsLib.sendEmailReset` takes two new optional parameters, `linkBase` and `linkPath`, appended after `name`:

  ```ts
  sendEmailReset(emailTo, hash, name = '', linkBase = this.linkBase, linkPath = '/x/reset')
  ```

  Both default to the previous behaviour exactly — `linkBase` to the constructor's `APP_DOMAIN` read, `linkPath` to the
  hardcoded `/x/reset` — and the same normalisation `sendEmailVerify` got applies: a trailing slash on `linkBase` and a
  missing leading slash on `linkPath` are stripped before the join.

  ⚠️ Unlike the verification link, this one is consumed by a **front-end route**, not by a backend router: the page reads
  the email and the hash out of its own path and calls `updatePassword`. `linkPath` therefore names a route in whatever
  app `linkBase` serves and has to agree with that app's router rather than with a service mount point. Nothing on the
  server fails loudly when it does not — only a person following a dead link ever finds out.

- New export `@axiumine/koa-utils/lib/access/resetPwdMailer`, carrying `IResetPwdMailer`, `socketLabsResetPwdMailer` and
  `createResetPwdMailer(linkBase?, linkPath?)`.

  `IResetPwdMailer` has one method, `sendEmailReset(email, hash, name)`, and is structural, so `SocketLabsLib` itself
  satisfies it and a test double is an object literal. One method looks like ceremony next to `IVerifyEmailMailer`'s six
  and is not: this is the flow's only message. There is deliberately no throttle wrapper to match `throttleMailer` —
  `resetPwd` already enforces a 10-minute per-account throttle before it reaches the send, and the amplification the
  verify-email debounce exists for arrives through an unauthenticated GET this flow has no equivalent of.

  Both arguments of `createResetPwdMailer` are optional so a caller can pass `process.env.SOMETHING` straight through: an
  unset variable arrives as `undefined` and the default takes over, whereas normalising it to `''` at the call site would
  build a link with no host at all.

- `createResetPwdMutation` takes an optional `mailer` in `IResetPwdDeps`, defaulting to `socketLabsResetPwdMailer`, and
  `createResetPwdFlow` takes an optional `mailer` in `ICreateResetPwdFlowArgs` and forwards it.

  The host is not derivable inside the resolver — by the time `resetPwd` holds an email and a hash, two collections
  behind one service look identical, and nothing in the account says which front-end it belongs to. So the choice moves
  up to where the collection is already chosen, through the same seam `createVerifyEmailFlow` already exposes for its own
  notifications. Per-flow is the right granularity: the collection and the front-end that serves it are the same choice
  made twice.

  ```ts
  const customer = createResetPwdFlow({
  	model: Customer,
  	mailer: createResetPwdMailer('https://shop.example.com', '/account/new-password')
  })
  ```

  `updatePassword` is untouched — its confirmation mail carries no link.

- `deploy-local.sh`, maintainer tooling rather than part of the package. It builds, then rsyncs `dist/` into every
  consumer's `node_modules/@axiumine/koa-utils` inside one workspace, so an unpublished version can be exercised against
  the real services first. `npm publish` is a one-way door; this is not a release step.

## 5.8.0 — 2026-08-04

### Added

- `SocketLabsLib.sendEmailVerify` takes two new optional parameters, `linkBase` and `linkPath`, appended after `name`:

  ```ts
  sendEmailVerify(emailTo, hash, name = '', linkBase = this.linkBase, linkPath = '/check/verify-email')
  ```

  They default to the previous behaviour exactly — `linkBase` to the constructor's `APP_DOMAIN` read, `linkPath` to the
  hardcoded `/check/verify-email` — so this is additive and no existing call site changes. `signUp`, the library's only
  internal caller, still passes two arguments.

  The reason is that every other link this class builds is fixed at construction, which is correct while a deployment has
  a single front-end and wrong the moment a second one registers accounts through the same backend. A platform with a
  customer site next to an operator panel has two confirmation domains and one `APP_DOMAIN`; before this change the only
  ways to send both were a second process or mutating `process.env` between sends. Passing the base per call is the
  smallest thing that makes both links expressible. `linkPath` comes with it because two audiences usually also mean two
  routes on the receiving service, and a distinct path removes the ambiguity that a shared one would push onto a reverse
  proxy.

  A trailing slash on `linkBase` and a missing leading slash on `linkPath` are normalised away before the join. The
  caller supplies configuration, not a pre-joined URL, and `//check` or `example.comcheck` are not failures worth
  surfacing to a user in the middle of registration.

## 5.7.2 — 2026-08-01

Packaging metadata only, as 5.7.1 was. No file under `src/` changed and the published `dist/` is unchanged.

### Fixed

- The `graphql` and `redis` peer ranges introduced in 5.7.1 excluded the current release of both packages. They were
  written as `"graphql": "<17"` and `"redis": "<6"`, but `graphql` is on 17.x and `redis` on 6.x on npm — the bound
  landed one major too low in each case. Both are required peers, so a consumer already holding `graphql@17` or
  `redis@6` got `has incorrect peer dependency` on Yarn 1 and an outright `ERESOLVE` install failure on npm 7+. The
  ranges are now `"graphql": "<18"` and `"redis": "<7"`.

  The bound is raised on evidence, not to silence the error: the package was built and its full suite run against
  `graphql@17.0.2` and `redis@6.2.0` — 786 tests passing at 100% statements, branches, functions and lines. The API
  surface this library touches is eight type constructors from `graphql` and `createClient` / `createCluster` from
  `redis`, and none of it moved across either major.

  The mistake was deriving each upper bound from the version pinned in `devDependencies` rather than from what is
  actually published. That reads correctly for a peer whose latest release matches the pinned major and silently
  produces an off-by-one-major bound for every peer whose ecosystem has moved on. The other seventeen ranges were
  re-checked against the registry and all admit their current release.

## 5.7.1 — 2026-08-01

Packaging metadata only. No file under `src/` changed and the published `dist/` is unchanged, so no runtime behaviour moves.

Every peer dependency was declared hard, with an empty `peerDependenciesMeta`. A service that imports only the auth
mutations was therefore told it had unmet peers for `sharp`, `clamscan`, `pg` and the Sequelize stack — packages its
import graph never reaches — and on npm 7+, which installs missing peers instead of warning about them, that same
declaration pulls all of it into `node_modules`. The warnings were noise, and noise is what makes a consumer stop
reading the real ones.

### Fixed

- Twelve of the peers are now `optional` in `peerDependenciesMeta`: `@socketlabs/email`, `clamscan`, `file-type`,
  `fs-extra`, `keygrip`, `koa`, `mariadb`, `pg`, `reflect-metadata`, `sequelize`, `sequelize-typescript` and `sharp`.
  There is no barrel export — the `exports` map has 148 explicit subpaths and no `"."` — so each of these is reachable
  only through subpaths the consumer opts into by importing them. Of the 148, 104 load a package at all; the other 44
  are type-only declarations or dependency-free logic. `sharp` is reached by 4 of the 104, `pg` and
  `sequelize-typescript` by 1 each; `file-type` is loaded with `await import()` and reached by none statically.
  `keygrip` and `koa` survive only in the `.d.mts` declarations, erased from every emitted `.mjs`.

  `@node-rs/bcrypt`, `@sentry/node`, `dotenv`, `graphql`, `mongoose`, `redis` and `uuid` stay required. Strictly, no
  peer is reached by every dependency-bearing subpath — `graphql` has the widest reach at 71 of 104 — so "required"
  here means the auth core reaches them, not that importing any subpath does. npm resolves peers per package, not per
  subpath, so which seven are hard is a policy call about what a real consumer of this library installs anyway.

  Optionality is a claim about the load path. It stays true only while the dependency sits behind an opt-in subpath:
  adding a root `"."` barrel, or importing one of the twelve from a module every subpath reaches, silently converts it
  back into a hard requirement for everyone. `.d.mts` files carry the same boundary — a consumer importing
  `dataSources/PostgreSQL` under `skipLibCheck: false` still needs `pg` installed to typecheck.

- Every version range was `*` except `keygrip`. `sharp` 0.34 → 1.0 would have installed silently and failed at runtime
  with no warning at all, and the same held for every other peer's next major. Each range now carries an upper bound at
  the major after the one this package is built against — `"sharp": "<1"`, `"mongoose": "<10"`, `"redis": "<6"` — and
  `keygrip` keeps the `^1.1.0` it already had.

  The bound is deliberately one-sided. `*` was unbounded in both directions and only the upper end ever caused the
  defect; adding a floor would assert a minimum this package has never tested and would hand a working consumer a
  `has incorrect peer dependency` warning, or an npm 7+ `ERESOLVE` failure, for a combination that was fine yesterday.
  No consumer on any currently published major sees a new warning from this release.

  That last sentence was wrong for `graphql` and `redis`, whose bounds were set a major too low. Corrected in 5.7.2.

### Removed

- Source maps no longer ship in the npm tarball. `files: ["dist"]` published every `.mjs.map` the build emits, and
  `tsconfig.json` sets `"inlineSources": true`, so each map carried the complete original `.mts` — comments, `@todo`s
  and all — as `sourcesContent`. That was 190 files and 363 kB, a third of the unpacked payload, and it published the
  source of `src/private/**`, which is deliberately absent from the `exports` map. `files` now negates
  `dist/**/*.mjs.map` and `dist/**/*.js.map`; the tarball drops from 573 files to 383.

  The build is unchanged, so `yarn build` still writes maps into `dist/` with sources inlined and local debugging with
  `--enable-source-maps` keeps working. Only the publish surface narrows.

### Added

- `koa` and `mariadb` joined `peerDependencies`, both optional. Both were already used and neither was declared:
  `koa`'s `Next` type appears in six modules under `src/koa/` and reaches the emitted declarations, and
  `dataSources/MariaDB` configures Sequelize with `dialect: 'mariadb'`, which loads the driver package from the
  consuming project at connect time.

## 5.7.0 — 2026-07-26

The email-verification chain, reported from a consumer binding `createVerifyEmailFlow` to a non-`UserBase` model, plus
the repository tooling and npm metadata that was already sitting here. Additive throughout — every existing call site
keeps its signature — with two behaviour changes on paths reachable without authentication: guard notifications are now
debounced, and `handleBadDB` answers the same redirect as every other guard.

### Added

- `createVerifyEmailFlow` takes an abandonment policy. Two guards dispose of a pending registration — the fifth wrong
  hash and a link older than 3 days — and until now both meant `deleteOne`, with no way to change it: overriding
  `flow.deleteUserByEmail` after the fact did nothing, because the guards closed over the internal writer. That is fatal
  for a row other collections depend on, and mongo has no cascade to fall back on.

  ```ts
  createVerifyEmailFlow({ model: Imprenditore, onAbandon: 'soft-delete', deletedValue: () => new Date() })
  createVerifyEmailFlow({ model: Imprenditore, deleteUserByEmail: myCascadingWriter })
  ```

  `onAbandon: 'delete'` (the default) is the old behaviour; `'soft-delete'` `$set`s `paths.deleted` and leaves the row;
  `'keep'` is a no-op. `deletedValue` defaults to `true` for `UserBase`'s boolean column and is otherwise written
  verbatim — a function is called once per write, so a `Date` column gets the time of its own. `deleteUserByEmail`
  replaces the writer outright and wins over both. Whatever the policy, both guards still throw: disposal never decides
  whether the link is honoured. The factory builds exactly one writer, uses it in the guards and returns it, so
  `flow.deleteUserByEmail` now reports the policy rather than pretending to set it.

- `IVerifyEmailMailer` (`lib/access/verifyEmailMailer`) — the six notifications the chain sends, as an interface, with
  `socketLabsVerifyEmailMailer`, `throttleMailer(mailer, throttle)` and `defaultVerifyEmailMailer`. Every guard used to
  construct its own `SocketLabsLib` inline, which pinned every consumer to this package's provider, copy and
  `SOCKETLABS_*` env vars, and left no branch of the chain drivable from an integration suite: with real credentials in
  `.env` the only paths reachable without mailing a real person were "address not found" and the bad-DB guard — the
  success path included, since `enableEmailAccess` sent the welcome mail itself. All six `handleIf*` guards,
  `enableEmailAccess` and the `emailChangeHashVerify` mutation now take the mailer as a dependency, and
  `createVerifyEmailFlow` accepts `mailer`. The interface is structural, so `SocketLabsLib` itself satisfies it.

  `handleIfAccountDeleted` still sends `accountDisabled`: there is no `accountDeleted` template, and that is what it has
  always sent. Documented rather than changed — the copy is a product decision.

- `createMailThrottle` / `ALWAYS_MAIL` (`lib/access/createMailThrottle`) — in-process debounce behind the mailer, one
  send per key per window, keyed `` `${template}:${address}` ``. Default 15 minutes, `maxKeys` 5000 with expired-first
  sweeping and oldest-key eviction so cycling addresses cannot grow the map or mute a real one. `TMailThrottle` is a
  single function so a deployment can swap in a Redis `SET key NX PX`; `ALWAYS_MAIL` restores the old behaviour.

- `.githooks/pre-commit` runs Qodana after the coverage gate, on the same commits that already trigger
  `yarn test:coverage`. Until now Qodana ran only in CI, on push to `main` — which is *after* `yarn upload` has
  published, since the publish is a local manual step running beside CI rather than behind it. That ordering is how
  5.6.0 shipped: the scan went red roughly three minutes after the broken tarball was already public. The gate is the
  same one either way (`qodana.yaml`: `severityThresholds` critical 0 / high 0, `testCoverageThresholds` 100/100).

  The hook invokes docker directly rather than `yarn qodana`, which would re-run the whole suite a second time, and it
  reads the linter tag out of `qodana.yaml` so bumping `linter:` cannot leave it scanning an older image than CI.

  It never pulls: auto-pulling is what produced the misleading red on the 5.6.1 CI run, where Docker Hub timed out,
  `qodana-action` fell through to `--skip-pull`, no container started, and the "failure" carried no verdict at all.
  Every missing prerequisite — docker, daemon, `qodana.yaml`, its `linter:` key, `.env`, `QODANA_TOKEN`, the image
  itself — blocks the commit and prints the one command that fixes it. `docker pull` stays the developer's command.
  Bypass is `SKIP_QODANA=1 git commit`, narrower than `--no-verify` in that it keeps the coverage and lockfile gates.

### Security

- **Unauthenticated mail amplification in the verify-email route.** `handleIfEmailAlreadyValid`,
  `handleIfAccountDeleted` and `handleIfAccountDisabled` mailed the address on *every* request and had no counter to
  lean on — unlike the wrong-hash and expiry guards, which at least advance `requestTimes`. Anyone who knew a registered
  address could hold `GET /check/verify-email/<address>/<anything>` open in a loop and make the platform's own SocketLabs
  account mail its owner once per request: a mail bomb aimed at a third party, and a sending-reputation problem for the
  platform. All five guard notifications are now debounced per address per template (default 15 minutes) and
  `emailChangeHashVerify` shares the window; `sendWelcome` is not debounced, being on the success path only. Opt out with
  `mailThrottle: ALWAYS_MAIL`, or replace the window with a cross-instance one.

- **Account-existence oracle in `handleBadDB`.** It threw a hardcoded `'/x/error'` where every sibling guard throws
  `EMAIL_CHECK_LINK` (`'/x/email-check'`), so a corrupt record on a **real** account and an unknown address answered the
  same unauthenticated URL with two different redirects. It now throws `EMAIL_CHECK_LINK` like the rest; the distinction
  is kept where it is useful and not disclosed, in the existing `Sentry.captureMessage('[handleBadDB] DB ERROR')`.
  Consumers relying on `/x/error` from this branch should watch Sentry instead.

### Fixed

- `deleteUserByEmail` reports `deletedCount === 0` to Sentry (`captureMessage(…, 'warning')`) instead of carrying a
  `// @todo report on Sentry` comment above a commented-out check. It still resolves — a guard's redirect must not
  depend on the delete having matched — but a disposal that silently hit nothing is no longer invisible.

### Changed

- Every published version carrying a defect fixed by a later release is now deprecated on npm: `4.0.1`–`5.0.3` (reset
  completable without the hash; reset token sharing `account.email.hash`), `5.1.0`–`5.1.1` (account-enumeration
  oracles; missing `requestTimes` projection), `5.2.0`–`5.3.0` (reset flow accepting deleted and disabled accounts),
  `5.6.0` (swallowed upload error), and — as of this release — `5.4.0`, `5.4.1`, `5.5.0` and `5.6.1`, which carry the
  two security defects fixed here: the unauthenticated mail amplification and the `handleBadDB` existence oracle. Those
  four were deliberately left alone until now, superseded but with nothing known wrong; the guard chain has been
  mailing on every request since long before them, so that no longer holds. Each message names its defect and points
  at 5.7.0. Semver ranges already move anyone who re-resolves; deprecation exists to reach exact pins and stale
  lockfiles, so it is spent on real defects rather than on being merely out of date.

  The messages on `4.0.1`–`5.3.0` still read "Upgrade to 5.6.1", which is itself deprecated now. Left as-is
  deliberately: they name the worse defect, and a consumer following them lands on a version whose own message points
  the rest of the way.

## 5.6.1 — 2026-07-25

Fixes one line that 5.6.0's log cleanup deleted by mistake. No signature or export change.

### Fixed

- `uploadTemp` (`src/files/uploadTempImage.mts`) logs its caught error again. The 5.6.0 sweep removed
  `console.error('Error storing image:', e)` along with the `console.debug` calls it was supposed to target, which
  left `catch (e)` binding an error nobody read: the original failure from `validateJpgPngExtension`,
  `validateJpgPngMimeType`, `scanVirus` or `reEncodeToWebp` was discarded and replaced by the generic
  `Error('Error storing image')` with no trace anywhere. Qodana caught it as
  `'e' is defined but never used (@typescript-eslint/no-unused-vars)`. The matching line in `uploadTempPdf.mts` was
  never affected, and `docs/code/files.md` had described the intended behaviour correctly all along.

## 5.6.0 — 2026-07-25

Log cleanup across `src/`. No export keys added or removed and no signature changed, so nothing breaks at compile
time — but two middlewares stop producing output, so read the note below before upgrading if you rely on their logs.

### Removed

- Every `console.debug` call is gone from `src/`, and so is every commented-out `console.*` line (36 of them, spread
  over 26 files). `console.info`, `console.error` and `console.log` are untouched: connection tracing in
  `src/dataSources/**`, ClamScan reporting in `src/files/scanVirus.mts` and the upload-helper error logs all still
  work as before.
- `logRequestToDb` no longer logs or times anything — it awaits `next()` and returns. The request timing, the
  `ctx.state.user?.id` lookup and the `OBJECTID_0_OBJ` import went with the two log lines. The export and its
  signature are unchanged, so it stays wired in harmlessly; consumers who want per-request logs must add their own
  middleware.
- `debugHandler` is now an inert pass-through: its four `console.debug` lines (timestamp, request headers, cookie
  header, `refresh_token` cookie) were the whole body. Same export, same signature, no output.
- `registerNewUser` no longer dumps the constructed user document — that line printed the bcrypt password hash and
  the activation hash to stdout on every signup.
- `DateLib.minElapsed` is side-effect free; it printed three lines on every call, including from the
  password-reset throttle path.

### Changed

- `src/files/checkForNSFW.mts` is still one commented-out block, but the `console.debug` / `console.error` calls
  inside it are now plain comments carrying the same text. The file remains disabled and holds no executable code.
- `src/files/scanVirus.mts` lost the empty `else` branch left behind when its commented log line was removed.

## 5.5.0 — 2026-07-25

Dependency cleanup only: no new export keys, no runtime signature changes, no behaviour change and no migration.

### Removed

- `koa-logger` is no longer declared as a peer dependency. Nothing under `src/` has ever imported it — it was a
  required peer (there is no `peerDependenciesMeta` block, so every peer is mandatory), which meant each consumer had
  to install a package this library never loads. It is also dropped from `devDependencies`, the README install
  command and the `REPO.md` peer list. Consumers who use `koa-logger` in their own application must now depend on it
  directly instead of picking it up through this package's peer set.

## 5.4.1 — 2026-07-25

Internal quality-gate work only: no new export keys, no runtime signature changes, no behaviour change and no
migration. Consumers are unaffected.

### Changed

- The `emailChangeHashVerify` and `updatePassword` resolvers were split into module-private helpers to stay within the
  repo's eslint `max-lines-per-function` (50) and `max-params` (4) budgets, which the model-agnostic refactor had
  pushed them past. Qodana surfaces those warnings as High, so the gate had gone red. `emailChangeHashVerify` now
  delegates its matched- and mismatched-hash branches to `handleValidHash` and `handleHashMismatch`, both taking one
  bundled context object; `updatePassword` moves its transaction body into `applyPasswordReset`. The exported
  mutations, their argument interfaces and their `Promise<boolean>` results are unchanged, and coverage stays at 100%.

### Fixed

- The `scripts/migrate-account-disabled-to-boolean.mjs` usage example no longer inlines a `user:pass@` MongoDB URI,
  which Qodana's "Password in URL" rule reported as a hardcoded password (a Critical finding). The example now shows a
  credential-free URI and points at `MONGO_URI` for authentication; no code path changed.

## 5.4.0 — 2026-07-22

Security release, plus a declaration-emit fix that unblocks re-exporting this package's mutations from a consumer's own
entry point. No new export keys, no runtime signature changes and no migration. The password-reset pair changes its
observable behaviour for deleted and disabled accounts — see the consumer note below.

### Security

- The password-reset flow now refuses deleted and disabled accounts. `IResetPwdPaths` gains `deleted` and `disabled`,
  defaulting to `account.deleted` and `account.disabled` — the same two slots `IVerifyEmailPaths` has carried since the
  flow was written, and the same ones `assertVerifyEmailAllowed` guards on the verification side. `getResetPwd` projects
  both and returns `null` when either is set, so both mutations inherit the gate from the single reader they share.

  Until now the interface had no slot for the flags, so `resetPwd` and `updatePassword` structurally could not branch on
  account state and neither ever looked. `UserBase` has no pre-hook or query middleware filtering tombstoned documents
  either, so the read returned them like any other. `resetPwd` mailed a live reset link to an address whose account was
  deleted or locked out; `updatePassword` then accepted that link and overwrote the account's bcrypt hash. The second
  half is the part that outlives the block: re-enabling the account later hands it back with a password the requester
  chose while it was disabled. A consumer that gates disabled and deleted accounts at login — the common arrangement,
  and the reason this is easy to miss — is protected from the session but not from the stale hash.

  `null` is what the reader already returns for an address that is not registered, so the answer callers see is the one
  an unknown address gets: `resetPwd` returns `true` and sends nothing, `updatePassword` throws `throwForbiddenError()`.
  Both are byte-identical to the unknown-address answers 5.2.0 settled on, so the gate opens no new enumeration oracle.

  Both flags are read raw, exactly as `assertVerifyEmailAllowed` reads them. This is a `.lean()` read, so Mongoose
  casting never runs and the value is whatever the driver found: a boolean once
  `scripts/migrate-account-disabled-to-boolean.mjs` has run. On un-migrated data a stored `'false'` is a truthy string
  and blocks the reset — the fix is the migration, not a coercion at the call site, matching the decision taken for the
  verification flow.

  **Consumer note:** `createResetPwdFlow` takes `paths` as a `Partial`, so the two new keys are additive for every
  consumer that passes overrides — no change is required. Only a full object literal annotated `: IResetPwdPaths`
  needs the keys added. A layout with no equivalent of these flags can point them at a path that does not exist, which
  reads `undefined` and opts out silently; do that deliberately, not by omission.

### Fixed

- Nine modules exported a type that their public API already referenced but that consumers could not name, so a
  consumer re-exporting any of them failed declaration emit with `TS4023: Exported variable … has or is using name …
  from external module … but cannot be named`. The trigger is any new binding whose type must be inferred — a bound
  factory call, or the plain `export const fields = { signUp, loginAdmin, … }` object a root `Mutation` type is
  assembled from — which is why this surfaced in ordinary schema assembly rather than in exotic code.

  The seven access and login mutations each declared their own module-private `IArgs`. They are now exported **and**
  renamed, one distinct name per module: `ISignUpArgs`, `ILoginAdminArgs`, `ILoginRemembermeArgs`, `ILogin4EverArgs`,
  `IResetPwdArgs`, `IUpdatePasswordArgs`, `IEmailChangeHashVerifyArgs`. Exporting alone would not have been enough —
  seven identical `IArgs` names collide the moment a consumer imports two of them into the same schema file, which is
  exactly where they are needed.

  Two more instances sat outside the mutation directory and behind their own export keys: `IGlobalError`
  (`lib/db/log/logGlobalError`) and `IStatsGraphqlSchema` (`graphQL/models/MongoDB/log/LogStatsGraphql`), the latter the
  generic argument of the exported model. Both are now exported; the docs describing them as module-private were wrong
  and are corrected.

  **Consumer note:** purely additive type surface. None of these names were reachable before, so no import can break,
  and no runtime behaviour changes. A consumer that worked around this with an explicit annotation on the export — a
  hand-written `TResetPwdMutation` or similar — can drop it. Export keys stay at 146.

### Tests

- Verified by declaration emit rather than by inspection: a throwaway consumer project (`NodeNext`, `declaration: true`,
  `emitDeclarationOnly`) re-exporting all 146 `package.json` subpaths against `dist/` reproduced every one of the nine
  failures and now compiles clean. The sweep is what found the two instances outside the mutation directory; a targeted
  grep for `interface IArgs` does not reach them.
- `getResetPwd` gains a projection-completeness test asserting the `.select()` string covers all six paths it reads,
  and three account-state cases: deleted alone, disabled alone with `deleted: false` explicit so only the second arm of
  the `||` can be the cause, and both flags explicitly `false` served normally.
- `createResetPwdFlow` drives the gate end to end on the alien layout — no link for a deleted account, none for a
  disabled one, and `updatePassword` refusing both states while holding a valid unexpired hash. `accessPaths` asserts
  the two new defaults point at the same slots the verification flow guards.
- 731 → 739 tests across the same 123 spec files. Coverage stays 100% on statements, branches, functions and lines, per
  file.

### Documentation

- `docs/code/lib-access.md` gains an "account-state gate" section covering the pre-fix behaviour, why `null` opens no
  oracle, the raw-read/migration rule and the opt-out; the `IResetPwdPaths` table and the example `paths` gain both
  keys, as does the `README.md` access-flows snippet.
- `docs/code/internal.md` records the widened `getResetPwd` projection and its `null` answer for a blocked account.
- `docs/code/graphql-mutations.md` renames all seven argument interfaces in its snippets, names them in the intro with
  the `TS4023` message they resolve, and links both reset mutations to the gate section.
- `docs/code/graphql-models.md` and `docs/code/lib-db.md` drop the claims that `IStatsGraphqlSchema` and `IGlobalError`
  are module-private and not part of the public surface.

## 5.3.0 — 2026-07-22

Additive release. The password-reset and email-verification flows are no longer bound to the `UserBase` model, but every
existing export keeps its name, its signature and its behaviour: upgrading from 5.2.0 is a drop-in, with no migration.

### Added

- `createResetPwdFlow({ model, paths })` and `createVerifyEmailFlow({ model, paths })` build the two access flows against
  any Mongoose model. `UserBase` pins `collection: 'user'` and a fixed field layout (`login.email`, `login.password`,
  `account.resetHash`, `account.email.*`), and every helper underneath the two flows hard-coded those paths — so a
  consumer whose accounts live in another collection, or under another field tree, could not use `resetPwd`,
  `updatePassword` or the verify-email chain at all. Nothing threw: the queries simply matched no document and the whole
  flow silently no-oped.

  `createResetPwdFlow` returns `{ resetPwd, updatePassword }`, ready to drop into a schema's `Mutation` fields.
  `createVerifyEmailFlow` returns the whole chain — `userData4VerifyEmail`, `setEmailHash`, `enableEmailAccess`,
  `confirmNewEmail`, `deleteUserByEmail`, `incReqTimes`, `assertVerifyEmailAllowed`, `emailChangeHashVerify` and
  `routerVerifyEmail` — bound to the same model and path map, so the five-strike account delete and the 3-day link expiry
  act on the caller's collection rather than on `user`.

- `accessPaths` exports the two path maps, their defaults and their resolvers: `IResetPwdPaths`,
  `DEFAULT_RESET_PWD_PATHS`, `resolveResetPwdPaths`, `IVerifyEmailPaths`, `DEFAULT_VERIFY_EMAIL_PATHS`,
  `resolveVerifyEmailPaths` and `TAccessModel`. Both default maps are `Object.freeze`d, lists included, so one consumer
  cannot mutate the defaults of another. `paths` is a `Partial` merged over the defaults — pass only the keys that
  differ, since a key present with an explicit `undefined` overrides the default *with* `undefined`.

- `resetClear`, `verifyClear` and `emailChangeClear` are caller-supplied lists of paths to `$unset`, deliberately **not**
  derived from the leaf paths the flow reads. A layout that stores the request as one all-or-nothing subdocument —
  `resetPwd: { resetDateReq: Date, resetHash: String }`, both members required whenever the container exists — under
  `validationLevel: 'strict'` / `validationAction: 'error'` rejects a write that unsets a single member, because the
  leftover document fails validation. The only legal cleanup there is `$unset: { resetPwd: '' }`, one container path
  rather than two leaf paths. A flat layout never hits this, so a derived list would look correct and would make the
  strict layout impossible to express.

- Three export keys: `./lib/access/createResetPwdFlow`, `./lib/access/createVerifyEmailFlow` and
  `./lib/access/accessPaths`. 143 → 146.

### Changed

- Every helper under `src/private/lib/access/**` is now `createXxx(model, paths)`, and the three access mutations and the
  Koa router take their collaborators as injected dependencies. Each module still exports a `UserBase`-bound default
  under its original name, built by applying its own factory at module load — there is no second code path, so a
  behaviour change made in one is made in both. Under the default maps, the projection strings the flows build are
  byte-identical to the hand-written ones they replace.
- `assertVerifyEmailAllowed` is built by `createAssertVerifyEmailAllowed({ paths, handleIfHashBad,
  handleIfMoreThan3DaysPassed, handleIfTooMuchRequestsTimes })` and reads the account document through dotted paths
  rather than through the `IVerifyEmailUser` shape. The exported guard keeps its `(user, email, hash) =>
  Promise<ObjectId>` signature and its order of checks.

### Tests

- `src/koa/router/verifyEmail.mts` no longer carries `/* c8 ignore start/stop */`. The block existed because the
  handler's first statement was an ESM live binding sinon cannot replace, so the entire `try` body was dead code in the
  suite while the file still reported 100%. With the collaborators injected, all three paths — activation, rejecting
  guard, failing write — are exercised directly, and the ignore is deleted rather than moved.
- New specs drive both factories end to end against a fake model with a deliberately alien layout (`mail`, `pwd`,
  `profile.fullName`, `resetPwd.*`, `verification.*`, `verified`), asserting the filter, the projection string and the
  exact update document — including that `resetClear: ['resetPwd']` produces `$unset: { resetPwd: '' }` and not two leaf
  unsets.
- 119 → 123 spec files, 682 → 731 tests. Coverage stays 100% on statements, branches, functions and lines, per file.

### Documentation

- New `docs/code/lib-access.md` documents both factories, both path maps key by key, and the `resetClear` rationale. It
  is indexed from `docs/code/README.md`, and `CLAUDE.md` gains the matching `src/lib/access/**` row in its doc map.
- `docs/code/internal.md`, `graphql-mutations.md` and `koa-middleware.md` describe the factory signatures and the
  injected dependencies; `README.md` gains an "Access flows on your own model" section; `REPO.md` lists the new files.

## 5.2.0 — 2026-07-22

Security release. Closes two account-enumeration oracles in the password-reset pair. No signature changes and no
migration, but the observable error behaviour of both mutations changes — see the consumer notes below.

### Security

- `updatePassword` no longer answers `500` when the stored record carries no usable `resetHash`. `getResetPwd` returns
  `resetHash === null` for every account whose `account.resetDateReq` is undefined, which is nearly the entire user
  base at any given moment. Paired with the `403` given to an address that is not registered at all, that made the
  mutation a plain enumeration oracle: unauthenticated, unthrottled, one address per request, and with no timing
  difference to hide behind because neither path reaches bcrypt. Send any hash, read the status code, learn whether the
  address has an account. Both cases — and the `resetDateReq === null` guard next to them — now throw
  `throwForbiddenError()`, identical in status, title and description to the unknown-address answer and to the existing
  hash-mismatch and expired-link answers. The orphan-record signal that used to travel as a `500` now goes to Sentry as
  a `captureMessage`, so a malformed record is still reported, just not to the caller.

  **Consumer note:** do not branch on `500` vs `403` from this mutation. Every pre-write rejection is now `403`; `500`
  means the password write itself failed.

- `resetPwd` no longer throws `429 Too Many Requests` when a reset was already requested less than 10 minutes ago. That
  answer could only ever reach a caller whose address was both registered and mid-reset, while an unknown address got
  `true` — the same oracle in a smaller window. The 10-minute throttle is unchanged and still enforced: no new hash is
  written and no email is sent. Only the disclosure is gone, so a throttled request is now byte-identical to a request
  for an address that does not exist.

  **Consumer note:** a "please wait N minutes" branch in the UI has nothing left to trigger it and should be removed.
  `throwTooManyRequestsError` is still exported and unchanged; it simply has no caller left inside this package.

- `resetPwd` now sends the reset-link email **after** the transaction commits and **without awaiting it**, where it
  used to `await` the send inside the `withTransaction` callback. Removing the 429 alone would have left the same fact
  readable off the clock: awaiting a network round-trip to SocketLabs made the response measurably slower in exactly
  the "registered and not throttled" case. What is left in the awaited path is one extra `updateOne`, about a
  millisecond against internet jitter an order of magnitude larger, and the 10-minute throttle caps an attacker at one
  sample per address, so there is no noise to average away.

  The move fixes two further defects that were not about timing at all:
  - `session.withTransaction` re-runs its callback on a transient error. With the send inside, a retried commit mailed
    the user a second link, and the second `saveResetReq` invalidated the first one they may already have clicked.
  - A SocketLabs outage propagated out of the transaction as a `500` — once more, an answer only a registered address
    could ever receive. The caller now always sees `true`.

  Accepted costs: a delivery failure is reported to Sentry (`captureException`) and nowhere else, and mail in flight is
  lost if the process is killed before the request settles. A synchronous throw on that path, including from the
  `SocketLabsLib` constructor, is caught and reported the same way rather than escaping the resolver.

  **Consumer note:** the hash is committed before the send is attempted, so a failed send still arms the 10-minute
  throttle — the user gets no link and a retry inside the window does nothing. Undoing the write from the failure
  handler was considered and rejected: a rejected promise does not prove non-delivery, and a timeout after SocketLabs
  accepted the message would kill a link already sitting in the user's inbox.

### Fixed

- `updatePassword` sends its "your password was changed" confirmation **after** the transaction commits, not inside the
  `withTransaction` callback. Same retry defect as `resetPwd`: mongoose re-runs the callback on a transient error, so a
  retried commit mailed the user a second notice — indistinguishable, from the user's side, from someone else resetting
  the account again. The send is still `await`ed, unlike `resetPwd`'s: reaching that line requires a valid reset hash,
  so there is no timing oracle to close.

  A delivery failure no longer fails the request either. It used to abort the transaction and answer `500`, rolling
  back the new password and `removeResetReq` with it. Consistent, but it made the mail provider a hard dependency of
  the operation: while SocketLabs was down, no user could complete a password reset at all, however healthy the
  database was. The failure now goes to Sentry and the caller gets `true`, because by then the password really has
  changed.

  Restoring the abort is not available after the move, which is why the failure is swallowed rather than rethrown:
  once the transaction has committed there is nothing to abort. Rethrowing would report `500` for a password that is
  already live, and compensating would mean writing back the previous bcrypt hash, which this flow never reads. Putting
  the send back inside the callback returns both the duplicate notice and the reverse inconsistency — mail delivered,
  commit then fails, user told about a change that never happened. Unlike `resetPwd`'s link, this message carries
  nothing the user needs in order to act.

  **Consumer note:** a `200`/`true` from `updatePassword` no longer implies the confirmation email went out.

### Tests

- `test/graphQL/schema/mutations/updatePassword.spec.mts` and `resetPwd.spec.mts` each gained a test that runs the two
  indistinguishable cases back to back and asserts the answers match, rather than only asserting each one separately.
  A future change that reintroduces a distinct status for the "registered but nothing pending" case fails there.
- `resetPwd`'s "endSession is called in finally" test used to drive the 429 path, which no longer throws. It now makes
  the `saveResetReq` write reject, so the session-leak guard still runs against a real throwing path.
- `resetPwd.spec.mts` pins the detached send from four directions: a send that never settles must not hold up the
  resolver (re-adding the `await` times the test out rather than passing it), a rejected send and a synchronous throw
  must both still answer `true`, and a `withTransaction` stub that runs its callback twice must produce two writes but
  exactly one email.
- `updatePassword.spec.mts` pins the same retry invariant on the confirmation email — callback twice, four writes, one
  email — and that a rejected send still answers `true`.

## 5.1.1 — 2026-07-22

Security release. No API change and no migration: upgrading from 5.1.0 is a drop-in. Two defects the 100% coverage
gate could not see, for the same underlying reason — the specs stubbed the database call, so the test decided the
answer the driver would have given. One projected too few fields, one wrote where it should have no-oped.

### Security

- `emailChangeHashVerify` now projects `account.email.requestTimes`. It was missing from the `.select(...)`, and since
  the query is `.lean()`, a field left out of the projection is simply absent on the returned object — so the
  hash-mismatch path always hit `typeof requestTimes === 'undefined'` and threw `500`. Three consequences, all fixed by
  adding the field:
  - `incReqTimes` was never reached, so the strike counter that `handleIfTooMuchRequestsTimes` uses never advanced. An
    attacker could guess the change-email hash without ever accumulating a strike.
  - `SocketLabsLib.wrongHash` was never sent, so the account owner was never warned that someone was guessing.
  - A wrong hash answered `500` while an unknown address answered `false`, which told an unauthenticated caller that a
    given address had an email change pending.

  The `typeof requestTimes === 'undefined'` guard stays, and is now what it was always meant to be: a defensive branch
  for a stored record that has a hash but no counter.

### Fixed

- `removeResetReq` no longer passes `{ upsert: true }`. Clearing the reset state of an email that matches no document
  did not no-op — MongoDB inserted a row keyed by `login.email`, and because `updateOne` runs no validators that row
  satisfied none of the schema's required fields (`login.password`, `account.email.valid`, `account.registrationDate`),
  leaving a junk user document behind. No caller could reach it today (`updatePassword` only calls it once the reset
  record has been read back), so nothing observable changes; the option was a trap waiting for the next caller. The
  spec now asserts `updateOne` is called with exactly two arguments, so any option object reintroduced later fails
  there.
- `test/graphQL/schema/mutations/emailChangeHashVerify.spec.mts` records the projection handed to `.select(...)` and
  asserts it covers every field the resolver reads. The bug above survived a green 100% gate because the `findOne` stub
  discarded the projection argument and returned a hand-built document that always carried `requestTimes` — the stub
  decided the document's shape, so the document could never disagree with the projection.

## 5.1.0 — 2026-07-22

Security release, and the first one that needs a data migration. Two defects, both in how account state is stored:
the password-reset token shared a field with the email-verification hash, and `account.disabled` was declared as a
string while every consumer treated it as a boolean. Neither is an API change — `IUserBaseSchema.account` only gains
an optional `resetHash` — but **run `scripts/migrate-account-disabled-to-boolean.mjs` before deploying** if the
database was ever written by 5.0.3 or earlier. See "Migration required" below.

### Security

- The password-reset token now lives in its own schema field, `account.resetHash`. It previously shared
  `account.email.hash` with signup activation and email-change, two flows with a different lifetime (3 days vs 60
  minutes), a different throttle (`account.email.requestTimes` vs a 10-minute window) and a different trust domain —
  proving control of an inbox versus authorising a password change. Two consequences, both closed by the split:
  - A hash minted by either flow was accepted by the other. An activation link already sitting in the user's inbox
    could set a new password, and a reset link could validate an email address.
  - `resetPwd` is unauthenticated, so one call for any known address overwrote a pending activation or email-change
    hash and silently broke the link already sent. Every click on the dead link incremented
    `account.email.requestTimes`, and at 5 `handleIfTooMuchRequestsTimes` deletes the account.

  `saveResetReq` writes `account.resetHash`, `removeResetReq` unsets it, and `getResetPwd` projects and reads it. There
  is deliberately no fallback to `account.email.hash` — reading the verification slot is the defect itself.

- `account.disabled` is now `type: Boolean` in `UserBaseSchema` and `UserAdminKoaUtilsSchema`, matching the
  `boolean` both TypeScript interfaces always declared. It was `type: String`, which did not merely mistype the field —
  it inverted it. Mongoose casts on write and on hydrated reads, so a stored boolean `false` came back as the string
  `'false'`, which is truthy, and every consumer tests the flag with a bare `if (account.disabled)`. `infoUserForLogin`
  and `infoUserAdminForLogin` read with `.exec()`, so `_finalizeLoginCheck` refused login with `403` and sent an
  "account disabled" email to a user explicitly marked **not** disabled. Writing `false` back through Mongoose stored
  the string too, so the flag could not be cleared through the models at all — only an absent field behaved. The
  library never writes `disabled` itself, which is why this stayed latent: operators only ever wrote `true`.

### Changed

- **Breaking for in-flight resets.** Reset links issued before the upgrade point at a hash stored in
  `account.email.hash`, which the new `getResetPwd` does not read; they fail with a 500 and the user must request a new
  one. The window is bounded by the 60-minute reset expiry, so it closes an hour after deploy. Rows carrying a stale
  `account.email.hash` from a reset need no migration: the verification flows overwrite that field on their next
  request.
- `IUserBaseSchema.account` gains `resetHash?: string`. Additive — consumers constructing the object literally are
  unaffected.

### Migration required

Applies to anyone upgrading from **5.0.3 or earlier** — every version up to and including `v5.0.3` declared
`account.disabled` as `{ type: String }`, so any database those versions wrote can hold `'true'`/`'false'` strings in
that field. A database only ever written by a fixed version needs nothing; running the script anyway is safe and
idempotent, since it only touches fields whose stored `$type` is `string`.

- **`scripts/migrate-account-disabled-to-boolean.mjs` — run once per database before deploying.** The schema change
  above repairs hydrated reads, not stored data, and `.lean()` readers (`userData4VerifyEmail`,
  `emailChangeHashVerify`) bypass Mongoose casting entirely: on un-migrated rows they still see `'false'` and still
  block the account. The code reads these flags raw and deliberately does not coerce, so the migration is the fix.

  ```
  MONGO_URI='mongodb://user:pass@host:27017/dbname' node scripts/migrate-account-disabled-to-boolean.mjs
  MONGO_URI='...' node scripts/migrate-account-disabled-to-boolean.mjs --apply
  ```

  Dry run by default — it reports what it would change and writes nothing. `--apply` performs the update, `--db=<name>`
  supplies the database when the URI carries none, `--collections=user,userAdmin` narrows the targets (that pair is the
  default). `MONGO_URI` is mandatory; the script refuses to guess a connection string. It covers `account.disabled` and
  `account.deleted` in both collections, and requires no install — `mongodb` ships with the `mongoose` peer.

  Mapping: `'true'` → `true`, `'false'` → `false` (both case-insensitive, trimmed), `''` → field removed, already-boolean
  → untouched. **Any other string is left alone and reported by `_id`**, and the run exits with code `2` — a value
  nobody planned for is not something a migration should guess at. Resolve those rows by hand and re-run. Re-runs are
  idempotent. Take a backup first: this edits account access flags.

## 5.0.3 — 2026-07-22

Security release. Upgrade from 5.0.2 or earlier: every version up to and including 5.0.2 allows a password reset to be
completed without the reset hash, under a state an unauthenticated caller can help bring about. No API change.

### Security

- `getResetPwd` no longer coerces a missing reset hash into a string. It built its return value with
  `'' + account.email.hash`, so an absent hash became the literal nine-character string `"undefined"`. That value is not
  `null`, so it cleared `updatePassword`'s guard, and it then compared equal to a caller sending that same literal as
  the `hash` argument — completing a password reset with no secret at all, only the victim's email address and the
  60-minute window. The state is reachable rather than theoretical: `account.email.hash` is a slot shared with the
  email-verification and email-change flows, and `enableEmailAccess` / `confirmNewEmail` both clear it without touching
  `account.resetDateReq`. Since `resetPwd` is unauthenticated and plants `resetDateReq` for any known address, an
  attacker could open the window themselves and wait for the victim to complete a verification. `resetHash` is now
  populated only when the stored value is a string, and fails closed to `null` (a 500) otherwise.

### Fixed

- `yarn upload` now runs `npm publish --registry=https://registry.npmjs.org/`. Yarn 1 exports the registry from `.yarnrc`
  to child processes as `npm_config_registry`, so the previous bare `npm publish` targeted the maintainer's local
  Verdaccio mirror rather than npmjs whenever it was invoked through yarn. On the maintainer machine that surfaced as
  `ENEEDAUTH` against `yarnproxy.gio.lan` and published nothing; on a machine authenticated to the mirror it would have
  published there silently, leaving npmjs without the release. npm ranks CLI flags above environment variables, so the
  explicit `--registry` wins. Repository tooling only — the published package is unaffected.

## 5.0.2 — 2026-07-22

Single source fix, no API change. `dist` output differs from 5.0.1, so consumers should upgrade — the bug below leaves a
live reset hash in the field the email-verification chain reads.

### Fixed

- `removeResetReq` now `$unset`s `account.email.hash` instead of `account.resetHash`. The latter exists in neither
  `UserBaseSchema` nor `saveResetReq` — which writes the reset hash to `account.email.hash` — so the `$unset` silently
  matched nothing and the hash outlived the reset it belonged to. The password-reset flow itself was unaffected, since
  `getResetPwd` only returns `resetHash` when `account.resetDateReq` is set and that field *was* cleared. The leak
  reached the email-verification chain instead: `userData4VerifyEmail` reads the same `account.email.hash`, so
  `handleIfHashBad` compared incoming verification links against a stale but live reset hash. The spec now pins the
  `$unset` paths against the `$set` paths of `saveResetReq`, so the two can no longer drift apart.

## 5.0.1 — 2026-07-21

Repository tooling only. No source change, so the published package is identical to 5.0.0 — `files: ["dist"]` keeps every
file below out of the npm tarball.

### Added

- `yarn.lock` is pinned to `https://registry.npmjs.org/` by a git clean/smudge filter, so a plain clone installs with no
  extra setup. Maintainers installing through a private npm mirror previously committed that host into every `resolved`
  entry, because Yarn 1 records absolute tarball URLs — clones without access to the mirror could not `yarn install`.
  `clean` rewrites the mirror to the public registry on the way into the index, `smudge` reverses it on checkout. The
  filter *definition* lives in `.git/config`, so clones that never configure it simply get the public URLs. Because
  `clean` also runs for `git diff` and `git status`, the host difference never surfaces as a modification. Override the
  mirror per machine with `YARN_PROXY_REGISTRY`. Integrity hashes are unaffected — the mirror serves byte-identical
  upstream tarballs, only the URL differs. Published tarballs were never affected either way.
- `.githooks/pre-commit` gains a lockfile backstop for clones where the filter was never configured: it reads
  `:yarn.lock` from the index and rejects any `resolved` host other than `registry.npmjs.org`. It inspects the index
  unconditionally rather than gating on the staged diff, since a tainted blob matching `HEAD` produces no diff at all.
- `.githooks/commit-msg` enforces conventional commits: types `feat|fix|chore|docs|refactor|ci` only, subject capped at
  72 characters, body at 10 lines wrapped to 72. Merge and revert commits bypass the format check. The hook also rejects
  AI-attribution words, so no such trailer is appended in this repo.
- `mocha-skill` agent skill, vendored from `lambdatest/agent-skills` and pinned in `skills-lock.json`. Generates Mocha +
  Chai + sinon tests, matching the runner this repo already uses.

### Documentation

- `README.md` gains a "Registry" section describing the lockfile filter for anyone installing through a private mirror.
- `CLAUDE.md` records the enforced commit rules verbatim. The previous "subject ≤ ~50 chars" line was a soft convention
  with nothing checking it; 50 is now stated as the target and 72 as the hard limit.

## 5.0.0 — 2026-07-21

### Changed

- **BREAKING** — all consumer-visible strings are now English. GraphQL validation error messages, transactional email
  subjects and bodies, and the `emailChangeHashVerify` mutation description (surfaced through introspection) were Italian.
  Consumers matching on literal strings such as `"L'email non puo essere vuota"` or `"La password e troppo corta"` must
  switch to the English text, or better, to the HTTP status. End users receive email in English from this version on.
- **BREAKING** — `sendConfermaResetPwdHash` and `sendOTP` no longer carry hard-coded brand copy. Both were branded
  `Polis24`, then the neutral placeholder `YourCompany`; both now use the configured `platformName` (`PLATFORM_NAME`),
  like every other method on the class. Consumers who left `PLATFORM_NAME` unset will see `undefined` in those subjects
  and bodies where they previously saw a literal placeholder.
- **BREAKING** — Italian identifiers removed from the public API. `sendConfermaResetPwd` → `sendResetPwdConfirmation`,
  `sendConfermaResetPwdHash` → `sendResetPwdConfirmationHash`, `sendEmailPostSegnalato` → `sendEmailPostReported`
  (matching the name already used by the commented-out variant in the same file). The module-internal `IInfoUtente` is
  now `IUserInfo`, and the `idUtente` / `infoUtente` parameters are `userId` / `userInfo`.
- **BREAKING** — the `package.json` export key `./email/SocketlabsLib` is corrected to `./email/SocketLabsLib`, matching
  the source filename and the exported class. The old lower-case `l` spelling no longer resolves.
- **BREAKING** — `sendOTP` returns `Promise<boolean>` instead of `Promise<string | null>`, and
  `sendResetPwdConfirmationHash` returns `Promise<boolean>` instead of `Promise<boolean | null>`. See "Fixed" below —
  the old return types described values neither function could produce.

### Fixed

- `package.json` export subpaths `./graphQL/schema/status` and `./files/validateJpgPngMimeType` pointed at `dist` files no
  source ever emitted, so both threw `ERR_PACKAGE_PATH_NOT_EXPORTED`. Repointed at real build output.
- **The subscription-activation link was broken.** `sendSubscriptionEmail` built its URL as
  `` `${this.linkBase}'/x/emailVerify` `` — a stray apostrophe inside the template literal — so every recipient got a
  dead link to `https://host.example'/x/emailVerify`. The same method's subject carried a stray trailing `}`
  (`Activate your Foo account}`).
- **`sendEmailChangeVerify` shipped raw source syntax to recipients.** Its HTML body was a template literal still
  containing `" +` and a `'` left over from a string-concatenation rewrite, so the email rendered
  `…sign in with.<br><br>" + 'You can confirm the registration…`.
- `sendResetPwdConfirmationHash` built a `subject` local, used it for the HTML `<title>`, then passed a **different**
  literal to the send call — so the message header and the subject line disagreed. One subject is now used for both.
- `sendOTP` set `ret = null` on the success path *and* in the `catch`, so it always returned `null` and no caller could
  distinguish a sent OTP from a failed one. Both methods now return the `sendTemplate` boolean, or `false` when the
  client throws synchronously. This removes the `/* c8 ignore */` that documented the dead branch.
- The fallback HTML header declared `<html lang="it">` while all copy is English since 4.0.1.
- **BREAKING** — `sendEmailPostReported` sent every report notification to a hard-coded `dummy@example.com`. It now
  addresses `process.env.DEV_TEAM_EMAIL`, the recipient `alertDevTeam` already uses. Consumers relying on the old
  address received nothing useful; consumers with `DEV_TEAM_EMAIL` unset will send to the string `'undefined'`, the same
  failure mode `alertDevTeam` has always had.

### Added

- Four missing export keys for symbols that were already public: `./graphQL/status`, `./files/validatePdfExtension`,
  `./koa/IKoaError`, `./graphQL/schema/context/IContextKoaErrorHandler`. 139 → 143 keys, all verified to resolve.

### Documentation

- 52 verified doc/code mismatches fixed across a 23-target audit. `REPO.md` claimed the repo ships no tests;
  `lib-utilities.md` still described `randomString` / `getRandomArbitrary` as `Math.random()`-based, i.e. it documented
  the exact weakness the 4.0.0 CSPRNG rewrite removes; `internal.md` described the pre-refactor verify-email guard chain
  and claimed `setLastLoginSQL` interpolates into SQL; six places said `[Validator]` Mongo errors map to 422 (they map
  to 400).
- `CLAUDE.md` gains a "Documentation — keep in sync with code" section with an `src`-path → doc-file map.

### Tests

- Test tree now genuinely mirrors `src/`: ~20 modules had no spec of their own and were only exercised transitively.
  Adds dedicated specs for the private login helpers, the access/db writers, `encryptPassword` and the Redis boolean
  codecs; splits the flat `models.spec.mts` into per-model files. 99 → 118 spec files, 616 → 653 tests. Coverage stays
  100% on all four metrics, per file.
- The email specs asserted only return values, never message content — which is why the broken activation URL, the stray
  `}` and the leaked `" +` survived a 100%-covered suite. A `sentMessage()` helper now reads the `BasicMessage` handed to
  `client.send()`, and subject/textBody/htmlBody are asserted for every bug fixed above. 653 → 657 tests.

## 4.0.1 — 2026-07-20

### Security

- **Introspection bypass when `INTROSPECTION_CODE` is unset.** The three authenticated middlewares compared the
  client-supplied `x-introspectioncode` header against `` `${process.env.INTROSPECTION_CODE}` ``. That template literal
  coerces an unset variable to the string `'undefined'`, so a client sending `x-introspectioncode: undefined` satisfied
  the check with no secret at all. Worst case is `authenticatedResourceHandler`: reaching the comparison needs only a
  self-generated v4 uuid, so an unauthenticated caller could walk past the expired/deleted-token rejection and reach
  `next()` with `ctx.state.user` never set — consumers whose routes treat "the middleware did not throw" as authorization
  served those requests. All three now call `verifyIntrospectionCode`, which returns `false` when the variable is unset or
  empty and otherwise compares with `timingSafeEqual`, on byte lengths rather than character lengths.
  Consumers with `INTROSPECTION_CODE` set see no behaviour change. Consumers who left it unset lose an undocumented
  anonymous bypass.

### Changed

- Formatting drift in `verifyEmail.mts` (import order) and `assertVerifyEmailAllowed.mts` (signature on one line) brought
  back in line with `yarn lint`. No behaviour change.

## 4.0.0 — 2026-07-20

### Security

- **Password-reset and email-confirmation hashes are now generated with a CSPRNG.** `StringLib.randomString` used
  `Math.random()` — V8's xorshift128+, whose internal state is recoverable from a modest number of observed outputs. It
  is the generator behind the password-reset hash (`resetPwd`), the signup email-confirmation hash (`registerNewUser` via
  `emailHash`) and the email-change hash (`setEmailHash`). Attack: request a reset for an account you control, read your
  own hash, recover the generator state, predict the next issued hash, trigger a reset for the victim and use it. The
  50-character length gave no protection — entropy is bounded by the generator, not the output length.
  **Deployed consumers are issuing predictable reset tokens until they upgrade.**
  Now `crypto.randomBytes` over a 32-character alphabet (5 bits/char, 250 bits for a 50-char hash; `256 % 32 === 0`, so
  no modulo bias). The alphabet narrows from 36 to 32 symbols but stays a subset of `[0-9a-z]`; existing stored hashes are
  unaffected, they are only ever compared for equality.
- `StringLib.getRandomArbitrary` moved off `Math.random()` to `crypto.randomInt` — it backs `getRandomOTP`, and a
  predictable one-time password defeats the point of one.
- **Open-redirect guard strength is now pinned by tests, not by a pattern.** The semgrep sanitizer accepted any
  `if (re.test(x))` / `if (x.startsWith(p))` / `if (x === lit)` guard with the regex left unconstrained. Demonstrated, not
  theorised: replacing the guard in `koa/router/verifyEmail.mts` with `link.startsWith('/')` passed both the scan and the
  full suite while accepting `//evil.com`.
- **Path traversal in the move helpers.** `moveImageFile` and `moveFileStaticDomain` interpolated `folder` /
  `secondFolder` straight into the destination directory and `moveTempFile` joined `destFilename` onto it, so a `..`
  component escaped `UPLOAD_IMG_DIRECTORY_URL` / `STATIC_FOLDER`. `assertNoTraversal` rejects a literal `..` component
  while still allowing separators, so a legitimate `2026/07` keeps working (`path.basename()` would silently rewrite it
  to `07`). `sourceFilePath` and `destinationDir` are left unchecked on purpose — operating on the given path is those
  functions' contract.
- **Logout deleted the wrong Redis keys.** `logout` re-added the `refresh:` / `access:` prefix to tokens that already
  carried it, deleting `${REDIS_KEY}refresh:refresh:<uuid>` — a key never written. `del()` on a missing key returns 0 and
  the resolver swallows errors, so the refresh session silently survived logout. Keys now go through
  `buildPrefixedRedisKey`, which is idempotent, so consumers wiring `ctx.state.user` with a bare uuid keep working.
- The access-token suffix is now validated against the v4 uuid shape `generateAccessToken` produces — rejected with 499
  in `authenticatedResourceHandler`, ignored in `authenticatedLogoutHandler` where the access token stays optional.

### Changed

- **BREAKING** — `storeUploadAsTemp` now **rejects** on an oversize upload or a stream failure. It previously resolved in
  both cases, returning an `IStoreFile` whose `filePath` had just been deleted, so callers received a success and a dead
  path. `'close'` is now the single settle point; failure paths only record the cause and stop the stream. The real
  underlying error is propagated instead of a blanket `'File size exceeds the limit.'`, and the oversize message no longer
  interpolates `{maxFileSize}` without a `$` or calls bytes MB.
  Cleanup is now uniformly fire-and-forget, so the `Sentry.captureException` previously raised when the unlink itself
  failed is gone.
- **BREAKING (additive)** — `scanVirus` now returns `{ isInfected, viruses, alerted, scanned }` instead of `undefined`.
  Callers ignoring the result are unaffected. `scanned: false` means the scan did not complete — treat it as **unknown,
  not clean**. `scanVirus` still never throws on detection: blocking remains the caller's decision.
- `handleIfHashBad` takes a single options object instead of 5 positional parameters. It lives in `src/private/**` and has
  no `exports` entry, so the signature change cannot reach consumers.

### Added

- `lib/isSafeRedirectTarget` — the vetted redirect allowlist guard, extracted so its strength is pinned by tests rather
  than by a semgrep pattern that cannot evaluate what a regex admits. The spec asserts the concrete attack strings:
  protocol-relative, absolute http(s), backslash-prefixed, `javascript:`, lookalike prefixes, bare prefix, relative,
  empty, newline-smuggled, query/fragment delimiters.
- `isSessionBlocked` gains its `package.json` `exports` entry — it shipped in `dist` but consumers could not import it.
- `.github/workflows/semgrep.yml` — until now semgrep ran in no CI workflow at all. The canary job runs **first** and
  gates the scan: a rule that has been narrowed, typo'd or broken by an upgrade reports "0 findings" exactly like a clean
  codebase does. Image pinned to `1.169.0` in CI, `SEMGREP_IMAGE` overridable locally.
- `scripts/semgrep-canaries/` and `yarn semgrep:canary` — three buckets (must-fire, must-not-fire, known-gap). `known-gap`
  fixtures are asserted silent as a tripwire, so a documented blind spot is never recorded as intended behaviour and a
  coverage improvement fails the run until the list is updated.
- `koa-utils.nosql-injection.mass-assignment-update-doc` — the three existing NoSQL rules inspected only the filter
  argument, leaving the update document (`role`, `isAdmin`, `account.email.valid`) uncovered.
- Rule flagging non-exported helpers that hand a parameter to `fs` unsanitized — Semgrep OSS has no interprocedural taint
  and `--pro` refuses to run unlicensed, so the rule asks a question answerable inside one function. Flags a shape, not a
  proven flow: severity `WARNING`, confidence `LOW`.
- ESLint size/complexity budget (`max-lines`, `max-lines-per-function`, `max-params`, `max-depth`, `complexity`) for
  `src/**/*.mts` and `test/`, registered at `warn`.

### Fixed

- **The verify-email guard chain was untestable and hid six lethal defects.** `routerVerifyEmail`'s only entry point is a
  DB read that cannot be stubbed under the tsx loader, so the whole try-body was dead code under a `c8 ignore`. Each of
  these was verified green against the full suite beforehand: deleting the `handleIfAccountDisabled` call, negating the
  deleted flag (healthy accounts blocked, deleted ones let through), comparing the URL hash against **itself** (any hash
  validates any account), hard-coding `requestTimes` to 0 (lockout permanently disabled), dropping the `await` on the hash
  check, and moving `enableEmailAccess` ahead of the remaining guards. The chain now lives in
  `private/lib/access/assertVerifyEmailAllowed.mts`, which returns the id to enable and deliberately does **not** enable
  the account — the irreversible side effect cannot be reordered ahead of a guard by construction.
- `reEncodeToJpeg('x.jpeg')` and `reEncodeToPng('x.png')` always threw `Error('Error processing the image')`. sharp
  refuses to use one file as both input and output, and `reEncode` built `finalFilepath` by swapping the extension, so
  when the source already carried the target one the paths were identical. The source is now read into a Buffer first —
  a buffer input has no path to collide with.
- `reEncode` decides whether to delete the original by comparing **paths**, not extensions. With the buffer fix in place
  the old check would have deleted the file it had just written whenever `filePath` carried no extension. Side effect: a
  case-mismatched extension (`.JPEG` → `jpeg`) now removes the original instead of leaving a stale duplicate.
- Stale semgrep rule metadata: the SQL rule asserted a "confirmed live finding" at `setLastLoginSQL.mts:18` long after
  that line became a parameterized query; the redis rule cited the wrong line and omitted a second instance. Frozen canary
  counts are removed from the yml entirely — they live in the runner's output, which cannot go stale.
- Semgrep rule coverage: header sources matched by accessor shape instead of a two-name allowlist, `ctx.cookies.get()`
  added, open-redirect gains header/cookie sources, `fs` sinks extended to `copy`/`rename`/`appendFile`/`outputFile`/
  `rm`/`readdir` and namespaced `fs.createWriteStream` / `fs.createReadStream`, SQL source covers plain concatenation.
- NoSQL rules match a filter built in a local variable (`const f = {[k]: v}; findOne(f)`), not only an inline object
  literal at the call site.
- Path-traversal rule scoped to reachability instead of "any function parameter is a source", which was tautological for a
  filesystem utility library and produced 7 permanently-accepted findings.
- `cloc`/`scc` exclude lists named `.hg`, a Mercurial directory this repo never had, while `.git` was left to be walked.

### Tests

- **`src/private/**` is now covered and measured.** `.c8rc.json` excluded `dist/private/**`, hiding 37 files including
  the whole email-verification and account-access chain — inverting the check in `handleIfAccountDisabled` left the suite
  reporting a clean 100%. 19 new specs, exclusion dropped, 94.85% → 100%.
- Hard 100% coverage gate enforced locally, per file: `.c8rc.json` `check-coverage`/`per-file` with all four metrics at
  100, plus `.githooks/pre-commit` running `yarn test:coverage` on commits touching `src/`, `test/`, `package.json`,
  `.c8rc.json`, `.mocharc.json` or `tsconfig*.json`. Docs-only commits skip it. `yarn hooks:install` wires
  `core.hooksPath`, invoked from `prepare`.
- Mutation testing: 30 semantic mutations applied one at a time; 24 survived a green suite. Closed across several commits —
  refresh TTLs matched to their own key (swapping them gave the access token a 90-day lifetime), the rotated cookie
  **value** asserted (sinon matches on an argument prefix, so the value was never inspected), `ctx.state.user.id` read
  back in both authenticated middlewares (replacing it with a fresh ObjectId passed), `SALT_ROUNDS=14` asserted from the
  hash's cost factor, `endSession` asserted on the success path of six resolvers (moving it from `finally` to `catch`
  leaked a `ClientSession` on every successful call), the MIME allowlists driven with real-but-disallowed types instead of
  undetectable plaintext, the `|| ''` access-token fallback in logout exercised with the property absent, and the `await`
  on the old refresh-key deletion pinned (dropping it left the rotated-out key alive — session fixation).
- `extractBearerAccessToken`'s `Bearer access:` prefix check is pinned with a realistic token. The existing test named
  "ignores an authorization header that is not prefixed Bearer access:" used a fixture that is not a v4 uuid, so the uuid
  check rejected it either way — removing the prefix check kept all 579 tests green. A client sending
  `Bearer refresh:<valid uuid>` could read refresh entries through the access branch.

### Documentation

- All Italian comments in `src/` and `test/` translated to English, including text and identifiers inside commented-out
  code. Verified by parsing each file before and after with the TypeScript compiler and re-printing with `removeComments`:
  all 22 files produce byte-identical output. Commented-out `console.debug` lines are translated, not removed.

## 3.8.3 — 2026-07-19

### Security

- `authenticatedLogoutHandler` built the Redis key straight from the raw `Authorization` header. Unlike
  `authenticatedResourceHandler` it never checked the `Bearer access:` prefix, so a client controlled the whole key and
  could reach `refresh:` entries through the access branch. The access token is optional here, so a malformed one is now
  ignored rather than rejected — no new error path for existing clients.
- `setLastLoginSQL` interpolated `id` and the timestamp into the SQL string. Switched to sequelize `replacements`,
  matching `infoUserForLoginSQL`.

### Added

- Semgrep SAST for the Koa → Mongo/Redis/SQL injection surface (`.semgrep/koa-utils.yml`, 7 rules). Qodana ships no JS/TS
  taint analysis (JVM/PHP only) and gitnexus `--pdg` recognises no Koa taint sources, so that surface had no static
  coverage at all. Semgrep 1.169.0 cannot select `.mts` files, so `scripts/semgrep.sh` mirrors `src/**/*.mts` into a temp
  shadow tree as `**/*.ts` with byte-identical content (line numbers map 1:1) and rewrites the extension back in the
  output. Not wired into CI at this version.
- `pdg: true` pinned in `.gitnexusrc` so a plain `gitnexus analyze` keeps the PDG layer.

### Fixed

- `scripts/semgrep.sh` never passed `--error`. `semgrep scan` exits 0 even when reporting blocking ERROR-severity
  findings, so a clean scan and a scan full of criticals were indistinguishable to any caller.

## 3.8.2 — 2026-07-10

### Added

- `CheckModuleLicenses` enabled in Qodana. It ships `enabledByDefault=false`, so it needs an explicit include.
  `CheckThirdPartySoftwareList` is left off on purpose: it reports High until a generated licenses list is committed,
  which would trip `failureConditions.severityThresholds.high: 0`. `raiseLicenseProblems` is unset, keeping license
  findings report-only.

### Documentation

- `docs/code/` reference pages added.

## 3.8.1 — 2026-07-10

### Changed

- `throwMongoDBErrors` return type is now `never` — it always throws.
- `qodana.yaml` gains `failureConditions.severityThresholds` with `critical: 0` and `high: 0`.

## 3.8.0 — 2026-07-10

### Fixed

- `RedisDisconnect` calls `redisClient.close()` instead of the removed `quit()`.
- `tsconfig.build-tests.json` repaired so the test build runs again.

