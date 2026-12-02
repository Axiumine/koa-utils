import { IVerifyEmailPaths, TAbandonReason, TAccessModel, TOnAbandon } from '@lib/access/accessPaths.mjs'

import { buildAbandonFilter } from './abandonFilter.mjs'
import { createDeleteUserByEmail, TDeleteUserByEmail } from './deleteUserByEmail.mjs'

/** Model, field map and disposal policy for {@link createAbandonUser}. */
export interface ICreateAbandonUserArgs {
	model: TAccessModel
	paths: IVerifyEmailPaths
	/** See {@link TOnAbandon}. */
	mode: TOnAbandon
	/**
	 * Value `'soft-delete'` writes to `paths.deleted`. A function is called once per write, so a layout
	 * storing a timestamp passes `() => new Date()`.
	 *
	 * Default `true`, matching `UserBase`, where `account.deleted` is `type: Boolean`. Not hard-coded: the
	 * guards only test the flag for truthiness, so what belongs in the slot is the schema's business.
	 */
	deletedValue?: unknown
}

/**
 * Wrap a writer the consumer supplied so that every call hands it the guarded filter as its third argument: the same
 * object `buildAbandonFilter` gives the built-in writers for that address and reason (the address alone when `reason`
 * is `undefined`). The wrapper is the one writer the flow builds, so the guards run it and `flow.deleteUserByEmail`
 * returns it.
 *
 * A third argument of the caller is dropped, never passed on: a caller cannot widen the filter. A writer that ignores
 * the argument still deletes by whatever it builds itself; the package cannot make it use the filter.
 */
export const guardCustomWriter = (writer: TDeleteUserByEmail, paths: IVerifyEmailPaths): TDeleteUserByEmail =>
	function guardedDeleteUserByEmail(email: string, reason?: TAbandonReason) {
		return writer(email, reason, buildAbandonFilter(paths, email, reason))
	}

/**
 * Build the writer the abandonment guard calls — `handleIfMoreThan3DaysPassed` (link older than 3 days). It was one of
 * two guards through 11.x; a wrong hash no longer disposes of a registration.
 *
 * All three modes share one signature, so the guard stays unaware of which policy it is running under.
 * It throws either way: the mode decides what happens to the row, never whether the link is honoured.
 *
 * The guard passes the writer a `reason`. `'delete'` and `'soft-delete'` use it to touch only a row that still
 * matches what the guard judged (see `buildAbandonFilter`); `'keep'` touches nothing whatever it is.
 */
export const createAbandonUser = ({ model, paths, mode, deletedValue = true }: ICreateAbandonUserArgs): TDeleteUserByEmail => {
	if (mode === 'keep') {
		return function keepUser(): Promise<void> {
			// Nothing to do: the caller disposes of abandoned registrations themselves.
			return Promise.resolve()
		}
	}

	if (mode === 'soft-delete') {
		return async function softDeleteUserByEmail(email: string, reason?: TAbandonReason) {
			const value = typeof deletedValue === 'function' ? (deletedValue as () => unknown)() : deletedValue

			// Only the tombstone is written. The verification fields are left as they are — the flag is what
			// every guard reads, and unsetting members of a strict subdocument is what `verifyClear` exists for.
			// The filter comes from `buildAbandonFilter`. The `$set` key comes from the `paths` map fixed when the flow is
			// built, never from request data; only the values do.
			// nosemgrep: koa-utils.nosql-injection.mass-assignment-update-doc
			await model.updateOne(
				buildAbandonFilter(paths, email, reason),
				{ $set: { [paths.deleted]: value } },
				{ runValidators: true }
			)
		}
	}

	return createDeleteUserByEmail(model, paths)
}
