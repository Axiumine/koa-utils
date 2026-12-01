# src/koa — agent rules

Repo-wide rules in root `CLAUDE.md`. Editing this file → Rule 0 there first (caveman ultra via `caveman:caveman` skill; skill missing = blocked).

## Tokens, cookies, Redis

- Redis keys: prefix all with `${process.env.REDIS_KEY}`. Refresh → `${REDIS_KEY}refresh:<uuid>`, access → `${REDIS_KEY}access:<uuid>`.
- `verifySignedRefreshToken` return `refresh:<uuid>` — `refresh:` prefix already included. Never double-prefix.
- `redData?.disabled` / `redData?.deleted` truthy for strings `'true'` **and** `'false'` — Redis store all as string. Storage code set them only when actually blocking. Keep that way.
- `tokenOptions.secure = false` intentional — TLS terminate at Nginx, `secure` set there. Never change in source.
- No constant replacing `accessTokenExpiry()` 30–90 min jitter.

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
|`src/koa/*.mts`, `router/**`|`docs/code/koa-core.md`|
|`middleware/**`|`docs/code/koa-middleware.md`|
