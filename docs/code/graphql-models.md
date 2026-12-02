# GraphQL — Mongoose Models

This section documents the package's Mongoose models: the `Schema`/`model()` pairs (plus their typing interfaces) that define what gets persisted to MongoDB. `UserBase` is the core user document (collection `user`) backing signup/login/account state. The six `log/*` models are write-mostly logging collections used for observability: `DevStatsGraphQLCalls` batches per-resolver hit counters, `LogGlobalError` records uncaught error stack traces, `LogStatsGraphql` records per-call timing/status, and `LogThrow` records deliberately-thrown GraphQL errors with a severity level. The last two exist twice: `LogStatsGraphql` and `LogThrow` keep the user `u` as a **Number**, and `LogStatsGraphqlObjectId` and `LogThrowObjectId` (12.0.0) keep it as an **ObjectId**, the type of every user id this package produces; each pair has its own model names and its own collections, so pick one by the import path. All seven files live under `src/graphQL/models/MongoDB/` and are each their own `package.json` export subpath — there is no barrel.

## `IInfoUserForLogin`

**Import:** `import { IInfoUserForLogin } from '@axiumine/koa-utils/graphQL/models/MongoDB/UserBase'`

**Signature:**
```ts
export interface IInfoUserForLogin {
	_id: Types.ObjectId
	login: {
		password: string
		lastLogin?: Date
	}
	account: {
		email: {
			valid: boolean
		}
		onboardingStep?: string
		onboardingDone?: boolean
		rememberMe?: boolean
		disabled?: boolean
		deleted?: boolean
	}
}
```

A narrower TypeScript typing of a `UserBase` document, exposing only the fields relevant to authenticating and gating a login (password hash, last-login timestamp, email-validity flag, onboarding/remember-me flags, account disabled/deleted flags). Intended for typing a projected fetch (e.g. `.select(...)` / `.lean()`) where the full `IUserBaseSchema` shape is not needed.

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| login.password | `string` | Bcrypt password hash to compare against the submitted credential. |
| login.lastLogin | `Date` (optional) | Timestamp of the previous successful login. |
| account.email.valid | `boolean` | Whether the account's email has completed verification. |
| account.onboardingStep | `string` (optional) | Current onboarding step key. |
| account.onboardingDone | `boolean` (optional) | Whether onboarding has completed. |
| account.rememberMe | `boolean` (optional) | Whether the session should use the long-lived "remember me" flow. |
| account.disabled | `boolean` (optional) | Whether the account is administratively disabled. |
| account.deleted | `boolean` (optional) | Whether the account is soft-deleted. |

**Notes:** Purely a TypeScript interface — it has no corresponding `Schema`/`model()` of its own; it exists to type a subset projection of the same `user` collection backing `UserBase`.

## `IUserBaseSchema`

**Import:** `import { IUserBaseSchema } from '@axiumine/koa-utils/graphQL/models/MongoDB/UserBase'`

**Signature:**
```ts
export interface IUserBaseSchema {
	_id: Types.ObjectId
	login: {
		_id?: boolean
		email: string
		password: string
		firstLogin?: Date
		lastLogin?: Date
	}
	account: {
		_id?: boolean
		email: {
			_id?: boolean
			valid: boolean
			dateLastReq?: Date
			requestTimes?: number
			hash?: string
			newEmailTmp?: string
		}
		onboardingStep?: string
		onboardingDone?: boolean
		rememberMe?: boolean
		registrationDate: Date
		accountValidDate?: Date
		newsletter?: boolean
		resetDateReq?: Date
		resetHash?: string
		disabled?: boolean
		deleted?: boolean
	}
	personalData?: {
		_id: false
		name: string
	}
	__v?: number
}
```

