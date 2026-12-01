# Lib — DB Operations & Logging

This section covers the package's direct MongoDB write helpers: fire-and-forget usage/error logging (`hitStat`, `logGlobalError`, and the deprecated no-ops `logGraphql` and `logThrow`), the typed shapes used when building `$set` / `$unset` updates against a user's login state (`ILoginSetPaths`, `ILoginUnsetPaths`, and the deprecated `ILoginSet`, `ILoginUnset`), and the two building blocks of the sign-up flow (`registerNewUser`, `userExist`). All of these sit directly on Mongoose models from `@models/MongoDB/**` and are the lowest-level DB layer consumed by GraphQL mutations and Koa middleware higher up the stack.

## `hitStat`

**Import:** `import { hitStat } from '@axiumine/koa-utils/lib/db/log/hitStat'`

**Signature:**
```ts
const hitStat = async function (call: string)
```

Marks a named GraphQL call as "hit" on the most recent developer-stats document. It first fetches the single most recent `DevStatsGraphQLCalls` document (sorted by `dataora` descending, `limit(1)`), then runs `updateOne` matching that document's `_id` together with `'list.name': call`, setting `'list.$.hit': true` on the matched array element (positional operator), with `runValidators: true`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| call | string | The GraphQL operation/call name to flag as hit inside the `list` array of the latest stats document |

**Returns:** `Promise` resolving to the Mongoose `updateOne` result (`UpdateWriteOpResult`-like object) for the `DevStatsGraphQLCalls` collection (Mongo collection name `devStatsGraphQLCalls`).

**Notes:** Assumes at least one `DevStatsGraphQLCalls` document already exists — `ret[0]` is accessed without a null-check, so calling this against an empty collection throws a `TypeError` (`doc` is `undefined`). The matched array element requires a pre-existing entry with `name === call` inside `list`; if none matches, `updateOne` is a no-op (matches zero documents).

## `logGlobalError`

**Import:** `import { logGlobalError } from '@axiumine/koa-utils/lib/db/log/logGlobalError'`

**Signature:**
```ts
export interface IGlobalError {
	message: string
	stackArr: Array<string>
}

const logGlobalError = function (log: IGlobalError)
```

Builds (but does **not** persist) a `LogGlobalError` document from a message/stack pair. If both `log.message === ''` and `log.stackArr.length === 0`, it returns immediately without constructing anything. Otherwise it instantiates `new LogGlobalError({})` and conditionally assigns `newGlobalError.m = log.message` (only if non-empty) and `newGlobalError.s = log.stackArr` (only if non-empty).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| log | IGlobalError | `{ message: string, stackArr: Array<string> }` — the error message and its stack frames |

**Returns:** `void` — the function body has no `return` statement (the `newGlobalError.save()` call is commented out), so the constructed document is **never written to MongoDB**. Collection touched (when eventually enabled): `logGlobalError` (fields `m` = message, `s` = stack array, `i` = inserted date, backing model `LogGlobalError`).

**Notes:** This is currently a no-op with respect to persistence — treat it as a stub. `IGlobalError` is exported alongside the function: it was module-private until a consumer re-exporting `logGlobalError` failed declaration emit with `TS4023: … has or is using name 'IGlobalError' … but cannot be named`.

## `logGraphql`

**Import:** `import { logGraphql } from '@axiumine/koa-utils/lib/db/log/logGraphql'`

**Signature:**
```ts
const logGraphql: (owner: Types.ObjectId, nome: string, status: number, msTot: number) => void
```

**Deprecated no-op**, kept for backwards compatibility only. It accepts the four arguments, ignores them and returns. It used to build a `new LogStatsGraphql({ owner, nome, status, msTot })` document and discard it — the `.save()` call was commented out — so nothing was ever written; the dead construction has been removed and the export is marked `@deprecated`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| owner | Types.ObjectId | The user/owner performing the call |
| nome | string | Name of the GraphQL operation |
| status | number | HTTP/GraphQL status code of the call |
| msTot | number | Total duration of the call, in milliseconds |

**Returns:** `void` — nothing is built and nothing is persisted. No collection is touched.

**Notes:** The module no longer imports the `LogStatsGraphql` model, so importing this subpath no longer loads `mongoose` at runtime (its `.d.mts` still names `Types.ObjectId`). To record a call, write the document yourself through the `LogStatsGraphqlObjectId` model (collection `logStatsGraphqlObjectId`, `u` is an ObjectId, as the `owner` above) or, for a numeric user id, through `LogStatsGraphql` (collection `logStatsGraphql`); see `docs/code/graphql-models.md`. The function is still referenced, commented out, from `src/koa/logRequestToDb.mts`.

## `logThrow`

