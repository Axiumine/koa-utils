import { DEFAULT_VERIFY_EMAIL_PATHS, IVerifyEmailPaths, TAbandonReason, TAccessModel } from '@lib/access/accessPaths.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import * as Sentry from '@private/lib/sentry.mjs'

import { buildAbandonFilter } from './abandonFilter.mjs'

/**
 * Hard delete of an abandoned pending registration, keyed by the login-email path.
 *
 * Reached through `createAbandonUser`, which is what decides whether abandonment means this, a tombstone
 * flag or nothing at all — the package cannot know what deleting a row costs in a model it was handed.
 * See `TOnAbandon`.
 *
 * Called by a guard with a `reason`, it deletes only a row that still matches what the guard judged (see
 * `buildAbandonFilter`), so a row re-armed, re-created or activated while the guard ran is not removed. Called
 * without one it matches on the address alone, as before.
 */
export const createDeleteUserByEmail = (model: TAccessModel, paths: IVerifyEmailPaths): TDeleteUserByEmail =>
	async function deleteUserByEmail(email: string, reason?: TAbandonReason) {
		// The filter comes from `buildAbandonFilter`: its field names are the factory `paths` argument the consuming
		// developer supplies at startup, never request data, and only `email` is a request value.
		const ret = await model.deleteOne(buildAbandonFilter(paths, email, reason))

		// With a reason, matching nothing is an expected outcome (the row changed under the guard), not a fault to report.
		if (ret.deletedCount === 0 && reason === undefined) {
			// The caller read this account moments ago and its guards decided the registration was abandoned, so
			// nothing matching means the address moved, the path map is wrong, or another writer got there first.
			// Reporting nothing is what left a delete that matched nothing indistinguishable from one that worked.
			Sentry.captureMessage(`[deleteUserByEmail] no document matched ${paths.email} = ${email}`, 'warning')
		}
	}

/**
 * Signature of the bound writer, for the modules that take it as a dependency.
 *
 * The third parameter is only ever filled for a writer a consumer supplies to `createVerifyEmailFlow`: it is the
 * guarded filter the built-in writers run (see `buildAbandonFilter`). A writer written as `(email, reason?)` or
 * `(email)` still satisfies this type and still runs, but then it deletes by whatever it builds itself. The built-in
 * writers take no third argument and build their own filter.
 *
 * `filter` is typed optional only because this type is shared with direct calls of the built-in writers; the flow always
 * passes it to a writer it wraps. A writer of yours must throw when it is `undefined`: a bare `deleteOne(undefined)`
 * deletes the first row of the collection. The filter protects only the write it is passed to, so delete the row with it
 * first and cascade only when that delete matched.
 */
export type TDeleteUserByEmail = (email: string, reason?: TAbandonReason, filter?: Record<string, unknown>) => Promise<void>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export default createDeleteUserByEmail(UserBase, DEFAULT_VERIFY_EMAIL_PATHS)
