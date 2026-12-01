import { Model, Types } from 'mongoose'

/**
 * Any mongoose model an access flow can be pointed at.
 *
 * Deliberately `Model<any>`: the flows only ever call `findOne`, `find`, `updateOne`, `countDocuments` and
 * `deleteOne` with computed field paths, so nothing here can be typed against a concrete document
 * shape without forcing every consumer to describe theirs. The `paths` map below is what pins the
 * contract instead — a wrong path is a runtime no-op, which is why the defaults are exported and the
 * flows are tested against them.
 *
 * `any` also means a model double or wrapper is not checked against the calls, so what the flows read back is
 * stated here. `findOne(filter).select(projection)` (with `.session(session)` in the reset reader) ends in
 * `.lean()` and resolves a plain object or `null`. `find(filter).select(projection).limit(n).lean()` resolves an array
 * (`emailChangeHashVerify`; it calls no `.sort()`). `updateOne` returns a mongoose query: `confirmNewEmail` calls
 * `.exec()` on it and `removeResetReq` calls `.session(session).exec()`, the other writers await it. What it
 * resolves matters in two places: `enableEmailAccess` reads `matchedCount` (activation needs exactly 1, so a
 * double that resolves nothing makes every activation fail), and the password writer treats a falsy result as a
 * failed write (500). `deleteOne` resolves the delete result, whose `deletedCount` the default `deleteUserByEmail`
 * reads. `countDocuments` resolves a number.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- deliberate Model<any>: the flows use computed field paths, see the doc above
export type TAccessModel = Model<any>

/**
 * Ends every session of one account. Passed as `revokeSessions` to `createResetPwdFlow` and `createUpdatePasswordMutation`;
 * it receives the `_id` of the account whose password was reset. Its result is ignored, a rejection is not.
 *
 * It runs at least twice per reset: inside the database transaction (a rejection aborts the reset, the password stays
 * unchanged and the link stays valid), and again after the commit (a rejection only goes to Sentry). The transaction
 * callback can be re-run by the driver, and every run calls it again. So it must be idempotent and fast: each call is cut
 * off after 3 seconds.
 */
export type TRevokeSessions = (userId: Types.ObjectId) => Promise<unknown>

/**
 * Field paths the password-reset flow reads and writes.
 *
 * Every value is a dotted mongo path into the account document. They are supplied as data rather
 * than hard-coded because `UserBase` is only one possible layout: a consumer whose accounts live in
 * another collection, or under another field tree, could not use `resetPwd` / `updatePassword` at
 * all while the paths were baked in.
 */
export interface IResetPwdPaths {
	/** Login address. Used as the lookup filter by `getResetPwd` and `removeResetReq`. */
	email: string
	/** Bcrypt hash slot `updatePassword` overwrites. */
	password: string
	/** Display name passed to the reset / confirmation emails. Missing value ⇒ empty string. */
	name: string
	/** When the pending reset was requested. Drives the 10-minute throttle and the 60-minute expiry. */
	resetDateReq: string
	/** Password-reset token. Must stay disjoint from the email-verification hash slot. */
	resetHash: string
	/** Account tombstone flag. A set value makes `getResetPwd` answer `null`, as for an unknown address. */
	deleted: string
	/** Account lockout flag. A set value makes `getResetPwd` answer `null`, as for an unknown address. */
	disabled: string
	/**
	 * Address-verified flag. `updatePassword` sets it to `true` in the same `$set` that writes the new password, because the
	 * reset link reaches the inbox exactly as the activation link does: a user whose activation mail never came, or whose
	 * pending registration somebody else made, can finish by resetting the password. Only this one path is written. The
	 * activation token slot (`IVerifyEmailPaths.hash`, `requestTimes`, `dateLastReq`) is never read or written by a reset.
	 *
	 * Defaults to `account.email.valid`, so a flow with its own layout that overrides `email` but not `valid` writes
	 * `account.email.valid` into its documents (a schema with `strict: true`, the default, drops it, a non-strict one stores a
	 * stray field, and a schema with `strict: 'throw'` (a `StrictModeError`) or a database validator that forbids unknown
	 * fields refuses every reset: answered 500, password unchanged). Pass its own path, or `undefined` to write nothing.
	 * Activation by reset runs no activation step: `IVerifyEmailMailer.sendWelcome` is not called.
	 */
	// eslint-disable-next-line sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a flow switch the write off with `valid: undefined`
	valid?: string | undefined
	/**
	 * Paths `removeResetReq` `$unset`s once a reset has been consumed.
	 *
	 * Kept separate from `resetDateReq` / `resetHash` on purpose — it is NOT always the same list.
	 * A layout that stores the request as one all-or-nothing subdocument, e.g.
	 * `resetPwd: { resetDateReq, resetHash }` under `validationLevel: 'strict'` +
	 * `validationAction: 'error'`, rejects a write that unsets a single member: the leftover document
	 * fails validation. The only legal cleanup there is `$unset: { resetPwd: '' }` — one container
	 * path, not two leaf paths. Deriving this list from the leaves would make that layout impossible
	 * to express, and the flat default hides the problem completely.
	 */
	resetClear: readonly string[]
}

/** The layout of `UserBase` — i.e. the behaviour of the flow before it took a `paths` map. */
export const DEFAULT_RESET_PWD_PATHS: IResetPwdPaths = Object.freeze({
	email: 'login.email',
	password: 'login.password',
	name: 'personalData.name',
	resetDateReq: 'account.resetDateReq',
	resetHash: 'account.resetHash',
	deleted: 'account.deleted',
	disabled: 'account.disabled',
	valid: 'account.email.valid',
	resetClear: Object.freeze(['account.resetDateReq', 'account.resetHash'])
})