The full document shape stored in the `user` collection: credentials/login timestamps, the account lifecycle state (email verification, onboarding, registration/validity dates, newsletter opt-in, reset requests, disabled/deleted flags), and an optional `personalData.name`. This is the generic type parameter passed to `Schema<IUserBaseSchema>` / `model<IUserBaseSchema>` for `UserBase`.

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| login.email | `string` | Login email (required in the schema). |
| login.password | `string` | Bcrypt password hash (required in the schema). `select: false`: a query that does not name it does not return it. |
| login.firstLogin | `Date` (optional) | First successful login timestamp. |
| login.lastLogin | `Date` (optional) | Most recent successful login timestamp. |
| account.email.valid | `boolean` | Whether the email has been verified (required in the schema). |
| account.email.dateLastReq | `Date` (optional) | Date of the last verification/change request. |
| account.email.requestTimes | `number` (optional) | Count of verification/change requests made. |
| account.email.hash | `string` (optional) | Digest of the verification token sent to the user's email (`tokenDigest(token)`, 43 characters; a token from 11.0.0 or earlier is stored as the raw 50-character token until used or expired) — signup activation and email-change **only**, never password reset. `select: false`. |
| account.email.newEmailTmp | `string` (optional) | Pending new email address awaiting confirmation. |
| account.onboardingStep | `string` (optional) | Current onboarding step key. |
| account.onboardingDone | `boolean` (optional) | Whether onboarding has completed. |
| account.rememberMe | `boolean` (optional) | Whether the account uses the long-lived "remember me" login flow. |
| account.registrationDate | `Date` | Account creation date (required in the schema). |
| account.accountValidDate | `Date` (optional) | Date the account/email became valid. |
| account.newsletter | `boolean` (optional) | Newsletter opt-in flag. |
| account.resetDateReq | `Date` (optional) | Date of the last password-reset request. |
| account.resetHash | `string` (optional) | Digest of the password-reset token (`tokenDigest(token)`), written by `saveResetReq` and cleared by `removeResetReq`. Separate from `account.email.hash` — see Notes. `select: false`. |
| account.disabled | `boolean` (optional) | Administrative disable flag. Was `type: String` in the schema through 5.0.3 — see Notes, stored data needs a migration. |
| account.deleted | `boolean` (optional) | Soft-delete flag. |
| personalData.name | `string` (optional subdocument) | User's display/personal name, if `personalData` is present. |
| __v | `number` (optional) | Mongoose version key. |

**Notes:** `account.resetHash` and `account.email.hash` are two distinct tokens and must never be read or written interchangeably. They differ in lifetime (60 minutes vs 3 days), throttle (10 minutes vs `account.email.requestTimes`) and trust domain: `account.email.hash` proves control of an inbox, `account.resetHash` authorises a password change. They shared one field through 5.0.3, which meant an unauthenticated `resetPwd` call silently invalidated a pending activation link (each click on the now-dead link bumping `requestTimes` towards the 5-strike account deletion of `handleIfTooMuchRequestsTimes`, a guard removed in 12.0.0), and a hash minted by either flow was accepted by the other.

`account.disabled` is `type: Boolean`, matching the interface. It was declared `type: String` through 5.0.3 (while `account.deleted` right next to it was already `Boolean`), and that inverted the flag rather than merely mistyping it. Mongoose casts on write and on hydrated reads, so a stored boolean `false` came back as the string `'false'` — truthy — and every consumer tests the flag with a bare `if (account.disabled)`. `infoUserForLogin` reads with `.exec()`, not `.lean()`, so `_finalizeLoginCheck` saw `'false'` and answered a `403` plus an "account disabled" email to a user explicitly marked **not** disabled. Writing `false` back through Mongoose stored the string too, so the flag could not be cleared through this model at all. Only an absent field behaved. The library never writes `disabled` itself, which is why the defect stayed latent: operators only ever wrote `true`.

Fixing the schema does not fix the stored data. Hydrated reads now cast a legacy `'false'` back to `false`, but `.lean()` readers (`userData4VerifyEmail`, `emailChangeHashVerify`) bypass casting entirely and still see the raw string. Run `scripts/migrate-account-disabled-to-boolean.mjs` once per database as part of the upgrade — the code reads these flags raw and deliberately does not coerce.

**Getting the script.** It lives in the repository and is **not in the npm package** (the tarball holds `dist/`, `LICENSE`, `README.md` and `package.json`), so it is not under `node_modules`. Fetch the copy that belongs to 12.0.0 from the repository named in `package.json`, `https://github.com/Axiumine/koa-utils`:

```sh
curl -fsSLO https://raw.githubusercontent.com/Axiumine/koa-utils/v12.0.0/scripts/migrate-account-disabled-to-boolean.mjs
```

or clone the tag and run the file from the clone (a signed tag, see [`docs/verify-release.md`](../verify-release.md)):

```sh
git clone --depth 1 --branch v12.0.0 https://github.com/Axiumine/koa-utils.git
```

Use the copy at tag `v12.0.0` or later. Only that copy has the compare-and-set fix: every write carries the value the script read, so a flag that changed while the script ran is left alone, listed by `_id`, and the exit code is 2 (run it again). Every earlier tag holds an older copy that writes the value it derived from its read, so a flag an operator or the running app set in between is overwritten and a disabled account can come back enabled. The script imports `mongodb`, and Node looks for that package starting at the folder where the script file is saved, not at the folder you run `node` from. So save the file inside your project folder, where `mongodb` resolves once `mongoose` is installed (run the `curl` command there), or in a folder that has its own `node_modules/mongodb`; a clone needs `yarn install` or `npm install` first. It is a dry run unless you pass `--apply`:

```sh
MONGO_URI='mongodb://host:27017/dbname' node migrate-account-disabled-to-boolean.mjs
MONGO_URI='mongodb://host:27017/dbname' node migrate-account-disabled-to-boolean.mjs --apply
```

