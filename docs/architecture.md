# Architecture

A high-level design of `@axiumine/koa-utils`. For the file-by-file map see [REPO.md](../REPO.md); for every function's signature see [docs/code/](code/README.md); for the security view of the same structure see [security.md](security.md).

## What it is

A library, not a service. It has no process, port or scheduler of its own. A consumer's Koa application imports the pieces it needs and runs them inside its own process, with its own configuration and credentials. The package ships ESM only (`.mjs` and `.d.mts`), has zero runtime `dependencies`, and declares 23 `peerDependencies`, all optional (since 8.0.0 none is installed for you; `@sentry/node` and `dotenv` are skipped silently when absent).

## Structure

There is no barrel. Each public symbol lives in its own file and is reachable only through its own `exports` subpath (314 of them). That is a design decision with a consequence: a consumer that never imports a subpath never loads the optional peer behind it.

```mermaid
flowchart LR
  subgraph Consumer["Consumer's Koa process"]
    APP["Koa app + GraphQL schema (consumer code)"]
    subgraph LIB["@axiumine/koa-utils (public subpaths)"]
      KOA["koa/ middleware, error handler, verify-email router"]
      GQL["graphQL/ mutations, types, inputs, throw* helpers, models"]
      ACC["lib/access/ reset-password and verify-email flow factories"]
      CORE["lib/ tokens, bcrypt, validators, cookies, utilities"]
      DS["dataSources/ MongoDB, Redis, PostgreSQL, MariaDB connectors"]
      FILES["files/ upload pipeline"]
      MAIL["email/ SocketLabsLib, createSocketLabsSender"]
      S3["s3/ object storage functions"]
    end
    PRIV["src/private/** (not exported)"]
  end
  APP --> KOA & GQL & ACC & FILES & MAIL & S3
  KOA --> CORE & DS
  GQL --> ACC & CORE & DS & MAIL
  ACC --> PRIV
  GQL --> PRIV
  FILES --> PRIV
  DS --> MONGO[(MongoDB)] & REDIS[(Redis)] & SQL[(PostgreSQL / MariaDB)]
  FILES --> CLAM[ClamAV]
  MAIL --> SL[SocketLabs API]
  S3 --> BUCKET[(S3-compatible storage)]
  S3 --> PRIV
```

