# GraphQL — Mutations (Auth & Account)

This section documents the auth-flow GraphQL mutation objects shipped by `@axiumine/koa-utils`: sign-up, the three login variants, logout, refresh, password reset/change, and email-change hash verification. Every export here is a plain object of shape `{ description, type, args?, resolve }` meant to be dropped straight into a `graphql`/`graphql-http` schema's `Mutation` fields. Most of them open a `mongoose.startSession()` + `session.withTransaction(...)` block and funnel every caught error through `tryCatchRethrow`, which maps MongoDB duplicate-key errors to `409 Conflict`, `[Validator]`-prefixed messages to `400 Bad Request`, re-throws any other `GraphQLError` with its own `extensions.http.status`, and reports anything else to Sentry before throwing a generic `500 Internal Server Error`. `logout`, `refresh` and `emailChangeHashVerify` are the exceptions — they do not use a mongoose transaction at all. Session tokens (access/refresh) are opaque `uuid` strings stored in Redis under `${process.env.REDIS_KEY}access:<uuid>` / `${process.env.REDIS_KEY}refresh:<uuid>`, and the refresh token is always carried in an `httpOnly`, `sameSite:Strict`, `secure:false` cookie (`secure` is intentionally left off here — TLS termination and the `secure` flag are applied at the Nginx layer).

Each module also exports the interface describing its `resolve` arguments — `ISignUpArgs`, `ILoginRemembermeArgs`, `ILogin4EverArgs`, `ILoginAdminArgs`, `IResetPwdArgs`, `IUpdatePasswordArgs`, `IEmailChangeHashVerifyArgs`. They were module-private until they had to be named: a consumer that re-exports a mutation — `export const fields = { signUp, resetPwd }`, or `export const resetPwd = createResetPwdFlow({ model }).resetPwd` — makes TypeScript write the resolver's inferred type into its own `.d.ts`, and an argument type it cannot name fails declaration emit with `TS4023: … has or is using name 'IArgs' from external module … but cannot be named`. Annotating the consumer-side export with `TResetPwdMutation` also works and stays valid; exporting the argument types removes the need. They were named `IArgs` in every module before this change, so an import of the old name has to be updated — nothing could have imported it, since it was not exported.

## `signUp`

**Import:** `import { signUp } from '@axiumine/koa-utils/graphQL/schema/mutations/signUp'`

**Signature:**
```ts
export interface ISignUpArgs {
	email: string
	password: string
}

export const signUp = {
	description: 'Sign Up',
	type: new GraphQLNonNull(GraphQLBoolean),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) }
	},
	async resolve(_: unknown, args: ISignUpArgs): Promise<boolean>
}
```

Registers a new user account. Normalizes the email (`toLowerCase().trim()`), validates it with `checkEmailLen` (empty, over 255 characters, unpaired UTF-16 surrogate), then with a syntax check, then the password with `checkPwdLen`. The syntax check (private helper `checkEmailSyntax`, not exported) accepts `local@domain` with exactly one `@`, both parts non-empty, and no whitespace, control character, `,`, `;`, `<` or `>` in either; it is not RFC 5322, so `a#b@x.com`, `john+tag@x.com` and `root@localhost` pass and `john.gmail.com`, `a b@x.com` and `a@b.com,c@d.com` are refused with a 400 before a session is opened or a password is hashed. Then it checks `APP_DOMAIN` (private `isAppLinkBaseUsable()`): when it is not an absolute `http(s)` URL (unset, empty, no scheme, a `javascript:` URL, a user name or password in it), no link this deployment mails can ever work, so `signUp` refuses with `500 Internal Server Error` before a session opens. Nothing is written, no password is hashed, no mail is sent. Sentry gets the fixed text `[signUp] APP_DOMAIN is not an absolute http(s) URL: sign-up refused before any write`, never the value, which can hold credentials. The check runs after the password check, so a short password still answers 400. A consumer spec that calls `signUp` with a stubbed `sendEmailVerify` must set `APP_DOMAIN` to an absolute `http(s)` URL, or it now gets this 500. Then it runs inside a `mongoose.startSession()` transaction. It reads the row of the address with a private lean reader (`readSignUpState`: `account.email.valid`, `account.disabled` and `account.deleted`, raw). The public `userExist` is unchanged and no longer used by `signUp`. If a row exists, **`signUp` writes nothing, whatever the row is**: it never changes a row, never re-issues a link and never touches the password stored for the address, because anybody can name an address. The callback only records which notice to send and returns, and `signUp` answers `409 Conflict` for every taken address alike. One notice is sent **after** the transaction has ended and the session is closed, so a slow provider holds no session: a row that is verified, or has `disabled` or `deleted` truthy, gets the "account already valid" notice (`defaultVerifyEmailMailer.emailAlreadyValid(uEmail)`); a row that is not verified and not flagged gets the "registration not completed" notice (`defaultVerifyEmailMailer.registrationPending(uEmail)`): somebody tried to register the address again, it is not confirmed yet, and the way to finish is the password reset of the site, which also confirms the address. That mail never mentions the activation link. A mailer without the optional `registrationPending` member gets the older "already valid" notice instead. The send is inside a try/catch: a mailer that rejects or throws is reported to Sentry only, and never turns the 409 into a 500. Both the notice and the 409 happen, by design, as a privacy/timing trade-off (do not remove either side). Each notice goes through the process-wide debounce of the verify-email chain (one mail per address per 15 minutes per kind, key `emailAlreadyValid:<address>` or `registrationPending:<address>` with the address lower-cased and trimmed as above; the first is the key the verify-email guards use, so `signUp` and the activation route share one window per address; see [`lib-access.md`](./lib-access.md)), so an unauthenticated caller who repeats `signUp` for a registered address cannot make the platform mail its owner once per request; the 409 is thrown on every call, mailed or not. If the transaction callback runs again after a write conflict, its single outcome slot (`attempt.outcome`) is assigned on every completing path of the callback, so a retry that finds the row (or no row) overwrites what an earlier run decided; a variable added later needs an explicit reset at the top. If the user does not exist, `registerNewUser(uEmail, password, session)` creates the Mongo document (`account.email.valid = false`, the digest of a fresh activation token in `account.email.hash`) and returns the raw token, which goes into the mail and is stored nowhere. The verification link is sent **after** the transaction has committed, by `SocketLabsLib.sendEmailVerify(uEmail, hashConfirmEmail)`: sent inside the callback, a transient commit error made the driver re-run it and mail a second link with a new hash, of which only the last was valid. If that send resolves `false` or rejects (`SocketLabsLib` resolves `false` on a transport failure), the failure is reported to Sentry (`[signUp] verification mail not sent`, or the exception) and `signUp` still answers `true`: the unverified account stays committed and no error is raised. What a failed verification mail should do to the account (roll it back, or let the user ask for a new link) is not decided. **The way back for a user whose activation mail never came is the password reset**: the next `signUp` for the address answers 409 and mails the "registration not completed" notice, which names it, and the reset confirms the address as it sets a password. Any error from the transaction is passed to `tryCatchRethrow`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | New account's email; normalized to lower-case/trimmed before validation |
| password | `String!` | Plaintext password; hashed downstream by `registerNewUser` (bcrypt, `SALT_ROUNDS=14`) |

**Returns:** `Boolean!` — always `true` on success (resolver only returns after the transaction commits without error). `true` does not prove the verification mail was delivered: see above.

**Throws:**
- `400 Bad Request` — `checkEmailLen` failure (`Email cannot be empty`, `Email cannot exceed 255 characters`, `Email contains invalid characters`), syntax failure (`Email format is invalid`), `checkPwdLen` failure, or a Mongo `[Validator]`-prefixed error remapped by `tryCatchRethrow`.
- `409 Conflict` — email already registered, whatever the row is (`throwConflictError` → `throwAlreadyTakenError`), or a Mongo duplicate-key error remapped by `tryCatchRethrow`.
- `500 Internal Server Error` — `APP_DOMAIN` is not an absolute `http(s)` URL (before any write), or any other uncaught error (reported to Sentry inside `tryCatchRethrow`).

