# Koa — Auth Middleware & Router

This section covers the Koa-level authentication surface: the two Redis-backed session guards (`authenticatedResourceHandler` for general API resources, `authenticatedAuthorizationHandler` for the refresh endpoint), the shared cookie-signature verifier they build on (`verifySignedRefreshToken` / `TCookieRefreshToken`), the logout middleware (`authenticatedLogoutHandler`), an inert pass-through (`debugHandler`), and the email-verification route handler (`routerVerifyEmail`). All middleware here are curried factories — call them once (optionally with args) to get back the actual `(ctx, next) => Promise<...>` Koa middleware. Each reads its credential from a header or cookie, looks the session up in Redis under `${process.env.REDIS_KEY}` + key, and either populates `ctx.state.user` or throws a `GraphQLError` with an HTTP status via `throwGraphQLError`.

## `authenticatedResourceHandler`

**Import:** `import { authenticatedResourceHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedResourceHandler'`

**Signature:**
```ts
export const authenticatedResourceHandler: () => (ctx: IContextAuthenticatedResource, next: Next) => Promise<unknown>
```

General-purpose resource guard. Reads `ctx.request.header.authorization`, expects the literal prefix `Bearer access:`. Strips `Bearer ` (keeping the `access:` prefix) to get the key, then validates that the UUID portion (`key.slice('access:'.length)`) is a well-formed v4 UUID via `isValidUuidV4` — if not, throws `throwMissingMalformedInvalidToken()` before ever building the Redis key or calling `redisClient.hGetAll`. Otherwise builds the Redis key `<REDIS_KEY>access:<uuid>` (the prefix is read at each request; unset is a plain `Error` that names it) and reads it with `redisClient.hGetAll`. If the hash exists, the raw Redis object is shallow-copied (`{ ...redSession }`, so the guard owns a plain object and nothing relies on the prototype of the client's reply; node-redis 6.3.1 over RESP 3 answers an object with `Object.prototype`, seen against Redis 8.10.3) and checked for `redData?.disabled` / `redData?.deleted` — both are truthy for the *strings* `'true'`/`'false'` alike, so storage code must only ever set them when actually blocking. The `id` field must then be a string of exactly 24 hex digits (`parseSessionUserId`, internal, either case): a hash with no `id`, an empty one or a malformed one is not a session and is refused with the same 498 as an unknown token, never turned into an ObjectId (the `disabled` / `deleted` check runs first, so a blocked hash without `id` still answers 403). Then one `GET` of the user's mark, `<REDIS_KEY>stamp:<id>` (`readUserStamp`), and `isStampCurrent(redData.stamp, mark)`: a session whose stamp is not current answers the same 498 as an unknown token, so the caller cannot tell a revoked session from an expired one (see [the per-user mark](./lib-utilities.md#session-revocation-the-per-user-mark)). Otherwise `ctx.state.user` is set to `{ ...redData, id: new Types.ObjectId(redData.id) }` (all other hash fields pass through as strings, `stamp` included). If the hash is empty (expired/deleted token), the handler still allows the request through when `ctx.request.header['x-introspectioncode']` passes `verifyIntrospectionCode` (internal service-to-service bypass) — otherwise it throws. Since 6.0.0 that check is environment-gated: it returns `false` unless `process.env.NODE_ENV` is `'development'` or `'test'`, so under any other value — production, staging, or an unset variable — the header is ignored and the request is refused even with `INTROSPECTION_CODE` correctly set. Ends by calling `next()`.

**Returns:** `(ctx, next) => Promise<unknown>` — the Koa middleware; resolves with whatever `next()` resolves with when authorized (or introspection-bypassed).

**Throws:**
- `412 Precondition Failed` (`throwPreconditionFailedNoAuthHeader`) — `authorization` header absent.
- `499 Token Required` (`throwAccessTokenRequired`) — header present but doesn't start with `Bearer access:`.
- `499 Token Required` (`throwMissingMalformedInvalidToken`) — prefix present but the UUID portion of the key is not a well-formed v4 UUID.
- `403 Forbidden` (`throwForbiddenError`) — Redis session found but `disabled`/`deleted` is set.
- `498 Invalid Token` (`throwAccessTokenExpiredOrDeleted`) — no Redis session for the key and no valid `x-introspectioncode` (a matching header does not count outside `NODE_ENV` `'development'` / `'test'`), **or** a Redis hash exists but its `id` is missing or is not 24 hex digits, **or** the session is no longer current under the user's mark (a revoke). The introspection header never rescues the second and third cases.
- `500 Internal Server Error` — the `HGETALL` or the `GET` of the mark fails.

**Notes:** reads env `REDIS_KEY` (at each request: unset is a plain `Error` that names it, empty means no prefix), `INTROSPECTION_CODE`, `NODE_ENV` (the last two via `verifyIntrospectionCode` — `NODE_ENV` gates whether `INTROSPECTION_CODE` is consulted at all, 6.0.0+). Populates `ctx.state.user.id` as a Mongoose `ObjectId`, not a string. The library always writes `id` into the session hash (`setRedisLoginSession`, `refresh`); a hash without one only appears when other code `HSET`s a field on a key that already expired, which makes Redis recreate the key without a TTL. Such a leftover is refused, not authenticated as a freshly generated user. Calls `loadEnv()` at module scope (the internal `dotenv` facade: loads the environment file when `dotenv` is installed, does nothing otherwise).

**Cost of the mark check.** One more Redis round trip per authenticated request: a `GET`, made after the `HGETALL` and so not pipelined with it. It is read-only, O(1) and 33 bytes, and it is not cached, on purpose (a cache would reopen the window in which a revoked session still works). It must reach the primary: do not set `useReplicas` on a cluster client. The Redis user of a resource-only service needs `HGETALL` and `GET` (ACL table in [lib-utilities.md](./lib-utilities.md#redis-commands-and-acl)).

**Ending the sessions of a user.** To end every session of a user at once, write the account's `disabled` or `deleted` flag in your database and then call `revokeUserSessions(userId)` (`@axiumine/koa-utils/lib/Redis/revokeUserSessions`). It is one write and needs no list of the user's session keys. Every access and refresh session of that user issued before the call fails at its next check with the 498 above; a request whose `GET` already passed may finish, and the next one is refused. Nothing in the package notices a disabled or deleted account by itself, and `refresh` never reads the user, so this call is what closes the hole. A periodic sweep that revokes every disabled and deleted account makes it safe against a process that dies between the write and the call (recipe in [lib-utilities.md](./lib-utilities.md#recipe-end-the-sessions-of-a-disabled-or-deleted-account)).

**Blocking one session.** A session is two Redis hashes, `access:<uuid>` and `refresh:<uuid>`, and each handler reads only its own. This handler never reads the refresh hash, so a `disabled`/`deleted` flag set on an access hash alone is undone by the next `refresh` (the new access hash is built from the refresh hash). To block one session by flag, set the flag on the refresh hash **and** on every live access hash of that session. The `access` field of a refresh hash names the access token issued with it (`setRedisLoginSession` and `refresh` write it; `logout` reads it), but an access token issued before a `refresh` stays valid until its own TTL, and no flag reaches it. Write the flag only to a key that still exists: HSET on a key that has just expired creates a new hash with no TTL, which then stays in Redis until it is evicted, so do the check and the write as one step (an `EXISTS`-guarded Lua script, or `WATCH` + `MULTI`). Never write an empty string or a non-flag field to such a key, and unblock with `HDEL`, since any non-empty value, `'false'` included, blocks. See `isSessionBlocked`.

**Your own guard.** A guard of yours that reads the `access:` or `refresh:` hashes of this package must apply the same rule, or it keeps accepting revoked sessions. Test the `id` first: `readUserStamp` throws a `TypeError` for anything but 24 hexadecimal digits, so a hash with a missing or malformed `id` would answer `500` instead of the answer of an expired token:

```ts
import { redisClient } from '@axiumine/koa-utils/dataSources/Redis'
import { isStampCurrent } from '@axiumine/koa-utils/lib/access/isStampCurrent'
import { readUserStamp } from '@axiumine/koa-utils/lib/Redis/readUserStamp'

const prefix = process.env['REDIS_KEY'] // required from 12.0.0; an empty string means no prefix
if (prefix === undefined) throw new Error('REDIS_KEY is not set')
const session = await redisClient.hGetAll(`${prefix}${key}`) // key: 'access:<uuid>'
const id = session['id']
if (id === undefined || !/^[0-9a-f]{24}$/i.test(id)) throw new Error('no session') // unknown or malformed session: answer as for an expired token
const mark = await readUserStamp(id)
if (!isStampCurrent(session['stamp'], mark)) throw new Error('revoked') // treat as expired
```

The same holds for another service on the same Redis and for a node that still runs the previous release: they ignore the mark, so they accept a revoked session. Finish the roll-out before you rely on a revoke ([security.md](../security.md#upgrading-from-11x-session-revocation)). If you write your own `access:` and `refresh:` hashes, write `stamp` into both (recipes in [lib-utilities.md](./lib-utilities.md#recipe-your-own-login)).

## `authenticatedAuthorizationHandler`

**Import:** `import { authenticatedAuthorizationHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedAuthorizationHandler'`

**Signature:**
```ts
export const authenticatedAuthorizationHandler: (keys: Keygrip) => (ctx: IContextRefresh, next: Next) => Promise<unknown>
```

Guard for the **refresh endpoint only** — not a general resource handler. The client sends the refresh token as a signed cookie (no `Authorization` header involved here). Delegates cookie parsing + signature verification to `verifySignedRefreshToken(ctx, keys)`, which returns an already-prefixed Redis key (`refresh:<uuid>`). Looks that key up with `redisClient.hGetAll`; if present, applies the same `disabled`/`deleted` → 403 check as `authenticatedResourceHandler`, then requires `redData.id` to be a string of exactly 24 hex digits (`parseSessionUserId`, internal) then calls `ensureUserStamp(userId)` (`MULTI`, `SETNX`, `EXPIRE`, `GET`, `EXEC` on the user's mark key: it creates a seed when the user has no mark, renews the TTL and answers the current mark) and compares it with the session through `isStampCurrent(redData.stamp, mark)`. A stale session gets the 498 of an expired session. Finally it sets `ctx.state.user = { ...redData, id: new Types.ObjectId(redData.id), refreshToken: refreshTokenRedis, stamp: mark }`, where `stamp` is the mark the session was validated against: for a stamped session it equals the stamp of the hash, and for a legacy session (no `stamp` field) it is the current seed, so the lineage of that session is stamped from then on. A hash with no `id`, an empty one or a malformed one is refused with the same 498 as an unknown session, so `refresh` can never write a generated user id into a new 90-day session. If the Redis hash is empty, falls back to the `x-introspectioncode` bypass exactly like the resource handler — including the 6.0.0 `NODE_ENV` gate, so the header is inert outside `'development'` and `'test'` — else throws. Ends with `next()`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| keys | Keygrip | Keygrip instance (secret keys) used to verify the refresh cookie pair: `refresh_token` / `refresh_token.sig`, or `__Host-refresh_token` / `__Host-refresh_token.sig` under `REFRESH_COOKIE_HOST_PREFIX` (see `verifySignedRefreshToken`). |

**Returns:** `(ctx, next) => Promise<unknown>` — the Koa middleware; resolves with whatever `next()` resolves with.

**Throws:** a plain `Error` that names `REFRESH_COOKIE_HOST_PREFIX` when the factory is called with that variable set to a value other than unset, empty, `false`, `migrate` or `true`, so the app stops at start; the same `Error` at each request if the variable changed since. Everything `verifySignedRefreshToken` can throw (`412`, `499` ×2, `401` — see below), plus:
- `403 Forbidden` (`throwForbiddenError`) — session marked `disabled`/`deleted`.
- `498 Invalid Token` (`throwRefreshTokenExpiredOrDeleted`) — no Redis session for the refresh key and no valid `x-introspectioncode` (a matching header does not count outside `NODE_ENV` `'development'` / `'test'`), **or** a Redis hash exists but its `id` is missing or is not 24 hex digits, **or** the session is no longer current under the user's mark, a revoke (the introspection header never rescues those two cases).
- `500 Internal Server Error` — the `HGETALL` or the ensure transaction fails (the Redis user of the refresh service needs `MULTI`, `EXEC`, `SETNX`, `EXPIRE` and `GET` as well).

**Notes:** `ctx.state.user.refreshToken` is stored **with** its `refresh:` prefix already applied — do not re-prefix it downstream. Reads env `REDIS_KEY` (at each request: unset is a plain `Error` that names it, empty means no prefix), `INTROSPECTION_CODE`, `NODE_ENV` (the last two via `verifyIntrospectionCode` — `NODE_ENV` gates whether `INTROSPECTION_CODE` is consulted at all, 6.0.0+). A `disabled`/`deleted` flag on the refresh hash gives `403` here and stops further refreshes, but the access tokens already issued stay valid until their TTL, and `refresh` does not revoke the previous access token. To end all of them at once call `revokeUserSessions`: see "Ending the sessions of a user" under `authenticatedResourceHandler`. `refresh` refuses (`499`) a call unless `ctx.state.user` exists, its `refreshToken` is a non-empty string, its `id` is an ObjectId or a string of exactly 24 hexadecimal digits and its `stamp` is a non-empty string (the id is read as text and lower-cased, any other shape gets the `499`). This handler is the only one in this package that sets all three (`authenticatedLogoutHandler` sets `refreshToken` but no `id`, `authenticatedResourceHandler` sets the `id` and the hash's own `stamp` but no `refreshToken`), so it has to sit in front of `refresh`. A guard of your own in front of `refresh` must set `ctx.state.user.stamp` to the mark it validated the session against (`ensureUserStamp`, then `isStampCurrent`). `refresh` copies that stamp into the new session and never reads the mark itself. A refresh token works once: of two `refresh` calls with one cookie, the one whose `DEL` of the old refresh key answers `1` gets the new session and the other answers `498` (see [`refresh`](./graphql-mutations.md#refresh)), which a client must expect from a second tab.

## `verifySignedRefreshToken`

**Import:** `import { verifySignedRefreshToken } from '@axiumine/koa-utils/koa/middleware/authenticatedAuthorizationHandler/verifySignedRefreshToken'`

**Signature:**
```ts
export function verifySignedRefreshToken(ctx: IContextRefresh, keys: Keygrip): string
```

Parses the raw `Cookie` header (`ctx.request.header.cookie`) by hand — splitting on `;` then `=` per pair — rather than relying on `ctx.cookies`. Which pair is read follows `REFRESH_COOKIE_HOST_PREFIX`, read at each call (`refreshCookieMode()`, a private function; see `setLoginCookies` in `lib-core.md`): unset, empty or `false` reads the `refresh_token` pair; `true` reads the `__Host-refresh_token` pair only, and a `refresh_token` pair in the same request is ignored (neither a duplicate nor an error); `migrate` reads the `__Host-` pair when both of its names occur, and otherwise the `refresh_token` pair, so a half `__Host-` pair does not hide the old one. The reading is done by one private helper, `readCookiePair(header, name)` (`src/private/lib/readCookiePair.mts`; `readRefreshCookiePair` picks the name by the mode), which keeps only the two names of the pair, each in its own local variable, and counts how often each name occurs (an empty value counts); every other cookie is ignored, so a cookie name chosen by the client is never used as a property key. A request that carries more than one cookie of either name of the picked pair (`refresh_token` and `refresh_token.sig`, or the two `__Host-` names) is refused with `401` before anything else is checked: a browser can hold two cookies of one name (a sibling subdomain can plant one for the parent domain, or an old one outlives a change of path), the last one used to win, and the server cannot tell which of two is the real one. `authenticatedLogoutHandler` calls this same function, so it refuses a request with duplicates too. It then verifies the signature with `keys.index(\`${name}=${refreshToken}\`, signature)` (Keygrip), where `name` is the name of the pair that was picked: a pair signed under one name never verifies under the other. Returns the Redis-ready key, `refresh:<uuid>`, under either name.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| ctx | IContextRefresh | Koa-like context exposing `request.header.cookie` as a raw string. |
| keys | Keygrip | Keygrip instance used to validate the cookie signature. |

**Returns:** `string` — `` `refresh:${refreshToken}` `` — the `refresh:` prefix is **already included**; callers must not prepend it again (a documented double-prefix pitfall).

**Throws:**
- a plain `Error` that names `REFRESH_COOKIE_HOST_PREFIX` — the variable holds a value other than unset, empty, `false`, `migrate` or `true`. Read first, so it is thrown also when the request has no `Cookie` header (not a `412`).
- `412 Precondition Failed` (`throwPreconditionFailedNoAuthCookie`) — no `Cookie` header at all.
- `401 Unauthorized` (`throwUnauthorizedError('Duplicate Refresh Cookie')`) — more than one cookie of either name of the picked pair (`refresh_token` / `refresh_token.sig`, or `__Host-refresh_token` / `__Host-refresh_token.sig`; an empty value counts as a cookie). Checked first among the cookie checks, before the two `499` below and before the signature. A browser that holds two such cookies can neither refresh nor log out through the package until the stray cookie is removed at the client or the proxy, or expires (a cookie left over from a change of path expires at most 90 days after the package set it; one planted from a sibling subdomain lasts as long as its planter chose, and the package cannot shorten it); see L28 of `docs/security.md`.
- `499 Token Required` (`throwRefreshTokenRequired`) — the cookie of the picked pair is missing (`refresh_token`, or `__Host-refresh_token`). With `true`, a request that carries the old pair only is this case.
- `499 Token Required` (`throwRefreshTokenSignatureRequired`) — the `.sig` cookie of the picked pair is missing.
- `401 Unauthorized` (`throwUnauthorizedError('Invalid Refresh Cookie signature')`) — `keys.index(...)` returns `-1` (signature doesn't match any registered Keygrip secret).

**Notes:** source carries a `@todo`: *"deve controllare il cookie o l'header o entrambi e cosa fare se manca uno dei due"* (should also consider validating via header, and what to do if only one of cookie/header is present) — currently only the cookie path is implemented; do not silently resolve this without coordinating with the owner.

## `TCookieRefreshToken`

**Import:** `import { TCookieRefreshToken } from '@axiumine/koa-utils/koa/middleware/authenticatedAuthorizationHandler/TCookieRefreshToken'`

**Signature:**
```ts
export type TCookieRefreshToken = {
	[Key in TRefreshCookieName | `${TRefreshCookieName}.sig`]?: string
}
```

where `TRefreshCookieName` is `'refresh_token' | '__Host-refresh_token'` (a type of the private module `refreshCookieMode`; the `.d.mts` imports it by relative path), so the type has the four optional keys `refresh_token`, `refresh_token.sig`, `__Host-refresh_token` and `__Host-refresh_token.sig`.

Shape of the refresh cookies as a map. The four keys are optional because any of them may be absent from the raw `Cookie` header. `verifySignedRefreshToken` no longer builds this map — it reads the two values into local variables — so the type is kept only for consumers that already import it.

## `authenticatedLogoutHandler`

**Import:** `import { authenticatedLogoutHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedLogoutHandler'`

**Signature:**
```ts
export const authenticatedLogoutHandler: (keys: Keygrip) => (ctx: IContextLogout, next: Next) => Promise<unknown>
```

Middleware for the logout endpoint. Reads the signed refresh cookie (`ctx.request.header.cookie`, mandatory) and the `Authorization` header (`Bearer ACCESS_TOKEN`, **optional**: a request with the cookie only is a normal logout, and so is one whose access token has expired). A missing cookie is tolerated **only** when `ctx.request.header['x-introspectioncode']` passes `verifyIntrospectionCode`, which sets an internal `introspection = true` flag and skips all further checks; otherwise `throwPreconditionFailedNoAuthCookie` is thrown. Since 6.0.0 that check is environment-gated the same way as in the other two middlewares: outside `NODE_ENV` `'development'` / `'test'` it always returns `false`, so a missing cookie is never tolerated in production, whatever the header carries. The introspection code only stands in for the cookie: with a cookie present the refresh session is handled even if the header is sent and `Authorization` is missing. When not in introspection mode: calls `verifySignedRefreshToken(ctx as unknown as IContextRefresh, keys)` to get the `refresh:<uuid>` key, then `redisClient.hGet(key, 'id')` — if `null` (already logged out / expired), it expires the refresh cookie through `clearRefreshCookies(ctx, refreshCookieMode())` (`refresh_token` only when `REFRESH_COOKIE_HOST_PREFIX` is unset, empty or `false`; both `__Host-refresh_token` and `refresh_token`, each with its `.sig`, under `migrate` or `true`) and throws `throwAlreadyDone()`; otherwise it sets `ctx.state.user = { refreshToken }` on the `ctx.state` object it was given, leaving every other key of `ctx.state` (request id, locale, tracing set by earlier middleware) as it was; a context with no `state` object (a hand-built one in a unit test, as `IContextLogout` requires it and Koa always creates it) gets an empty one first. It then optionally checks the access token: if `Authorization` is present, starts with `Bearer access:` and ends in a v4 uuid, it looks up `${REDIS_KEY}<access-key>` via `hGet(..., 'id')` — if found, adds `accessToken` to `ctx.state.user`; if the header is missing or malformed, or the session is not found, this is **not** an error (the access session may simply have already expired, which is fine during logout) and `accessToken` stays unset. Ends with `next()`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| keys | Keygrip | Keygrip instance used by `verifySignedRefreshToken` to verify the refresh cookie signature. |

A bad `REFRESH_COOKIE_HOST_PREFIX` throws a plain `Error` when the factory is called (so the app stops at start) and again at each request.

**Returns:** `(ctx, next) => Promise<unknown>` — the Koa middleware; resolves with whatever `next()` resolves with.

**Throws:**
- `412 Precondition Failed` (`throwPreconditionFailedNoAuthCookie`) — cookie header missing and no valid `x-introspectioncode` (a matching header does not count outside `NODE_ENV` `'development'` / `'test'`).
- everything `verifySignedRefreshToken` can throw (`412`, `499` ×2, `401` for a bad signature or for duplicate refresh cookies) when parsing/verifying the refresh cookie. A request with two cookies of one name of the picked pair is refused here too, before any Redis read and before the cookie is cleared.
- `204 No Content` (`throwAlreadyDone()`) — refresh key not found in Redis (already logged out). The refresh cookie is expired first (`clearRefreshCookies`: with `REFRESH_COOKIE_HOST_PREFIX` unset that is `refresh_token` only, `Set-Cookie` with an empty value, plus the `.sig` cookie when the app has `keys`; with `migrate` or `true` both `__Host-refresh_token` and `refresh_token`, each with its `.sig`): the throw ends the request before the `logout` mutation runs, and JavaScript cannot remove an `httpOnly` cookie, so without this a dead 90-day cookie would stay in the browser. `tdwKoaErrorHandler` keeps the header and skips the response body for status `204`, so clients must not expect a JSON payload here. The context needs `cookies` (a Koa context always has it).

**Notes:** reads env `REDIS_KEY` (at each request: unset is a plain `Error` that names it, empty means no prefix), `INTROSPECTION_CODE`, `NODE_ENV` (the last two via `verifyIntrospectionCode` — `NODE_ENV` gates whether `INTROSPECTION_CODE` is consulted at all, 6.0.0+). The access-token half of the flow is deliberately soft-failing (no throw, header optional) — only the refresh half is mandatory for a successful logout. Through 11.0.0 a missing `Authorization` header threw `412` (`throwPreconditionFailedNoAuthHeader`) even though this page called the token optional, and `ctx.state` was replaced wholesale. It never reads the user's mark (see `revokeUserSessions`): a session that was revoked can still log out, which deletes its keys.

## `debugHandler`

**Import:** `import { debugHandler } from '@axiumine/koa-utils/koa/middleware/debug'`

**Signature:**
```ts
export const debugHandler: () => (ctx: IContextRefresh, next: Next) => Promise<unknown>
```

Pure pass-through — performs no validation, populates nothing and produces no output; it immediately calls `next()`. Since 5.6.0 the four `console.debug` calls it used to emit (current timestamp, the full `ctx.request.header` object, `ctx.request.header?.cookie` and `ctx.cookies.get('refresh_token')`) are gone, so the middleware is now inert. The export and its signature are kept for compatibility with consumers that already wire it in; add your own logging inside it if you need the old cookie/header trace back.

**Returns:** `(ctx, next) => Promise<unknown>` — always resolves with whatever `next()` resolves with; never throws.

**Notes:** `ctx` is accepted but unused. Wiring this middleware in has no observable effect.

## `routerVerifyEmail`

**Import:** `import { routerVerifyEmail } from '@axiumine/koa-utils/koa/router/verifyEmail'`

**Signature:**
```ts
export interface IVerifyEmailRouterDeps {
	userData4VerifyEmail: TUserData4VerifyEmail
	assertVerifyEmailAllowed: TAssertVerifyEmailAllowed
	enableEmailAccess: TEnableEmailAccess
}

export const createVerifyEmailRouter: (deps: IVerifyEmailRouterDeps) => () => (ctx: IContextVerifyEmail) => Promise<void>

export const routerVerifyEmail: () => (ctx: IContextVerifyEmail) => Promise<void>
```

Koa **router** handler (terminal — no `next`) for the email-verification link, e.g. `GET /check/verify-email/:email/:hash`. Reads `email`/`hash` from `ctx.params`, lowercases the email (no `.trim()`, unlike `checkEmailLen`/`checkPwdLen` elsewhere in the codebase — the lookup is exact, so a padded address is simply not found), then calls `userData4VerifyEmail(uEmail)` → `assertVerifyEmailAllowed(user, uEmail, hash)` → `enableEmailAccess(uId, uEmail)`. All three get the lower-cased address: the guards mail it and dispose of the row by it, so the URL's spelling would otherwise give every case variant of one address its own mail window, and a disposal keyed on a spelling the database does not hold would match nothing. `assertVerifyEmailAllowed` runs the guard chain internally, in order: `handleIfEmailAlreadyValid` → `handleBadDB` → `handleIfHashBad` → `handleIfAccountDeleted` → `handleIfAccountDisabled` → `handleIfMoreThan3DaysPassed`. A wrong hash is counted and mailed (while the strike is at most 5) but never disposes of the registration: no number of wrong hashes deletes it. The flag guards stay behind the hash check, so nobody without the link can make the package mail the "disabled" notice, and they come before the 3-day guard, the only one that disposes of a row, so a disabled or deleted pending address is never freed by an expired link. The guards' notification mails are detached, not awaited (see [internal](./internal.md#libaccess--verification-guard-chain-handleif-handlebaddb)), so a mailer that fails changes nothing about where the request lands. An address that matches no account redirects to `/x/email-check` with nothing reported to Sentry. On success the handler redirects to `/x/registration-done`. `enableEmailAccess` is conditional on the row still being unverified: when it matches nothing — a concurrent request with the same valid link activated the account first, or the row was removed after the guards read it — it throws `Error('/x/email-check')`, the handler redirects there, and no second welcome mail is sent. The welcome mail `enableEmailAccess` sends after the update is non-fatal: if it rejects (for example the 500 raised when `APP_DOMAIN` is not an absolute `http(s)` URL) the error goes to Sentry and the redirect to `/x/registration-done` still happens, because the account is already activated and the link spent; only a failure of the write itself reaches the catch below. Any thrown `Error` is caught: its `.message` is treated as a redirect path — if it matches `ALLOW_ENCODED_URLS_AFTER_X` (`/^\/x\/[a-zA-Z0-9._\-%/]+$/`), the handler redirects there (letting the internal guard chain drive the failure landing page, e.g. `/x/error?reason=...`); any other message falls back to the generic `/x/error`.

**Returns:** `Promise<void>` — always resolves by calling `ctx.redirect(...)`; never throws outward (errors are caught internally and converted to a redirect).

**Notes:** all of `userData4VerifyEmail`, `enableEmailAccess`, `assertVerifyEmailAllowed`, `handleBadDB`, and the `handleIf*` chain live under `@private/lib/access/**`, and `IContextVerifyEmail` under `@private/graphQL/schema/context/**` — these are internal-only and are **not** exported from the package (`**Import:** _internal — not exported_` for all of them); only `routerVerifyEmail` itself is a public export.

Since 5.3.0 the handler takes its reader, guard chain and writer as arguments, and `routerVerifyEmail` is `createVerifyEmailRouter` applied to the `UserBase`-bound trio — same behaviour, same signature for consumers. Two consequences: a consumer whose accounts live in another collection builds its own router via [`createVerifyEmailFlow`](./lib-access.md), and the `/* c8 ignore start ... stop */` block that used to wrap the whole handler body is **gone**. It was there because the first statement was an ESM live binding sinon cannot stub under the `tsx` loader, so every call rejected on the DB read and only the catch branch was ever reached; with the collaborators injected, the happy path and both catch branches are covered in this package's own suite. Do not reintroduce the ignore block.
