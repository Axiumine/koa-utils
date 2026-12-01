# test — agent rules

Repo-wide rules in root `CLAUDE.md`. Editing this file → Rule 0 there first (caveman ultra via `caveman:caveman` skill; skill missing = blocked).

## Comment style — caveman ultra, machine-enforced

Every comment in `test/**/*.mts` written caveman ultra. Same spec as `CLAUDE.md`, same skill.

1. **Invoke skill first:** `Skill(skill: "caveman:caveman", args: "ultra")`. Read level table + Auto-Clarity out of skill. Never write ultra from memory — spec drift.
2. Skill missing or invocation fail → **STOP**, do not write, warn dev, quote install commands from root `CLAUDE.md` Rule 0 §2. Nothing written.
3. **Ultra = abbrev prose words** (DB, auth, config, req, res, fn, impl), strip conjunctions, `X → Y` for causality, 1 word where 1 word carry it. **Never abbrev or reword code symbols, fn names, API names, error strings, env vars, paths, command lines** — quoted verbatim or wrong.
4. **Auto-Clarity override, not optional.** Full sentences for: why a regression guard exist, security invariant a spec pin, ordered setup where dropped conjunction flip meaning. Compressed-to-ambiguous comment = defect, not style win.
5. **`describe` / `it` description strings are not comments.** Runner print them, consumer read them in CI output → normal prose, never rewritten.
6. **Directive comments are code, not prose.** `eslint-disable*`, `@ts-expect-error`, `@ts-ignore`, `c8 ignore`, `prettier-ignore`, `istanbul ignore` → verbatim, tool parse them.
7. Machine-enforced, step 1 not optional: `PreToolUse` hooks in `.claude/settings.json` run `scripts/caveman-gate.sh`, deny any `Write`/`Edit` to `test/**/*.mts` when skill not installed or not invoked this session. Fail closed. Escape hatch `SKIP_CAVEMAN_GATE=1`, owner only. Blocked write → invoke skill, never delete gate.

## Setup

- Mocha + sinon + chai + `mongodb-memory-server`. No swap.
- Layout mirror `src/`: `src/<area>/<Name>.mts` → `test/<area>/<Name>.spec.mts`.
- `yarn test` = build + run, no coverage check. `yarn test:coverage` = the gate, and the only command deciding a change finished.
- 100% statements / branches / functions / lines, **per file**. Red gate → write test. Never lower threshold, never `.c8rc.json` exclude, never `/* c8 ignore */`.
- Cover every branch, incl unreachable-feeling: each `if`/`else`, every `??` / `?.` / `||` fallback, every `catch`, every early return. 1 uncovered ternary arm in 1 file fail whole run.

## Type-check — `yarn typecheck:tests`