/**
 * Merge a partial override over {@link DEFAULT_RESET_PWD_PATHS}.
 *
 * Plain spread: a key present with an explicit `undefined` value overrides the default with
 * `undefined`, so pass only the keys being changed.
 */
export function resolveResetPwdPaths(paths?: Partial<IResetPwdPaths>): IResetPwdPaths {
	return { ...DEFAULT_RESET_PWD_PATHS, ...paths }
}

/**
 * Field paths the email-verification and email-change flows read and write.
 *
 * Same rationale as {@link IResetPwdPaths}. Note that `hash` here is the inbox-proof token
 * (activation and email change, 3-day life, `requestTimes` throttle) and must never be pointed at
 * the same field as `IResetPwdPaths.resetHash`: while the two shared one slot, a hash issued by
 * either flow authenticated the other, and an unauthenticated reset request killed pending
 * activation links.
 */
export interface IVerifyEmailPaths {
	/** Live login address — lookup filter, and the field `confirmNewEmail` writes on an email change. */
	email: string
	/** Boolean flag `enableEmailAccess` flips once a verification link is honoured. */
	valid: string
	/** Verification / email-change token. Never the password-reset slot. */
	hash: string
	/** When the current token was issued. Drives the 3-day link window. */
	dateLastReq: string
	/**
	 * Strike counter: starts at 1 when the registration is made and goes up with every wrong hash. It only measures. No count locks
	 * the account or disposes of the row (the hash has 250 random bits, so a limit would only let anybody delete a pending sign-up).
	 */
	requestTimes: string
	/** Address awaiting confirmation during an email change. */
	newEmailTmp: string
	/** Account tombstone flag. */
	deleted: string
	/** Account lockout flag. */
	disabled: string
	/** Paths `enableEmailAccess` `$unset`s once a verification link is honoured. */
	verifyClear: readonly string[]
	/** Paths `confirmNewEmail` `$unset`s once a new address is accepted. */
	emailChangeClear: readonly string[]
}

/** The layout of `UserBase` — i.e. the behaviour of the flow before it took a `paths` map. */
export const DEFAULT_VERIFY_EMAIL_PATHS: IVerifyEmailPaths = Object.freeze({
	email: 'login.email',
	valid: 'account.email.valid',
	hash: 'account.email.hash',
	dateLastReq: 'account.email.dateLastReq',
	requestTimes: 'account.email.requestTimes',
	newEmailTmp: 'account.email.newEmailTmp',
	deleted: 'account.deleted',
	disabled: 'account.disabled',
	verifyClear: Object.freeze(['account.email.hash', 'account.email.dateLastReq', 'account.email.requestTimes']),
	emailChangeClear: Object.freeze([
		'account.email.hash',
		'account.email.dateLastReq',
		'account.email.requestTimes',
		'account.email.newEmailTmp'
	])
})

/**
 * Merge a partial override over {@link DEFAULT_VERIFY_EMAIL_PATHS}.
 *
 * Plain spread: a key present with an explicit `undefined` value overrides the default with
 * `undefined`, so pass only the keys being changed.
 */
export function resolveVerifyEmailPaths(paths?: Partial<IVerifyEmailPaths>): IVerifyEmailPaths {
	return { ...DEFAULT_VERIFY_EMAIL_PATHS, ...paths }
}

/**
 * What the verify-email guards do with an abandoned pending registration — a link older than 3 days. (Through 11.x a fifth
 * wrong hash disposed of it too; a wrong hash is now only counted.) A row that is deleted or disabled is never disposed of:
 * the flag guards run first.
 *
 * `'delete'` removes the row. It is the behaviour through 5.6.1, the only one the chain had, and it is safe
 * for `UserBase`, whose rows own nothing. It is not safe for a model at the head of a hierarchy the package
 * cannot see: once the factory accepts an arbitrary model, the package no longer knows what deleting a row
 * costs, and with no foreign keys and no cascade in Mongo it takes the children with it in effect while
 * leaving them behind in fact.
 *
 * `'soft-delete'` writes `paths.deleted` instead — the one tombstone convention {@link IVerifyEmailPaths}
 * already declares and the chain otherwise only ever read. The guards test it for truthiness, so the value
 * written is the caller's (`deletedValue`), boolean or timestamp alike.
 *
 * `'keep'` leaves the document alone. The guard still throws, so the link is still refused; only the row
 * survives, and disposing of it becomes the caller's job.
 */
export type TOnAbandon = 'delete' | 'soft-delete' | 'keep'

/**
 * Why a guard is disposing of a pending registration, passed to the disposal writer as its optional second
 * argument.
 *
 * `'expired'` is a link older than 3 days, the only reason the package passes. The default writers use it to
 * delete only a row that still deserves it when the write runs: the guard judged a snapshot read earlier, and
 * a row re-armed, re-created or activated since is left alone. A writer you supply may ignore the argument,
 * and one called without it (`flow.deleteUserByEmail(email)`) matches on the address alone, as before.
 *
 * `'strikes'` was the fifth wrong hash. The member stays so that code that names it still compiles, but no guard passes it
 * any more, and a default writer called with it treats it as `'expired'`.
 */
export type TAbandonReason = 'strikes' | 'expired'