**Notes:** Runs in a `mongoose.startSession()` transaction; `session.endSession()` always runs in `finally`. The verification mail and the notice of a taken address are awaited after the session has ended, so the response still waits for the send.

## `loginRememberme`

**Import:** `import { loginRememberme } from '@axiumine/koa-utils/graphQL/schema/mutations/loginRememberme'`

**Signature:**
```ts
export interface ILoginRemembermeArgs {
	email: string
	password: string
	rememberMe: boolean
}

export const loginRememberme = {
	description: 'login in platform with remember me flag',
	type: new GraphQLNonNull(LoginType),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) },
		rememberMe: { type: new GraphQLNonNull(GraphQLBoolean) }
	},
	async resolve(_: unknown, args: ILoginRemembermeArgs, ctx: IContextLogin): Promise<{ accessToken: string }>
}
```

Logs a normal (non-admin) user in, honoring a `rememberMe` flag. Normalizes/validates email and password, then inside a transaction calls `checkUserLoginAuthorization(uEmail, password, session)` — which looks the user up (`infoUserForLogin`, throws `401` if no such email) and validates the account (`_finalizeLoginCheck`: throws `403` if the email is unverified, the password does not match, the account is `deleted`, or the account is `disabled` — sending an "account disabled" notice for the last case). On success it reads the user's mark with `ensureLoginStamp(user.userId)` (`ensureUserStamp` under a 3000 ms deadline: one `MULTI` of `SETNX`, `EXPIRE` and `GET` on the user's mark key, see [the per-user mark](./lib-utilities.md#session-revocation-the-per-user-mark)), then calls `updateLoginStatsRememberme(user.userId, user.lastLogin, rememberMe, session)`, and the transaction commits. The order matters: the mark is read after the credentials, so an unauthenticated caller cannot cause a Redis write, and before the `lastLogin` write, so that the write lock of the user document is not held during the Redis call. The `lastLogin` write, which follows the credential read in the same transaction, conflicts with the write a concurrent password reset makes to the same user document, so a login that checked the old password aborts and is run again against the new one, instead of committing next to the reset with a mark the reset replaces. The conflict comes from that write and holds wherever the mark is read inside the transaction; a mark read after the commit would reopen the hole. Only after the commit, still inside the `try`, it calls `issueLoginSession(ctx, userId, stamp)`, which generates a fresh `accessToken`/`refreshToken` (uuid v4 each) and an `accessTokenExpiry()` (a **30–90 minute jitter**, in seconds — never a constant), stores the session via `setRedisLoginSession(userId, { accessToken, accTokenExp, refreshToken, stamp })` (both hashes carry the `stamp` field), and sets the refresh cookie via `setLoginCookies(ctx, refreshToken)`. The transaction callback holds only the checks, the read of the mark and the stats update, because the MongoDB driver runs it again when the commit fails with a `TransientTransactionError`: a Redis session write or a cookie inside it would mint one token pair and one `Set-Cookie` header per run and leave the earlier Redis keys behind. Each run reads the mark again, and the stamp of the last run is the one the session gets. The session is never stamped with a mark read after the commit: a revoke that landed in between leaves it with the older mark, dead at its first use. A commit that fails for good therefore leaves no Redis session and no cookie. The returned `accessToken` is set only once the session is stored. The `catch` calls only `tryCatchRethrow`, which reports (`captureException`, once) an error that is not a `GraphQLError`, a MongoDB duplicate key or a `[Validator]` message; expected failures (`400`, `401`, `403`) are answered and not reported. See Notes.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | User email; normalized to lower-case/trimmed before validation |
| password | `String!` | Plaintext password, compared via bcrypt inside `_finalizeLoginCheck` |
| rememberMe | `Boolean!` | Forwarded to `updateLoginStatsRememberme`; does not change token TTLs |

**Returns:** `LoginType!` → `{ accessToken: String! }`.

**Throws:**
- `400 Bad Request` — `checkEmailLen` / `checkPwdLen` validation failure.
- `401 Unauthorized` — no user with that email (`infoUserForLogin`).
- `403 Forbidden` — unverified email, wrong password, deleted account, or disabled account (`_finalizeLoginCheck`).
- `500 Internal Server Error` — the read of the user's mark fails or is cut at 3000 ms (inside the transaction, before `lastLogin` is written: no stats, no session, no cookie; a seed mark may be left, by a Redis user without `MULTI`, whose `SETNX` and `EXPIRE` run un-queued, or by a chain that runs after the deadline, and it is harmless: the mark is only a seed), a Redis write failure inside `setRedisLoginSession`, or any other uncaught error.

**Notes:** Runs in a `mongoose.startSession()` transaction. The `catch` calls only `tryCatchRethrow`, which reports to Sentry (`captureException`, once) an error that is not a `GraphQLError`, a MongoDB duplicate key or a `[Validator]` message, and answers `500`; the expected failures (`401`, `403`, `400`) are answered and not reported. 11.x also reported the `401` and `403` from the resolver's own `catch` (the `400` is thrown before the `try` and was never reported there), so a wrong password was one Sentry event and a real fault was two; an alert rule on them goes quiet (see the Breaking entry of 12.0.0 in the changelog), and a record of failed logins now has to come from the proxy or the access log. The Redis session and the cookie are created after the commit, so a Redis failure at that point answers `500` while `lastLogin` stays updated (the stats update is no longer rolled back by it). A failure of the session write is reported once by `setRedisLoginSession` itself (its original error, before the best-effort cleanup of the two keys) and answered as `500`; `tryCatchRethrow` rethrows that `GraphQLError` without reporting it again. A Redis failure in the read of the mark happens earlier, inside the transaction and before the `lastLogin` write, so it rolls nothing back and leaves `lastLogin` as it was. Each session hash is written with its TTL in one `MULTI`/`EXEC` (`storeRedisSessionKey`), so the Redis user, and any proxy in front of Redis, must be allowed to run `MULTI` and `EXEC`: without them the login answers `500`, with no fallback. The read of the mark needs `SETNX`, `EXPIRE` and `GET` on `<REDIS_KEY>stamp:*` too (ACL table in [lib-utilities.md](./lib-utilities.md#redis-commands-and-acl)). `stamp` is a reserved field of the session hashes. The "account disabled" notice mail is sent by `_finalizeLoginCheck` inside the callback, but only just before a non-retryable `403`, so a re-run of the callback cannot send it twice.

## `login4Ever`

**Import:** `import { login4Ever } from '@axiumine/koa-utils/graphQL/schema/mutations/login4Ever'`

**Signature:**
```ts
export interface ILogin4EverArgs {
	email: string
	password: string
}

export const login4Ever = {
	description: 'login in platform WITHOUT remember me flag',
	type: new GraphQLNonNull(LoginType),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) }
	},
	async resolve(_: unknown, args: ILogin4EverArgs, ctx: IContextLogin): Promise<{ accessToken: string }>
}
```

Identical flow to `loginRememberme` but with no `rememberMe` argument: validates email/password, authenticates via `checkUserLoginAuthorization`, reads the user's mark with `ensureLoginStamp(user.userId)` and then updates stats via `updateLoginStats4ever(user.userId, user.lastLogin, session)` inside the transaction, and after the commit calls `issueLoginSession(ctx, userId, stamp)`: access/refresh tokens with the same **30–90 minute jitter** expiry, the Redis session via `setRedisLoginSession` (both hashes carry the stamp), the refresh cookie via `setLoginCookies` (see `loginRememberme` for the order of the mark read and the stats write, and for why no session write happens inside the transaction callback). Same error handling: the `catch` calls `tryCatchRethrow(e)` and nothing else (no direct Sentry call).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | User email; normalized to lower-case/trimmed before validation |
| password | `String!` | Plaintext password, compared via bcrypt |

**Returns:** `LoginType!` → `{ accessToken: String! }`.

**Throws:**
- `400 Bad Request` — `checkEmailLen` / `checkPwdLen` validation failure.
- `401 Unauthorized` — no user with that email.
- `403 Forbidden` — unverified email, wrong password, deleted account, or disabled account.
- `500 Internal Server Error` — Redis failure (the read of the user's mark, before `lastLogin` is written, or the session write after the commit), or any other uncaught error.

**Notes:** Runs in a `mongoose.startSession()` transaction. Sentry as for `loginRememberme`: only `tryCatchRethrow` reports, once, and only an error that is not a `GraphQLError`, a MongoDB duplicate key or a `[Validator]` message; a `401` or `403` is not reported. A failure of the session write after the commit is reported once by `setRedisLoginSession` itself and answered as `500`, and `tryCatchRethrow` does not report it again. Each session hash is written with its TTL in one `MULTI`/`EXEC` (`storeRedisSessionKey`), so the Redis user, and any proxy in front of Redis, must be allowed to run `MULTI` and `EXEC`: without them the login answers `500`, with no fallback. The read of the mark needs `SETNX`, `EXPIRE` and `GET` on `<REDIS_KEY>stamp:*` too. The commented-out `[login4Ever] ...` `console.debug` trace lines it used to carry were removed in 5.6.0.

## `loginAdmin`

**Import:** `import { loginAdmin } from '@axiumine/koa-utils/graphQL/schema/mutations/loginAdmin'`

**Signature:**
```ts
export interface ILoginAdminArgs {
	email: string
	password: string
	rememberMe: boolean
}

export const loginAdmin = {
	description: 'login admin in platform',
	type: new GraphQLNonNull(LoginType),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) },
		rememberMe: { type: new GraphQLNonNull(GraphQLBoolean) }
	},
	async resolve(_: unknown, args: ILoginAdminArgs, ctx: IContextLogin): Promise<{ accessToken: string }>
}
```

Same shape and error handling as `loginRememberme`, but authenticates against the separate admin-user collection: `checkUserAdminLoginAuthorization(uEmail, password, session)` calls `infoUserAdminForLogin` (queries `UserAdminKoaUtils`, throws `401` if not found) then the shared `_finalizeLoginCheck` (throws `403` for unverified/wrong-password/deleted/disabled). The mark is read with `ensureLoginStamp(user.userId)`, and then stats are updated via `updateAdminLoginStats(user.userId, user.lastLogin, rememberMe, session)` inside the transaction. Token generation, Redis session storage (both hashes carry the stamp), and cookie-setting (`issueLoginSession(ctx, userId, stamp)`) are identical to the other two login mutations (uuid tokens, **30–90 minute** access-token jitter) and, as there, run once after the commit, never inside the transaction callback. The protection against a login that races a password reset needs the reset flow and this login to write the same collection: the admin model passed to `createResetPwdFlow` must be the collection `UserAdminKoaUtils` writes. With another collection, follow Recipe B or A in [lib-utilities.md](./lib-utilities.md#recipe-your-own-login).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | Admin email; normalized to lower-case/trimmed before validation |
| password | `String!` | Plaintext password, compared via bcrypt |
| rememberMe | `Boolean!` | Forwarded to `updateAdminLoginStats` |

**Returns:** `LoginType!` → `{ accessToken: String! }`.

**Throws:**
- `400 Bad Request` — `checkEmailLen` / `checkPwdLen` validation failure.
- `401 Unauthorized` — no admin user with that email.
- `403 Forbidden` — unverified email, wrong password, deleted account, or disabled account.
- `500 Internal Server Error` — Redis failure (the read of the user's mark, before `lastLogin` is written, or the session write after the commit), or any other uncaught error.

**Notes:** Runs in a `mongoose.startSession()` transaction. Sentry as for `loginRememberme`: only `tryCatchRethrow` reports, once, and only an error that is not a `GraphQLError`, a MongoDB duplicate key or a `[Validator]` message; a `401` or `403` is not reported. A failure of the session write after the commit is reported once by `setRedisLoginSession` itself and answered as `500`, and `tryCatchRethrow` does not report it again. Each session hash is written with its TTL in one `MULTI`/`EXEC` (`storeRedisSessionKey`), so the Redis user, and any proxy in front of Redis, must be allowed to run `MULTI` and `EXEC`: without them the login answers `500`, with no fallback. The read of the mark needs `SETNX`, `EXPIRE` and `GET` on `<REDIS_KEY>stamp:*` too. Use this instead of `loginRememberme`/`login4Ever` for admin-panel style logins where credentials live in a separate collection.

## `logout`

**Import:** `import { logout } from '@axiumine/koa-utils/graphQL/schema/mutations/logout'`

**Signature:**
```ts
export const logout = {
	description: 'logout',
	type: new GraphQLNonNull(GraphQLBoolean),
	async resolve(_: unknown, {}, ctx: IContextLogout): Promise<boolean>
}
```

Ends the current session. First it reads the mode of the refresh cookie name (`REFRESH_COOKIE_HOST_PREFIX`, see `lib-core.md`, `setLoginCookies`) and the key prefix (`REDIS_KEY`) before anything else, outside the `try` whose `catch` ignores errors: a bad mode or an unset prefix is a mistake of the deployment, and swallowed it would answer `true` with the session still alive. Then it expires the refresh cookie in the browser (`clearRefreshCookies`, in `internal.md`), so a Redis failure further down can never leave the cookie in the browser. With the variable unset, empty or `false` that is one call, `ctx.cookies.set('refresh_token', '', refreshTokenOptions)`, exactly as before the variable existed. With `migrate` or `true` it is two calls, `__Host-refresh_token` first and then `refresh_token`, because the browser may hold either pair (Koa adds the `.sig` cookie of each when the app has keys). Then it runs one `MULTI` on the refresh-token Redis key (`${REDIS_KEY}${buildPrefixedRedisKey('refresh:', ctx.state.user.refreshToken)}`): `HGET <key> access`, then `DEL <key>` (see `deleteRefreshSession` in `internal.md`). The access lookup is optional, revoking the refresh session is not: if the `MULTI` is refused (a Redis ACL user without `MULTI`, `EXEC` or `HGET`, or a proxy without transactions), `exec()` rejects, the error is reported to Sentry and the key is deleted with a plain `DEL` instead, as before the lookup existed. Behind `authenticatedLogoutHandler` a Redis user without `HGET` never gets here: the `HGET` of the guard itself (the refresh hash, then the access token sent) is refused first, with `NOPERM`, and nothing is deleted. A missing `HGET` reaches this fallback only behind a guard that does not call `HGET`, such as `authenticatedAuthorizationHandler` (see the notes below). A `MULTI` that does not answer within the deadline of `REDIS_COMMAND_TIMEOUT` (default 5000 ms) takes the same road, so a hung Redis can make `logout` wait up to that deadline plus the time of the plain `DEL`, which has no bound on its reply (a command already written to a server that stopped answering stays pending; see `data-sources.md`). What the server ran first depends on the refusal: if `HGET` is refused, `EXEC` answers `EXECABORT` and nothing in the transaction runs; if `MULTI` itself is refused, no transaction is open, so the `HGET` and the `DEL` run at once, un-queued, and `EXEC` fails, and the plain `DEL` then finds the key already gone (it answers 0). Without `EXEC` or `HGET` the transaction is discarded whole, so the plain `DEL` is the one that ends the session (it answers 1). Either way the access token that hash names is not revoked (an `HGET` reply, if one was produced, is discarded with the rejected `exec()`), only the one in `ctx.state.user.accessToken`. The `access` field of a refresh hash names the access token issued with it (written by `setRedisLoginSession` at login and by `refresh` at each rotation), so logout now revokes that access token too, even when the client sent no `Authorization` header or a stale one. The `access` value is Redis data, not a trusted value: it becomes a key only if it is a v4 uuid (`isValidUuidV4`), the one shape this package writes. Additionally, if `ctx.state.user.accessToken` is a non-empty string, the access-token key (`${REDIS_KEY}${buildPrefixedRedisKey('access:', ctx.state.user.accessToken)}`) is deleted as well; when it and the paired token are the same token the key is deleted once. `buildPrefixedRedisKey` is idempotent — it prepends the `'refresh:'`/`'access:'` prefix only if the token doesn't already carry it — because `ctx.state.user.refreshToken`/`accessToken` already arrive prefixed from `authenticatedLogoutHandler`, and naive concatenation would double-prefix and delete a key that was never written. Any error thrown by the cookie or Redis calls is swallowed and only reported to Sentry, so a Redis failure never makes the mutation throw and it returns `true`. There are two exceptions, both mistakes of the deployment that are read before the `try`: a bad `REFRESH_COOKIE_HOST_PREFIX` (any value but unset, empty, `false`, `migrate` or `true`) and an unset `REDIS_KEY`. For either one the plain `Error` that names the variable reaches the caller, and nothing was cleared or deleted, not even the cookie. A deployment mistake must not hide behind a catch that ignores errors.

**Returns:** `Boolean!` — `true`, even if the Redis deletes failed. A bad `REFRESH_COOKIE_HOST_PREFIX` or an unset `REDIS_KEY` throws instead (see above).

**Notes:** Takes no GraphQL `args`; relies entirely on `ctx.state.user`, which is populated by `authenticatedLogoutHandler` (mounted before the logout endpoint). That middleware sets `refreshToken` and, when the client sent a live access token, `accessToken`. `authenticatedAuthorizationHandler` also sets `refreshToken`, so logout works behind it too, without the access token the client sent. `authenticatedResourceHandler` sets neither. Behind it, or behind no guard, `ctx.state.user.refreshToken` is `undefined`, building the key throws, the error is swallowed and reported to Sentry, and the call returns `true` having deleted nothing: only the cookie is cleared, because that happens first. The mutation still does not throw in that case, by design. Under the `x-introspectioncode` bypass `authenticatedLogoutHandler` leaves `ctx.state.user` unset, which ends the same way. Does **not** open a mongoose session/transaction — it only touches Redis and the cookie jar. Errors of the cookie and Redis calls are intentionally swallowed (only `Sentry.captureException(e)`), so a Redis failure never surfaces as a GraphQL error to the client. The two mistakes of the deployment that are read before the `try` (a bad `REFRESH_COOKIE_HOST_PREFIX`, an unset `REDIS_KEY`) are not swallowed.

## `refresh`

**Import:** `import { refresh } from '@axiumine/koa-utils/graphQL/schema/mutations/refresh'`

**Signature:**
```ts
export const refresh = {
	description: 'refresh token',
	type: new GraphQLNonNull(RefreshType),
	async resolve(_: unknown, {}, ctx: IContextRefresh): Promise<{ status: boolean; accessToken: string }>
}
```

Issues a new access token and a new refresh token for an already-authenticated session (called against the refresh endpoint, guarded upstream by `authenticatedAuthorizationHandler`), and deletes the refresh entry it was called with. The previous **access** token is not revoked: its Redis key stays valid until its own TTL (1800 to 5459 seconds from when it was issued), by design (ending it at rotation would end the token of every other open tab on each refresh). `logout` revokes the access token named by the refresh hash and the one the client sent; `refresh` does not, and a later `logout` does not end an earlier token either. A `revokeUserSessions` call for the user ends that token, and every other session of the user, at once (see below).

The resolver fails closed first: `ctx.state.user` must exist, `ctx.state.user.refreshToken` must be a non-empty string, `ctx.state.user.id` must be an ObjectId (anything with a `toHexString()` method) or a string whose text is exactly 24 hexadecimal digits, in either case, and `ctx.state.user.stamp` must be a non-empty string (`readRefreshState`). Of this package's middleware only `authenticatedAuthorizationHandler` sets all three (after the signed cookie, the Redis lookup and the check of the user's mark): `authenticatedResourceHandler` sets the `id` but never `refreshToken`, and `authenticatedLogoutHandler` sets `refreshToken` but never `id`. A consumer's own middleware must set all three, and the real user id: the resolver reads the id as text without ever calling `toString()` on it (`readRefreshState` takes the string itself or the `toHexString()` text; the copy of `ctx.state.user` that becomes the access hash leaves `id` out of the stringification and sets it from that text) and lower-cases it, and an `id` of any other shape (`''`, `0`, `{}`, a string that is not 24 hex digits, an object whose `toHexString()` does not give 24 hex digits) gets the same `499`, because the package's own guards answer `498` at the first use of a session whose id is not 24 hex digits, so such a session could never work behind them. A custom refresh guard sets `stamp` to the mark it validated the session against (`ensureUserStamp`, then `isStampCurrent`). If one of the conditions fails — `ctx.state.user` absent, or populated by one of those two — the resolver throws `499 Token Required` (`throwRefreshTokenRequired`) before it generates a token, writes a key or sets a cookie. Without that check a bare access token would buy a 90-day refresh session and cookie. A missing or empty `stamp` gets the same `499`, because a successor without a stamp would be a legacy session, valid again after a revoke.

It then reads `REDIS_KEY` (an unset variable throws a plain `Error` that names it, before the first Redis write and outside the `try`), generates brand-new `accessToken`/`refreshToken` (uuid v4), and builds the Redis keys `${REDIS_KEY}access:<newAccessToken>` / `${REDIS_KEY}refresh:<newRefreshToken>`. Each key is written with `storeRedisSessionKey`: `hSet` and `expire` in one `MULTI`/`EXEC` (access key with `accessTokenExpiry()`, 30–90 min jitter; refresh key with `REFRESH_TOKEN_EXPIRY`, 90 days), so a dropped connection cannot leave a hash without a TTL. `ctx.state.user` is never mutated; the payloads are built from a copy, and **every value is a string**, because from the npm client package `redis` (node-redis) 4.2 on (5.x and 6.x included) only numbers are stringified and the encoder throws a `TypeError` for anything else, an `ObjectId` included (node-redis 4.0 and 4.1 called `toString()` on every value). The raw `ObjectId` of `ctx.state.user.id` made every refresh answer `500` on node-redis 4.2 and later:

- the new **access** hash gets everything the old refresh hash held, minus `refreshToken` (the key of the session being rotated) and minus `access` (the previous access token, which would otherwise be copied over and drift: stale after one rotation, absent after two), with `id` as the 24 lower-case hex digits `readRefreshState` returned (not a stringified copy of what the guard put in `ctx.state.user.id`) and `stamp` carried over from `ctx.state.user`. A field a consumer added to the refresh hash therefore reaches the new access hash, as a string, but only the one made by the first refresh that reads that hash: the rotated refresh hash does not carry it (next bullet), so the access hash made by the following refresh no longer has it, unless the consumer writes the field to the new refresh hash again;
- the new **refresh** hash gets `{ id, access: <new access token>, stamp }` (`id` the same 24 lower-case hex digits), the same shape `setRedisLoginSession` writes at login. Other fields of the old refresh hash, a consumer's own included, are not carried into it.

Then it deletes the **old** refresh key, `redisClient.del(`${REDIS_KEY}${buildPrefixedRedisKey('refresh:', oldRefresh)}`)` — `ctx.state.user.refreshToken` normally already includes the `refresh:` prefix, so this key is *not* double-prefixed, and a bare uuid from a hand-wired context is prefixed rather than deleting a key that was never written — and reads the reply. **A refresh token works once.** Only the call whose `DEL` answers `1` removed the key, so only that call goes on: it calls `setLoginCookies(ctx, refreshToken)` to write the new refresh cookie (its name follows `REFRESH_COOKIE_HOST_PREFIX`, see `lib-core.md`; last of all: nothing can fail after the cookie is queued, so a rolled-back refresh never leaves a `Set-Cookie` for a deleted session) and answers. Any other reply means the key was already gone: another request redeemed it (two tabs with one cookie), a `logout` deleted it after the guard had read it, or it expired meanwhile. That call deletes its own two new keys (best effort, nobody holds them yet), sets no cookie and throws `498 Invalid Token` (`throwRefreshTokenExpiredOrDeleted`). This is an expected outcome, not an error: it is not reported to Sentry. On any error before the `DEL` answers, or if the `DEL` itself fails (an error thrown by the cookie step after a `DEL` of `1` goes down the same path: Sentry capture, both new keys deleted, `500`, with the old token already consumed), the error is Sentry-captured, both newly-created keys are deleted (best effort: a failing cleanup `del` is ignored and cannot replace the original error), `accessToken` is reset to `''`, and `tryCatchRethrow` re-throws, so a driver error reaches the client as the fixed `500 Internal Server Error`, never as the driver's own text.

**What a client does with the `498` of a refresh.** Two tabs that refresh at the same instant with one cookie used to get two live sessions; now one of them gets `498`, while the browser holds (or is about to hold) the valid new cookie of the winner. A client lets one tab refresh at a time, with the Web Locks API or a `BroadcastChannel`, or tries the refresh once more after a short wait before it treats the session as ended. The retry sends the cookie the winner set, so it works once the winner's response has arrived.

**Revocation.** The new session inherits the `stamp` of `ctx.state.user`, which the guard validated against the user's mark. The resolver never reads the mark, on purpose. A revoke that lands after the guard validated the session leaves the successor with the older stamp, so it is dead at its first use: the client got a `200` and a cookie it cannot use. Reading the mark here would stamp the successor with the new one and keep a revoked lineage alive. A revoke that lands before the guard reads the mark is refused by the guard (498, nothing written). So a loop of refresh calls with one stolen cookie cannot win: each call either fails the guard or yields a dead successor. Two overlapping refreshes with one cookie (both past the guard before the first one deletes the old refresh entry) no longer both succeed: the one whose `DEL` of the old entry answers `1` wins, and the other answers 498, deletes its own two new keys (best effort) and hands out no token. A call that starts after that delete finds no refresh entry at the guard and gets 498 as well. The same holds for a refresh that is parked behind a `logout` that finishes meanwhile: its `DEL` answers `0`, it answers 498 and hands out no token. What stays open is the other order, and it is wider than "after the refresh has finished": a `logout` whose delete of the old refresh entry runs after the winning refresh's `DEL` (it arrives after the refresh, or it passed its guard before the `DEL`) finds no entry, answers 204 (the handler) or `true` (the mutation), and does not end the successor session, because nothing in the old cookie names it; only a revoke ends it (`docs/security.md`, R2 and L26; `revokeInterleavings.spec.mts` rows 15b and 15c pin it as not closed). The previous access token is still not revoked by `refresh`.

**Returns:** `RefreshType!` → `{ status: Boolean!, accessToken: String! }`. `status` is `false` and `accessToken` is `''` only on the (rethrown) error path — in practice the resolver throws before returning in that case.

**Throws:**
- `499 Token Required` (`throwRefreshTokenRequired`) — `ctx.state.user` is absent, `ctx.state.user.refreshToken` is missing, empty or not a string, `ctx.state.user.id` is not an ObjectId or a string of exactly 24 hexadecimal digits (`undefined` and `null` included), or `ctx.state.user.stamp` is missing, empty or not a string; nothing was written, deleted or set.
- `498 Invalid Token` (`throwRefreshTokenExpiredOrDeleted`) — the `DEL` of the old refresh key answered anything but `1`: another refresh redeemed the token, or a `logout` deleted it, after the guard read it. The two new keys are deleted (best effort) and no cookie is set. Not reported to Sentry.
- `500 Internal Server Error` — any Redis `multi`/`exec`/`del` failure during token rotation, via `tryCatchRethrow`'s generic-error branch (also reported to Sentry directly). The same answer when the cleanup `del` fails too.
- A plain `Error` that names `REFRESH_COOKIE_HOST_PREFIX` — the variable holds a value other than unset, empty, `false`, `migrate` or `true`. Thrown after the `499` checks and before the first Redis write, not through `tryCatchRethrow` and not reported by the resolver: `setLoginCookies` would throw it only after the two new hashes were stored.

**Notes:** Takes no GraphQL `args`. Does **not** use a mongoose session — it is pure Redis I/O. Each session hash is written with its TTL in one `MULTI`/`EXEC` (`storeRedisSessionKey`), so the Redis user, and any proxy in front of Redis, must be allowed to run `MULTI` and `EXEC`: without them `refresh` answers `500`, with no fallback. Only `logout` has a plain-`DEL` fallback. Under the `x-introspectioncode` bypass `authenticatedAuthorizationHandler` leaves `ctx.state.user` unset, so `refresh` answers `499` there; the bypass was never a working path to a refresh (the resolver used to fail with a raw `TypeError` on `ctx.state.user.id`). `REFRESH_TOKEN_EXPIRY` is a fixed `90 * 24 * 60 * 60` seconds (90 days); the access-token TTL is the same jittered `accessTokenExpiry()` used by the login mutations.

## `resetPwd`

**Import:** `import { resetPwd } from '@axiumine/koa-utils/graphQL/schema/mutations/resetPwd'`

**Signature:**
```ts
export interface IResetPwdArgs {
	email: string
}

/**
 * Take the user email and send an email with a link for change the password.
 * for privacy, true is returned whatever happens: unknown address, first request, or a request
 * throttled because the previous one is less than 10 minutes old. The caller can never tell them apart.
 */
export const resetPwd = {
	description: 'send reset password link',
	type: new GraphQLNonNull(GraphQLBoolean),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) }
	},
	async resolve(_: unknown, args: IResetPwdArgs): Promise<boolean>
}
```

Sends a "reset your password" email, rate-limited to one every 10 minutes. Normalizes/validates the email, then inside a transaction calls `getResetPwd(session, uEmail)`; if the email does **not** exist it silently does nothing and still returns `true` (deliberate privacy behavior — the caller cannot distinguish "sent" from "no such account"). If it does exist: if a previous reset request (`resetDateReq`) was made less than 10 minutes ago, it also silently does nothing and returns `true` — the throttle is enforced (no new hash written, no email sent) but never disclosed; a stored `resetDateReq` that is `null` or does not parse as a date (an Invalid Date, a non-date string) counts as no request on record, read through the internal [`parseStoredDate`](./internal.md#parsestoreddate), so such an account gets a fresh link and the new write heals the field (comparing the elapsed minutes of an Invalid Date is `NaN`, `NaN >= 10` is false, and the account could never be issued another link); otherwise it generates a fresh random token (`StringLib.randomString(EMAIL_HASH_LEN)`), persists its digest (`tokenDigest(hash)`) via `saveResetReq(session, resetPwdVal._id, nowDt, hash)`, and hands the raw token to the post-commit block, which queues the reset-link email via `mailer.sendEmailReset(uEmail, hash, resetPwdVal.name)` **after** the transaction has committed and **without awaiting it**. The digest is stored in `account.resetHash`, which is disjoint from the `account.email.hash` slot used by signup activation and email-change — a reset request therefore never invalidates a verification link the user is already holding, and a verification hash is never accepted by `updatePassword`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | Account email to send the reset link to; normalized to lower-case/trimmed |

**Returns:** `Boolean!` — always `true`, regardless of whether the email existed or the request was throttled.

**Throws:**
- `400 Bad Request` — `checkEmailLen` validation failure, or a Mongo `[Validator]` error via `tryCatchRethrow`.
- `500 Internal Server Error` — any other uncaught error via `tryCatchRethrow`.

**Notes:** Runs in a `mongoose.startSession()` transaction. Never reveals whether the given email is registered — this is intentional and should not be "fixed".

Up to and including 5.1.1 the throttled case threw `throwTooManyRequestsError((10 - elapsedMin).toString())` (429) carrying the remaining wait in whole minutes. That answer could only ever reach a caller whose address was both registered and mid-reset, while an unknown address got `true` — an account-enumeration oracle on an unauthenticated mutation. The 429 is gone; the 10-minute throttle itself is unchanged. **Consumers that surfaced "please wait N minutes" in their UI must drop that branch** — a repeated request within the window is now indistinguishable from the first one. `throwTooManyRequestsError` itself is still exported and unchanged, it simply has no caller left in this package.

Since 5.3.0 the resolver takes its reader and writer as arguments: the module also exports `createResetPwdMutation({ getResetPwd, saveResetReq })`, and `resetPwd` is that factory applied to the `UserBase`-bound pair. Nothing changes for a consumer importing `resetPwd`. A consumer whose accounts live in another collection or under another field layout builds its own pair through [`createResetPwdFlow`](./lib-access.md) instead of being locked out of the flow.

Since 5.9.0 `IResetPwdDeps` carries a third, **optional** key:

```ts
export interface IResetPwdDeps {
	getResetPwd: TGetResetPwd
	saveResetReq: TSaveResetReq
	mailer?: IResetPwdMailer | undefined
}
```

`mailer` decides where the link in the mail points. It defaults to `socketLabsResetPwdMailer` ([`resetPwdMailer`](./lib-access.md#resetpwdmailer)) — SocketLabs on `APP_DOMAIN` and `/x/reset`, which is what every caller got before the option existed. Optional because this factory is public and pre-existing callers pass two keys.

Supply one when the process serves more than one front-end. The link host is the only part of this flow that differs per audience and it is not derivable here: by the time the resolver holds an email and a hash, two collections behind one service look identical. `createResetPwdFlow` forwards its own `mailer` into this key, so a consumer building the flow per model configures the link there rather than at this factory — see [notifications](./lib-access.md#notifications--mailer).

A deleted or disabled account is treated exactly as an unknown address: `getResetPwd` answers `null` for it, so no hash is written and no link is mailed, and the mutation still returns `true`. Before the gate existed a tombstoned address received a live reset link. The flags read are `account.deleted` / `account.disabled` by default, both remappable through `IResetPwdPaths` — see [the account-state gate](./lib-access.md#the-account-state-gate) for how the raw, uncast flag values behave on un-migrated data.

### Why the email is sent after the commit, and not awaited

The same version moved `sendEmailReset` out of the `withTransaction` callback and stopped awaiting it. Three separate reasons, only the first of which is about timing:

- **Timing.** Awaiting a network round-trip to SocketLabs made the response measurably slower in exactly one case: address registered *and* not throttled. That is the same fact the removed 429 used to state outright, so removing the status code while keeping the `await` would have left the oracle in place, just quieter. What remains in the awaited path is one extra `updateOne` — roughly a millisecond, against internet jitter an order of magnitude larger, and the 10-minute throttle caps an attacker at one sample per address, so there is no way to average the noise away.
- **Retries.** `session.withTransaction` re-runs its callback on a transient error. With the send inside, a retried commit mailed the user a second link, and the second `saveResetReq` invalidated the first one they may already have clicked.
- **Failure disclosure.** A SocketLabs outage used to propagate out of the transaction and surface as `500` — again, an answer only an address that actually exists could ever receive.

The costs, accepted deliberately: a delivery failure is now reported to Sentry (`captureException`) and nowhere else, the caller always sees `true`; and mail still in flight is lost if the process is killed before the request settles. Anything thrown synchronously on that path — including from the `SocketLabsLib` constructor — is caught and sent to Sentry rather than escaping the resolver, so the response is uniform whatever happens.

There is a third cost worth stating on its own, because it is the one a user notices: the hash and `resetDateReq` are already committed when the send is attempted, so **a failed send still arms the 10-minute throttle**. The user gets no link, and a retry inside the window is silently ignored — they wait out the window before a second request can produce anything.

Compensating for that — deleting `account.resetHash` / `account.resetDateReq` from the detached `.catch()` so the next request is not throttled — was considered and rejected. A rejected promise does not mean the message was not delivered: a timeout after SocketLabs accepted it would clear the hash while the link sits in the user's inbox, turning a slow send into a dead link. Waiting out the window is the safer of the two failures. Do not add the compensation without revisiting that trade.

## `updatePassword`

**Import:** `import { updatePassword } from '@axiumine/koa-utils/graphQL/schema/mutations/updatePassword'`

**Signature:**
```ts
export interface IUpdatePasswordArgs {
	email: string
	hash: string
	password: string
}

export const updatePassword = {
	description: "cambia la password all'utente",
	type: new GraphQLNonNull(GraphQLBoolean),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		hash: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) }
	},
	async resolve(_: unknown, args: IUpdatePasswordArgs): Promise<boolean>
}
```

Completes the password-reset flow started by `resetPwd`. Normalizes/validates email and new password, then inside a transaction: `getResetPwd(session, uEmail)`; if `null` throws `throwForbiddenError()` (403, does not reveal that the email is unknown); if `resetHash` or `resetDateReq` is `null` it throws the same `throwForbiddenError()` (403 — reachable, not merely defensive: `getResetPwd` yields `resetHash === null` for every account with no `account.resetDateReq` at all, and also for any write that drops `account.resetHash` while leaving `account.resetDateReq` in place or stores an empty hash, since it deliberately does not fall back to `account.email.hash`); the Sentry report is limited to the records that are genuinely malformed — `captureMessage('[updatePassword] reset pending but no usable resetHash')` when a reset is pending (`resetDateReq` defined) and its hash is gone, `captureMessage('[updatePassword] resetHash set but resetDateReq missing')` for a stored `null` date — and carries **no address**: the ordinary case, an account that never asked for a reset, reports nothing, because this mutation is anonymous and a loop over a list of addresses used to burn the Sentry quota and send those addresses to it in plaintext; if the supplied `hash` does not match `resetPwd.resetHash` throws `throwForbiddenError()` (403 — the stored value is a digest, and the comparison digests `hash` and compares the two in constant time through the internal `matchesStoredToken`, so response time does not reveal how much of a guessed hash is right; a reset requested before the upgrade holds the raw 50-character token and is compared as such until it expires; the stored digest sent back as `hash` is refused); if more than 60 minutes have elapsed since `resetDateReq` (`DateLib.minElapsed`), or the stored date cannot be read as a date at all, throws `throwForbiddenError()` (403, link expired — a date that does not parse fails closed instead of making the link immortal). If all checks pass, `updatePasswordDb(session, resetPwd._id, password)` re-hashes and persists the new password and, in the same `$set`, sets `account.email.valid` to `true` (the reset link proves the inbox as the activation link does, so a reset also verifies the address; the path is `paths.valid` of the flow, and `valid: undefined` writes nothing; see [`IResetPwdPaths`](./lib-access.md#iresetpwdpaths)) (throws `throwInternalError()` / 500 if the update reports failure), and `removeResetReq(session, uEmail)` clears the pending reset request. Then comes the last step of the callback, the **first revoke**: `revokeSessions(resetPwd._id)` under a 3000 ms deadline, which writes a new mark for the account and so ends every session of it (see [Ending sessions on a reset](./lib-access.md#ending-sessions-on-a-reset--revokesessions)). If it fails or is still pending at the deadline, the transaction aborts: the password is unchanged, the link is still valid and the call answers `500`. The checks above live in the internal `assertResetAllowed` and the transaction body in `applyPasswordReset` (see [internal](./internal.md#libaccess--constant-time-compare-and-reset-core)); the order of the checks and every status are unchanged. After the commit the **second revoke** runs, with the same function and the same `_id`; a failure there goes to Sentry and the answer stays `true`. Then `SocketLabsLib.sendResetPwdConfirmation(uEmail, resetPwd.name)` sends the confirmation email — awaited, unlike `resetPwd`'s send, but with any failure routed to Sentry rather than to the caller.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | Account email; normalized via `trim().toLowerCase()` |
| hash | `String!` | Reset token from the link sent by `resetPwd`; its digest must match `resetPwd.resetHash` |
| password | `String!` | New plaintext password; re-hashed by `updatePasswordDb` |

**Returns:** `Boolean!` — always `true` on success.

**Throws:**
- `400 Bad Request` — `checkEmailLen` / `checkPwdLen` validation failure, or a Mongo `[Validator]` error via `tryCatchRethrow`.
- `403 Forbidden` — every pre-write rejection: email not found, no usable `resetHash`/`resetDateReq` on the stored record (including an account that never requested a reset, a reset pending with `account.resetHash` gone, and any attempt to pass an `account.email.hash` verification hash here), hash mismatch, or reset link older than 60 minutes. All collapsed to one status, one title and one description, deliberately.
- `500 Internal Server Error` — a failed DB update (`updatePasswordDb` returning falsy), a failed or timed out first revoke (Redis down, the client closed or never connected, an ACL that refuses `SETEX`, an account `_id` that is not an ObjectId or 24 hex digits, a 3000 ms deadline), or any other uncaught error inside the transaction. Never reachable before the write, and not reachable from the confirmation email or the second revoke.

**Notes:** Runs in a `mongoose.startSession()` transaction. Description string is intentionally in Italian (`"cambia la password all'utente"`) — preserve as-is.

Up to and including 5.1.1 the missing-`resetHash` case answered `500` instead of `403`. Because `getResetPwd` returns `resetHash === null` for every account whose `account.resetDateReq` is undefined — nearly the whole user base at any moment — the pair `403` (unknown address) / `500` (registered, no reset pending) was a plain account-enumeration oracle: unauthenticated, unthrottled, one address per request, with no timing difference to hide behind since neither path reaches bcrypt. The orphan-record signal that used to travel as a 500 now goes to Sentry as a `captureMessage`; the caller learns nothing either way. **Consumers must not branch on 500 vs 403 here** — a status-code check that used to mean "malformed reset state" now needs the Sentry alert instead.

Since 5.3.0 the resolver takes `getResetPwd`, `updatePasswordDb` and `removeResetReq` as arguments via `createUpdatePasswordMutation(deps)`, and `updatePassword` is that factory applied to the `UserBase`-bound trio — see [`createResetPwdFlow`](./lib-access.md). `IUpdatePasswordDeps` also takes `revokeSessions?: TRevokeSessions | false | undefined`: omitted means the package default (`revokeUserSessions`, which needs `RedisConnect()` in this process and the same `REDIS_KEY` and Redis as the session service; with the `redis` peer not installed it does nothing but warn once), `false` means none, a function means yours. The `UserBase`-bound `updatePassword` uses the default and takes no option; a consumer of it that must opt out (a process that never calls `RedisConnect()`) uses `createResetPwdFlow({ model: UserBase, revokeSessions: false }).updatePassword`. The mutation reads the members of `deps` (and `revokeSessions`) when it runs, not when it is created, so a member replaced on the `deps` object after creation is the one that runs. A custom function runs at least twice per reset, so it must be idempotent and fast. Worth knowing when reading the cleanup step: `removeResetReq` unsets whatever the flow's `resetClear` list names, which is not necessarily the two leaf paths this resolver read. **A reset verifies the address (12.0.0, breaking).** A reset link can now activate an account: an account whose activation mail never came, or whose pending registration somebody else made, can finish by resetting the password, where before the reset succeeded and every login still answered `403`. Only `account.email.valid` is written. The activation slot (`account.email.hash`, `requestTimes`, `dateLastReq`) is neither read nor written by a reset, so the old activation link, if it is used afterwards, is refused as already valid and changes nothing. A `deleted` or `disabled` pending account is refused like an unknown address (`403`) and stays unverified. A flow built with `createResetPwdFlow` and its own layout inherits the default path `account.email.valid` unless it passes its own `valid` path or `valid: undefined`: see [A reset verifies the address](./lib-access.md#a-reset-verifies-the-address).

A deleted or disabled account also lands on the `null` branch above, so it gets the same `403` as an unknown address and its password is left alone. Without that gate the bcrypt slot of a tombstoned account was overwritten by whoever held the link, which mattered the moment the account was re-enabled. The gate sits in `getResetPwd`, which is why both mutations have it — see [the account-state gate](./lib-access.md#the-account-state-gate).

### Why the sessions are revoked twice

A reset must end the sessions of the account, and it must do it whatever happens next. The first revoke is **inside** the transaction, as its last step: a failure aborts the reset, so the user can retry the same link, and the password is never changed while the old sessions stay alive because Redis was down. It is the last step on purpose, to shorten the gap between the revoke and the commit; the cost is that the write lock of the account document, taken by the password write, spans that one Redis round trip. The second revoke is **after** the commit. A login that read the mark between the first revoke and the commit, and did not conflict with the reset, holds a session stamped with the first revoke's mark; the second write replaces that mark. A failure of the second revoke goes to Sentry and does not change the answer, because the password is already live and the first revoke already ended every older session. It runs before the mail, so a slow mail provider never delays it. The package logins always write `login.lastLogin` on the user document inside their transaction, and the reset writes the same document, so MongoDB's write conflict stops a login that checked the old password from committing next to the reset. A login of your own that writes nothing to the user document and reads the mark after the credentials is the one case this does not cover, and Recipe A closes it only while the second revoke succeeds (a Recipe A login that ensured between the two revokes holds the first revoke's mark): see Recipe A in [lib-utilities.md](./lib-utilities.md#recipe-your-own-login).

### Why the confirmation email is sent after the commit

The same version moved `sendResetPwdConfirmation` out of the `withTransaction` callback. `session.withTransaction` re-runs its callback on a transient error, and with the send inside, a retried commit told the user twice that their password had changed — a second notice indistinguishable from someone else resetting the account again. It stays `await`ed: unlike `resetPwd` there is no timing oracle to close, because reaching that line at all requires a valid reset hash.

A delivery failure no longer fails the request. It used to abort the transaction and answer `500`, rolling back both the new password and `removeResetReq` — consistent, but it made the mail provider a hard dependency of the operation: while SocketLabs was down, no user could complete a password reset at all, however healthy the database was. The password is committed before the send now, so the failure goes to Sentry (`captureException`) and the caller still gets `true`. The confirmation is a notice, not part of the operation.

Aborting on a failed send is not an option that survives the move, and that is the whole reason the failure is swallowed: once the transaction has committed there is nothing left to abort. The only two alternatives are to rethrow (`500` describing a password change that did happen — the caller retries with a password that is already live) or to compensate by writing the previous bcrypt hash back, which this flow never reads and which would silently revoke a password the user may already have logged in with. Restoring the send to the inside of the callback would bring back both the duplicate notice on retry and the reverse inconsistency — mail delivered, commit then fails, user told about a change that never happened, and an email that cannot be recalled. Unlike `resetPwd`'s link, this message carries nothing the user needs in order to act, so losing it costs the operation nothing.

## `emailChangeHashVerify`

**Import:** `import { emailChangeHashVerify } from '@axiumine/koa-utils/graphQL/schema/mutations/emailChangeHashVerify'`

**Signature:**
```ts
export interface IEmailChangeHashVerifyArgs {
	email: string
	hash: string
}

/**
 * Change email - Verify match between email and hash
 */
export const emailChangeHashVerify = {
	description: 'Change email - Verify match between email and hash',
	type: new GraphQLNonNull(GraphQLBoolean),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		hash: { type: new GraphQLNonNull(GraphQLString) }
	},
	async resolve(_: unknown, args: IEmailChangeHashVerifyArgs): Promise<boolean>
}
```

Confirms an in-progress email-change request. Normalizes the email as every other mutation here does — `email.toLowerCase().trim()`, then `checkEmailLen(uEmail)` (so an empty or over-255-character address is a `400`) — and reads the `UserBase` rows whose `account.email.newEmailTmp === uEmail`, at most 100 of them (101 are read, to tell "exactly 100" from "more than 100"), projecting `_id account.email.hash account.email.dateLastReq account.email.requestTimes account.deleted account.disabled` via `find(...).select(...).limit(101).lean()`. The query carries no sort, on purpose: with no index on `account.email.newEmailTmp` a sort makes the server walk the whole `_id` index and fetch every document, which is slower than the plain scan the unsorted read does. The rows read are put in `_id` order in memory instead, so which row is struck when no hash matches (the first) and which is confirmed when two rows hold the same hash never depends on the server's natural order. Up to the cap every row that holds the address is read and compared; only past the cap does the server's order decide which 100 of them are examined. **`UserBase` declares a sparse index on `account.email.newEmailTmp` (12.0.0), so on the default model that read is an index read.** A model of your own (the field behind `paths.newEmailTmp` when you build the flow) must index the field itself, or the read is a collection scan: it costs what the former single-row `findOne` cost for an address nobody holds, and, unlike it, does not stop at the first match for a pending address, because it looks for up to 101 rows. The route is anonymous and has no limiter, so the cost of the read is the cost of every probe. See "Indexes" in [GraphQL — Mongoose Models](./graphql-models.md#userbase) for what to do when MongoDB refuses to build it. Nothing keeps `newEmailTmp` unique, so two accounts can hold the same pending address: the row whose stored hash matches `hash` (through the internal `matchesStoredToken`: a stored digest is compared with the digest of `hash`, a raw 50-character token written by 11.0.0 or earlier is compared with `hash` itself, both in constant time; the submitted `hash` is digested once per request, not once per row, because it has no length cap; a missing, empty or malformed stored hash never matches, and a stored digest sent back as `hash` is refused) is the one handled, and when none matches the first row in `_id` order is struck (see below). An honest address has one or two rows; the cap of 100 only bounds the work one anonymous request can cause. If more than 100 rows hold the address (a polluted collection: the same address pending on 101 accounts), the pollution is reported to Sentry with a fixed text and no address, a hash that matches one of the 100 rows examined is still honoured, and a hash that matches none of them is not struck against any row: nothing is struck, nobody is mailed, nothing is confirmed, and the answer is `false`. **The owner of the link still wins** (12.0.0): when no examined row matches, the rows that hold the address and the digest of the submitted token are read (and, only when the submitted text is exactly 50 characters of `[0-9a-v]`, the rows that hold that text, a token written by 11.0.0 or earlier), every row found goes through the same constant-time compare and the normal valid-hash path below, and the link confirms. So squatting an address on more than 100 accounts cannot lock its real owner out; whoever holds no valid token gets `false`, as before, and the Sentry event stays. A stored digest sent back as the token is never accepted. The extra reads cost up to two queries on a polluted address; the Sentry event is what tells you to clean the collection up. If no row is found it returns `false` (nothing is logged or reported). That `false` is deliberate, by owner decision: a throw here would tell the caller the address is unknown (the former `@fixme throw` tag in source is gone).
- On mismatch: if `requestTimes` is `undefined` it throws `throwInternalError()` (500); otherwise it calls `incReqTimes(user._id)` (awaited) and detaches the warning to the owner of the address, and returns `false`. The warning is the optional `mailer.wrongHashNotice(uEmail)`, which carries no count (this flow has no lockout, so a count of attempts remaining would be false), or `mailer.wrongHash(uEmail, requestTimes + 1)`, the strike this attempt makes, for a mailer without it (12.0.0; through 11.x the count was always sent). The mail is skipped when the strike is above 5, and a mailer that rejects or throws is reported to Sentry instead of reaching the caller (see [`notify`](./internal.md#notify)). The mutation has no lockout, so the counter keeps climbing past 5 on repeated wrong hashes; the owner has been warned five times by then.
- On match: if `dateLastReq` is `undefined` it throws `throwInternalError()` (500). Otherwise it compares `dateLastReq` against "3 days ago" (`StringLib.isoToTimestamp`): if the request is older than 3 days it detaches `mailer.emailChangeRequestTooOld(uEmail)` and returns `false` (12.0.0: a notice about the change of address, which never mentions the activation link or registering again; a mailer without that member gets `mailer.hashReqTooOld(uEmail)` as before); else if `account.deleted` it returns `false` silently; else if `account.disabled` it detaches `mailer.accountDisabled(uEmail)` and returns `false`; otherwise it re-checks that no other account already owns that email as `login.email` (`UserBase.countDocuments`) and, if free, calls `confirmNewEmail(user._id, uEmail)` and returns `true` — or returns `false` if the email was claimed in the meantime. That "already taken" check and the confirmation are two calls, not one atomic step: two rows that hold the same pending address and are confirmed at the same instant, each with its own valid hash, can both pass the check. The guarantee that a login address is held by one account is a unique index on it (`login.email`, or the field behind `paths.email`): `UserBase` and the admin model declare it (12.0.0), and a model of your own must. With the index the second write is rejected by the database with a duplicate-key error (`errorResponse.code` 11000, on the error or on its `parent`), and the mutation answers `false`, the same as for the sequential case; **before 12.0.0 that error was not caught and the request errored** (a new `false` answer, see the changelog). Any other error of the write goes to the caller. Without the index both writes succeed and two accounts share one login address.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `String!` | The new email address being confirmed; matched against `account.email.newEmailTmp` |
| hash | `String!` | Confirmation token from the change-email link; its digest is matched against `account.email.hash` |

**Returns:** `Boolean!` — `true` only when the hash matches, the link is fresh (≤ 3 days), the account is neither deleted nor disabled, and the target email is still free; `false` on every other rejection branch.

**Throws:**
- `400 Bad Request` — `checkEmailLen` validation failure (empty, or longer than 255 characters, after the lower-case and trim).
- `500 Internal Server Error` — stored record is missing `dateLastReq` (on hash match) or missing `requestTimes` (on hash mismatch); both are defensive branches that throw but do not currently call `Sentry.captureException` themselves (reporting is planned, not wired up yet).

**Notes:** Does **not** open a mongoose session/transaction — reads (`find`, `countDocuments`) and writes (`confirmNewEmail`, `incReqTimes`) are separate, non-atomic calls. Several rejection paths that arguably warrant a thrown error instead return `false`. The "email not found" one is settled as deliberate (see above); the others live in `src/private/lib/access/emailChangeHandlers.mts` and are a known, intentional-for-now quirk — do not silently change any of them.

The projection has to list every field the resolver reads. `account.email.requestTimes` was missing from it up to and including 5.1.0, and on a `.lean()` read a field left out of the projection is simply absent — so the hash-mismatch path always hit `typeof requestTimes === 'undefined'` and threw `500`. The strike counter never advanced, `SocketLabsLib.wrongHash` never reached the account owner, and a wrong hash (`500`) was distinguishable from an unknown address (`false`), which told a caller that a given address had an email change pending. Add a field to the handlers, add it to the projection in `loadVerifyContext` (`src/private/lib/access/emailChangeHandlers.mts`, see [`internal.md`](./internal.md#emailchangehandlers)); the lookup and the two branch handlers live there so this file stays under the FTA score target.

The `account.deleted` / `account.disabled` checks read the raw stored values: this is a `.lean()` query, so Mongoose casting never runs. They are real booleans only on data that `scripts/migrate-account-disabled-to-boolean.mjs` has been through — a legacy string `'false'` is truthy and rejects the confirmation. The migration is the fix; the mutation deliberately does not coerce. The script is not in the npm package: get the copy at tag `v12.0.0` or later with `git clone --depth 1 --branch v12.0.0 https://github.com/Axiumine/koa-utils.git`, or from `https://raw.githubusercontent.com/Axiumine/koa-utils/v12.0.0/scripts/migrate-account-disabled-to-boolean.mjs` (details in [graphql-models.md](./graphql-models.md); older tags lack its compare-and-set write).

Since 5.3.0 the model, the field paths and the two writers come in through `createEmailChangeHashVerifyMutation({ model, paths, confirmNewEmail, incReqTimes, mailer? })`; `emailChangeHashVerify` is that factory applied to `UserBase` with the default paths, so the queries and the projection above are those it runs. The projection is now built from the same map the reads use, which is what structurally prevents a repeat of the missing-`requestTimes` bug. A consumer on another account model builds its own via [`createVerifyEmailFlow`](./lib-access.md).

`mailer` is the one **optional** dependency — `IVerifyEmailMailer`, defaulting to `defaultVerifyEmailMailer` ([`verifyEmailMailer`](./lib-access.md#verifyemailmailer)), which is SocketLabs behind a 15-minute per-address, per-template debounce. Optional because this factory is public and pre-existing callers pass four keys; the guard chain's internal factories take theirs as required. The three notifications above are the same three the unauthenticated verify-email route can reach, so they share that debounce — keyed on the address lower-cased and trimmed, so case variants of one address share one window: two wrong hashes for one address inside the window increment the counter twice and mail once. `createVerifyEmailFlow` passes its own flow-scoped mailer here, so a flow's `mailThrottle` covers this mutation too.