**Import:** `import { logThrow } from '@axiumine/koa-utils/lib/db/log/logThrow'`

**Signature:**
```ts
const logThrow: (log: string, errLevel: number) => void
```

**Deprecated no-op**, kept for backwards compatibility only. It accepts the two arguments, ignores them and returns. It used to build a `new LogThrow({ _id: new Types.ObjectId(), message: log, errLevel, inserted: new Date() })` document and discard it — the `.save()` call was commented out — so nothing was ever written; the dead construction has been removed and the export is marked `@deprecated`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| log | string | The error/throw message to record |
| errLevel | number | Numeric severity/level of the error |

**Returns:** `void` — nothing is built and nothing is persisted. No collection is touched.

**Notes:** The module no longer imports the `LogThrow` model or `mongoose`, so importing this subpath loads neither. To record an error, write the document yourself through the `LogThrowObjectId` model (collection `logThrowObjectId`, `u` is an ObjectId) or, for a numeric user id, through `LogThrow` (collection `logThrow`); see `docs/code/graphql-models.md`. Source comments keep the original, never implemented intent: send an email on log, with a flood-guard against the last sent email (possibly via a TTL-indexed collection or an admin-configurable kill switch).

## `ILoginSetPaths`

**Import:** `import { ILoginSetPaths } from '@axiumine/koa-utils/lib/db/login/ILoginSetPaths'`

**Signature:**
```ts
export interface ILoginSetPaths {
	'login.firstLogin'?: Date
	'login.lastLogin'?: Date
	'account.rememberMe'?: boolean
}
```

A type-only shape for the `$set` payload of an update that touches the login state of a `user` document: the first/last login timestamps and the remember-me flag. The keys are **dotted paths**, so each one changes a single field and nothing else:

```ts
const dbSet: ILoginSetPaths = { 'login.lastLogin': new Date() }
await UserBase.updateOne({ _id }, { $set: dbSet }, { session, runValidators: true })
```

`rememberMe` is stored at `account.rememberMe` (see `UserBase`), not under `login`, so the key is `'account.rememberMe'`. The package's own login writers build their payloads with this type: `updateLoginStats4ever` directly, `updateLoginStatsRememberme` and `updateAdminLoginStats` through the shared `_buildLoginStatsUpdate`.

**Warning:** never nest these keys as `{ login: { lastLogin } }`. Mongoose casts a nested object to a `$set` of the **whole** `login` sub-document, which replaces it and deletes `login.email` and `login.password` (with `runValidators` the update is rejected instead, with `password: Path password is required`). A `rememberMe` placed under `login` is dropped without a message.

**Notes:** Pure compile-time type — no runtime code. Pairs with `ILoginUnsetPaths` for an update that both sets and unsets login fields. It replaces `ILoginSet`, which has the nested (wrong) shape.

## `ILoginUnsetPaths`

**Import:** `import { ILoginUnsetPaths } from '@axiumine/koa-utils/lib/db/login/ILoginUnsetPaths'`

**Signature:**
```ts
export interface ILoginUnsetPaths {
	'account.rememberMe'?: number
}
```

A type-only shape for the `$unset` payload that removes the remember-me flag: `{ $unset: { 'account.rememberMe': 1 } }`. The value is a `number` and carries no meaning (MongoDB ignores it; `1` is the convention), unlike the `boolean` of `ILoginSetPaths` and of the `UserBase` schema's `account.rememberMe`.

**Warning:** never nest the key as `{ login: { rememberMe } }`. Mongoose casts it to an `$unset` of the whole `login` field, which removes the account's email and password hash. Do not put the same path in `$set` and `$unset` of one update: MongoDB refuses two operators on one path.

**Notes:** Pure compile-time type — no runtime code. Use as `{ $unset: <ILoginUnsetPaths> }` alongside `ILoginSetPaths`'s `{ $set: ... }` in the same update document. It replaces `ILoginUnset`.

## `ILoginSet` (deprecated)

**Import:** `import { ILoginSet } from '@axiumine/koa-utils/lib/db/login/ILoginSet'`

**Signature:**
```ts
/** @deprecated Use ILoginSetPaths. */
export interface ILoginSet {
	login?: {
		firstLogin?: Date
		lastLogin?: Date
		rememberMe?: boolean
	}
}
```

