import { IVerifyEmailPaths, TAbandonReason } from '@lib/access/accessPaths.mjs'
import mongoose from 'mongoose'

/**
 * Filter the default disposal writers run, for the registration a guard has just judged abandoned.
 *
 * With no `reason` (a direct `flow.deleteUserByEmail(email)` call) it is the address alone, as it always was.
 * With one, the row must still look the way the guard saw it when the write runs: not yet verified and still last
 * requested before 3 days ago, the test `handleIfMoreThan3DaysPassed` made. The guard decides from a snapshot read
 * earlier, and a row re-armed (`setEmailHash` resets the counter and the date), re-created or activated in between no
 * longer matches, so it is not disposed of by a decision made about its predecessor.
 *
 * Any `reason` other than `'expired'` is treated as `'expired'`. `'strikes'` is still a member of `TAbandonReason`, so that
 * consumer code that names it still compiles, but nothing in the package passes it any more: a wrong hash no longer
 * disposes of a registration. A writer called with `'strikes'` gets the expiry filter, never one that matches a row on its
 * counter.
 *
 * The operators are wrapped in `mongoose.trusted`. `MongoDBConnect` turns on `sanitizeFilter`, which wraps every
 * nested object with a `$` key in `$eq`, so a bare `{ $ne: true }` would reach the server as
 * `{ $eq: { $ne: true } }`, match nothing, and the abandoned row would never be disposed of. The operators and
 * their values here are fixed by this file, never request data; only `email` is, and it stays a plain string.
 *
 * The field names come from the `paths` map fixed when the flow is built, never from request data. They are
 * computed keys, built here and handed to the model as one object, so the Semgrep rule `dynamic-filter-key` (it matches a
 * computed key written inline in a model call) does not see them. The rule `dynamic-filter-key-helper` sees these two: it
 * flags a computed key written at the top level of a returned object literal, or inside a spread of a ternary in it, in a
 * named function. Each of the two returns below carries a `nosemgrep` comment that states where the keys come from. The rule
 * does not flag a returned conditional, `Object.assign`, a spread of a literal, an object filled by index or returned by
 * name, or a key nested below the top level. A comment covers the whole statement, so a computed key added inside one of
 * these two objects is not flagged again: review any edit to them by hand (`docs/security.md` section 8).
 */
export function buildAbandonFilter(
	paths: IVerifyEmailPaths,
	email: string,
	reason: TAbandonReason | undefined
): Record<string, unknown> {
	if (reason === undefined) {
		// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key-helper -- the key is the `paths.email` field name fixed when the flow is built; only `email` is a request value
		return { [paths.email]: email }
	}

	// same arithmetic as handleIfMoreThan3DaysPassed
	const threeDaysAgo = new Date()
	threeDaysAgo.setDate(threeDaysAgo.getDate() - 3)

	// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key-helper -- the keys are `paths` field names fixed when the flow is built; the operators and their values are fixed here, only `email` is a request value
	return {
		[paths.email]: email,
		[paths.valid]: mongoose.trusted({ $ne: true }),
		[paths.dateLastReq]: mongoose.trusted({ $lt: threeDaysAgo })
	}
}
