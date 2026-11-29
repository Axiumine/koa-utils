# Architecture

A high-level design of `@axiumine/koa-utils`. For the file-by-file map see [REPO.md](../REPO.md); for every function's signature see [docs/code/](code/README.md); for the security view of the same structure see [security.md](security.md).

## What it is

A library, not a service. It has no process, port or scheduler of its own. A consumer's Koa application imports the pieces it needs and runs them inside its own process, with its own configuration and credentials. The package ships ESM only (`.mjs` and `.d.mts`), has zero runtime `dependencies`, and declares 23 `peerDependencies`, all optional (since 8.0.0 none is installed for you; `@sentry/node` and `dotenv` are skipped silently when absent).

## Structure

There is no barrel. Each public symbol lives in its own file and is reachable only through its own `exports` subpath (302 of them). That is a design decision with a consequence: a consumer that never imports a subpath never loads the optional peer behind it.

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
| `lib/access/` | Model-agnostic factories (`createResetPwdFlow`, `createVerifyEmailFlow`) that bind the reset and verification flows to any Mongoose model and field layout | MongoDB |
| `lib/` | Token generation, bcrypt helpers, cookie options, input validators, redirect allowlist, small utility classes, and `lib/db/` (user registration and lookup, request and error logs) | MongoDB (through `lib/db/` only) |
| `dataSources/` | Connect and disconnect helpers for the four stores, and the module-level connection objects (`redisClient`, `sequelize`, `pgPool`). `REDIS_TLS` is read here (through `private/dataSources/`) | MongoDB, Redis, PostgreSQL, MariaDB |
| `files/` | Upload pipeline: stream to a temp file, extension and MIME check, ClamAV scan, image re-encode, move; and the GLB sanitiser, which checks a 3D model against a policy and writes a clean copy | local disk, ClamAV |
| `email/` | Transactional email through SocketLabs: `SocketLabsLib` (the library's own mails) and `createSocketLabsSender` (a sender for a mail you composed, which `SocketLabsLib` also sends through) | SocketLabs HTTPS API |
| `s3/` | One function per operation on S3-compatible storage (Cloudflare R2): build a client, put, head, size-capped download, delete, presigned PUT URL. Separate from `files/`, which does not know about it | S3-compatible HTTPS API |
| `private/` | Internals the public modules call into. Never exported, never to be imported by a consumer | whatever the caller needs |

## Key flows

**Sign-up and verification.** `signUp` writes a user with `account.email.valid = false` and an `account.email.hash`, then mails a link. The verify-email router checks email and hash through a chain of `handleIf*` guards, enables the account and redirects to a path on an allowlist.

**Login.** `login*` compares the password with bcrypt, creates a random access token and a random refresh token, stores both in Redis with a TTL, sets a signed `refresh_token` cookie and returns the access token in the response body.

**Authenticated request.** `authenticatedResourceHandler` reads `Authorization: Bearer access:<uuid>`, checks the UUID shape, looks the key up in Redis, rejects a blocked or deleted account and fills `ctx.state.user`. Nothing is cached between requests.

**Refresh and logout.** `authenticatedAuthorizationHandler` verifies the signed refresh cookie with the consumer's Keygrip instance and reads the refresh entry; `refresh` rotates both tokens and deletes the old entry. `logout` deletes the Redis keys and clears the cookie.

**Password reset.** `resetPwd` stores a random `account.resetHash` and mails a link; `updatePassword` accepts it only within its window and only if the hash matches. It never reads or writes the email-verification hash.

**Upload.** The stream is capped (5 MB by default), written to a temp file, checked by extension and by magic number, scanned by ClamAV and, for images, re-encoded with sharp without metadata. `uploadTempImage` and `uploadTempPdf` reject a file that fails a step, one the scan could not check included, and delete it. A PDF is re-encoded only when asked (`uploadTempPdf(pdf, { reEncode })`): MuPDF writes it again, in a worker thread, without its active content ([security.md](security.md) L13).

**Direct upload to object storage.** The server signs a `PUT` URL with the content type and length (`presignPutUrl`), the browser uploads to the bucket, and a worker of the consumer downloads the object under a size limit (`getObjectToFile`), checks it and stores the result under another key (`putObject`).

## Configuration and state

The library keeps no persistent state of its own. In memory it holds module-level connection objects, the ClamAV scanner created by `initClamScan()` and, per verify-email flow, a small map used to debounce notification mails. Configuration is environment variables (see the table in [README.md](../README.md#environment-variables)), read from `process.env`, which each module fills through the internal `loadEnv` (`dotenv` when it is installed, nothing when it is not), plus the arguments the consumer passes in (the Keygrip instance, the `paths` of the access factories, custom mailers). Persistent state is in the consumer's MongoDB (users, logs) and Redis (sessions).

## Build and release

TypeScript sources (`.mts`) are compiled by plain `tsc`; the output is renamed to `.mjs`, then `scripts/rewrite-path-aliases.mts` turns the `@lib/*` style aliases into relative imports (it reads the alias map from the tsconfig `paths`). The build is deterministic: CI checks that two clean builds are byte-identical, and the 7.1.0 tarball rebuilt from its tag has the same SHA-1 as the one on npm ([verify-release.md](verify-release.md)). The tarball contains `dist/` without source maps.

Quality gates run before code reaches `main` and again in CI: Mocha tests with a 100% per-file c8 coverage gate, ESLint and Prettier, Semgrep (custom rules plus a canary suite that proves the rules still detect) and a Qodana scan.
