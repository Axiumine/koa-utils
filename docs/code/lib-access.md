# Lib — Model-Agnostic Access Flows

Added in **5.3.0**. The password-reset and email-verification flows used to be hard-wired to the `UserBase` model: the collection name `user` and every field path (`login.email`, `account.resetHash`, `account.email.valid`, …) were baked into the private DB helpers. Any consumer whose accounts live in another collection, or under another field tree, could not use `resetPwd`, `updatePassword` or the verify-email chain at all — the queries matched nothing and the flow silently no-opped.

The two factories here build the same flows against **any** Mongoose model, with a caller-supplied map of field paths. Nothing about the behaviour changes: the existing exports (`resetPwd`, `updatePassword`, `emailChangeHashVerify`, `routerVerifyEmail`) are these factories applied to `UserBase` with the default maps, so an existing consumer that upgrades sees no difference.

| Export | Import path |
|---|---|
| `createResetPwdFlow` | `@axiumine/koa-utils/lib/access/createResetPwdFlow` |
| `createVerifyEmailFlow` | `@axiumine/koa-utils/lib/access/createVerifyEmailFlow` |
| `IResetPwdMailer`, `socketLabsResetPwdMailer`, `createResetPwdMailer` | `@axiumine/koa-utils/lib/access/resetPwdMailer` |
| `IVerifyEmailMailer`, `socketLabsVerifyEmailMailer`, `throttleMailer`, `defaultVerifyEmailMailer` | `@axiumine/koa-utils/lib/access/verifyEmailMailer` |
| `tokenDigest` | `@axiumine/koa-utils/lib/access/tokenDigest` |
| `IResetPwdPaths`, `DEFAULT_RESET_PWD_PATHS`, `resolveResetPwdPaths`, `IVerifyEmailPaths`, `DEFAULT_VERIFY_EMAIL_PATHS`, `resolveVerifyEmailPaths`, `TAccessModel`, `TRevokeSessions` | `@axiumine/koa-utils/lib/access/accessPaths` |
| `isStampCurrent` | `@axiumine/koa-utils/lib/access/isStampCurrent` |

## `createResetPwdFlow`

**Import:** `import { createResetPwdFlow } from '@axiumine/koa-utils/lib/access/createResetPwdFlow'`

**Signature:**
```ts
export interface ICreateResetPwdFlowArgs {
	model: TAccessModel                  // any mongoose Model
	paths?: Partial<IResetPwdPaths>      // only the keys that differ from the default layout
	mailer?: IResetPwdMailer             // 5.9.0; omitted ⇒ SocketLabs on APP_DOMAIN + /x/reset
	revokeSessions?: TRevokeSessions | false | undefined  // omitted ⇒ revokeUserSessions; false ⇒ none; a function ⇒ yours
}

export interface IResetPwdFlow {
	resetPwd: TResetPwdMutation
	updatePassword: TUpdatePasswordMutation
}

export const createResetPwdFlow: (args: ICreateResetPwdFlowArgs) => IResetPwdFlow
```

Returns the two password-reset mutations, bound to `model` and the resolved path map. Both are ordinary `{ description, type, args, resolve }` objects — drop them straight into a schema's `Mutation` fields, exactly like the package-level `resetPwd` / `updatePassword`. Behaviour, status codes, throttles, privacy properties and post-commit email handling are documented in [GraphQL — Mutations](./graphql-mutations.md) and are identical.

**Example:**
```ts
import { createResetPwdFlow } from '@axiumine/koa-utils/lib/access/createResetPwdFlow'

const { resetPwd, updatePassword } = createResetPwdFlow({
	model: Account,
	paths: {
		email: 'mail',
		password: 'pwd',
		name: 'profile.fullName',
		resetDateReq: 'resetPwd.resetDateReq',
		resetHash: 'resetPwd.resetHash',
		deleted: 'state.gone',
		disabled: 'state.locked',
		resetClear: ['resetPwd']
	}
})
```

### Ending sessions on a reset — `revokeSessions`

A committed password reset ends every session of the account, on every device. Through the last release a reset left the sessions alive, so a stolen refresh cookie kept working after the owner changed the password.