**Deprecated: use [`ILoginSetPaths`](#iloginsetpaths).** The shape nests the fields under `login`, which cannot be written correctly as a `$set`. `{ $set: <ILoginSet> }` with `{ login: { lastLogin: d } }` makes Mongoose `$set` the whole `login` sub-document: it replaces `login`, deleting `login.email` and `login.password` and locking the account out (with `runValidators` it fails with `password: Path password is required`). `rememberMe` is stored at `account.rememberMe`, so under `login` it is silently dropped. The type stays exported unchanged so existing consumers still compile; a consumer that used it as a `$set` payload is writing a destructive update and should switch to `ILoginSetPaths`.

**Notes:** Pure compile-time type — no runtime code. Nothing in the package uses it.

## `ILoginUnset` (deprecated)

**Import:** `import { ILoginUnset } from '@axiumine/koa-utils/lib/db/login/ILoginUnset'`

**Signature:**
```ts
/** @deprecated Use ILoginUnsetPaths. */
export interface ILoginUnset {
	login?: {
		rememberMe: number
	}
}
```

**Deprecated: use [`ILoginUnsetPaths`](#iloginunsetpaths).** The shape nests `rememberMe` under `login`. As an `$unset` payload, Mongoose casts `{ login: { rememberMe: 1 } }` to `$unset: { login: {} }`, which removes the whole `login` field (email and password hash included), and `rememberMe` is stored at `account.rememberMe` anyway. Combined with `ILoginSet` in one update, both operators target the path `login` and MongoDB rejects the update as a path conflict. The type stays exported unchanged so existing consumers still compile.

**Notes:** Pure compile-time type — no runtime code. Nothing in the package uses it.

## `registerNewUser`

**Import:** `import { registerNewUser } from '@axiumine/koa-utils/lib/db/registerNewUser'`

**Signature:**
```ts
async function registerNewUser(uEmail: string, password: string, session: ClientSession)
```

Creates a brand-new `UserBase` document (collection `user`) inside the given Mongo session/transaction. Generates a fresh `_id` (`new Types.ObjectId()`), captures `nowDt = new Date()`, generates an email-verification hash via `emailHash()`, and hashes the plaintext `password` via `encryptPassword` (bcrypt, `SALT_ROUNDS = 14`). It then builds the new user document with:
- `login.email = uEmail`, `login.password = <bcrypt hash>`
- `account.email.valid = false`, `account.email.dateLastReq = nowDt`, `account.email.requestTimes = 1`, `account.email.hash = tokenDigest(hashConfirmEmail)` (the digest of the activation token, never the token itself; see [`tokenDigest`](./lib-access.md#tokendigest))
- `account.registrationDate = nowDt`

and inserts it via `UserBase.create(newUsers, { session })`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| uEmail | string | The (already lower-cased/trimmed, length-checked) user email to register |
| password | string | The plaintext password to hash and store |
| session | ClientSession | An active Mongoose `ClientSession`, expected to be inside a `withTransaction` block |

**Returns:** `Promise<string>` — the generated `hashConfirmEmail` (from `emailHash()`), the raw activation token, used by the caller to build the "verify your email" link/email. The row holds only its digest, so this return value is the one place the token exists: a caller that drops it cannot send the same link again and has to mint a new token (`setEmailHash` writes one for an existing row and returns it).

**Notes:** Emits no output. Through 5.5.0 it dumped the constructed `newUsers` array — including the bcrypt hash and the activation hash — via `console.debug` before insert; that line was removed in 5.6.0. Called from `signUp` (`src/graphQL/schema/mutations/signUp.mts`) only after `userExist` has confirmed the email is free, inside the same `mongoose.startSession()` / `session.withTransaction(...)` block. Depends on `emailHash` (`@lib/emailHash.mjs`) and `encryptPassword` (`@lib/encryptPassword.mjs`) — neither is part of this file's exports.

## `userExist`

**Import:** `import { userExist } from '@axiumine/koa-utils/lib/db/userExist'`

**Signature:**
```ts
async function userExist(uEmail: string, session: ClientSession)
```

Checks whether a user with the given email already exists in the `user` collection. Runs `UserBase.findOne({ 'login.email': uEmail }, '_id').session(session).lean()` (projecting only `_id`, executed within the supplied session) and returns whether a document was found.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| uEmail | string | The email to look up against `login.email` |
| session | ClientSession | An active Mongoose `ClientSession` the lookup is scoped to |

**Returns:** `Promise<boolean>` — `true` if a matching `UserBase` document exists, `false` if `findOne` returned `null`.

**Notes:** The lookup is a collection scan unless you create an index on `login.email`, and the check-then-insert of `signUp` is not atomic: the `user` collection has no unique index on `login.email` unless you create one (see `UserBase` in [GraphQL — Mongoose Models](./graphql-models.md)). Used as the first step of `signUp` (`src/graphQL/schema/mutations/signUp.mts`), inside the transaction, before `registerNewUser` is called. When it returns `true`, `signUp` deliberately sends an "email already valid" notification **and** throws `throwConflictError()` (409) — a privacy/timing trade-off documented at the mutation level, not inside this function.
