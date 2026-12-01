# @axiumine/koa-utils — Code Reference

`@axiumine/koa-utils` is a TypeScript utility library for Koa + GraphQL backends: auth (signup/login/refresh/logout) mutations and middleware, Mongoose models, GraphQL error helpers, file-upload pipeline (images, PDFs and GLB 3D models), transactional email, and low-level DB/Redis helpers. It ships ESM-only (`.mjs` / `.d.mts`) and targets Node `^24.14.0 || ^26.13.0`. Current version: **12.0.0**.

## Install

```
npm i @axiumine/koa-utils
```

All dependencies are declared as `peerDependencies` — the library itself ships zero runtime `dependencies`, so the consuming project controls the installed versions of Koa, Mongoose, GraphQL, Redis, etc.

Since 8.0.0 every peer is marked `optional` in `peerDependenciesMeta`: they sit behind subpaths you opt into, so you install what the subpaths you import need. `@sentry/node` and `dotenv` are skipped silently when absent (nothing is reported, no environment file is read) instead of failing the import. [README.md](../../README.md#install) maps each peer to the subpaths that need it.

## Importing

There is no barrel/index export. Every symbol is imported from its own subpath, matching the `exports` map in `package.json`:

```ts
import { signUp } from '@axiumine/koa-utils/graphQL/schema/mutations/signUp'
import { authenticatedResourceHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedResourceHandler'
```

## Sections

| Section | Contents |
|---|---|
| [Data Sources](./data-sources.md) | Connect/disconnect helpers for MariaDB, MongoDB, PostgreSQL and Redis. |
| [Email (SocketLabs)](./email.md) | `SocketLabsLib` — transactional email (signup, reset, OTP, moderation) via SocketLabs; `createSocketLabsSender` — a sender for one mail you composed on a built-in `fetch` client, `{ ok, code }` result, no env, Sentry, dotenv or peer. |
| [File Upload Pipeline](./files.md) | Temp storage, MIME validation, virus scan (fail-closed option, `VirusScanError`), image re-encode without metadata (`reEncodeToJpeg`/`reEncodeToPng`/`reEncodeToWebp`, pixel limit, bounded concurrency, time limit of the WebP encode and opt-in output cap, options type `IReEncodeLimits`), the PDF re-encoder (`reEncodePdf`), the `uploadTempImage`/`uploadTempPdf` orchestrators, and the GLB (3D model) validators and sanitiser. |
| [S3-Compatible Storage](./s3.md) | `createS3Client`, `putObject`, `headObject`, `getObjectToFile` (size cap), `deleteObject`, `presignPutUrl` (signed content type and length) for Cloudflare R2 and other S3-compatible services. Optional AWS SDK peers. |
| [GraphQL — Mongoose Models](./graphql-models.md) | `UserBase` and the `log/*` collections (stats, errors, throws; `LogThrow` and `LogStatsGraphql` keep `u` as a Number, `LogThrowObjectId` and `LogStatsGraphqlObjectId` hold ObjectId user ids in their own collections). |
| [GraphQL — Context Types](./graphql-context.md) | TypeScript shapes narrowing Koa's `ctx` for auth mutations and middleware. |
| [GraphQL — Object & Input Types](./graphql-types.md) | Reusable `GraphQLObjectType`/`GraphQLInputObjectType` building blocks and `IFindAndUpdate<T>`. |
| [GraphQL — Mutations](./graphql-mutations.md) | Sign-up, login variants, logout, refresh, password reset/change, email-change verify. |
| [GraphQL — Errors & Status](./graphql-errors.md) | `throwGraphQLError` and the `throwXxxError` helper hierarchy mapping to HTTP status codes. |
| [Koa — Core Helpers](./koa-core.md) | `customFormatErrorFn`, `logRequestToDb`, `createKoaErrorHandler`, `tdwKoaErrorHandler`, and related interfaces. |
| [Koa — Auth Middleware & Router](./koa-middleware.md) | Redis-backed session guards, logout handler, and the email-verification router. |
| [Lib — Model-Agnostic Access Flows](./lib-access.md) | `createResetPwdFlow` / `createVerifyEmailFlow` — bind the password-reset and email-verification flows to any Mongoose model and field layout. Also the `revokeSessions` option (a reset ends every session of the account), `isStampCurrent` (the check of the per-user mark), `tokenDigest` (the value a token slot stores), the verify-email abandonment policy (`onAbandon`), the `IVerifyEmailMailer` seam and the `createMailThrottle` debounce. |
| [Lib — Auth, Tokens, Crypto, Validation](./lib-core.md) | Token generation, cookie options, bcrypt helpers, validators, `escapeHtml` (the encoder of the package's own mails, for HTML text and quoted attribute values), `tryCatchRethrow`. |
| [Lib — Utility Classes](./lib-utilities.md) | `ArrayLib`, `DateLib`, `NumLib` (strict `parseFloatFixed`), `StringLib`, `buildPrefixedRedisKey`, and the session-revocation helpers `revokeUserSessions`, `ensureUserStamp`, `readUserStamp` (the per-user mark, its Redis keys, the ACL it needs, and the recipes for your own login, your own guard and a disabled or deleted account). |
| [Lib — DB Error Mapping & Redis Booleans](./lib-datasource-errors.md) | Per-engine error shapes/mappers for MariaDB, MongoDB, PostgreSQL, plus the Redis boolean codec. |
| [Lib — PostgreSQL Kit](./lib-postgres.md) | Driver-agnostic leaf pieces for `pg`: `createPool` (URL check, UTC session check, connect deadline, idle-error listener), `withTx` (closed `BEGIN`, `SET LOCAL lock_timeout`, bounded retry on 40001 / 40P01), string parsers that never build a `Date`, the type registry, closed-reason `DbParseError` / `DbConnectError` / `DbTxError`, `IDbErrorFactory`, SQLSTATE readers, `mapDbError` (driver error to your own error family, by constraint table), `assertAffected` / `guardVersion` (a write that matched no row), `assertRole` (boot check of the connected database role: attributes, ownership, memberships, expected grants), `createDbClock` / `lockTaken` (the server time once per transaction, a write transaction reads it only after a lock), `createLockOrderTracker` with `claimRowsSkipLocked` and the argument helpers (the lock order from your own spec; the kit exports no lock clause), and `databaseUrlReason`. No peer is loaded. |
| [Lib — DB Operations & Logging](./lib-db.md) | Direct MongoDB write helpers: hit-stat/error/call logging, the dotted-key login `$set` / `$unset` types (`ILoginSetPaths`, `ILoginUnsetPaths`; `ILoginSet`, `ILoginUnset` deprecated), sign-up's `registerNewUser`/`userExist`, and the opt-in `ensurePendingRegistrationTtl` (a partial TTL index that makes the server delete pending registrations). |
| [Internal Helpers (private/)](./internal.md) | Non-exported `src/private/**` internals — documented for maintainers only. |

## Auth flow

Sign-up, login, refresh and logout are implemented across three sections: [GraphQL — Mutations](./graphql-mutations.md) defines the resolvers, [Koa — Auth Middleware & Router](./koa-middleware.md) guards requests and the refresh endpoint, and [Lib — Auth, Tokens, Crypto, Validation](./lib-core.md) supplies the token/cookie/bcrypt primitives they share. Read those three together to follow a session end-to-end. How a session is ended for a whole user (a password reset, a disabled or deleted account) is in [Lib — Utility Classes](./lib-utilities.md#session-revocation-the-per-user-mark) and [Lib — Model-Agnostic Access Flows](./lib-access.md#ending-sessions-on-a-reset--revokesessions).

## Internal helpers

[Internal Helpers (private/)](./internal.md) documents code under `src/private/**` that backs the public surface but is never itself exported — it exists for maintainers debugging or extending the library, not for consumers to import.