|`revokeSessions`|What `updatePassword` does|
|---|---|
|omitted|The package default: `revokeUserSessions` (see [Lib — Utility Classes](./lib-utilities.md#revokeusersessions)), loaded when first needed.|
|`false`|No revoke. The old behaviour: sessions stay alive.|
|a function|Yours. It receives the account `_id` (a `Types.ObjectId`).|

`updatePassword` revokes twice:

1. **Inside the Mongo transaction**, as the last step of the callback, after the password write and `removeResetReq`. A failure aborts the whole reset: the password is unchanged, the link stays valid, the answer is `500`, no mail is sent. A call still pending after 3000 ms counts as a failure (the late command may still run, and ending sessions is the safe direction).
2. **After the commit**, before the confirmation mail. The second revoke replaces the mark again, now that the new password is live. A failure, or a call still pending after 3000 ms, goes to Sentry and does not change the answer: it is still `true`, the mail is still sent, because the first revoke already ended every older session.

`resetPwd` (the mail request) never revokes, so an anonymous caller can never log a victim out. A wrong or expired hash fails before any revoke.

**Your own function runs at least twice per reset.** Once before the commit, once after it, and once more for every re-run of the transaction callback (the driver re-runs it on a transient error). Make it idempotent and fast: each call is cut off after 3 seconds. `TRevokeSessions` is `(userId: Types.ObjectId) => Promise<unknown>`; its result is ignored, a rejection is not.

What the default needs from your deployment:

- `RedisConnect()` called in the process that serves `updatePassword`, and the same `REDIS_KEY` and Redis instance as the process that serves the sessions. The package cannot check either. If they differ, the revoke succeeds against the wrong keys and ends nothing.
- The account `_id` must be an `ObjectId` or 24 hexadecimal digits. A model with another `_id` type makes the default throw a `TypeError` inside the transaction, so every reset answers `500` and changes nothing. Pass your own `revokeSessions`, or `false`.
- With the `redis` peer **not installed**, the default does nothing, because no session of this package can exist without `redis`; the reset succeeds. It is not silent: the first time one adapter meets the missing peer it reports once to Sentry (`captureMessage`) and once to `console.warn` that the sessions of the account were not ended, and says to install `redis` and call `RedisConnect()`, or to pass `revokeSessions`. The adapter is one per process for the default.
- A **split deployment**, where the reset is served by a process without `redis` (or without a connection to the session Redis) and the sessions are held by another one, must pass its own `revokeSessions`: the default would end nothing there and only warn.
- The Redis user of that process needs `SETEX` on `<REDIS_KEY>stamp:*`. Without it every reset answers `500` and changes nothing.

`updatePassword` and `createResetPwdFlow` import the default adapter statically, but the adapter loads `revokeUserSessions` (and with it `redis`) with a call-time `import()`. So neither subpath loads `redis` when you import it, and a bundler that follows that `import()` needs `redis` marked external when it is not installed.

Sessions from before the revocation was added have no stamp. The first revoke of a user ends them too, so a reset after the upgrade ends them. A reset that happened before the upgrade ended nothing, and nothing in Redis says which users reset: see [security.md](../security.md#upgrading-from-11x-session-revocation).

### `IResetPwdPaths`

Every value is a dotted Mongo path into the account document. Every key is optional in the `paths` argument and falls back to `DEFAULT_RESET_PWD_PATHS`.

| Key | Default | Used for |
|---|---|---|
| `email` | `login.email` | Lookup filter of `getResetPwd` and of the cleanup write |
| `password` | `login.password` | Bcrypt hash slot `updatePassword` overwrites |
| `name` | `personalData.name` | Display name passed to the reset / confirmation emails; missing ⇒ `''` |
| `resetDateReq` | `account.resetDateReq` | Drives the 10-minute throttle and the 60-minute link expiry |
| `resetHash` | `account.resetHash` | Password-reset token |
| `deleted` | `account.deleted` | Account tombstone flag — a set value makes `getResetPwd` answer `null` |
| `disabled` | `account.disabled` | Account lockout flag — a set value makes `getResetPwd` answer `null` |
| `resetClear` | `['account.resetDateReq', 'account.resetHash']` | Paths `removeResetReq` `$unset`s once a reset is consumed |

`resetHash` must stay disjoint from `IVerifyEmailPaths.hash`. While the two shared one slot (through 5.0.3), a hash issued by either flow authenticated the other, and one unauthenticated `resetPwd` call killed a pending activation link.

**What the slot holds.** `resetHash` stores [`tokenDigest(token)`](#tokendigest), never the token in the mail. `resetPwd` mints the token, mails it and writes its digest; `updatePassword` digests what the link carried and compares it in constant time. A copy of the database no longer contains a working reset link. A value of exactly 50 characters in `[0-9a-v]` found in the slot is a token written by 11.0.0 or earlier: it is still compared as the raw token, so a link already mailed keeps working until it expires. A digest submitted as the token is never accepted. The `password` and `resetHash` paths are read with a projection that names them, so a schema that declares them `select: false` (the package's own does) works; a custom model that hides them the same way needs nothing else.

### The account-state gate

`deleted` and `disabled` are newer than the rest of the map. Before them the reset flow read no account state at all: `resetPwd` mailed a live reset link to a tombstoned address, and `updatePassword` went on to overwrite the bcrypt slot of a deleted or disabled account — so re-enabling that account later handed it back with a password the requester had chosen. The verify-email flow had carried the same two keys since 5.3.0 and refused both cases; only the reset flow was open.

The gate lives in `getResetPwd`, so both mutations inherit it. A blocked account produces exactly the value an unknown address produces — `null` — which means `resetPwd` still returns `true` and sends nothing, and `updatePassword` still answers the same `403`. No new enumeration oracle is opened, and the two flows now agree on what "this account is gone" means: the defaults point at the same `account.deleted` / `account.disabled` slots the verify-email chain guards.

The flags are read **raw**, exactly as `assertVerifyEmailAllowed` reads them. This is a `.lean()` read, so Mongoose casting never runs and the values are whatever the driver found. On data that has not been through `scripts/migrate-account-disabled-to-boolean.mjs`, a stored `'false'` is a truthy string and blocks the reset; the fix is the migration, not a coercion in the reader. The script is not in the npm package: get the copy at tag `v12.0.0` or later with `git clone --depth 1 --branch v12.0.0 https://github.com/Axiumine/koa-utils.git`, or from `https://raw.githubusercontent.com/Axiumine/koa-utils/v12.0.0/scripts/migrate-account-disabled-to-boolean.mjs` (details in [graphql-models.md](./graphql-models.md); older tags lack its compare-and-set write).

Pointing these two keys at a field the model does not carry (or at one holding a non-boolean) disables the gate silently — an absent path reads as `undefined`, which is falsy. If your layout has no such flags, that is the intended way to opt out; if it has them under other names, map them.

### Why `resetClear` is a separate key

It is **not** derived from `resetDateReq` + `resetHash`, and it is not always the same list. A layout that stores the request as one all-or-nothing subdocument —

```
resetPwd: { resetDateReq: Date, resetHash: String(50) }   // both required if present
```

— under `validationLevel: 'strict'` / `validationAction: 'error'` rejects a write that unsets a single member: the leftover document fails validation. The only legal cleanup there is `$unset: { resetPwd: '' }`, one container path rather than two leaf paths. A flat layout never hits this, so deriving the list from the leaves would look correct and make the strict layout impossible to express. `removeResetReq` unsets exactly what `resetClear` names, never the fields it read.

### Notifications — `mailer`

Added in **5.9.0**. `resetPwd` mails a link, and through 5.8.0 that link's host was `APP_DOMAIN`, read once in the `SocketLabsLib` constructor. One process serving two front-ends therefore mailed every account the same host: a customer asking for a password reset was sent to the operator panel, a page that cannot complete the reset.

The host is not derivable inside the resolver. By the time `resetPwd` holds an email and a hash, two collections behind one service look identical — nothing in the account says which front-end it belongs to. So the choice moves up to where the collection is already chosen, which is this factory, through the same seam `createVerifyEmailFlow` already exposes for its own notifications. Per-flow is the right granularity because the collection and the front-end that serves it are the same choice made twice.

```ts
import { createResetPwdFlow } from '@axiumine/koa-utils/lib/access/createResetPwdFlow'
import { createResetPwdMailer } from '@axiumine/koa-utils/lib/access/resetPwdMailer'

const customer = createResetPwdFlow({
	model: Customer,
	mailer: createResetPwdMailer('https://shop.example.com', '/account/new-password')
})

const operator = createResetPwdFlow({
	model: Operator,
	mailer: createResetPwdMailer('https://panel.example.com', '/reset')
})
```

Omitting `mailer` keeps the pre-5.9.0 behaviour exactly — SocketLabs on `APP_DOMAIN` and `/x/reset` — so an existing consumer sees no difference. `updatePassword` is unaffected: its confirmation mail carries no link.

Unlike the verify-email mailer, this one has **no throttle**. `resetPwd` already enforces a 10-minute per-account throttle before it reaches the send at all, and the notifications the debounce exists for are the ones the unauthenticated verify-email route can trigger, which this flow has none of.

## `resetPwdMailer`

Added in **5.9.0**. **Import:** `import { IResetPwdMailer, socketLabsResetPwdMailer, createResetPwdMailer } from '@axiumine/koa-utils/lib/access/resetPwdMailer'`

### `IResetPwdMailer`

```ts
export interface IResetPwdMailer {
	sendEmailReset(email: string, hash: string, name: string): Promise<unknown>
}
```

Structural, so `SocketLabsLib` itself satisfies it and a test double is an object literal. A one-method interface looks like ceremony next to `IVerifyEmailMailer`'s six and is not: this is the flow's only message, and the link it carries names the host the account will finish the reset on.

The resolver never awaits the returned promise — see [`resetPwd`](./graphql-mutations.md#resetpwd) for why — so an implementation must not rely on its rejection being observed by the caller. The flow attaches its own Sentry handler and nothing else looks at it.

**Signatures:**
```ts
export const socketLabsResetPwdMailer: IResetPwdMailer
export const createResetPwdMailer: (linkBase?: string, linkPath?: string) => IResetPwdMailer
```

- `socketLabsResetPwdMailer` — SocketLabs on the default link base, `new SocketLabsLib()` per call, for the same reason `socketLabsVerifyEmailMailer` is: the constructor reads `process.env`, and hoisting it to import time pins whatever the environment held when the module was first resolved. This is what `createResetPwdMutation` falls back to, so it is the pre-5.9.0 behaviour.
- `createResetPwdMailer(linkBase, linkPath)` — points the link at a specific host and route. Both arguments are configuration rather than a pre-joined URL: `sendEmailReset` strips a trailing slash from the base and adds a missing leading slash to the path. Both are optional so a caller can pass `process.env.SOMETHING` straight through — an unset variable arrives as `undefined` and the default takes over, whereas normalising it to `''` at the call site would build a link with no host at all. A `linkBase` that is not an absolute `http:` / `https:` URL (`javascript:`, `//host`, a host with no scheme, ...) makes `sendEmailReset` reject with the 500 `Internal Server Error` and send nothing — see [Link base validation](./email.md#link-base-validation); an `''` passed explicitly is refused the same way.

⚠️ `linkPath` names a **front-end route**, not a backend mount, which is the one way this seam differs from the verify-email one. It has to match the route that renders the new-password form in the app `linkBase` serves. Nothing on the server side fails loudly when it does not, because the link is only ever followed by a person.

## `createVerifyEmailFlow`

**Import:** `import { createVerifyEmailFlow } from '@axiumine/koa-utils/lib/access/createVerifyEmailFlow'`

**Signature:**
```ts
export interface ICreateVerifyEmailFlowArgs {
	model: TAccessModel
	paths?: Partial<IVerifyEmailPaths>
	onAbandon?: TOnAbandon              // 'delete' | 'soft-delete' | 'keep' — default 'delete'
	deletedValue?: unknown              // what 'soft-delete' writes; a function is called per write. Default true
	deleteUserByEmail?: TDeleteUserByEmail   // full override, wins over onAbandon / deletedValue
	mailer?: IVerifyEmailMailer         // default: SocketLabs, debounced by mailThrottle
	mailThrottle?: TMailThrottle        // default: 15 min per address per template. Ignored when mailer is supplied
}

export interface IVerifyEmailFlow {
	userData4VerifyEmail: TUserData4VerifyEmail
	setEmailHash: TSetEmailHash
	enableEmailAccess: TEnableEmailAccess
	confirmNewEmail: TConfirmNewEmail
	deleteUserByEmail: TDeleteUserByEmail
	incReqTimes: TIncReqTimes
	assertVerifyEmailAllowed: TAssertVerifyEmailAllowed
	emailChangeHashVerify: TEmailChangeHashVerifyMutation
	routerVerifyEmail: TVerifyEmailRouter
}

export const createVerifyEmailFlow: (args: ICreateVerifyEmailFlowArgs) => IVerifyEmailFlow
```

Returns the whole email-verification chain bound to one model and one path map — the reader, the writers, the guard chain, the `emailChangeHashVerify` mutation and the Koa router handler. The guards are wired to the same model, so the five-strike account delete and the 3-day link expiry act on the caller's collection rather than on `user`.

Only `emailChangeHashVerify` and `routerVerifyEmail` have package-level equivalents that a consumer imports directly; the rest back them and are otherwise internal (see [Internal Helpers](./internal.md)). They are returned here because a consumer replacing the model needs the same primitives its own sign-up flow calls — `setEmailHash` in particular, which issues the activation hash.

**Example:**
```ts
import { createVerifyEmailFlow } from '@axiumine/koa-utils/lib/access/createVerifyEmailFlow'

const flow = createVerifyEmailFlow({
	model: Account,
	paths: { email: 'mail', valid: 'verified', hash: 'verification.hash', verifyClear: ['verification'] }
})

router.get('/check/verify-email/:email/:hash', flow.routerVerifyEmail())
// schema Mutation fields: { emailChangeHashVerify: flow.emailChangeHashVerify }
```

### Abandonment policy — `onAbandon`, `deletedValue`, `deleteUserByEmail`

Two guards dispose of an abandoned registration: the fifth wrong hash (`handleIfTooMuchRequestsTimes`) and a link older than the 3-day window (`handleIfMoreThan3DaysPassed`). Through 5.6.1 that always meant `deleteOne({ [paths.email]: email })`, which is wrong for any row other rows depend on — the package cannot know what a delete costs in a schema it was handed, and a mongo collection has no cascade to fall back on. A registration at the head of a dependent chain has to survive its own expiry.

| `onAbandon` | What the two guards do to the row | Notes |
|---|---|---|
| `'delete'` *(default)* | `model.deleteOne(filter)`, `filter` as below | Reports to Sentry when it is called without a reason and `deletedCount === 0` |
| `'soft-delete'` | `model.updateOne(filter, { $set: { [paths.deleted]: deletedValue } }, { runValidators: true })` | The row stays; the account-state guards already reject it, since they only test truthiness |
| `'keep'` | nothing — the writer is a no-op | Disposal becomes the caller's job (a cron sweep, an admin queue) |

`filter` is `{ [paths.email]: email }` plus, for the two guards, the conditions each one judged: the fifth-strike guard adds `[paths.valid]: { $ne: true }` and `[paths.requestTimes]: { $gte: 5 }`, the expired-link guard adds `[paths.valid]: { $ne: true }` and `[paths.dateLastReq]: { $lt: <3 days ago> }`. A guard decides from a snapshot it read earlier, so a row that was re-armed, activated or re-created in between no longer matches and is left alone; a disposal that matches nothing is not an error (the guard still throws). The two guards pass that reason as a second argument, `writer(email, 'strikes' | 'expired')` (`TAbandonReason`, from `accessPaths`); a direct `flow.deleteUserByEmail(email)` call carries none and filters on the email alone, as before. The operators are wrapped in `mongoose.trusted()`, which the connection's `sanitizeFilter` requires.

`deletedValue` defaults to `true`, matching `UserBase`'s `Boolean` column, and is otherwise written verbatim — a `Date` column takes `deletedValue: () => new Date()`, and the function is called once per write so each row gets the time of its own. It is ignored by the other two modes. Nothing is `$unset` alongside the tombstone: derived unset lists are `verifyClear`'s job and its caller's, for the strict-subdocument reason above.

`deleteUserByEmail` replaces the writer outright and wins over both other keys — use it for a real cascade (`await PuntoVendita.deleteMany(...)` then the row), an audit log, or a queue push. The guards call it as `(email, reason)` with `reason` `'strikes'` or `'expired'`; a function declared `(email: string) => Promise<void>` still satisfies the type and keeps working, and one that wants the guard's conditions can read the second argument and build them itself. Without that, a custom writer disposes of whatever row carries the address, as it did before the argument existed. **A writer must not use a second positional parameter of its own.** It now receives the reason string there at runtime, and a signature such as `(email: string, session?: ClientSession) => Promise<void>` no longer type-checks against `TDeleteUserByEmail`. If yours has one, wrap it so the reason is dropped, which keeps the old behaviour: `deleteUserByEmail: (email) => mine(email)`.

Whatever the policy, **both guards still throw.** Disposal never decides whether the link is honoured, so a `'keep'` flow answers the same `/x/email-check` redirect a `'delete'` flow does.

`flow.deleteUserByEmail` is the writer the guards hold, not a hook: the factory builds exactly one and both uses it and returns it. Reassigning the returned member after the fact changes nothing — the guards closed over it at construction. Pass the override into the factory.

### Notifications — `mailer` and `mailThrottle`

Every guard used to construct its own `SocketLabsLib` inline. Two consequences, both fixed here:

- **No branch was integration-testable.** With real credentials in `.env` the only paths reachable without mailing a real person were "address not found" and the bad-DB guard — the success path included, since `enableEmailAccess` sent the welcome mail itself. `mailer` takes any object with the six [`IVerifyEmailMailer`](#iverifyemailmailer) methods, so a suite can assert *which* notification a branch sends.
- **Three guards had no counter.** `handleIfEmailAlreadyValid`, `handleIfAccountDeleted` and `handleIfAccountDisabled` mailed on every request, and all three are reachable from an unauthenticated `GET /check/verify-email/:email/:hash`. Anyone who knew a registered address could make the platform's own SocketLabs account mail its owner once per request. `mailThrottle` now debounces all five guard notifications by default.

The guards **do not wait for the mail**: each notification is detached (the internal [`notify`](./internal.md#notify)), so a send that is slow, rejects, throws before it returns a promise or never settles changes neither the redirect nor the response time, and goes to Sentry (`captureException`) instead of the caller. Waiting for it made a registered address answer slower than an unknown one, and a provider outage turned the registered address's redirect into `/x/error`. The database writes the guards make stay awaited. Consequence for a custom `mailer`: the guard has already redirected when it runs, so do not rely on it finishing inside the request. The wrong-hash mail of the email-change mutation is skipped once the strike number is above 5, since the message builder refuses a count over 5; the activation route's own counter never gets there, it ends at the fifth.

The default is `throttleMailer(socketLabsVerifyEmailMailer, createMailThrottle())` — a fresh 15-minute, per-address, per-template window **per flow**, so two flows never share one. `mailThrottle` replaces just the window; `mailer` replaces the whole sender and makes `mailThrottle` inert, so wrap it yourself if you want both:

```ts
import { createMailThrottle, ALWAYS_MAIL } from '@axiumine/koa-utils/lib/access/createMailThrottle'
import { throttleMailer } from '@axiumine/koa-utils/lib/access/verifyEmailMailer'

createVerifyEmailFlow({ model: Account, mailThrottle: createMailThrottle({ windowMs: 60 * 60 * 1000 }) })
createVerifyEmailFlow({ model: Account, mailThrottle: ALWAYS_MAIL })              // opt out entirely
createVerifyEmailFlow({ model: Account, mailer: throttleMailer(myMailer, redisThrottle) })
```

### `IVerifyEmailPaths`

| Key | Default | Used for |
|---|---|---|
| `email` | `login.email` | Live login address — lookup filter, and the field `confirmNewEmail` writes on an email change |
| `valid` | `account.email.valid` | Flag `enableEmailAccess` flips once a link is honoured |
| `hash` | `account.email.hash` | Verification / email-change token — never the password-reset slot |
| `dateLastReq` | `account.email.dateLastReq` | Drives the 3-day link window |
| `requestTimes` | `account.email.requestTimes` | Strike counter; five wrong hashes delete the account |
| `newEmailTmp` | `account.email.newEmailTmp` | Address awaiting confirmation during an email change |
| `deleted` | `account.deleted` | Account tombstone flag |
| `disabled` | `account.disabled` | Account lockout flag |
| `verifyClear` | `['account.email.hash', 'account.email.dateLastReq', 'account.email.requestTimes']` | Paths `enableEmailAccess` `$unset`s |
| `emailChangeClear` | the three above **plus** `account.email.newEmailTmp` | Paths `confirmNewEmail` `$unset`s |

Both `*Clear` keys follow the same rule as `resetClear`: caller-supplied lists of paths to `$unset`, never derived from the leaves the flow reads, so a strict-subdocument layout can pass its container path.

**What the `hash` slot holds.** [`tokenDigest(token)`](#tokendigest), never the token in the mail. Whatever writes the slot (`registerNewUser`, `setEmailHash`) stores the digest and hands the raw token back for the mail; `routerVerifyEmail` and `emailChangeHashVerify` digest the token of the link and compare it in constant time. A 50-character `[0-9a-v]` value in the slot is a token written by 11.0.0 or earlier and is compared raw, so a pending link keeps working. A digest submitted as the token is never accepted, and a failed attempt counts as a strike like any other wrong hash. If your own code writes this slot, store `tokenDigest(token)`: a raw token of another shape matches nothing.

**Indexes the email-change flow expects in your model.** The package declares none, and `UserBase` has none, so both are yours to add:

- **The field behind `newEmailTmp` should be indexed.** `emailChangeHashVerify` reads `find({ [newEmailTmp]: address }).select(…).limit(101).lean()` on every call, and the route is anonymous. Without an index that read is a collection scan: it costs what the single-row lookup it replaced cost for an address nobody holds, and it no longer stops at the first match for a pending address, because it looks for up to 101 rows. The read carries no sort on purpose: a sort on `_id` makes the server walk the whole `_id` index and fetch every document when nothing indexes `newEmailTmp`, which is slower than the scan. The at most 101 rows are put in `_id` order in memory instead.
- **The field behind `email` (the login address) should carry a unique index.** `emailChangeHashVerify` checks that the new address is free (`countDocuments({ [email]: address })`) and then confirms it (`confirmNewEmail`): two calls, not one atomic step. Nothing keeps `newEmailTmp` unique, so two rows can hold the same pending address, and if both are confirmed at the same instant, each with its own valid hash, both can pass the check and both write that address as the login. Sequentially the second is refused. Only the unique index guarantees one account per login address. With it, the second write fails with a duplicate-key error that the mutation does not catch, so that request errors instead of answering `true`.

## `verifyEmailMailer`

**Import:** `import { IVerifyEmailMailer, socketLabsVerifyEmailMailer, throttleMailer, defaultVerifyEmailMailer } from '@axiumine/koa-utils/lib/access/verifyEmailMailer'`

### `IVerifyEmailMailer`

```ts
export interface IVerifyEmailMailer {
	emailAlreadyValid(email: string): Promise<unknown>
	wrongHash(email: string, times: number): Promise<unknown>
	tooMuchVerifyRequests(email: string): Promise<unknown>
	hashReqTooOld(email: string): Promise<unknown>
	accountDisabled(email: string): Promise<unknown>
	sendWelcome(email: string): Promise<unknown>
}
```

Structural, not nominal — any object carrying these six methods satisfies it, `SocketLabsLib` included, so an existing client can be passed straight through. `wrongHash`'s `times` is the strike this attempt makes (`requestTimes + 1`), not the stored count.

`accountDisabled` covers **both** the disabled and the deleted account: there is no `accountDeleted` template in `SocketLabsLib`, and `handleIfAccountDeleted` has always sent this one. Left as shipped rather than quietly changed — the copy is a product decision.

**Signatures:**
```ts
export const socketLabsVerifyEmailMailer: IVerifyEmailMailer
export const throttleMailer: (mailer: IVerifyEmailMailer, throttle: TMailThrottle) => IVerifyEmailMailer
export const defaultVerifyEmailMailer: IVerifyEmailMailer
```

- `socketLabsVerifyEmailMailer` — SocketLabs, `new SocketLabsLib()` per call exactly as the guards did inline. Per call rather than once at module load because the constructor reads `process.env` (server id, API key, platform name, domain, sender); hoisting it to import time would pin whatever the environment held when the module was first resolved.
- `throttleMailer(mailer, throttle)` — asks `throttle` before each of the five guard notifications, keyed `` `${method}:${email.toLowerCase().trim()}` `` — the address lower-cased and trimmed for the key only, the mail still goes to the address as given, so `Alice@x.com` and `alice@x.com` share one window. A dropped send resolves `undefined` and is invisible to the caller. `sendWelcome` passes straight through: it fires once, on the success path, and an unauthenticated caller cannot make it fire twice for one activation — the write behind it is conditional on the row still being unverified, and a request that loses that race sends nothing. Its caller, `enableEmailAccess`, runs it after the activation has committed and catches a rejection or a throw from any mailer, reporting it to Sentry, so a `sendWelcome` that fails never undoes the activation.
- `defaultVerifyEmailMailer` — what the `UserBase`-bound guard exports mail through: SocketLabs on the default window, one throttle for the whole process, because those bindings are one shared chain (the `routerVerifyEmail` export existing consumers import). `createVerifyEmailFlow` does **not** use this value; it builds its own mailer and throttle per flow. The `signUp` mutation uses it too, for the "account already valid" notice it mails to a registered address before it answers 409: the throttle key is `emailAlreadyValid:` plus the address, the key `handleIfEmailAlreadyValid` uses. The key is the address lower-cased and trimmed: `signUp` normalises the address before it does anything else, and `throttleMailer` (above) does the same for every guard notification, so `signUp` and the guards of `routerVerifyEmail` share one window per address, whatever letter case the sign-up form or the link carries. The 409 is thrown on every call, mailed or not.

## `createMailThrottle`

**Import:** `import { createMailThrottle, ALWAYS_MAIL } from '@axiumine/koa-utils/lib/access/createMailThrottle'`

**Signature:**
```ts
export type TMailThrottle = (key: string) => boolean | Promise<boolean>

export interface ICreateMailThrottleArgs {
	windowMs?: number   // default 15 * 60 * 1000
	maxKeys?: number    // default 5000
}

export const createMailThrottle: (args?: ICreateMailThrottleArgs) => TMailThrottle
export const ALWAYS_MAIL: TMailThrottle
```

In-process debounce: `true` for the first key in a window, `false` for every repeat until it lapses. In-process on purpose — no runtime dependency, nothing to configure, and the amplification it has to stop arrives through one process. Behind several instances it degrades to one mail per instance per window, which is a cap rather than the unbounded fan-out it replaces.

`maxKeys` bounds the map so an attacker cycling addresses cannot grow it without limit. At the cap, expired keys are swept first; if every tracked key is still inside its window the oldest is evicted. Evicting rather than refusing is deliberate: refusing to send would let a flood of fresh addresses mute the notifications of real ones.

The contract is a single function so a deployment can replace it. One mail per address across a fleet is a Redis `SET key NX PX <window>` away. With the `redis` package (node-redis) the options are an object, not trailing arguments, and the reply is `'OK'` when the key was set and `null` when it already existed:

```ts
import { redisClient } from '@axiumine/koa-utils/dataSources/Redis'
import type { TMailThrottle } from '@axiumine/koa-utils/lib/access/createMailThrottle'

const MAIL_WINDOW_MS = 15 * 60 * 1000

export const redisThrottle: TMailThrottle = async (key) =>
	(await redisClient.set(`${process.env['REDIS_KEY'] ?? ''}mail:${key}`, '1', { PX: MAIL_WINDOW_MS, NX: true })) === 'OK'
```

Pass it as `mailThrottle` to `createVerifyEmailFlow` (see the example above). `REDIS_KEY` is required from 12.0.0: `RedisConnect` refuses to start without it (an unset variable is a plain `Error` that names it), and an empty string means no prefix, so in a process that ran `RedisConnect` the variable is always set. The `?? ''` in the snippet only keeps a test that never ran `RedisConnect` from building the text `undefined` into the key; the package itself has no such fallback and throws on an unset variable. The snippet uses `{ PX, NX: true }` because it works on every version of the npm client package `redis` (node-redis) that the peer range (`<7`, no floor) allows; these are client versions, not Redis server versions. The `SET` command of `@redis/client` 1.6.1 (the client of `redis` 4.x), 5.0.0, 5.8.0 and 6.3.1 was read, not run (only 6.3.1 is installed here), and each one reads `PX` and `NX`, whereas `expiration` and `condition` are read only from 5.0.0 on (1.6.1 ignores them and sends a plain `SET`, so the throttle would never throttle). Node-redis 6 marks `PX` and `NX` `@deprecated` in its types and offers `{ expiration: { type: 'PX', value: MAIL_WINDOW_MS }, condition: 'NX' }` instead, which is the form to use when you know the `redis` package is 5.x or newer. Both forms compile against `redisClient` (node-redis 6.3.1).

The positional form `set(key, value, 'PX', ms, 'NX')` belongs to `ioredis`; node-redis does not read it: the extra arguments are ignored (a TypeScript consumer gets `TS2554`), the call is a plain `SET` with no expiry and no `NX`, it always answers `'OK'`, and the throttle never throttles. The key a flow hands to the throttle is already lower-cased and trimmed by `throttleMailer`, so one address cannot hold several windows.

`ALWAYS_MAIL` restores the send-every-time behaviour of 5.6.1 and earlier.

## `isStampCurrent`

**Import:** `import { isStampCurrent } from '@axiumine/koa-utils/lib/access/isStampCurrent'`

**Signature:**
```ts
export function isStampCurrent(sessionStamp: string | undefined, mark: string | null | undefined): boolean
```

Is a session still valid under the user's current mark? Pure: no Redis, no peer, no import. `mark` is what `readUserStamp` or `ensureUserStamp` answers (see [the per-user mark](./lib-utilities.md#session-revocation-the-per-user-mark)).

|Session|`mark`|Result|
|---|---|---|
|stamped (`sessionStamp` is a string, the empty string included)|equal to it|`true`|
|stamped|different, `null` or `undefined`|`false`|
|legacy (`sessionStamp` is `undefined`)|`null` or `undefined`|`true`|
|legacy|starts with `s` (a seed)|`true`|
|legacy|starts with `r` (a revoke mark), or any other text, the empty string included|`false`|

A stamped session is judged by a plain `sessionStamp === mark`, so an absent mark never matches it: a mark that was lost, evicted or flushed makes every stamped session fail closed. A legacy session is valid until the first revoke of its user. That is the one fail-open case: a legacy session whose revoke mark `r...` was lost is valid again until its own TTL (at most 90 days after it was issued, for a session this package issued). The same holds when the mark simply expires: a hash your own code wrote **without a `stamp`** and with a TTL above 91 days (the life of a mark) becomes valid again once the mark of that user expires, and nothing in the package bounds it. Write a `stamp` in every hash you write, or keep a stamp-less TTL at 90 days or less. [security.md](../security.md) states the bound and what an attacker can do with it.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| sessionStamp | `string \| undefined` | The `stamp` field of the session hash, `undefined` when the hash has none |
| mark | `string \| null \| undefined` | The current mark of the user, `null` when none exists. `undefined` (a stub that resolves nothing, a caller in plain JavaScript) is read as `null`, not as an error |

**Returns:** `boolean`.

**Notes:** Use it in your own guard, next to `readUserStamp` (recipe in [lib-utilities.md](./lib-utilities.md#recipe-your-own-guard)). Any reader of the same Redis that does not run this check keeps accepting revoked sessions: an older node during a rolling deploy, another service, a consumer guard that skips it.

## `tokenDigest`

**Import:** `import { tokenDigest } from '@axiumine/koa-utils/lib/access/tokenDigest'`

**Signature:**
```ts
export function tokenDigest(token: string): string
```

The value to store for an activation, email-change or reset token: SHA-256 of the token, as 43 characters of base64url (`A-Z a-z 0-9 - _`, no padding). The token goes into the mail; the digest goes into the database. A copy of the database then holds nothing that can be sent back as a link, because the check digests what the link carries and compares the result with what is stored.

```ts
import { emailHash } from '@axiumine/koa-utils/lib/emailHash'
import { tokenDigest } from '@axiumine/koa-utils/lib/access/tokenDigest'

const token = emailHash() // 50 characters: goes into the mail, nowhere else
const stored = tokenDigest(token) // 43 characters: goes into the database, at the path of your `hash` key
```

**Parameters:**

| Name | Type | Description |
|---|---|---|
| token | `string` | The token exactly as it is mailed and later submitted. Any string is accepted; a value that is not a string throws a `TypeError` |

**Returns:** `string`, always 43 characters of base64url.

**Notes:**

- It hashes the UTF-16 code units of the string, the same bytes the package's constant-time compare hashes, so the stored form and the compared form cannot drift apart. It is not a password hash: a token the package mints is 250 bits of randomness, so a fast hash cannot be brute-forced back to it, and a slow hash would only slow every link click. A token of your own that is short or guessable gets no such protection from the digest.
- The check on the other side is internal (`matchesStoredToken`, see [Internal Helpers](./internal.md)). It decides by the shape of what is stored: exactly 50 characters of `[0-9a-v]` is a token written by 11.0.0 or earlier and is compared as the raw token; exactly 43 base64url characters is a digest and is compared with the digest of the submitted value; anything else matches nothing. A stored digest is never compared as raw text, so reading one out of a database does not give a working link.
- Upgrading: links mailed before the upgrade keep working until they expire. A consumer that re-sends a stored token must mint a new one, because a digest cannot be turned back into the token. A consumer that writes its own tokens must store `tokenDigest(token)`.

## `accessPaths`

**Import:** `import { DEFAULT_RESET_PWD_PATHS, resolveResetPwdPaths } from '@axiumine/koa-utils/lib/access/accessPaths'`

**Signature:**
```ts
export type TAccessModel = Model<any>
export type TOnAbandon = 'delete' | 'soft-delete' | 'keep'
export type TAbandonReason = 'strikes' | 'expired'
export type TRevokeSessions = (userId: Types.ObjectId) => Promise<unknown>

export const DEFAULT_RESET_PWD_PATHS: IResetPwdPaths          // frozen
export const DEFAULT_VERIFY_EMAIL_PATHS: IVerifyEmailPaths    // frozen

export function resolveResetPwdPaths(paths?: Partial<IResetPwdPaths>): IResetPwdPaths
export function resolveVerifyEmailPaths(paths?: Partial<IVerifyEmailPaths>): IVerifyEmailPaths
```

Both default maps are `Object.freeze`d, lists included, so one consumer cannot mutate the defaults of another. The `resolve*` helpers merge a partial override over the defaults with a plain spread and return a fresh object — a key present with an explicit `undefined` value overrides the default *with* `undefined`, so pass only the keys being changed.

`TRevokeSessions` is the type of the `revokeSessions` option of `createResetPwdFlow` and `createUpdatePasswordMutation`: it receives the `_id` of the account whose password was reset and ends its sessions. It runs at least twice per reset, so it must be idempotent and fast (see [Ending sessions on a reset](#ending-sessions-on-a-reset--revokesessions)).

`TAbandonReason` is the second argument the two disposal guards pass to the writer: `'strikes'` for the fifth wrong hash, `'expired'` for a link past the 3-day window. It decides which conditions the default writers add to their filter (see [Abandonment policy](#abandonment-policy--onabandon-deletedvalue-deleteuserbyemail)). `TOnAbandon` lives here rather than next to the factory that consumes it: the private `abandonUser` writer needs the type, and importing it from `createVerifyEmailFlow` — which imports `abandonUser` — would be circular.

`TAccessModel` is deliberately `Model<any>`: the flows only ever call `findOne`, `find`, `updateOne`, `countDocuments` and `deleteOne` with computed field paths, so nothing can be typed against a concrete document shape without forcing every consumer to describe theirs. The path map is what pins the contract instead — a wrong path is a runtime no-op, which is why the defaults are exported and the flows are tested against them.

Because the type is `any`, a model double or wrapper is not checked against those calls, so what the flows read back is part of the contract. Build it to these shapes:

- `findOne(filter).select(projection).lean()` resolves a plain object or `null`. The reset reader (`getResetPwd`) puts `.session(session)` between `select` and `lean`.
- `find(filter).select(projection).limit(n).lean()` resolves an array. `emailChangeHashVerify` reads its candidate rows this way (no `.sort()` is called, so a double needs none; the rows are put in `_id` order in memory). A double that only has `findOne`, `updateOne`, `countDocuments` and `deleteOne` fails there with a `TypeError`.
- `updateOne(...)` returns a mongoose query: `confirmNewEmail` calls `.exec()` on it and `removeResetReq` calls `.session(session).exec()`, the other writers await it. What it resolves matters in two places. `enableEmailAccess` reads `matchedCount` and activates only on exactly 1, so a double that resolves nothing makes every activation fail. The password writer (`updatePasswordDb`) treats a falsy result as a failed write and answers 500, so the result must be truthy. The other writers ignore it.
- `deleteOne(filter)` resolves the delete result. The default `deleteUserByEmail` reads `deletedCount` (a `0` with no reason reports to Sentry).
- `countDocuments(filter)` resolves a number.

## Notes for maintainers

- The default `revokeSessions` is `defaultRevokeSessions` (`src/private/lib/access/defaultRevokeSessions.mts`), built once per process by `createDefaultRevokeSessions`; the "already warned" flag lives in its closure, so a spec that needs a fresh one builds its own. `createUpdatePasswordMutation` resolves the option on every call of `resolve`, not at creation: `false` becomes `undefined` (no revoke), omitted becomes the default, so a `revokeSessions` replaced on `deps` after the mutation was created is the one that runs (`docs/code/graphql-mutations.md` says the same). `applyPasswordReset` runs the first revoke as the last step of the transaction callback; `updatePassword` runs the second after the commit and before the mail. Never move the first revoke before the password write or the second one after the mail.
- The `UserBase`-bound exports are built by applying these same factories at module load. There is no second code path: `resetPwd` *is* `createResetPwdMutation({ getResetPwd, saveResetReq })` over `UserBase`, and so on down the chain. A behaviour change made in one is made in both.
- The projection strings the flows build (`buildProjection`) are byte-identical to the hand-written ones they replaced when the default paths are used. Every field a resolver reads must appear in the map that builds the projection — a `.lean()` read of a field left out is simply absent, with no error, which is how a missing `account.email.requestTimes` turned every wrong-hash attempt into a 500 through 5.1.0.
- Dotted paths are read out of the lean documents with `readPath` (`src/private/lib/access/pathTools.mts`), which answers `undefined` for any missing or non-object link rather than throwing, so the callers' `typeof x === 'undefined'` guards keep working unchanged.
- The mail debounce is **on by default**, and `defaultVerifyEmailMailer`'s window is process-wide. A spec that drives a guard twice against the same address, or two specs that reach the same template with the same address, sees the second send suppressed — which shows up as a bare `expected false to equal true`, order-dependent and confusing. Build the guard from its `create*` factory with an injected fake (`test/helpers/fakeVerifyEmailMailer.mts`) instead of stubbing `SocketLabsLib.prototype`, and give the one test that does exercise the bound default its own unique address. `signUp` is such a caller too: it mails the "account already valid" notice of a registered address through `defaultVerifyEmailMailer`, so a spec that calls `signUp` more than once for one registered address in one process (in another letter case, or with surrounding whitespace, it is still one address) gets that notice only the first time, whether or not it stubs `SocketLabsLib.prototype.emailAlreadyValid`, and every call still answers 409. Use a unique address per spec, or stub `defaultVerifyEmailMailer.emailAlreadyValid`, which `signUp` reads at call time; stubbing `SocketLabsLib` alone does not bypass the debounce.