- Gate = `tsconfig.tests.json`, part of `yarn check:static` (after `typecheck:scripts`). Specs get same strict flags as `src/` (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals`). `tsconfig.build-tests.json` stay `noCheck` → mocha build never see a type error, this gate only one.
- No `dist/` needed: `rootDirs` map relative `../dist/x.mjs` imports back to `src/`. Gate green without `yarn build`.
- Fix by precise type first: typed fixture, `satisfies`, narrowing, `: sinon.SinonStub` annotation, `TFakeModel`-style intersection (real type + stub members). `process.env['X']` not `process.env.X`.
- Stub return must match real signature: `redisClient.expire` → `.resolves(1)` not `.resolves(true)`.
- Cast (`as never`, `as unknown as T`) only where spec deliberately feeds partial fake or invalid input. 1 comment on the cast, caveman ultra, say why.
- No `@ts-ignore` / `@ts-expect-error` unless spec literally test a type error. Never change an assertion to silence the gate.

## Property specs — `test/property/*.spec.ts`

- Ext `.ts` not `.mts`: Scorecard Fuzzing scan `*.ts` / `*.tsx` for `fast-check` import, `.mts` → score 0. Only `.ts` dir under `test/`.
- `tsconfig.build-tests.json` + `tsconfig.test.json` + `tsconfig.tests.json` include `test/**/*.ts`. `build:tests` rename emitted `.js` → `.mjs` → mocha glob pick it.
- Cross-file by design → no `src/` mirror. Pure guards only: no DB, no net, no sinon. Import stay 1 line (`import fc from 'fast-check'`) → Scorecard regex per line.
- Comments caveman ultra, same as `.mts`. `scripts/caveman-gate.sh` match `.mts` only → convention here, not machine-enforced. Extend gate = owner call.
- Fail → fast-check print `seed` + `path`. Replay: `fc.assert(prop, { seed, path })`. Counterexample = real `src/` bug or wrong property. Never narrow generator to go green.
- Deeper local fuzz: `FC_NUM_RUNS=100000 yarn test`. Default 500 runs/property.
- No coverage role: `src/` already 100%. Property spec never replace branch-cover spec in `test/<area>/`.

## External services — fakes by default

- ClamAV → `test/helpers/fakeClamd.mts` (PING, SCAN / MULTISCAN, zINSTREAM). S3 → `test/helpers/fakeS3.mts`. Suite need no daemon, no bucket.
- Real S3-compatible server / bucket: `S3_TEST_ENDPOINT`, `S3_TEST_BUCKET`, `S3_TEST_ACCESS_KEY_ID`, `S3_TEST_SECRET_ACCESS_KEY`, `S3_TEST_REGION` (default `auto`) → `test/s3/s3Server.spec.mts` run on it. Presigned-URL tests only there, else pending. Fake check no signature → green fake run prove nothing about refusal.
- Real run write + delete objects → test bucket only. Keys from env, never in repo.
- Redis session → `test/helpers/fakeRedisStore.mts` (`fakeRedisStore()`): stateful, hashes + strings in maps, TTL on a fake clock, atomic `multi`/`exec`. Stubs `hGetAll`, `hGet`, `hSet`, `get`, `setEx`, `setNX`, `expire`, `del`, `multi` on `redisClient`. `fakeRedisMulti` record calls, keep no state → cannot show what a revoke leave behind. `hold(match)` park a command before it take effect, `failNext(match, err)` make it reject, `advance(ms)` move clock. Label of an exec = `multi:` + op names (`multi:setNX,expire,get` = mark ensure). Never-released `hold` = Redis hang. Restore stubs after each spec.
- Refresh cookie → `test/helpers/refreshCookieEnv.mts` (root hooks: `REFRESH_COOKIE_HOST_PREFIX` unset per test, restored after; env file of a tree may set it; set it inside `it` / `beforeEach` via `setRefreshCookieMode`, never `before`). Spec pinning the cookie name or the single `set` call imports it. Real-Koa app `test/helpers/refreshCookieApp.mts` + model jar `test/helpers/cookieJar.mts` (kinds `compliant`, `dropsHost`, `dropsHostSig`). Prove headers, not browser: never claim more in docs.
- `REDIS_KEY` unset → every key site throw (`redisKeyPrefix()`). Spec that reach a key site → set it itself: `useRedisKey()` of `test/helpers/redisKeyEnv.mts` in a `describe` (sets `app:`, restores after), or `process.env['REDIS_KEY']` in own `beforeEach` + restore. Never lean on a `.env` of the tree: CI have none. Unset case → `unsetRedisKey()` + `expectRedisKeyUnset(caught)` (plain `Error`, names the var, no other value leak). Run suite also with `env -u REDIS_KEY`.
- Spec stub `redisClient` for the resource handler → must stub `get` (the mark). For the refresh guard / login / `refresh` → must stub `multi` (mark ensure + session write). Stub of `hGetAll` alone → handler call real `get` on unconnected client → reject, spec fail. Prefer `fakeRedisStore` over hand-rolled stubs.

## Snapshots — `test/__snapshots__/*.json`

- 3 committed JSON, zero-dep (`node:assert` + `test/helpers/snapshot.mts`, no snapshot lib):
  - `public-api.json` ← `test/package/publicApi.spec.mts`. `exports` key → sorted runtime symbol names, dist modules dynamic-imported.
  - `graphql-errors.json` ← `test/graphQL/throw/errorCatalog.spec.mts`. Each `throwXxx` → `{ message, extensions }`. Same spec check `docs/code/graphql-errors.md` quote status, title, description (substring, no table parse).
  - `peer-reach.json` ← `test/package/peerReach.spec.mts`. Static walk over built `dist/` from every `exports` key. Per peer: `runtime` = subpaths loading it at import, `lazy` = subpaths reaching an `import('peer')` call, `typesOnly` = only in `.d.mts`. Diff = reach change → every `runtime` entry of an optional peer must be a subpath whose purpose is that peer. Same spec assert no `"."` / wildcard `exports` key + every bare import is a declared peer.
- Read from repo root via `process.cwd()` → run via `yarn test` / `yarn test:coverage`, not from other cwd.
- Regen: `UPDATE_SNAPSHOT=1 yarn test`. Only on intentional change.
- Snapshot diff in PR = API change. Review like code: removed key/symbol = breaking (major), added = additive (minor), changed error title/status/description = observable behaviour → update `docs/code/graphql-errors.md` same commit.
- Never regen to go green without reading diff. Red snapshot = real API drift until proven otherwise.
- `publicApi.spec.mts` allowlist (`validateMimeTypePdf`, `checkForNSFW`) = dist files deliberately unexported. Owner decide public or not. New unexported dist file → spec fail → add `exports` key, never grow allowlist unasked.
- Writer fn `checkSnapshot` tested both branches in `test/helpers/snapshot.spec.mts`.

## Traps that give green gate over real bug

- **Revoke interleavings.** `test/graphQL/schema/mutations/revokeInterleavings.spec.mts` run reset against login / refresh at every position of their Redis commands, on `fakeRedisStore` + a fake user document with write-conflict. Full prose, because it pins a security property: it also pin `THE HOLE` on purpose, a login of a consumer that write nothing to the user document and read the mark after the credentials can keep a session made with the old password. That spec is the proof of Recipe A / Recipe B in `docs/security.md`. Never delete or weaken it to green a change. A fake document model write-conflict, it is not a run against real MongoDB replica set: never claim more in docs.
- **Reorder of the login steps.** Two specs guard it, each for another reason → run both after any edit to `login*`, `applyPasswordReset`, `updatePassword`. `loginMutations.mutation.spec.mts` pin the order per login: exact event list `read, ensure, stats, commit, session, session` for `login4Ever`, `loginAdmin`, `loginRememberme`, plus "ensure fail / hang → no stats write". Moving `ensureLoginStamp` after the `lastLogin` write, or out of the transaction, fail it. `revokeInterleavings.spec.mts` pin the security consequence (write conflict, rows 10 to 12).
- **Labels in revoke specs.** `R` = revoke called from outside. `REV0` = first revoke, inside the reset transaction (`applyPasswordReset`). `REV1` = second revoke, after the commit (`revokeAfterCommit`). `row N` = one interleaving; legend in the header of `revokeInterleavings.spec.mts`. No outside doc defines them → keep the legend there.
- **Sealed ESM namespaces.** `sinon.stub()` on `@sentry/node` or `sharp` fail: "ES Modules cannot be stubbed". Assert observable effect instead — Sentry never init'd in suite → `captureException` safe no-op — or drive real lib against fixture.
- **Projected reads.** Stub of `findOne` discarding `.select()` arg hide projection bug; `.lean()` make it silent — field outside projection simply absent, no error. Stub decide doc shape → doc never disagree with projection. Spec stub a projected read → capture projection string, assert it cover every field resolver read. Ref: `selectedFields` in `test/graphQL/schema/mutations/emailChangeHashVerify.spec.mts` + `test/private/lib/access/db/getResetPwd.spec.mts`. Cost 5.1.0 a 500 on every hash mismatch.
- **Verify-email mailer debounce.** Build guard from its `create*` with `fakeVerifyEmailMailer()` (`test/helpers/fakeVerifyEmailMailer.mts`, 8 stubs: 6 required + `registrationPending` + `wrongHashNotice`; `fakeLegacyVerifyEmailMailer()` = the 6 only, for fallback specs). Stubbing `SocketLabsLib.prototype` + driving same address twice — or 2 spec files reaching same template with same address — get 2nd send suppressed by **process-wide** 15 min per-address-per-template debounce → surface as bare `expected false to equal true`, order-dependent. Any test exercising bound default get its own unique address.
- **`signUp` mail: notice debounced, verification mail not.** Notice to taken address → `defaultVerifyEmailMailer` → shares same process-wide debounce → 2 `signUp` calls, same registered address → 1 mail. Spec use unique address (`*@a09.test`) or stub `defaultVerifyEmailMailer.emailAlreadyValid` / `registrationPending` (read at call time). Verification mail → direct `SocketLabsLib.sendEmailVerify` after commit, never debounced → every new row mail once.
- **Real `mongod` specs for the flows.** `test/lib/access/resetVerifiesAddress.mongod.spec.mts` (reset sets only `account.email.valid`, old activation link refused as already valid, own-layout hazard) + `test/lib/db/ensurePendingRegistrationTtl.spec.mts` (TTL monitor at 1 s, partial filter scope). Stub never prove a server-side filter or index → new write path or index → case vs real server there.
- **Email copy.** Boolean-only assert on `SocketLabsLib` pin nothing. Read message back via `sentMessage()` in `test/email/SocketLabsLib.spec.mts` → assert `subject`, `textBody`, `htmlBody`.
- **Constant-time compare call sites.** Revert of a `safeEqualSecret` call site to `===` / `!==` keep every behavioural spec green (same verdict per input), eslint `security/detect-possible-timing-attacks` miss member expressions (`args.hash`), Stryker has no mutator for it. Each call site needs a forced-verdict pair: `stubTimingSafeEqual(true)` + wrong hash → accepted, `stubTimingSafeEqual(false)` + right hash → rejected, `expectOneDigestCompare(probe)`. Helper `test/helpers/timingSafeEqualProbe.mts`; `afterEach` call `releaseTimingSafeEqual()` (restore + `syncBuiltinESMExports()`). New call site → same pair. Ref `test/private/lib/access/handleIfHashBad.spec.mts`. Token slots go via `matchesStoredToken` (2 stored shapes) → pair per shape, plus planted digest submitted as token → refused, plus legacy raw stored → still accepted. Token constants: `test/helpers/tokenFixtures.mts` (`TOKEN_A` / `STORED_A` = `tokenDigest(TOKEN_A)`), never hand-typed digest strings.
- **`select: false` secret paths.** Stub of `findOne` hand back whatever doc spec built → never prove a reader name its secret path. `test/graphQL/models/MongoDB/secretPaths.mongod.spec.mts` run readers listed in its header vs real `mongod` (2 user logins + admin login = 3 mutations, reset, activation, email change, sign-up). Nothing enumerate package readers → reader w/o case there unchecked. New reader of `login.password` / `account.email.hash` / `account.resetHash` → add case there. Verify by hand: drop the path from the reader's `.select` in `dist/` → spec must fail.
- **Perf bound on `cleanHtml`.** `indexOf` = memchr, so quadratic rescan mutants of `stripTags` cost only ~100 ms at 200k reps → stay green under a loose bound. `test/lib/StringLib.cleanHtml.spec.mts` run 100k (old regex dies here, fast) then 1M reps, best of 2. Never shrink `REPS` or widen `BOUND_MS` to go green; verify by hand-mutating `dist/lib/StringLib.mjs` (drop `break`, resume at `open + 1`) → spec must fail.