Take a backup first. The options (`--db=<name>`, `--collections=user,userAdmin`) and the value mapping are in the header comment of the script.

## `UserBase`

**Import:** `import { UserBase } from '@axiumine/koa-utils/graphQL/models/MongoDB/UserBase'`

**Signature:**
```ts
const UserBaseSchema: Schema<IUserBaseSchema> = new Schema(
	{
		login: { type: { _id: false, email: {...}, password: {...}, firstLogin: {...}, lastLogin: {...} }, required: true },
		account: { type: { _id: false, email: {...}, onboardingStep: {...}, onboardingDone: {...}, rememberMe: {...}, registrationDate: {...}, accountValidDate: {...}, newsletter: {...}, resetDateReq: {...}, resetHash: {...}, disabled: {...}, deleted: {...} }, required: true },
		personalData: { type: { _id: false, name: {...} }, required: false },
		__v: { type: Number, required: false }
	},
	{
		collection: 'user',
		toJSON: { transform: createOmitSecretPaths(['login.password', 'account.email.hash', 'account.resetHash']) }
	}
)

const UserBase = model<IUserBaseSchema>('UserBase', UserBaseSchema)
```

The core user document model — the record created by `signUp`, authenticated by `login*` mutations, and mutated by onboarding/account-management flows. Backed by collection **`user`**. Field shape matches `IUserBaseSchema` above (see that section's Fields table for the full breakdown); `login` and `account` are both required embedded subdocuments with `_id` disabled (`_id: false`), and `personalData` is an optional embedded subdocument (also `_id: false`).

**Returns:** `Model<IUserBaseSchema>` — the compiled Mongoose model, used as `UserBase.findOne(...)`, `UserBase.create(...)`, etc.

**Notes:** Collection name is explicitly `user` (not the pluralized/lowercased default Mongoose would derive from `'UserBase'`). See `IUserBaseSchema` for the `account.disabled` type change and the migration it requires.

**Secrets are hidden unless a query names them.** `login.password` (the bcrypt hash), `account.email.hash` (the digest of the activation or email-change token) and `account.resetHash` (the digest of the reset token, live for 60 minutes after a request) carry `select: false`, and the schema's `toJSON` transform deletes the same three paths. So:

- An unprojected `UserBase.find()` / `findOne()`, hydrated or `.lean()`, no longer returns any of the three.
- A query that needs one names it: `.select('+login.password')`, which adds it to the default fields, or an inclusive projection that lists it (`.select('login.password login.lastLogin')`). The package's own readers do the second (`infoUserForLogin`, `getResetPwd`, `userData4VerifyEmail` and the email-change lookup).
- `JSON.stringify(doc)`, `ctx.body = doc` and `res.json(doc)` leave the three paths out even when the document was loaded with them, and a document loaded with only some of `login`, `account` and `account.email` serialises without error. A transform the consumer set globally (`mongoose.set('toJSON', { transform })`) still runs on this model: Mongoose lets a schema-level `toJSON` option replace the global one, so the model chains it (it runs first, and the three paths are deleted from what it returns, so a transform that mutates `ret` or returns a copy that holds no Mongoose document (`ret`, a copy of `ret`, `doc.toObject()`, a JSON round trip) cannot bring a secret back; a transform that returns Mongoose internals defeats the delete and the secrets stay in the output: `doc._doc`, a spread of it (`{ ...doc._doc }`), or any object that holds `doc.login`, `doc.account` or `doc.get('account')`. A limit pinned by a spec).
- `toObject()` is unchanged: a copy made through it keeps every field it was loaded with.

This is a second line of defence, not a licence to return whole rows. It does not cover a sub-document serialised on its own (`JSON.stringify(doc.login)`, `doc.account` and `doc.account.email` still print their secret: Mongoose runs the schema-level transform once per serialised root document), a select of the parent object (`.select('login')` returns `login.password`), `aggregate`, `populate` into another model, the raw driver (`UserBase.collection.find`), `doc.get('login.password')`, `util.inspect`, or the plain object of a `.lean()` query that selected a secret on purpose. A token issued by 12.x is stored as a digest, so a leaked `account.email.hash` or `account.resetHash` holds no working link for it (a row written by 11.x keeps the raw token until it expires, 3 days for an activation or email-change token and 60 minutes for a reset: L20 of `docs/security.md`), but a leaked `login.password` is still a bcrypt hash an attacker can try to crack offline. Select the fields you return (allow-list) whenever a row goes to a client:

```ts
// allow-list: only what the client may see
const rows = await UserBase.find({ 'account.newsletter': true }).select('login.email personalData.name').lean()

// a reader that needs the hash names it
const user = await UserBase.findOne({ 'login.email': email }).select('+login.password').lean()
```

**Breaking for code that read these paths without naming them.** A custom query that compared `login.password`, or read `account.email.hash` or `account.resetHash`, off a row it had not projected now finds the path missing. Add the `+path`. A `toJSON` that your own code called to get the hash back now omits it; call `toObject()`.

**Indexes (12.0.0).** `UserBase` declares two indexes, and the admin model (`userAdmin`, `UserAdminKoaUtils`) declares the first of them:

|Index|Options|What it is for|
|---|---|---|
|`{ 'login.email': 1 }`|`unique: true`|One row per login address. Two parallel `signUp` calls for one address give one row: one answers `true`, the other `409 Conflict`. Two confirmations of one pending address give one login: the second write fails with a duplicate key and `emailChangeHashVerify` answers `false`. Every lookup by `login.email` (login, `signUp`, reset) is an index read.|
|`{ 'account.email.newEmailTmp': 1 }` (`UserBase` only)|`sparse: true`|`emailChangeHashVerify` reads `find({ 'account.email.newEmailTmp': address })` on every call, and the route is anonymous. Only the rows that hold a pending change are in the index, so the read is an index read, not a scan of the collection.|

Before 12.0.0 the schema declared no index, `signUp` read the row of the address and then ran `registerNewUser()` in a transaction, and MongoDB's snapshot isolation only stops two transactions that write the *same document*: two parallel calls could both find no user and both insert, leaving two rows with one `login.email`, each with its own activation hash and mail. The `409 Conflict` that `throwIfMongoErr` maps from a duplicate key (code `11000`) only happens when a unique index exists. The race is closed by the index; the specs `signUp.parallel.mongod.spec.mts` (a real replica set, parallel calls) and `userIndexes.mongod.spec.mts` (real `mongod`) show it. `UserBase.schema.indexes()` is pinned by a spec, so the list above cannot change unnoticed.

**They are built at the first start after the upgrade, and the build can be refused.** Mongoose builds what a schema declares when the model first connects (`autoIndex: true` in `MongoDBConnect`). The build runs once per process start, per model (`Model.init()`), and again only after `mongoose.disconnect()` and a new connect, which clears each model's `init` promise; a driver reconnect does not rebuild, and an identical index that is already there is a no-op. On a large collection the build reads every row once. MongoDB refuses it in three cases:

|Cause|Server error|
|---|---|
|Two or more rows hold the same `login.email` (the unique index only)|`DuplicateKey`, code 11000 (`E11000`)|
|An index of the same key and the same options exists under another name (a unique index of your own on `login.email` named `by_email`)|`IndexOptionsConflict`, code 85|
|An index of the same name exists with other options. 11.x notes told you to index `account.email.newEmailTmp`: `createIndex({ 'account.email.newEmailTmp': 1 })` makes a plain index named `account.email.newEmailTmp_1`, and the sparse one has that name too|`IndexKeySpecsConflict`, code 86|

An index with the same key, the same name and the same options as the declared one is not a conflict: `createIndex({ 'login.email': 1 }, { unique: true })`, the command 11.x advised for the login address, builds exactly the declared index, and the build finds it there.

**Mongoose does not throw on a refusal.** It swallows the error of the build, so the application starts and runs **without the index** (no unique guarantee, a collection scan for the pending address). The only signal is one line per failed index, written to `console.error` by the package (the models import no Sentry, and `console.error` is the signal that works with or without it):

```
[koa-utils] UserBase: the index {"login.email":1} {"unique":true} was not built (DuplicateKey 11000): rows already hold the same value for this key: remove the duplicates, then restart. The application keeps running without this index until the cause is removed and it restarts.
```

The line names the model, the key, the declared options, the server's code name and code, and one fixed hint: for 11000 "remove the duplicates", for 85 "an index with this key and these options already exists under another name" and for 86 "an index with this name already exists with another key or other options", both followed by "drop it, then restart", for any other code "the server refused the build". It never carries the text of the server's error, which names the duplicate address, and it is not sent to Sentry: watch your logs for `[koa-utils]` after the first start. If both indexes fail, there are two lines.

**The automatic build is the only one that never throws.** `UserBase.init()`, `createIndexes()` and `ensureIndexes()` (and the same calls on the admin model) reject with the server's error (code 11000, 85 or 86) when the build is refused. `syncIndexes()` rejects for duplicates (11000); for 85 and 86 it does not reject: it takes an index of the same key and options under another name as the declared one, and drops and rebuilds a plain index of the same name. A start-up that awaits one of them must catch that, or the duplicates must be resolved before the upgrade.

**What a consumer does, in order.**
1. **Find the duplicate addresses before you upgrade.** The resolvers store the address lower-cased and trimmed, so an exact-match index is enough; a row written by your own code with another letter case is not a duplicate for the index.

   ```js
   db.user.aggregate([
   	{ $group: { _id: '$login.email', n: { $sum: 1 }, ids: { $push: '$_id' } } },
   	{ $match: { n: { $gt: 1 } } }
   ])
   ```

   Run the same on `db.userAdmin` if you have admins. Resolve each address by hand: decide which row stays, move what belongs to the other, delete it. The package does not choose, and a wrong guess loses an account.
2. **Drop an index that would conflict.** List them with `db.user.getIndexes()`. Drop a plain index on `account.email.newEmailTmp` (`db.user.dropIndex('account.email.newEmailTmp_1')`) and a unique index of your own on `login.email` that has another name or other options (`db.user.dropIndex('by_email')`). A unique index on `login.email` with the default name and no other option can stay.
3. **Deploy**, and read the logs of the first start for the line above. No line: both indexes are built.
4. **After a refusal**, remove the cause (the duplicates, the conflicting index) and restart, or build them without restarting with `await UserBase.createIndexes()`, which rejects with the server's error while the cause stays. `await mongoose.model('UserAdminKoaUtils').createIndexes()` does the same for the admin model (the model is registered once `loginAdmin`, or the module it lives in, has been imported; the class itself is internal and cannot be imported), or in the shell `db.userAdmin.createIndex({ 'login.email': 1 }, { unique: true })`.
5. **With `autoIndex: false`** (your own connection, or `mongoose.set('autoIndex', false)` in production) nothing is built: call `await UserBase.createIndexes()` once at start-up, after the connection is open, and the same for the admin model (`await mongoose.model('UserAdminKoaUtils').createIndexes()`) if you use `loginAdmin`. Each rejects with the server's error while the cause stays (a duplicate address, a conflicting index): wrap the call in a `try` / `catch` that logs and decides whether the application starts without the index. `Model.syncIndexes()` is safe on these models, because both indexes are declared; it drops the indexes the schema does not declare, `ensurePendingRegistrationTtl`'s included, so call that helper after it.

**The admin collection.** The package never inserts into `userAdmin`: `loginAdmin` reads an admin by `login.email` and then updates its login stats (`login.lastLogin`, `login.firstLogin`, `account.rememberMe`). So the duplicate-insert race did not arise there, but the lookup was a scan, and a duplicate admin address is a defect anyway: the unique index is declared and built like the one on `user`, and it fails in the same cases. It has no `newEmailTmp` index, because no admin flow reads by it.

## `IDevStatsGraphQLCalls`

**Import:** `import { IDevStatsGraphQLCalls } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/DevStatsGraphQLCalls'`

**Signature:**
```ts
export interface IDevStatsGraphQLCalls {
	name: string
	hit?: boolean
}
```

A single-entry typing for one item that gets pushed into a `DevStatsGraphQLCalls.list` array — a resolver/operation `name` plus an optional `hit` flag. Used by call sites that build up a stats entry before it is embedded in the document's `list` array (where each stored item additionally carries a Mongo-assigned `_id`).

**Fields:**

| Name | Type | Description |
|---|---|---|
| name | `string` | Name of the GraphQL operation/resolver being tracked. |
| hit | `boolean` (optional) | Whether this call was recorded as a "hit" (e.g. dev-stats counter). |

## `IDevStatsGraphQLCallsSchema`

**Import:** `import { IDevStatsGraphQLCallsSchema } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/DevStatsGraphQLCalls'`

**Signature:**
```ts
export interface IDevStatsGraphQLCallsSchema {
	_id: Types.ObjectId
	list: [
		{
			_id?: Types.ObjectId
			name: string
			hit?: boolean
		}
	]
	dataora: Date
	__v?: number
}
```

The full document shape for the `devStatsGraphQLCalls` collection: a single array field (`list`) of per-call entries, plus an insertion timestamp (`dataora`, Italian for "date/time"). This is the generic type parameter passed to `Schema<IDevStatsGraphQLCallsSchema>` / `model<IDevStatsGraphQLCallsSchema>` for `DevStatsGraphQLCalls`.

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| list | `[{ _id?: Types.ObjectId, name: string, hit?: boolean }]` | Required array of per-call stat entries. |
| dataora | `Date` | Insertion timestamp; defaults to `new Date()` at creation time (see Notes). |
| __v | `number` (optional) | Mongoose version key. |

**Notes:** Despite being typed as required (`dataora: Date`, no `?`) on the interface, the schema field is declared `required: false` with `default: () => new Date()`, so a fresh `Date` is generated per document if the caller does not supply one.

## `DevStatsGraphQLCalls`

**Import:** `import { DevStatsGraphQLCalls } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/DevStatsGraphQLCalls'`

**Signature:**
```ts
const DevStatsGraphQLCallsSchema = new Schema<IDevStatsGraphQLCallsSchema>(
	{
		list: {
			type: [
				{
					_id: { type: Schema.Types.ObjectId, auto: true, required: true },
					name: { type: String, required: true },
					hit: { type: Boolean, required: false }
				}
			],
			required: true
		},
		dataora: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: { type: Number, required: false }
	},
	{
		collection: 'devStatsGraphQLCalls'
	}
)

const DevStatsGraphQLCalls = model<IDevStatsGraphQLCallsSchema>('DevStatsGraphQLCalls', DevStatsGraphQLCallsSchema)
```

A dev/observability logging model that batches GraphQL call hit-counters into a single document's `list` array (rather than one document per call, as `LogStatsGraphql` does). Backed by collection **`devStatsGraphQLCalls`**.

**Returns:** `Model<IDevStatsGraphQLCallsSchema>` — the compiled Mongoose model.

**Notes:** Each `list` entry has an `_id` (`Schema.Types.ObjectId`) that Mongo assigns when you omit it (`auto: true`), so `new DevStatsGraphQLCalls({ list: [{ name: 'login' }] }).save()` works, as the `IDevStatsGraphQLCallsSchema` type (`_id?`) says; an explicit `_id` is still accepted and kept, and an explicit `_id: null` is still rejected (`required: true` stays: `auto` fills the default at construction, so an omitted `_id` already has a value when it is validated). Unlike the embedded subdocuments in `UserBase`, `_id` is not disabled here. Through 11.0.0 the `_id` was `required: true` with no default, so an entry without one failed with `list.0._id: Path \`_id\` is required`. `name` is still required in each entry. `dataora` auto-defaults to the current date if omitted.

## `IGlobalErrorGraphqlSchema`

**Import:** `import { IGlobalErrorGraphqlSchema } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogGlobalError'`

**Signature:**
```ts
export interface IGlobalErrorGraphqlSchema {
	_id: Types.ObjectId
	m: string // message
	s: Array<string> // stack
	i: Date // inserted
	__v?: number
}
```

The document shape for the `logGlobalError` collection: a short-keyed error record (`m` = message, `s` = stack as an array of strings, `i` = inserted-at timestamp). This is the generic type parameter passed to `Schema<IGlobalErrorGraphqlSchema>` / `model<IGlobalErrorGraphqlSchema>` for `LogGlobalError`.

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| m | `string` | Error message. |
| s | `Array<string>` | Error stack trace, one entry per line/frame. |
| i | `Date` | Insertion timestamp; defaults to `new Date()` at creation time. |
| __v | `number` (optional) | Mongoose version key. |

## `LogGlobalError`

**Import:** `import { LogGlobalError } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogGlobalError'`

**Signature:**
```ts
const GlobalErrorGraphqlSchema = new Schema<IGlobalErrorGraphqlSchema>(
	{
		m: { type: String, required: true },
		s: { type: [String], required: true },
		i: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: { type: Number, required: false }
	},
	{
		collection: 'logGlobalError'
	}
)

const LogGlobalError = model<IGlobalErrorGraphqlSchema>('LogGlobalError', GlobalErrorGraphqlSchema)
```

A global uncaught-error logging model — stores an error message plus its stack trace (split into an array of strings). Backed by collection **`logGlobalError`**.

**Returns:** `Model<IGlobalErrorGraphqlSchema>` — the compiled Mongoose model.

**Notes:** `m` and `s` are both required; `i` auto-defaults to the current date if omitted.

## `LogStatsGraphql`

**Import:** `import { LogStatsGraphql } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogStatsGraphql'`

**Signature:**
```ts
const StatsGraphqlSchema = new Schema<IStatsGraphqlSchema>(
	{
		u: { type: Number, required: true },
		n: { type: String, required: true },
		s: { type: Number, required: true },
		m: { type: Number, required: true },
		i: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: { type: Number, required: false }
	},
	{
		collection: 'logStatsGraphql'
	}
)

const LogStatsGraphql = model<IStatsGraphqlSchema>('LogStatsGraphql', StatsGraphqlSchema)
```

A per-call GraphQL stats logging model — one document per resolved operation, recording the user id (a number, see Notes), operation name, HTTP/GraphQL status, and total elapsed milliseconds. Backed by collection **`logStatsGraphql`**.

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| u | `number` | User, as a **number**. The schema path is `type: Number, required: true`, so it cannot store the ObjectId user ids this package uses everywhere else (`UserBase._id`, `ctx.state.user.id`): see Notes. |
| n | `string` | Query/operation name. |
| s | `number` | Status (e.g. resolved status code). |
| m | `number` | Total elapsed time in milliseconds ("msTot"). |
| i | `Date` | Insertion timestamp; defaults to `new Date()` at creation time. |
| __v | `number` (optional) | Mongoose version key. |

**Returns:** `Model<IStatsGraphqlSchema>` — the compiled Mongoose model.

**Notes:** **`u` is a `Number`, not an ObjectId.** The user ids this package produces and reads are ObjectIds (`UserBase._id`, `ctx.state.user.id`, the `owner` of the deprecated `logGraphql`), and a Mongoose `Number` path cannot hold one: `new LogStatsGraphql({ u: userId, ... })` with such an id fails validation with `Cast to Number failed for value "new ObjectId(...)" (type ObjectId) at path "u"`. A hex string of the id fails the same cast. Store a numeric id of your own in `u`, or use [`LogStatsGraphqlObjectId`](#logstatsgraphqlobjectid) (12.0.0), the same model with `u` as an ObjectId in its own collection. The path stays a `Number` so that existing collections keep validating. The package itself writes neither this model nor `LogThrow` (`logThrow` and `logGraphql` are no-ops).

The backing interface `IStatsGraphqlSchema` (shown implicitly in the Fields table above) is exported alongside the model. It was module-private until a consumer re-exporting `LogStatsGraphql` — `export const models = { LogStatsGraphql }` — failed declaration emit with `TS4023: … has or is using name 'IStatsGraphqlSchema' … but cannot be named`, because the model's type mentions an interface the consumer's `.d.ts` had no way to reference.

## `ILogThrowGraphqlSchema`

**Import:** `import { ILogThrowGraphqlSchema } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogThrow'`

**Signature:**
```ts
export interface ILogThrowGraphqlSchema {
	_id: Types.ObjectId
	u: number // user: a Number, it cannot hold an ObjectId user id (see Notes of LogThrow)
	m: string // message
	el: number // error level
	i: Date // inserted
	__v?: number
}
```

The document shape for the `logThrow` collection: records a deliberately-thrown GraphQL error against a numeric user id (`u` is a `Number`, see the Notes of `LogThrow`), with a message and an error-level severity. This is the generic type parameter passed to `Schema<ILogThrowGraphqlSchema>` / `model<ILogThrowGraphqlSchema>` for `LogThrow`.

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| u | `number` | User, as a **number**. The schema path is `type: Number, required: true`, so it cannot store the ObjectId user ids this package uses everywhere else (`UserBase._id`, `ctx.state.user.id`): see the Notes of `LogThrow`. |
| m | `string` | Error message. |
| el | `number` | Error level (severity). |
| i | `Date` | Insertion timestamp; defaults to `new Date()` at creation time. |
| __v | `number` (optional) | Mongoose version key. |

## `LogThrow`

**Import:** `import { LogThrow } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogThrow'`

**Signature:**
```ts
const LogThrowGraphqlSchema = new Schema<ILogThrowGraphqlSchema>(
	{
		u: { type: Number, required: true },
		m: { type: String, required: true },
		el: { type: Number, required: true },
		i: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: { type: Number }
	},
	{
		collection: 'logThrow'
	}
)

const LogThrow = model<ILogThrowGraphqlSchema>('LogThrow', LogThrowGraphqlSchema)
```

A thrown-error logging model — records deliberate `throwGraphQLError`-style errors against a user id, with a message and severity level. Backed by collection **`logThrow`**.

**Returns:** `Model<ILogThrowGraphqlSchema>` — the compiled Mongoose model.

**Notes:** **`u` is a `Number`, not an ObjectId.** The user ids this package produces and reads are ObjectIds (`UserBase._id`, `ctx.state.user.id`, the `owner` of the deprecated `logGraphql`), and a Mongoose `Number` path cannot hold one: `new LogThrow({ u: userId, ... })` with such an id fails validation with `Cast to Number failed for value "new ObjectId(...)" (type ObjectId) at path "u"`. A hex string of the id fails the same cast. Store a numeric id of your own in `u`, or use [`LogThrowObjectId`](#logthrowobjectid) (12.0.0), the same model with `u` as an ObjectId in its own collection. The path stays a `Number` so that existing collections keep validating. The package itself writes neither this model nor `LogStatsGraphql` (`logThrow` and `logGraphql` are no-ops).

`__v` here has no `required` key set at all (unlike the other models, which all explicitly set `required: false` on `__v`) — functionally equivalent (optional), but a minor inconsistency worth noting if refactoring these schemas for consistency.

## `ILogThrowObjectIdSchema`

**Import:** `import { ILogThrowObjectIdSchema } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogThrowObjectId'`

**Signature:**
```ts
export interface ILogThrowObjectIdSchema {
	_id: Types.ObjectId
	u: Types.ObjectId // user: the ObjectId user id of this package (`UserBase._id`, `ctx.state.user.id`)
	m: string // message
	el: number // error level
	i: Date // inserted
	__v?: number
}
```

The document shape for the `logThrowObjectId` collection: the same as `ILogThrowGraphqlSchema` except that `u` is a `Types.ObjectId`. It is exported so that a consumer re-exporting `LogThrowObjectId` can name the type (see the `TS4023` note under `LogStatsGraphql`).

**Fields:**

| Name | Type | Description |
|---|---|---|
| _id | `Types.ObjectId` | Document id. |
| u | `Types.ObjectId` | User. The schema path is `type: Schema.Types.ObjectId, required: true`. |
| m | `string` | Error message. |
| el | `number` | Error level (severity). |
| i | `Date` | Insertion timestamp; defaults to `new Date()` at creation time. |
| __v | `number` (optional) | Mongoose version key. |

## `LogThrowObjectId`

**Import:** `import { LogThrowObjectId } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogThrowObjectId'`

**Signature:**
```ts
const LogThrowObjectIdSchema = new Schema<ILogThrowObjectIdSchema>(
	{
		u: { type: Schema.Types.ObjectId, required: true },
		m: { type: String, required: true },
		el: { type: Number, required: true },
		i: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: { type: Number, required: false }
	},
	{
		collection: 'logThrowObjectId'
	}
)

const LogThrowObjectId = model<ILogThrowObjectIdSchema>('LogThrowObjectId', LogThrowObjectIdSchema)
```

Added in 12.0.0. A thrown-error logging model for the ObjectId user ids of this package: the same fields as [`LogThrow`](#logthrow), with `u` an ObjectId. Backed by collection **`logThrowObjectId`**. Write to it yourself: the package writes neither this model nor `LogThrow` (`logThrow` is a no-op).

**Returns:** `Model<ILogThrowObjectIdSchema>` — the compiled Mongoose model.

**Notes:** `new LogThrowObjectId({ u: userId, m, el })` validates with an ObjectId or with the 24-character hex string of one (Mongoose casts it), and a query `LogThrowObjectId.find({ u: userId })` casts a hex string the same way. A number is refused with `Cast to ObjectId failed`. It has its **own model name and its own collection** on purpose, and `LogThrow` is unchanged: the two never share a collection, because a model of one type reads a document of the other with `u` `undefined`, and two models of one name make Mongoose throw `OverwriteModelError`. Existing `logThrow` data stays where it is and keeps being read by `LogThrow`; nothing is migrated. There is no index and no TTL on the collection; add your own. Which of the two models to import is your choice and the package has no code path that depends on it.

## `IStatsGraphqlObjectIdSchema`

**Import:** `import { IStatsGraphqlObjectIdSchema } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogStatsGraphqlObjectId'`

**Signature:**
```ts
export interface IStatsGraphqlObjectIdSchema {
	_id: Types.ObjectId
	u: Types.ObjectId // user: the ObjectId user id of this package (`UserBase._id`, `ctx.state.user.id`)
	n: string // query name
	i: Date // inserted
	s: number // status
	m: number // msTot
	__v?: number
}
```

The document shape for the `logStatsGraphqlObjectId` collection: the same as `IStatsGraphqlSchema` except that `u` is a `Types.ObjectId`. Exported so that a consumer re-exporting `LogStatsGraphqlObjectId` can name the type.

## `LogStatsGraphqlObjectId`

**Import:** `import { LogStatsGraphqlObjectId } from '@axiumine/koa-utils/graphQL/models/MongoDB/log/LogStatsGraphqlObjectId'`

**Signature:**
```ts
const StatsGraphqlObjectIdSchema = new Schema<IStatsGraphqlObjectIdSchema>(
	{
		u: { type: Schema.Types.ObjectId, required: true },
		n: { type: String, required: true },
		s: { type: Number, required: true },
		m: { type: Number, required: true },
		i: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: { type: Number, required: false }
	},
	{
		collection: 'logStatsGraphqlObjectId'
	}
)

const LogStatsGraphqlObjectId = model<IStatsGraphqlObjectIdSchema>('LogStatsGraphqlObjectId', StatsGraphqlObjectIdSchema)
```

Added in 12.0.0. A per-call GraphQL stats logging model for the ObjectId user ids of this package: the same fields as [`LogStatsGraphql`](#logstatsgraphql) (`u`, `n` the operation name, `s` the status, `m` the elapsed milliseconds, `i` the insertion date), with `u` an ObjectId. Backed by collection **`logStatsGraphqlObjectId`**. Write to it yourself: the package writes neither this model nor `LogStatsGraphql` (`logGraphql` is a no-op).

**Returns:** `Model<IStatsGraphqlObjectIdSchema>` — the compiled Mongoose model.

**Notes:** Same as `LogThrowObjectId`: `u` takes an ObjectId or its 24-character hex string and refuses a number, the model has its own name and its own collection, `LogStatsGraphql` and the `logStatsGraphql` data are untouched and nothing is migrated, and there is no index or TTL.