| Area | Responsibility | Talks to |
|---|---|---|
| `koa/` | Middleware that authenticates a request (`authenticatedResourceHandler`, `authenticatedAuthorizationHandler`, `authenticatedLogoutHandler`), the top-level error handler (`createKoaErrorHandler`, a factory with no peer, and `tdwKoaErrorHandler`, its GraphQL + Sentry wrapper), the verify-email router | Redis, Keygrip |
| `graphQL/` | Mutation definitions (`signUp`, `login*`, `refresh`, `logout`, `resetPwd`, `updatePassword`, `emailChangeHashVerify`), object and input types, `throw*` error helpers, Mongoose models | MongoDB, Redis, SocketLabs |
| `lib/access/` | Model-agnostic factories (`createResetPwdFlow`, `createVerifyEmailFlow`) that bind the reset and verification flows to any Mongoose model and field layout, `tokenDigest`, the form in which a token is stored, and `isStampCurrent`, the pure check of a session against the user's mark | MongoDB; Redis, lazily, to end the sessions after a reset |
| `lib/` | Token generation, bcrypt helpers, cookie options, input validators, redirect allowlist, small utility classes, `lib/db/` (user registration and lookup, request and error logs), and `lib/Redis/` (key prefixing, and `revokeUserSessions`, `ensureUserStamp`, `readUserStamp`, the helpers of the per-user session mark) | MongoDB (through `lib/db/` only), Redis (through `lib/Redis/` session helpers only) |
| `dataSources/` | Connect and disconnect helpers for the four stores, and the module-level connection objects (`redisClient`, `sequelize`, `pgPool`). `REDIS_TLS` is read here (through `private/dataSources/`) | MongoDB, Redis, PostgreSQL, MariaDB |
| `files/` | Upload pipeline: stream to a temp file, extension and MIME check, ClamAV scan, image re-encode, move; and the GLB sanitiser, which checks a 3D model against a policy and writes a clean copy | local disk, ClamAV |
| `email/` | Transactional email through SocketLabs: `SocketLabsLib` (the library's own mails) and `createSocketLabsSender` (a sender for a mail you composed, which `SocketLabsLib` also sends through) | SocketLabs HTTPS API |
| `s3/` | One function per operation on S3-compatible storage (Cloudflare R2): build a client, put, head, size-capped download, delete, presigned PUT URL. Separate from `files/`, which does not know about it | S3-compatible HTTPS API |
| `private/` | Internals the public modules call into. Never exported, never to be imported by a consumer | whatever the caller needs |

## Key flows

**Sign-up and verification.** `signUp` first refuses an `APP_DOMAIN` that cannot make a working link (500, before any write), then writes a user with `account.email.valid = false` and the digest of a fresh token in `account.email.hash`, and mails the link. For an address that is already registered it writes nothing and answers 409 after one notice by mail ("already valid", or "registration not completed" for an unconfirmed row). The verify-email router checks email and hash through a chain of `handleIf*` guards (a wrong hash is counted and mailed, never disposed of), enables the account and redirects to a path on an allowlist.

**Login.** `login*` compares the password with bcrypt inside a MongoDB transaction, then reads the user's mark in Redis (`ensureUserStamp`, under a 3000 ms deadline) and writes `login.lastLogin`. After the commit it creates a random access token and a random refresh token, stores both in Redis with a TTL and the `stamp` field, sets a signed refresh cookie (`refresh_token`, or `__Host-refresh_token` under `REFRESH_COOKIE_HOST_PREFIX`) and returns the access token in the response body. The conflict that keeps a login that checked an old password from committing next to a password reset comes from the `lastLogin` write that follows the credential read in the same transaction, because the reset writes the same document. The mark is read before that write so that the write lock of the user document is not held during the Redis call, and it is read inside the transaction: a mark read after the commit would reopen the hole.

**Authenticated request.** `authenticatedResourceHandler` reads `Authorization: Bearer access:<uuid>`, checks the UUID shape, looks the key up in Redis, rejects a blocked or deleted account, then reads the user's mark with one more `GET` and rejects a session whose `stamp` is no longer current (498, the answer of an expired token), and fills `ctx.state.user`. Nothing is cached between requests, the mark included.

**Refresh and logout.** `authenticatedAuthorizationHandler` verifies the signed refresh cookie with the consumer's Keygrip instance, reads the refresh entry, ensures the user's mark and compares it with the session (498 when stale), and puts the mark it validated into `ctx.state.user.stamp`; `refresh` issues a new access token and a new refresh token that inherit that stamp, and deletes the old refresh entry (the refresh token works once: only the call whose `DEL` of that entry answers `1` sets the cookie, the other answers 498); the resolver never reads the mark itself, so a revoke that lands after the guard leaves the successor with an older stamp, dead at its first use. The previous access token stays valid until its own TTL (a revoke ends it), and a call is refused (`499`) unless `ctx.state.user` exists, its `refreshToken` is a non-empty string, its `id` is an ObjectId or a string of exactly 24 hexadecimal digits and its `stamp` is a non-empty string: of this package's middleware only `authenticatedAuthorizationHandler` sets all three. A request with two `refresh_token` cookies is refused (401) before the signature is checked. The name of the cookie is `refresh_token`, or `__Host-refresh_token` when the opt-in variable `REFRESH_COOKIE_HOST_PREFIX` is `migrate` or `true`: a browser accepts a `__Host-` cookie only from the host itself over TLS, which stops a sibling subdomain planting one (the proxy must add `Secure` to it; `docs/security.md`, L28 and section 8 of the upgrade page). `logout` clears the cookie, then deletes the refresh entry, the access token that entry names and the access token the client sent (if the Redis user may not run `MULTI` or `EXEC`, it falls back to a plain `DEL` of the refresh entry and the access token that entry names is not revoked; a Redis user without `HGET` is refused by the `HGET` of `authenticatedLogoutHandler` itself, before `logout` runs, and nothing is deleted). Login and `refresh` write each session hash and its TTL in one `MULTI`/`EXEC`, so the Redis user, and any proxy, must allow `MULTI` and `EXEC`: without them login and `refresh` answer `500`.

**Password reset.** `resetPwd` mints a random token, mails it and stores only its digest (`tokenDigest`) in `account.resetHash`; `updatePassword` accepts it only within its window and only if the digest of the submitted token matches. It never reads or writes the email-verification hash. A committed reset ends every session of the account: the last step of the transaction writes a new mark for the user (a failure aborts the reset), and a second write follows the commit, before the confirmation mail (a failure goes to Sentry only).

**Upload.** The stream is capped (5 MiB by default), written to a temp file, checked by extension and by magic number, scanned by ClamAV and, for images, re-encoded with sharp without metadata. `uploadTempImage` and `uploadTempPdf` reject a file that fails a step, one the scan could not check included, and delete it. A PDF is re-encoded only when asked (`uploadTempPdf(pdf, { reEncode })`): MuPDF writes it again, in a worker thread, without its scripts and actions (addresses of the web and mail stay by default, see `linkSchemes`), and a file that would cost too much is refused ([security.md](security.md) L13).

**Direct upload to object storage.** The server signs a `PUT` URL with the content type and length (`presignPutUrl`), the browser uploads to the bucket, and a worker of the consumer downloads the object under a size limit (`getObjectToFile`), checks it and stores the result under another key (`putObject`).

## Sessions in Redis

A session is two Redis hashes plus the user's mark. `<P>` is `REDIS_KEY`, read at call time.

|Key|Type|Value|TTL|
|---|---|---|---|
|`<P>stamp:<id>`|string|the mark: `s` (a seed) or `r` (a revoke mark) plus 32 random hex digits|7862400 s (91 days)|
|`<P>access:<uuid>`|hash|`id`, `stamp`, and any field you add|1800 to 5459 seconds|
|`<P>refresh:<uuid>`|hash|`id`, `access`, `stamp`|90 days|

A session is valid only while its `stamp` equals the mark of its user (`isStampCurrent`). `revokeUserSessions` writes a new random mark in one `SETEX`, which ends every session issued before it, with no index, no scan and no key deleted: the dead hashes expire by their own TTL. A session with no `stamp` field (made before this existed, or by your own code) is valid until the first revoke of its user. A lost mark fails closed for a stamped session. No Redis transaction holds two of these keys, so the design works on a Redis Cluster. The cost is one `GET` per authenticated request, not cached on purpose. The Redis commands each role needs are in [lib-utilities.md](code/lib-utilities.md#redis-commands-and-acl); the limits are in [security.md](security.md).

## Configuration and state

The library keeps no persistent state of its own. In memory it holds module-level connection objects, the ClamAV scanner created by `initClamScan()` and, per verify-email flow, a small map used to debounce notification mails. Configuration is environment variables (see the table in [README.md](../README.md#environment-variables)), read from `process.env`, which each module fills through the internal `loadEnv` (`dotenv` when it is installed, nothing when it is not), plus the arguments the consumer passes in (the Keygrip instance, the `paths` of the access factories, custom mailers). Persistent state is in the consumer's MongoDB (users, logs) and Redis (sessions and the per-user mark).

## Build and release

TypeScript sources (`.mts`) are compiled by plain `tsc`; the output is renamed to `.mjs`, then `scripts/rewrite-path-aliases.mts` turns the `@lib/*` style aliases into relative imports (it reads the alias map from the tsconfig `paths`). The build is deterministic: CI checks that two clean builds are byte-identical, and the 7.1.0 tarball rebuilt from its tag has the same SHA-1 as the one on npm ([verify-release.md](verify-release.md)). The tarball contains `dist/` without source maps.

Quality gates run in CI on every pull request into `main` and again at a release tag: Mocha tests with a 100% per-file c8 coverage gate, ESLint and Prettier, Semgrep (custom rules plus a canary suite that proves the rules still detect) and a Qodana scan.
