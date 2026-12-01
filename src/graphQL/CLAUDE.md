# src/graphQL — agent rules

Repo-wide rules in root `CLAUDE.md`. Editing this file → Rule 0 there first (caveman ultra via `caveman:caveman` skill; skill missing = blocked).

## Shapes

- **New error** → wrap `throwGraphQLError(status, title, desc)` in new `src/graphQL/throw/throwXxxError.mts`. Never raw `GraphQLError` from business code.
- **New mutation** → export obj with `description`, `type`, `args`, `resolve`. DB work in `mongoose.startSession()` + `session.withTransaction(...)`, `endSession()` in `finally`. Catch with `catch (e: unknown) { tryCatchRethrow(e) }`. Param `unknown` → no cast, no `GraphQLError` import for it.
- **Login mutations (`login4Ever`, `loginAdmin`, `loginRememberme`) never call Sentry direct.** Catch = `tryCatchRethrow` only → it report once an error that is not `GraphQLError` / dup key / `[Validator]`. Wrong password / unknown address / disabled = expected `GraphQLError` 401/403 → answered, never reported (1 event per wrong login = anyone burn consumer Sentry quota; no limiter). Pinned in `loginMutations.mutation.spec.mts`.
- **Mongo errors in mutation: no branching.** `tryCatchRethrow` → `throwIfMongoErr` map `DuplicateKeyError` → 409, `[Validator]`-prefixed msg → 400.
- Resolver take email/pwd → `email.toLowerCase().trim()`, then `checkEmailLen(uEmail)` / `checkPwdLen(password)`. First thing.

## Pitfalls

- `customFormatErrorFn` **re-throw** GraphQL errors, not return them. By design → Koa error middleware catch them.
- `emailChangeHashVerify` returns `false` on branches that arguably need a throw. The "email not found" branch is settled: the owner decided on 2026-11-10 that it stays `false`, because a throw there would tell the caller the address is unknown, and its `@fixme` tag was removed. The other `false` branches live in `src/private/lib/access/emailChangeHandlers.mts`: hash mismatch (count + notice), link older than 3 days, deleted, disabled, address taken. Missing `dateLastReq` or `requestTimes` → `throwInternalError()` (500), not `false`. Never change any of them silently → coordinate with owner. Newest `false` (12.0.0): duplicate key from `confirmNewEmail` (unique `login.email` index refused 2nd write) via `isDuplicateKeyError`; other write errors rethrow. Changelog entry + `graphql-mutations.md` carry it.
- **Indexes on user models.** `UserBase` (unique `login.email`, sparse `account.email.newEmailTmp`) + `UserAdminKoaUtils` (unique `login.email`) declare via `schema.index(...)`, then `logIndexFailures(model, 'Name')`. Mongoose swallow refused build → log is only signal. No Sentry import in model files (optional-peer boundary). `schema.indexes()` pinned by spec; change = breaking → `graphql-models.md` "Indexes" + `docs/security.md` L21 + changelog, same change. Real-server proof: `userIndexes.mongod.spec.mts`, `signUp.parallel.mongod.spec.mts`.
- `signUp` existing address → never change row, send ONE notice **after** transaction ended, then throw 409. Notice via `defaultVerifyEmailMailer` → **throttled**: process-wide, 15 min per address per notice → repeat `signUp` mails once per window, 409 every call. Notice: valid / disabled / deleted truthy → `emailAlreadyValid`; unconfirmed + unflagged → `registrationPending` (names password reset, never activation link; mailer w/o it → `emailAlreadyValid`). Flags read raw via `readSignUpState`, never coerced. Mailer fail → Sentry only, never 500. Privacy/timing trade-off → keep notice **and** 409.
- `signUp` new row → verification mail **after** commit, once, with hash of run that committed, never inside `withTransaction` callback (driver re-run → 2nd link, 2nd hash). Sent direct `new SocketLabsLib().sendEmailVerify`, not via mailer → **not** throttled. Fail (resolve `false` or reject) → Sentry only, answer `true`; real-lib fail → 2 events (exception, then `[signUp] verification mail not sent`), both kept on purpose. Way back for lost mail = password reset (verifies address, 12.0.0). Bad `APP_DOMAIN` (`isAppLinkBaseUsable`) → 500 before any write, after `checkPwdLen`, before session; Sentry text fixed, never the value.
- **Projection trap.** Stub of `findOne` discarding `.select()` arg hide projection bug; `.lean()` make it silent — field outside projection simply absent, no error. `emailChangeHashVerify` omitted `account.email.requestTimes` through 5.1.0 → hash-mismatch path threw 500 every time → strike counter never advanced, owner never warned, 500-vs-`false` told caller an email change pending. Green 100% gate whole time: stub decide doc shape → doc never disagree with projection. Stub a projected read → capture projection string, assert it cover every field resolver read. Ref: `selectedFields` in `test/graphQL/schema/mutations/emailChangeHashVerify.spec.mts`.
- Refresh cookie name never hard-coded in a mutation: `setLoginCookies` (login, `refresh`) + `clearRefreshCookies` (`logout`) take it from `REFRESH_COOKIE_HOST_PREFIX` (`src/private/lib/refreshCookieMode.mts`, read at each call). `logout` reads the mode + `redisKeyPrefix()` before its `try` (its `catch` swallows errors, a bad value or an unset `REDIS_KEY` must reach the app); `refresh` + `issueLoginSession` read it before their first Redis write (else `setLoginCookies` throws after the session was stored). → `src/koa/CLAUDE.md`.
- Access-flow mutations (`resetPwd`, `updatePassword`, `emailChangeHashVerify`) take collaborators as deps, bound in `src/lib/access/create*Flow.mts`. Never re-hardcode `UserBase` or literal field path. → `src/lib/access/CLAUDE.md`.
- `UserBase` / admin model: secret paths `select: false` + deleted in `toJSON` → a new query reading one names it (`.select('+login.password')` or listed in inclusive projection). `toJSON` run once per root doc, chain global `toJSON` transform, delete secrets last. Sub-document alone (`doc.login`), parent select (`select('login')`), `aggregate`, `populate`, raw driver, in-memory doc not covered → project what resolver return.
- Field invariants (`account.email.hash` vs `account.resetHash`; `disabled`/`deleted` = `Boolean`; tokens stored as digest) → root `CLAUDE.md` "Security invariants". Read before touching either.

## Docs, same commit

|Changed|Update|
|---|---|
|`models/**`|`docs/code/graphql-models.md`|
|`schema/context/**`, `schema/interfaces/**`|`docs/code/graphql-context.md`|
|`schema/mutations/**`, `schema/GraphQLInput/**`|`docs/code/graphql-mutations.md`|
|`schema/types/**`|`docs/code/graphql-types.md`|
|`throw/**`, `status.mts`|`docs/code/graphql-errors.md` — quote status, `title`, `description` verbatim|
