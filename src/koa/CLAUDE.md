# src/koa — agent rules

Repo-wide rules in root `CLAUDE.md`. Editing this file → Rule 0 there first (caveman ultra via `caveman:caveman` skill; skill missing = blocked).

## Tokens, cookies, Redis

- Redis keys: prefix all with `redisKeyPrefix()` (`src/private/lib/redisKeyPrefix.mts`), read at call time. Never `process.env['REDIS_KEY']` direct, never `?? ''`: unset must throw a plain `Error` naming the var (it once put `undefined` in every key). Refresh → `${prefix}refresh:<uuid>`, access → `${prefix}access:<uuid>`. `authenticatedLogoutHandler` read it after `verifySignedRefreshToken`.
- `verifySignedRefreshToken` return `refresh:<uuid>` — `refresh:` prefix already included. Never double-prefix.
- `verifySignedRefreshToken` read `Cookie` header through `readCookiePair` (`src/private/lib/`), the 1 place that read the pair. More than one cookie of either name of the picked pair (`refresh_token` / `refresh_token.sig`, or `__Host-` pair; empty value counts) → 401 `Duplicate Refresh Cookie`, before the 499 checks and before the signature. Signature checked over `<name>=<token>` with picked pair's own name. Logout handler call same fn → same refusal. Never go back to first-wins or last-wins: a cookie planted by a sibling subdomain would pick the session.
- Cookie name = `REFRESH_COOKIE_HOST_PREFIX` (unset / empty / `false` off, `migrate`, `true`, else plain `Error` naming var). Names + `refreshCookieMode()` live in `src/private/lib/refreshCookieMode.mts`, nowhere else hard-code a name. `ICookies`, `TCookieRefreshToken`, `IContextLogin` stay type-only (c8 + Stryker exclude them → no runtime code there).
- Mode read at every call, never at module evaluation, never stored: module-level const frozen by module cache, read before importers ran `loadEnv()`. Module imports nothing (no `loadEnv`) → `peer-reach.json` unchanged. A bad value must reach the app, so it is never read inside a `try` whose `catch` swallows: factories `authenticatedAuthorizationHandler(keys)` / `authenticatedLogoutHandler(keys)` call it at creation → app stops at start; `verifySignedRefreshToken` first line; `logout` before its `try`; `refresh` + `issueLoginSession` before first Redis write.
- Read: off = `refresh_token` pair; `true` = `__Host-` pair only, old pair ignored (not duplicate, not error); `migrate` = `__Host-` pair if both names occur, else old pair (half pair must not hide old: proxy securing 1 of 2 names would lock users out). Write (`setLoginCookies`): off = 1 call as before; `true` = `__Host-` set + old expired; `migrate` = `__Host-` set + old expired if request carries complete `__Host-` pair ("proven"), else old set too, same value. No request header → not proven. Clear (`clearRefreshCookies`): off = old only, `migrate` / `true` = both, `__Host-` first.
- Never pass `secure: true` for `__Host-`: Koa throws over plain-HTTP view. Proxy adds `Secure`. Browser drops `__Host-` header without it, clearing one too.
- Specs pinning name or single `set` call import `test/helpers/refreshCookieEnv.mts` (root hooks: var unset per test, restored after; env file of a tree may set it). Unit specs prove headers, not browser: docs say browser not run.
- Session id (`ctx.state.user.id`): guards set an `ObjectId` from `parseSessionUserId` (hash `id` not 24 hex → 498). `refresh` read it via `readRefreshState`: string or `toHexString()` text, exactly 24 hex, else 499. Lower-cased text goes into both new hashes.
- `redData?.disabled` / `redData?.deleted` truthy for strings `'true'` **and** `'false'` — Redis store all as string. Storage code set them only when actually blocking. Keep that way.
- `tokenOptions.secure = false` intentional — TLS terminate at Nginx, `secure` set there. Never change in source.
- No constant replacing `accessTokenExpiry()` jitter (1800–5459 s: 30 min to 90 min 59 s).

## Session mark

- `authenticatedResourceHandler` order: `HGETALL` → blocked check → id parse → `assertAccessStamp` (1 `GET` of `stamp:<id>`, `isStampCurrent`, stale → 498 `throwAccessTokenExpiredOrDeleted`) → `ctx.state.user = { ...redData, id }` (`stamp` ride in `redData`). Check live in `@private/lib/access/assertAccessStamp.mjs` → handler arrow fn at complexity cap 10, never inline it.
- `authenticatedAuthorizationHandler` → `requireRefreshStamp` (`ensureUserStamp` + `isStampCurrent`, stale → 498 `throwRefreshTokenExpiredOrDeleted`) → sets `ctx.state.user.stamp` to the mark it validated. `refresh` 499 without non-empty `stamp`.
- The `GET` of the mark must reach the primary and must never be cached: no `useReplicas`, no per-request or per-process memo, no short TTL. A cached mark reopens a window in which a revoked session still works. This holds for every guard, including one written in a spec helper.
- Stale session and unknown token answer the same 498. Never add a distinguishable status or title for "revoked": the caller must not tell them apart.
- `authenticatedLogoutHandler` ignores the mark on purpose: logout of a revoked session must still delete its keys.
- Spec stubs of `redisClient` for these handlers need `get` (resource) and `multi` (refresh guard) → use `fakeRedisStore` (`test/CLAUDE.md`).

## Pitfalls

- `tdwKoaErrorHandler` skip body for status `[100,101,102,204,205,304]`. New 304-returning route → clients must not expect JSON. List = `createKoaErrorHandler` default.
- `createKoaErrorHandler` = 0 peers, runtime + `.d.mts`. Imports only `./I*.mjs` types. `graphql` / Sentry / dotenv / `koa` need → `tdwKoaErrorHandler`, never factory. `PEER_BUDGET` in `test/package/peerReach.spec.mts` pin it.
- Factory: status, body, report, emit in ONE sync `catch`, `emit` last. Defaults `err?.status || 500` — `||` not `??` (0, NaN → 500). `options?.x ?? default`, not `= {}`. Callbacks never in `try`/`catch` (throwing `report` reject, skip `emit`). Body check read `ctx.status` back, not assigned value (Koa setter rewrite it). `noBodyStatuses` copied to `Set` at creation.
- `tdwKoaErrorHandler` stay NOT `async` (0 extra microtask ticks), name + length 2 kept. `NODE_ENV` read per call inside `report`. Thrown `null`/`undefined` → `TypeError` kept, owner decision.
- `test/koa/tdwKoaErrorHandler.parity.spec.mts` oracle = frozen 7.2.0 copy. Never edit to follow `src`. 3 legacy specs stay unchanged = proof.
- `src/koa/router/verifyEmail.mts` carry **no** `/* c8 ignore start/stop */`. Block existed because first statement was ESM live binding sinon cannot stub → try-body dead code in suite. Deps injected now, 3 paths covered. Never reintroduce ignore. Never go back to importing collaborators direct.
- `routerVerifyEmail` guards live in `src/private/lib/access/`. Every guard redirect to `EMAIL_CHECK_LINK` — a second redirect target on this unauthenticated route creates an account-existence oracle. See `src/private/CLAUDE.md` before changing any guard's redirect.

## Docs, same commit

|Changed|Update|
|---|---|
|`src/koa/*.mts`|`docs/code/koa-core.md`|
|`middleware/**`, `router/**`|`docs/code/koa-middleware.md`|
