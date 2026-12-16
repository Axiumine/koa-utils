<p align="center">
	<img src="https://raw.githubusercontent.com/Axiumine/koa-utils/main/docs/images/logo-koa-utils.svg" alt="koa-utils logo" width="160" height="160">
</p>

# @axiumine/koa-utils

<video src="https://github.com/user-attachments/assets/cee069ef-dcc7-494a-a30f-f42079c0effe" controls playsinline width="100%"></video>

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Axiumine/koa-utils/badge)](https://scorecard.dev/viewer/?uri=github.com/Axiumine/koa-utils)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16094/badge)](https://www.bestpractices.dev/projects/16094)

TypeScript utility library for Koa + GraphQL backends. Ships authentication middleware, GraphQL error helpers, data-source connectors (MongoDB, MariaDB, PostgreSQL, Redis), file upload pipeline (ClamAV + sharp re-encode), S3-compatible object storage (Cloudflare R2), and transactional email via SocketLabs.

- **Module format:** ESM only (`.mjs` + `.d.mts`)
- **Node:** `^24.14.0 || ^26.13.0` (24 and 26 are the LTS lines; the suite runs on both)
- **TypeScript:** `6.0`
- **License:** AGPL-3.0-or-later (versions up to 8.1.0: GPL-3.0-or-later)
- **Maintainers:** [Giovanni Manzoni](https://www.giovannimanzoni.com) and [Vincenzo Favara](https://github.com/vivi7)
- **Project:** [Contributing](https://github.com/Axiumine/koa-utils/blob/main/CONTRIBUTING.md) · [Contributor License Agreement](https://github.com/Axiumine/koa-utils/blob/main/CLA.md) · [Governance](https://github.com/Axiumine/koa-utils/blob/main/GOVERNANCE.md) · [Roadmap](https://github.com/Axiumine/koa-utils/blob/main/ROADMAP.md) · [Security policy](https://github.com/Axiumine/koa-utils/blob/main/SECURITY.md) · [Code of Conduct](https://github.com/Axiumine/koa-utils/blob/main/CODE_OF_CONDUCT.md) · [Changelog](https://github.com/Axiumine/koa-utils/blob/main/CHANGELOG.md)

## Install

```bash
yarn add @axiumine/koa-utils
# or
npm install @axiumine/koa-utils
```

All runtime dependencies are declared as **peer dependencies** — the package ships zero `dependencies`, so the consuming project owns every installed version.

**Every peer is optional** (`peerDependenciesMeta`, since 8.0.0). npm 7+ and Yarn no longer install any of them for you, and they do not warn about a missing one. There is no barrel export: each peer is reachable only through the subpaths that need it, so install the rows for the subpaths you import. A subpath whose peer is missing fails at import with `ERR_MODULE_NOT_FOUND`, except `@sentry/node` and `dotenv` (see below), and `mupdf` and the GLB sanitiser peers, which load in a worker thread at each call and so fail at the first call (see the table). The auth core (sign-up, the login variants, refresh, logout, the middleware, the models and the error helpers) reaches `@node-rs/bcrypt`, `graphql`, `mongoose` and `redis`:

```bash
yarn add @node-rs/bcrypt graphql mongoose redis
```

| Peer | Needed by (fails at import with `ERR_MODULE_NOT_FOUND` if missing, unless the row says otherwise) |
|---|---|
| `@aws-sdk/client-s3` | `s3/createS3Client`, `s3/putObject`, `s3/headObject`, `s3/getObjectToFile`, `s3/deleteObject`, `s3/presignPutUrl` |
| `@aws-sdk/s3-request-presigner` | `s3/presignPutUrl` only |
| `@node-rs/bcrypt` | the password flows: `lib/encryptPassword`, `lib/hash`, `lib/db/registerNewUser`, `lib/access/createResetPwdFlow`, and the `signUp` / `login*` / `updatePassword` mutations |
| `graphql` | `graphQL/throw/*`, `graphQL/schema/types/*`, `graphQL/schema/GraphQLInput/*`, the mutations, and every subpath that raises a `GraphQLError` through a `throw*` helper: `lib/checkEmailLen`, `lib/checkPwdLen`, `lib/tryCatchRethrow`, `lib/MongoDB/*`, `lib/MariaDB/throwSqlErrors`, `lib/throwIfNotValidEnumValue`, `lib/access/create*Flow`, `lib/access/*Mailer`, `koa/customFormatErrorFn`, `koa/tdwKoaErrorHandler`, the `koa/middleware/*` handlers, `koa/router/verifyEmail`, `email/SocketLabsLib`, `files/uploadTempImage` and `files/reEncodeTo*` |
| `mongoose` | `dataSources/MongoDB`, the models (`graphQL/models/MongoDB/*`), the mutations other than `logout` and `refresh`, `lib/db/*`, `lib/OBJECTID_0_OBJ`, `lib/access/create*Flow`, `koa/router/verifyEmail`, `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedResourceHandler` (its types are also named by a few `.d.mts` files) |
| `mupdf` | `files/reEncodePdf`, and `files/uploadTempPdf` when called with `reEncode` — loaded lazily, in a worker thread, at each re-encode |
| `redis` | `dataSources/Redis`, the `login*` / `logout` / `refresh` mutations, `koa/middleware/authenticatedAuthorizationHandler`, `koa/middleware/authenticatedLogoutHandler`, `koa/middleware/authenticatedResourceHandler`, and the three session-revocation helpers `lib/Redis/revokeUserSessions`, `lib/Redis/ensureUserStamp` and `lib/Redis/readUserStamp` |
| `@gltf-transform/core`, `@gltf-transform/extensions`, `@gltf-transform/functions`, `gltf-validator`, `meshoptimizer` | `files/sanitiseGlb`, `files/sanitiseGlbFile` only (the GLB sanitiser; `sharp` is needed there too) — loaded in a worker thread at each call, so a missing one is an `ERR_MODULE_NOT_FOUND` error at the first call, not at import, and `sanitiseGlbFile` deletes the file then. `gltf-validator` is published only as `2.0.0-dev.*` prereleases, so its peer range is `>=2.0.0-0 <3` |
| `clamscan` | `files/scanVirus`, `files/uploadTempImage`, `files/uploadTempPdf` |
| `file-type` | `files/validateMimeType`, `files/validateMimeTypeImages`, `files/validateJpgPngMimeType`, `files/validateMimeTypeGlb`, `files/uploadTempImage`, `files/uploadTempPdf` — loaded lazily, at first call |
| `fs-extra` | the `files/move*` and `files/validate*` helpers (the GLB ones included), `files/uploadTempImage`, `files/uploadTempPdf` |
| `keygrip` | `koa/middleware/authenticatedAuthorizationHandler`, `.../verifySignedRefreshToken`, `koa/middleware/authenticatedLogoutHandler` — types only; the `Keygrip` instance is yours to construct and pass in |
| `koa` | the `koa/middleware/*` handlers, `koa/tdwKoaErrorHandler`, `koa/logRequestToDb` — types only (`Next`) |
| `mariadb` | `dataSources/MariaDB` — Sequelize connects with `dialect: 'mariadb'` and loads the driver itself |
| `pg` | `dataSources/PostgreSQL` |
| `reflect-metadata` | `dataSources/MariaDB` — required by `sequelize-typescript`, never imported by this package |
| `sequelize` | `dataSources/MariaDB` — peer of `sequelize-typescript` |
| `sequelize-typescript` | `dataSources/MariaDB` |
| `sharp` | `files/reEncodeToJpeg`, `files/reEncodeToPng`, `files/reEncodeToWebp`, `files/uploadTempImage`, and `files/sanitiseGlb` and `files/sanitiseGlbFile` (loaded in the worker thread, at each call) |

`graphQL/schema/mutations/updatePassword` and `lib/access/createResetPwdFlow` load `redis` at call time, not at import: after a password reset they end the sessions of the account through `lib/Redis/revokeUserSessions`, which they load with a call-time `import()` (and which they skip, with a warning, when `redis` is not installed). So importing them does not need `redis`. A bundler follows that `import()`: mark `redis` external if it is not installed. `lib/access/isStampCurrent` reaches no peer at all.

`reEncodePdf` (and `uploadTempPdf` with `reEncode`), `sanitiseGlb` and `sanitiseGlbFile` start a worker file that is resolved from the location of their own module at call time (`private/pdf/rewritePdfWorker.mjs`, `private/glb/sanitiseGlbWorker.mjs`). Keep `@axiumine/koa-utils` in `node_modules` and mark it external in esbuild, rollup or ncc: a single-file bundle has no such file, and the call throws `Error` with the code `MODULE_NOT_FOUND` (`reEncodePdf` leaves the file as it was, `uploadTempPdf` deletes it and throws `Error storing pdf`, `sanitiseGlbFile` deletes the upload, as it does for every error of the sanitiser).

A subpath that reaches no peer needs nothing installed, not even `koa` (it appears there only as a type you pass in): `koa/createKoaErrorHandler`, a Koa error middleware you configure with `statusOf`, `bodyOf`, `report` and `noBodyStatuses`, and its two type files `koa/IKoaErrorHandlerOptions` and `koa/IKoaErrorHandlerContext`. `koa/tdwKoaErrorHandler` is the same middleware preconfigured for GraphQL errors, Sentry and dotenv, which is why it needs the peers above.

`email/createSocketLabsSender` needs nothing installed: it builds a function that sends one mail you composed, with your own `serverId` and `apiKey`, and returns `{ ok: true }` or `{ ok: false, code }` instead of throwing on a rejected send. It posts to the SocketLabs Injection API with Node's built-in `fetch` (a timeout, and retries on a timeout or a 429, 500, 502, 503 or 504 answer), reads no environment variable and loads no Sentry, no dotenv and no `graphql`; its four type files (`email/ISocketLabsSenderOptions`, `ISocketLabsMessage`, `ISocketLabsSendResult`, `ISocketLabsClient`) need nothing installed either. `email/SocketLabsLib` sends through it and adds the copy, the HTML template, the environment variables and the Sentry report. `@socketlabs/email` is not a peer of this package any more and nothing here imports it: remove it from your project if this package was the only reason you installed it (it depends on `axios` 0.21, which has published advisories). Node's `fetch` does not read `HTTP_PROXY` / `HTTPS_PROXY` on its own: behind a proxy, start Node with `NODE_USE_ENV_PROXY=1`.

The PostgreSQL kit under `lib/PostgreSQL/{error,parse,pool,url,counter,tx,guard,role,clock,lock}/` reaches no peer either, `pg` included: `lib/PostgreSQL/pool/createPool` takes the `pg` module you imported as its `driver` argument and talks to it through structural types, so you install `pg` yourself for your own code and the kit never imports it. It holds the pool factory (URL allow-list, `SHOW timezone` must answer `UTC`, one connect deadline, a listener for idle-client errors), `lib/PostgreSQL/tx/withTx` (one transaction wrapper: closed `BEGIN`, `SET LOCAL lock_timeout`, a bounded retry on deadlocks and serialisation failures, and an error factory you pass in), string parsers for `date`, `time`, `timestamptz`, `int8`, `uuid` and arrays of them that never build a `Date`, closed-reason `DbParseError`, `DbConnectError` and `DbTxError`, SQLSTATE readers, `lib/PostgreSQL/error/mapDbError` (turns any driver failure into an error of your own family through a constraint table you pass in, and logs a closed reason, never the driver text), `lib/PostgreSQL/guard/assertAffected` and `guardVersion` (say why an update matched no row), `lib/PostgreSQL/role/assertRole` (a boot check that the connected database role has no dangerous attribute, owns nothing, has no unlisted membership and holds the grants you list, with a closed-reason `RoleAssertionError`), `lib/PostgreSQL/clock/createDbClock` (the server time read once per transaction, which a write transaction may read only after a lock), `lib/PostgreSQL/lock/createLockOrderTracker` (the order of the locks of a transaction from a spec you give, checked before each statement) with the small parts for writing your own lock helpers (the kit exports no lock clause), and `databaseUrlReason`, a strict check for a database URL. See [docs/code/lib-postgres.md](https://github.com/Axiumine/koa-utils/blob/main/docs/code/lib-postgres.md).

Two peers do not make a subpath fail when they are missing, because the package loads them only if they are installed:

| Peer | Used by | Without it |
|---|---|---|
| `@sentry/node` | every subpath that reports a caught error: the auth mutations and middleware, `dataSources/MariaDB`, `dataSources/PostgreSQL`, `dataSources/Redis`, `email/SocketLabsLib`, `files/scanVirus`, `files/reEncodeTo*`, `files/uploadTemp*`, `lib/tryCatchRethrow`, `lib/MongoDB/throwMongoErrors`, `koa/router/verifyEmail`, `koa/tdwKoaErrorHandler`, `lib/Redis/revokeUserSessions`, `lib/Redis/ensureUserStamp`, `lib/Redis/readUserStamp`, the `lib/access/*` flows | nothing is reported; the call is skipped and the code after it runs as before |
| `dotenv` | every subpath that reads the environment file at import: the data sources, `email/SocketLabsLib`, `lib/tokenOptions`, `lib/setLoginCookies`, `lib/Redis/revokeUserSessions`, `lib/Redis/ensureUserStamp`, `lib/Redis/readUserStamp`, the `lib/access/*` flows, the auth mutations and middleware, `koa/router/verifyEmail`, `koa/tdwKoaErrorHandler` | no environment file is read; `process.env` must already hold your settings |

This holds with every linker, Yarn Plug'n'Play included: a Plug'n'Play error for a missing optional peer (it names the package without quotes) is recognised as "not installed", the same as the Node and webpack errors. Through 11.0.0 that error was not recognised, so under Plug'n'Play a missing `dotenv` or `@sentry/node` made every module that imports the two facades fail to load. Before 8.0.0 both were installed for you and their absence was an import error. `test/__snapshots__/peer-reach.json` is the exact, machine-checked version of these tables (which subpath loads which peer at import, lazily, or only in its types).

Optionality is a promise about the load path, not a way to silence the warning: it holds only while the dependency stays behind a subpath the consumer opts into. Adding a root `"."` barrel, or importing one of these from a module that every subpath reaches, breaks it for every consumer at once. `@sentry/node` and `dotenv` are the exception by design: they are reached by many subpaths, so they load through two internal facades that skip them when they are not installed.

## Quick start

A Koa app that refuses every request without a valid access token and answers with the caller's id. It needs a MongoDB and a Redis server you can reach.

```bash
yarn add @axiumine/koa-utils @node-rs/bcrypt dotenv graphql mongoose redis koa
printf 'MONGODB_URI=mongodb://localhost:27017/app\nREDIS_URL=redis://localhost:6379\nREDIS_KEY=app:\n' > .env
```

Save this as `server.mts`:

```ts
import 'dotenv/config'
import Koa from 'koa'
import { MongoDBConnect } from '@axiumine/koa-utils/dataSources/MongoDB'
import { RedisConnect } from '@axiumine/koa-utils/dataSources/Redis'
import { tdwKoaErrorHandler } from '@axiumine/koa-utils/koa/tdwKoaErrorHandler'
import { authenticatedResourceHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedResourceHandler'

await MongoDBConnect()
await RedisConnect()

const app = new Koa()
app.use(tdwKoaErrorHandler)
app.use(authenticatedResourceHandler())
app.use(async (ctx) => {
	ctx.body = { userId: String(ctx.state.user.id) }
})
app.listen(3000)
```

Run it with `node server.mts` (an ES module project, `"type": "module"`, Node 24 or 26, which strips the types itself). `curl -i localhost:3000` answers `412 Precondition Failed` ("No authorization header."): a request needs `Authorization: Bearer access:<uuid>` with a token that exists in Redis. To obtain one, add the `signUp` and `loginRememberme` mutations from [Usage](#usage) to your GraphQL schema and follow the [Auth flow](#auth-flow).

## Usage

No barrel — import each helper from its explicit subpath.

### Data sources

```ts
import { MongoDBConnect, MongoDBDisconnect } from '@axiumine/koa-utils/dataSources/MongoDB'
import { redisClient, RedisConnect } from '@axiumine/koa-utils/dataSources/Redis'
import { pgPool } from '@axiumine/koa-utils/dataSources/PostgreSQL'
import { sequelize, MariaDBConnect } from '@axiumine/koa-utils/dataSources/MariaDB'

await MongoDBConnect()
await RedisConnect()
```

`pgClient`, `PostgreSQLClientConnect` and `PostgreSQLClientDisconnect` of `dataSources/PostgreSQL` are deprecated: one `pg.Client` cannot be reconnected after its connection drops. Use `createPool` and `withTx` of the `lib/PostgreSQL` kit (see [docs/code/lib-postgres.md](https://github.com/Axiumine/koa-utils/blob/main/docs/code/lib-postgres.md)). The `'notification'` listener that `PostgreSQLClientConnect` adds logs and reports the channel and the length of the payload, never the payload.

### Koa middleware

```ts
import Koa from 'koa'
import Keygrip from 'keygrip'
import { tdwKoaErrorHandler } from '@axiumine/koa-utils/koa/tdwKoaErrorHandler'
import { authenticatedResourceHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedResourceHandler'
import { authenticatedAuthorizationHandler } from '@axiumine/koa-utils/koa/middleware/authenticatedAuthorizationHandler'

const app = new Koa()
// Keygrip signs with HMAC-SHA1 unless told otherwise: pass 'sha256'.
// Koa signs the refresh cookie with app.keys, so verify with that same instance.
const keys = new Keygrip([process.env.COOKIE_KEY!], 'sha256')
app.keys = keys

app.use(tdwKoaErrorHandler)
app.use(authenticatedResourceHandler())                // resource endpoints
app.use(authenticatedAuthorizationHandler(keys))       // refresh endpoint
```

### GraphQL mutations

Plain mutation definitions ready to drop into a `GraphQLObjectType`:

```ts
import { GraphQLObjectType } from 'graphql'
import { signUp } from '@axiumine/koa-utils/graphQL/schema/mutations/signUp'
import { loginRememberme } from '@axiumine/koa-utils/graphQL/schema/mutations/loginRememberme'
import { logout } from '@axiumine/koa-utils/graphQL/schema/mutations/logout'
import { refresh } from '@axiumine/koa-utils/graphQL/schema/mutations/refresh'
import { resetPwd } from '@axiumine/koa-utils/graphQL/schema/mutations/resetPwd'
import { updatePassword } from '@axiumine/koa-utils/graphQL/schema/mutations/updatePassword'

const Mutation = new GraphQLObjectType({
	name: 'Mutation',
	fields: { signUp, loginRememberme, logout, refresh, resetPwd, updatePassword }
})
```

### Access flows on your own model

The mutations above are bound to this package's `UserBase` model (collection `user`, fields under `login.*` / `account.*`). If your accounts live elsewhere, build the same flows against your own model and field layout instead:

```ts
import { createResetPwdFlow } from '@axiumine/koa-utils/lib/access/createResetPwdFlow'
import { createVerifyEmailFlow } from '@axiumine/koa-utils/lib/access/createVerifyEmailFlow'

const { resetPwd, updatePassword } = createResetPwdFlow({
	model: Account,
	paths: {
		email: 'mail',
		password: 'pwd',
		name: 'profile.fullName',
		resetDateReq: 'resetPwd.resetDateReq',
		resetHash: 'resetPwd.resetHash',
		deleted: 'state.gone', // a set flag makes the reset answer exactly as it does for an unknown address
		disabled: 'state.locked',
		valid: 'verified', // the flag a reset sets to true next to the new password; `valid: undefined` writes nothing
		resetClear: ['resetPwd'] // paths to $unset — a container, not its members, on a strict subdocument
	}
})

const verify = createVerifyEmailFlow({
	model: Account,
	paths: { email: 'mail', valid: 'verified' },
	onAbandon: 'soft-delete', // 'delete' (default) | 'soft-delete' | 'keep'
	deletedValue: () => new Date() // what 'soft-delete' writes; default true
})
router.get('/check/verify-email/:email/:hash', verify.routerVerifyEmail())
```

Every `paths` key is optional and falls back to the `UserBase` layout, so the package-level exports are exactly these factories with no overrides. The one key an own-layout reset flow must set is `valid` (or set it to `undefined`): a reset also marks the address verified, and an inherited `valid` writes `account.email.valid` into your documents (see [A reset verifies the address](https://github.com/Axiumine/koa-utils/blob/main/docs/code/lib-access.md#a-reset-verifies-the-address)). See [docs/code/lib-access.md](https://github.com/Axiumine/koa-utils/blob/main/docs/code/lib-access.md).

The activation, email-change and reset tokens are stored as digests: the slots (`account.email.hash`, `account.resetHash` by default) hold `tokenDigest(token)` from `@axiumine/koa-utils/lib/access/tokenDigest`, and only the mail carries the token. If your own code writes one of those slots, store `tokenDigest(token)` and mail `token`. A token the package stored raw (11.0.0 or earlier) still verifies until it expires. In `UserBase` the three secret paths (`login.password`, `account.email.hash`, `account.resetHash`) are `select: false` and left out of `toJSON`: a query of your own that needs one names it with `.select('+login.password')`.

The reset flow ends every session of the account when the password changes. `createResetPwdFlow` takes `revokeSessions` for that: omitted is the package default (`revokeUserSessions`), `false` is none, a function is yours (it receives the account `_id` and runs at least twice per reset). See [Ending sessions](#ending-sessions-reset-disable-delete).

`onAbandon` decides what the disposal guard — a link older than 3 days — does to a pending registration. The default `'delete'` removes the row; use `'soft-delete'` or `'keep'` when other collections depend on it, since mongo has no cascade, or pass `deleteUserByEmail` to replace the writer outright (it is called as `(email, reason, filter)`, and a writer that deletes with that `filter` removes the same rows the built-in writers remove; one that ignores it still deletes by address). The link is rejected either way. Under `'keep'` the pending row stays and the password reset of the site is the way back (it confirms the address); under `'soft-delete'` the tombstone blocks sign-up, activation and the password reset until you clear the flag or handle the row yourself, and the expired-link mail only says to try the reset or to contact the site. A wrong hash is counted and mailed but never disposes of a registration (11.x deleted it at the fifth). Tokens are stored as digests, so finish the roll-out before a token is issued and do not roll back to 11.x while 12.x links are pending: see [Upgrading from 11.x](docs/security.md#upgrading-from-11x-session-revocation).

Guard notifications are debounced per address per template (15 minutes) so an unauthenticated `GET /check/verify-email/…` cannot be looped into a mail bomb aimed at a registered address. Pass `mailThrottle` for a different window or a Redis-backed one, `mailThrottle: ALWAYS_MAIL` to opt out, or `mailer` to replace the sender entirely (any object with the six required `IVerifyEmailMailer` methods; `registrationPending`, `wrongHashNotice` and `emailChangeRequestTooOld` are optional).

### GraphQL error helpers

```ts
import { throwForbiddenError } from '@axiumine/koa-utils/graphQL/throw/throwForbiddenError'
import { throwNotFoundError } from '@axiumine/koa-utils/graphQL/throw/throwNotFoundError'
import { throwTooManyRequestsError } from '@axiumine/koa-utils/graphQL/throw/throwTooManyRequestsError'

if (!user) throw throwNotFoundError()
```

All `throw*` helpers wrap `throwGraphQLError(status, title, description)` and yield a `GraphQLError` carrying `extensions.http.status` so `tdwKoaErrorHandler` maps it to the right HTTP code.

### File uploads

```ts
import { initClamScan } from '@axiumine/koa-utils/files/scanVirus'
import { uploadTempImage } from '@axiumine/koa-utils/files/uploadTempImage'
import { uploadTempPdf } from '@axiumine/koa-utils/files/uploadTempPdf'

await initClamScan()  // once at boot; TCP daemon: initClamScan({ clamdscan: { host, port } })
const { tempFile, ext } = await uploadTempImage(filePromise)  // jpg/png → webp
const photo = await uploadTempImage(filePromise, {
	maxFileSize: 2 * 1024 * 1024,
	maxPixels: 4096 * 4096,
	webp: { lossless: false, quality: 85 }
})

const pdf = await uploadTempPdf(filePromise)  // kept as uploaded
const clean = await uploadTempPdf(filePromise, { reEncode: true })  // written again without scripts and actions (web and mail links stay: see `linkSchemes`)
await uploadTempPdf(filePromise, { reEncode: { strip: { links: true, forms: true } } })
await uploadTempPdf(filePromise, { reEncode: { linkSchemes: ['https'] } })
```

Pipeline: stream to `/tmp` (5 MiB cap) → extension + magic-number MIME check → ClamAV → sharp re-encode. `tempDir`, `maxFileSize`, `maxPixels` (default 50 331 648, that is 8192 × 6144: a larger image is refused before it is decoded; one image can still take about 2.1 GB, and four are re-encoded at once, so plan for about 8.5 GB or lower it), `maxWaiting` (images that may wait for one of the four re-encode places, default 100; an upload is refused after it was stored and scanned), `timeout` (milliseconds one image may take, default 120 000; it stops the WebP encode, and does not interrupt the JPEG or PNG output of `reEncodeToJpeg` and `reEncodeToPng`), `maxOutputBytes` (largest WebP, no default), `tempMode` (mode of the temp files, which must include `0o600`; a mode `clamd` cannot read makes it refuse every upload) and the WebP encoder are options of `uploadTempImage`.

- **Uploads fail closed.** For images and PDFs alike, an infected file, and a scan that gave no verdict, throw `VirusScanError` (`files/VirusScanError`); a refused upload leaves no temp file. `clamd` must be able to read the temp folder, and should run with `AlertExceedsMax yes`: by default it answers `OK` for a file that goes over its scan limits. The temp files are created with mode `0666` minus the `umask` in `/tmp` by default: on a shared host pass a folder of your own (`tempDir`).
- **No metadata is kept.** The re-encoded image has no EXIF, XMP, IPTC or ICC profile, and is turned the way its EXIF orientation said.
- **PDFs are re-encoded only on request.** Without `reEncode` the file holds the uploaded bytes, active content included. With it (optional peer `mupdf`), scripts, actions, embedded files, multimedia and metadata are removed by default; `strip` also takes `links`, `forms` and `annotations`. An address stays only when its scheme is in `linkSchemes` (default `http`, `https` and `mailto`; `file:`, `smb:`, `tel:`, `javascript:` and network shares go, and so does a relative address when the file has no `/Base`): pass `strip: { links: true }` to remove every link. Images and fonts inside the PDF are not rebuilt.

### S3-compatible storage

```ts
import { createS3Client } from '@axiumine/koa-utils/s3/createS3Client'
import { presignPutUrl } from '@axiumine/koa-utils/s3/presignPutUrl'

const client = createS3Client({ endpoint, region: 'auto', accessKeyId, secretAccessKey })  // Cloudflare R2
const url = await presignPutUrl(client, { bucket, key, contentType: 'model/gltf-binary', contentLength, expiresIn: 600 })
```

Also `s3/putObject`, `s3/headObject`, `s3/getObjectToFile` (stops past `maxBytes`) and `s3/deleteObject`; each of these four takes `timeoutMs` and `signal` to bound a whole call. Peers: `@aws-sdk/client-s3`, plus `@aws-sdk/s3-request-presigner` for presigned URLs. Reference and security notes: [docs/code/s3.md](https://github.com/Axiumine/koa-utils/blob/main/docs/code/s3.md).

### Email

```ts
import { SocketLabsLib } from '@axiumine/koa-utils/email/SocketLabsLib'

const mailer = new SocketLabsLib()
await mailer.sendEmailVerify('user@example.com', hash)
```

> Note: copy is hard-coded English and branded with `PLATFORM_NAME`. Subclass / replace template methods for other locales.

### Helpers

```ts
import { encryptPassword } from '@axiumine/koa-utils/lib/encryptPassword'
import { compareHashAsync } from '@axiumine/koa-utils/lib/hash'
import { checkEmailLen } from '@axiumine/koa-utils/lib/checkEmailLen'
import { checkPwdLen } from '@axiumine/koa-utils/lib/checkPwdLen'
import { generateAccessToken, generateRefreshToken, accessTokenExpiry, REFRESH_TOKEN_EXPIRY } from '@axiumine/koa-utils/lib/tokens'
import { setLoginCookies } from '@axiumine/koa-utils/lib/setLoginCookies'
import { DateLib } from '@axiumine/koa-utils/lib/DateLib'
import { StringLib } from '@axiumine/koa-utils/lib/StringLib'
import { escapeHtml } from '@axiumine/koa-utils/lib/escapeHtml' // HTML text and quoted attribute values; not for URLs or scripts
```

## Auth flow

1. `signUp` — creates a user with `account.email.valid=false`, sends verify email.
2. `routerVerifyEmail` — Koa router validating the email + hash, enabling the account.
3. `loginRememberme` / `login4Ever` / `loginAdmin` — bcrypt compare, then read the user's mark (`stamp:<id>`, created as a seed when missing), then write `login.lastLogin`; after the commit generate uuid `access:<uuid>` + `refresh:<uuid>` in Redis, both with the `stamp` field, set signed `refresh_token` cookie (90 d; `__Host-refresh_token` under `REFRESH_COOKIE_HOST_PREFIX`), return access token in body.
4. `authenticatedResourceHandler` — middleware reading `Authorization: Bearer access:<uuid>`, then one `GET` of the user's mark: a session whose `stamp` is not current answers `498`, like an expired token.
5. `authenticatedAuthorizationHandler(keys)` — middleware verifying signed refresh cookie via Keygrip, then ensuring the user's mark and comparing it with the session (`498` when stale); mount before the `refresh` endpoint.
6. `refresh` — issues a new access token (random TTL, 1800 to 5459 seconds) and a new refresh token (fixed 90-day TTL) and deletes the old refresh entry. The previous access token stays valid until its own TTL, unless the user is revoked. A refresh token works once: of two calls with one cookie only the one whose `DEL` of the old refresh entry answers `1` gets the new session, the other answers `498` (a client lets one tab refresh at a time, or retries once after a short wait). It refuses (`499`) a call unless `ctx.state.user` exists, its `refreshToken` is a non-empty string, its `id` is an ObjectId or a string of exactly 24 hexadecimal digits and its `stamp` is a non-empty string. A request that carries two cookies of one name of the picked pair (`refresh_token` and `refresh_token.sig`, or the two `__Host-` names under `REFRESH_COOKIE_HOST_PREFIX`) is refused with `401` by `authenticatedAuthorizationHandler` and by `authenticatedLogoutHandler`. `authenticatedAuthorizationHandler` is the one middleware here that sets all three, so mount it in front of `refresh`. Breaking for a consumer that routed `refresh` behind another guard, and for one whose own guard does not set `ctx.state.user.stamp`. The new session inherits the `stamp`; `refresh` never reads the user's mark.
7. `logout` + `authenticatedLogoutHandler` — clears the cookie, then deletes the refresh key, the access token that key names and the access token sent. If the Redis user may not run `MULTI` or `EXEC`, it falls back to a plain `DEL` of the refresh key and the access token that key names is not revoked. The guard runs an `HGET` of its own, so a Redis user without `HGET` is refused there with `NOPERM`, before `logout` runs, and nothing is deleted; the fallback covers a missing `HGET` only when `logout` runs behind a guard that does not call it (`authenticatedAuthorizationHandler`, which reads with `HGETALL`). Mount `authenticatedLogoutHandler` in front of it (`authenticatedAuthorizationHandler` also sets the refresh token it needs). Behind `authenticatedResourceHandler`, or no guard, it deletes nothing and still answers `true`.

Redis requirement: `login*` and `refresh` write each session hash and its TTL in one `MULTI`/`EXEC`, so the Redis user, and any proxy in front of Redis, must allow `MULTI` and `EXEC`. Without them login and refresh answer `500`; only `logout` falls back to a plain `DEL`.

Redis commands by role. Key patterns: `~<REDIS_KEY>access:* ~<REDIS_KEY>refresh:* ~<REDIS_KEY>stamp:*`.

|Role|Commands|
|---|---|
|Resource service (`authenticatedResourceHandler` only)|`+hgetall +get`|
|Login|`+multi +exec +hset +expire +del +setnx +get`|
|Refresh (guard and resolver)|the login set plus `+hgetall`|
|Logout (`+hget +del` as in 11.x; `+multi +exec` are new in 12.0.0)|`+hget +multi +exec +del`|
|Caller of `revokeUserSessions` (the reset flow, your own code)|`+setex` on `~<REDIS_KEY>stamp:*`|

Without the commands of its role the login, the refresh and the resource middleware answer `500`. The maintainers test this package against Redis 8 only; older servers are not tested. The client is the npm package `redis` (node-redis), not the server: 6.4.0 is the version in this repository's `devDependencies` (12.0.0 was built against 6.3.1), and the peer range `<7` also allows 4.x and 5.x; 4.7.1, 5.12.4 and 6.4.0 of the npm client package `redis` were run against the specs only, not against a real server (see L27 of `docs/security.md`); 6.3.1 was run against a real server. No Lua, `WATCH` or `SCAN`. Every authenticated request now makes one more Redis round trip (the `GET` of the user's mark); it is not cached, and it must hit the primary, so do not set `useReplicas` on a cluster client.

### Ending sessions: reset, disable, delete

Each user has one mark in Redis (`<REDIS_KEY>stamp:<id>`); every session hash carries a copy as its `stamp` field, and a session is valid only while the copy matches. A **revoke** writes a new random mark in one command, so every session of that user issued before it stops working at its next check: access and refresh, on every device, with no list of session keys.

- **A committed password reset revokes by itself.** `updatePassword` (and the `updatePassword` of `createResetPwdFlow`) revokes twice, once as the last step of the transaction (a failure aborts the reset: password unchanged, link still valid, `500`) and once after the commit. Breaking: before, a reset left every session alive. Pass `revokeSessions: false` to `createResetPwdFlow` to keep that, or your own function. The bound `updatePassword` export for `UserBase` takes no option: a consumer of it that must opt out (a process that never calls `RedisConnect()`) uses `createResetPwdFlow({ model: UserBase, revokeSessions: false }).updatePassword`. A function runs at least twice per reset, so make it idempotent and fast. The default needs `RedisConnect()` called in the process that serves `updatePassword`, the same `REDIS_KEY` and Redis as the session service, and an account `_id` that is an ObjectId or 24 hex digits; with the `redis` peer not installed it does nothing but warn once. A reset served by a process that does not hold the sessions must pass its own `revokeSessions`.
- **A disabled or deleted account is closed by your call.** The package cannot see your database write. Write the flag, then call `revokeUserSessions`; nothing else notices (`refresh` never reads the user):

```ts
import { revokeUserSessions } from '@axiumine/koa-utils/lib/Redis/revokeUserSessions'

await Account.updateOne({ _id: user._id }, { $set: { 'account.disabled': true } })
await revokeUserSessions(user._id)
```

A process that dies between the two calls leaves the sessions alive, and a session that keeps being used renews itself with every `refresh` (a fresh 90 days each time), so it does not end by itself while the user, or a thief of the cookie, keeps using it. A periodic sweep that revokes every disabled and deleted account makes that safe, because a revoke is O(1) and needs no index. [docs/code/lib-utilities.md](https://github.com/Axiumine/koa-utils/blob/main/docs/code/lib-utilities.md) has the sweep, the recipes for a login or a guard of your own (`ensureUserStamp`, `readUserStamp`, `isStampCurrent`), and the Redis key table. [docs/security.md](https://github.com/Axiumine/koa-utils/blob/main/docs/security.md) has the limits (a lost mark, a failover that loses a revoke, nodes that do not run the check) and the steps to upgrade from 11.x.

A guard or a login of your own that writes or reads these Redis hashes must take part in the check, or it keeps accepting revoked sessions, and its new sessions answer `498` after the first revoke of that user.

## Environment variables

| Var | Purpose |
| --- | --- |
| `MONGODB_URI` | Mongo connection string |
| `MARIADB_DBNAME`, `_USER`, `_PWD`, `_IP`, `_PORT`, `_RETRY`, `_TIMEOUT`, `_LOGGING` | MariaDB |
| `POSTGRESQL_USER`, `_PWD`, `_HOST`, `_PORT`, `_DBNAME`, `_POOL_MAX`, `_IDLE_TIMEOUT` | PostgreSQL |
| `REDIS_URL` or `REDIS_IS_CLUSTER` + `REDIS_DB{1,2,3}_HOST/PORT`, `REDIS_USERNAME`, `REDIS_PASSWORD` | Redis |
| `REDIS_KEY` | **Required** (12.0.0). Prefix for all keys (e.g. `myapp:`). Unset is an `Error` that names the variable, thrown at each use and by `RedisConnect` before it opens a socket. Empty (`REDIS_KEY=`) means no prefix (see below) |
| `REDIS_CONNECT_TIMEOUT` | Milliseconds `RedisConnect` waits for `connect()` (12.0.0). Unset: `30000`. `0`: wait for ever. Digits only, anything else (a run of digits above `9007199254740991` included) is read as unset. On timeout it reports to Sentry once, drops the client and throws `{ message, shutdown: true }`; with a single client a wrong password or an unreachable host ends that way too, because node-redis retries |
| `REDIS_COMMAND_TIMEOUT` | node-redis' `commandOptions.timeout` (12.0.0): milliseconds a command may wait in the client queue before it is written. It does **not** bound the wait for the reply to a command already sent. It is also the whole-wait deadline of the package's three `multi().exec()` chains, which do cover the reply. Unset: `5000`. `0`: no timeout. Digits only, anything else is read as unset |
| `REDIS_OFFLINE_QUEUE` | Exactly `false` turns the node-redis offline queue off: a plain command sent while the socket is down fails at once with `ClientOfflineError`. The package's three `multi().exec()` chains are not gated by it on @redis/client 6.3.x and earlier (they end at the next socket error or at the `REDIS_COMMAND_TIMEOUT` deadline); from 6.4.0 they fail at once too. Anything else, unset included, keeps the queue on |
| `REFRESH_COOKIE_HOST_PREFIX` | Name of the refresh cookie. Unset, empty or `false` (the default): `refresh_token`. `migrate`: the passage, `__Host-refresh_token` is set beside the old cookie and read first. `true`: only `__Host-refresh_token`, which a browser accepts only from the host itself over TLS (your proxy must add `Secure` to it). Any other value is an `Error` that names the variable, at start and at each use. Read at each call; keep it equal on every instance. See `docs/security.md`, L28 and section 8 of "Upgrading from 11.x" |
| `REDIS_TLS` | Set to exactly `true` to require TLS: cluster nodes are built as `rediss://` and a non-`rediss://` `REDIS_URL` refuses to boot (see below). Any other value, unset included, keeps the previous plaintext behaviour |
| `INTROSPECTION_CODE` | Bypass header `x-introspectioncode` for schema introspection — **only honoured when `NODE_ENV` is `development` or `test`** (see below) |
| `SOCKETLABS_SERVER_ID`, `SOCKETLABS_SERVER_APIKEY` | SocketLabs auth |
| `PLATFORM_NAME`, `APP_DOMAIN`, `EMAIL_FROM`, `DEV_TEAM_EMAIL` | Email templating |
| `STATIC_FOLDER` | Destination for `moveFileStaticDomain` |
| `NODE_ENV` | `development` enables extra Sentry capture in the error handler. Also gates the introspection bypass: `development` and `test` are the only values that let `x-introspectioncode` skip authentication |

An unset or empty `POSTGRESQL_*` variable is passed to `pg` as unset, never as the string `'undefined'`, so the libpq variables (`PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGPORT`) and `pg`'s defaults apply; an unset `POSTGRESQL_IDLE_TIMEOUT` keeps `pg-pool`'s 10 s idle timeout (`0` switches the eviction off, and a value above `2147483647` acts as 1 ms, because a Node timer cannot hold it). The numeric variables `POSTGRESQL_PORT`, `_POOL_MAX` and `_IDLE_TIMEOUT` are read like `parseInt(value, 10)`: the leading digits count, so `30s` is `30` and `1e3` is `1`; write the plain number. `MARIADB_RETRY` and `MARIADB_TIMEOUT` are read strictly: only a value made of digits alone counts, anything else is read as unset. An unset or empty `MARIADB_USER`, `_PWD` or `_IP` is passed to Sequelize as unset (host `localhost`, no password). An unset or empty `MARIADB_DBNAME` does not stop the import, but `MariaDBConnect` throws `{ shutdown: true }` without connecting. `MARIADB_RETRY` is the total number of attempts: unset or not made of digits gives 5, `0` or `1` means one attempt and no retry, a value above 30, up to 9007199254740991, gives 30 (a larger number is too large to be exact, is read as unset and gives 5), and only an error raised while a connection is opened is retried. The back-off between attempts is exponential with no ceiling, which is why the attempts stop at 30: about 0.5 s of waiting at 5 and 15 s at 30. `MARIADB_TIMEOUT` (ms) is the statement timeout of each connection: it is sent as `SET max_statement_time=<seconds>` when the connection opens, and it needs a server that has the variable `max_statement_time` (MariaDB, run here on 12.3.4; MySQL 8.4 does not have it and rejects the `SET`, so the connection fails and `MariaDBConnect` logs one line saying that the server refused it: leave it unset there); only a value made of digits and above zero counts, anything else (`30s`, `1e3`, empty, `0`) is read as unset, and unset means no limit and nothing is sent; a value above 31 536 000 000 ms is sent as the largest limit the server takes, `SET max_statement_time=31536000`. See [docs/code/data-sources.md](https://github.com/Axiumine/koa-utils/blob/main/docs/code/data-sources.md).

Each module that reads these variables calls the internal `loadEnv()` at import time: it runs `dotenv.config()` when `dotenv` is installed and does nothing when it is not (then `process.env` must already hold the values).

### Introspection bypass and `NODE_ENV` (6.0.0)

`x-introspectioncode` skips authentication in `authenticatedResourceHandler`, `authenticatedAuthorizationHandler` and `authenticatedLogoutHandler`. Up to 5.9.0 it did so under **every** `NODE_ENV`. From 6.0.0 the bypass is refused unless `process.env.NODE_ENV` is exactly `development` or `test` — the check runs before `INTROSPECTION_CODE` is read, so a correct secret and a correct header still fail everywhere else.

The gate is an allowlist, not `NODE_ENV !== 'production'`, so unset, empty, `Production`, `prod` and `staging` all refuse. A mislabelled environment loses a development convenience rather than opening authentication.

The predicate ships as a public export so consumers can drop their own copy:

```ts
import { isIntrospectionBypassAllowed } from '@axiumine/koa-utils/lib/isIntrospectionBypassAllowed'

if (isIntrospectionBypassAllowed()) {
	// mount the introspection-friendly route
}
```

### Redis key prefix, timeouts and the offline queue (12.0.0, breaking)

- **`REDIS_KEY` must be set.** `RedisConnect` refuses to start without it, even for a consumer that uses `redisClient` only as a cache: set it to any prefix, or to an empty string. Every key of the package (`access:`, `refresh:`, `stamp:`) is built through one function that reads the variable at each call.
- **An empty `REDIS_KEY=` means no prefix**: the keys are `access:<uuid>`, `refresh:<uuid>` and `stamp:<id>`.
- **A deployment that ran with `REDIS_KEY` unset holds its keys under the prefix `undefined`** (`undefinedaccess:<uuid>`, because the old code put the text `undefined` in the key). Set `REDIS_KEY=undefined` to keep every session and every mark; set any other value and all of those users log in again.
- **`RedisConnect` no longer waits for ever.** After `REDIS_CONNECT_TIMEOUT` ms (default 30000) it throws the same `{ message, shutdown: true }` object as the MariaDB connect, after one Sentry report and after dropping the client. `REDIS_CONNECT_TIMEOUT=0` restores the old wait. With a single client, a wrong password, an unreachable host or a DNS or TLS failure does not make `connect()` reject (node-redis retries), so each of them ends as that object after the timeout; the cause is only in the `Redis Client Error` log lines and the first Sentry report. A refused `REDIS_URL` scheme throws when the module is imported, not at connect.
- **`REDIS_COMMAND_TIMEOUT` (default 5000; `0` for none) bounds the wait before a command is written, not the wait for its reply.** It is node-redis' own `commandOptions.timeout`, applied from the npm client package `redis` 5.6.0: on 4.x and on 5.x before 5.6.0 it does nothing (measured on 4.7.1 and 5.5.6; `REDIS_OFFLINE_QUEUE=false` still ends the wait while the socket is down, see L27 of `docs/security.md`). Where it applies, a command that sits in the client queue, for instance during a reconnect, fails after that many ms. node-redis drops the timer when the command is written, so a plain command already sent to a server that then stops answering stays pending: the guards' `HGETALL` and `GET`, `readUserStamp` and the plain `del` of `logout`. The package never sets `socket.socketTimeout`, the only option that would bound them, because it also closes an idle connection. The three `multi().exec()` chains of the package (the session write of a login or `refresh`, the refresh delete of `logout`, and the user's mark) are the exception: they run under the same number as a deadline of their own, reply included. On timeout the wait ends with an error but the command may still run on the server.
- During an outage the `error` listener logs every error but reports only the first one to Sentry; it re-arms on `ready` (`node-ready` for a cluster).
- `RedisDisconnect` works on a 4.x client too (`close`, else `quit`), and its error line carries the cause.

### Redis TLS — the `REDIS_TLS` flag

`REDIS_TLS` is opt-in and off by default: with the variable unset, `redisClient` connects exactly as it did before the flag existed, so upgrading changes nothing for an existing deployment.

Set it to the **exact** string `true` to require TLS. The match is deliberately exact — `TRUE`, `1`, `yes` and `on` are all read as *off*, because the alternatives (`Boolean(process.env.REDIS_TLS)`, `!== 'false'`) would force TLS on operators who wrote `false` or wrote nothing at all.

| | `REDIS_TLS` unset / any other value | `REDIS_TLS=true` |
| --- | --- | --- |
| Single client (`REDIS_URL`) | `REDIS_URL` used as-is, whatever its scheme | `REDIS_URL` **must** use the `rediss://` scheme, or the module throws at import time |
| Cluster (`REDIS_IS_CLUSTER=1`) | root nodes built as `redis://host:port`, `defaults.socket.tls` is `false` | root nodes built as `rediss://host:port`, `defaults.socket.tls` is `true` |

The single-client path fails closed rather than rewriting the scheme for you. A silent upgrade from `redis://` to `rediss://` would hide the misconfiguration until the TLS handshake failed, against a host that may not be the one you meant; refusing at startup turns it into one unmissable error instead. The three messages it can throw are:

```
[Redis] REDIS_TLS is enabled but REDIS_URL is not set — a rediss:// URL is required.
[Redis] REDIS_TLS is enabled but REDIS_URL is not a valid URL — a rediss:// URL is required.
[Redis] REDIS_TLS is enabled but REDIS_URL uses scheme "redis:" — rediss:// required.
```

The scheme is compared through `new URL().protocol`, the same way node-redis compares it, so an upper-case `REDISS://cache:6379` is accepted.

For the cluster path the `rediss://` scheme on `rootNodes` is not enough on its own: node-redis uses `rootNodes` only to discover the topology and does not inherit their TLS setting for the connections it then opens to the discovered nodes. `defaults.socket.tls` is what actually carries TLS across the cluster, and it is set from the same flag.

## TLS / cookies

`tokenOptions` sets `secure: false` by design. Flip it at the reverse proxy (Nginx / Caddy / CloudFront), not in source.

## Build (contributors only)

```bash
corepack enable      # once: Yarn 4 comes from the packageManager field
yarn install
yarn hooks:install   # maintainers: points git at .githooks (Yarn 4 does not run the prepare script)
yarn build        # ESM only — production output
yarn build:all    # not usable today: the CJS half emits nothing, the package is ESM-only (use yarn build)
yarn test         # build + build:tests + mocha, no coverage gate
yarn test:coverage  # same under c8: fails below 100% on lines, statements, functions or branches of any file
yarn lint         # eslint --fix + prettier --write
yarn lint:check   # eslint + prettier --check, writes nothing
yarn check:static # every static gate: caps, lint, typecheck (src, scripts, specs), knip, type-coverage, fta (runs in CI)
yarn clean
```

Source files are `.mts`. Imports use `.mjs` extension explicitly (NodeNext). Path aliases (`@lib/*`, `@throw/*`, `@models/*`, `@context/*`, `@stypes/*`, `@private/*`, `@email/*`, `@dataSources/*`) are rewritten to relative paths in the emitted `.mjs` / `.d.mts` right after `tsc`, by `scripts/rewrite-path-aliases.mts`, which reads the alias map from the tsconfig `paths`. The build is a plain `tsc` plus that step: it does not patch the compiler or need a transformer plugin.

Adding a new public symbol requires both:
1. Creating `src/<area>/<Name>.mts`
2. Adding the matching entry under `exports` in `package.json`

There is no barrel and no `main` / `module` field.

### Registry

`yarn.lock` is in the Yarn 4 format, which records no registry host, so a plain clone installs with no extra setup (`corepack enable`, then `yarn install`). `.yarnrc.yml` points Yarn at `https://registry.npmjs.org`.

If you install through a private npm mirror, set an environment variable instead of editing any file. It overrides `.yarnrc.yml` for your shell only:

```sh
export YARN_NPM_REGISTRY_SERVER=http://host:4873
yarn install
```

Credentials belong in `~/.yarnrc.yml`, never in the repository. A pre-commit check rejects a Yarn 1 lockfile, a lockfile that resolves a package from a URL or git source, and a tracked `.yarnrc.yml` that sets credentials or another registry.

## Feedback, contributing and security

- **Bugs and feature requests:** open an issue at <https://github.com/Axiumine/koa-utils/issues/new/choose>. Issues are public and searchable.
- **Contributing code:** fork, branch from `dev` and open a pull request into `dev` (`main` only moves through maintainer promotions); larger changes start with an issue. [CONTRIBUTING.md](https://github.com/Axiumine/koa-utils/blob/main/CONTRIBUTING.md) lists the requirements (tests at 100% coverage, docs in the same change, Conventional Commits, acceptance of the [CLA](https://github.com/Axiumine/koa-utils/blob/main/CLA.md), AGPL-3.0-or-later). How decisions are made is in [GOVERNANCE.md](https://github.com/Axiumine/koa-utils/blob/main/GOVERNANCE.md); the direction is in [ROADMAP.md](https://github.com/Axiumine/koa-utils/blob/main/ROADMAP.md).
- **Security vulnerabilities:** never in a public issue. Use GitHub private vulnerability reporting or the email in [SECURITY.md](https://github.com/Axiumine/koa-utils/blob/main/SECURITY.md), which also states the supported versions and response times.
- **Security model and design:** what the library does and does not protect against is in [docs/security.md](https://github.com/Axiumine/koa-utils/blob/main/docs/security.md); the structure is in [docs/architecture.md](https://github.com/Axiumine/koa-utils/blob/main/docs/architecture.md). How to check a release (signed tag, rebuild, attestation) is in [docs/verify-release.md](https://github.com/Axiumine/koa-utils/blob/main/docs/verify-release.md).
- **Release notes:** [CHANGELOG.md](https://github.com/Axiumine/koa-utils/blob/main/CHANGELOG.md), one entry per release, with a `Security` section whenever a release fixes a vulnerability.

## Repository

<https://github.com/Axiumine/koa-utils>

## License

AGPL-3.0-or-later © Giovanni Manzoni

Versions up to 8.1.0 were published under GPL-3.0-or-later and stay available under it. From 9.0.0 the package is under the GNU Affero General Public License: if you modify it and let users interact with your modified version over a network, you must offer them its source, and your own application may count as a combined work that the license covers. Read `LICENSE` against how you use the package before you upgrade. For other licensing terms, write to dev@giovannimanzoni.com.
