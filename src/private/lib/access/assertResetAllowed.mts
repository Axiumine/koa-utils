import { DateLib } from '@lib/DateLib.mjs'
import type { IResetPwdRecord } from '@private/lib/access/db/getResetPwd.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwForbiddenError } from '@throw/throwForbiddenError.mjs'

import { matchesStoredToken, prepareToken } from './matchesStoredToken.mjs'
import { parseStoredDate } from './parseStoredDate.mjs'

/** Minutes a reset link stays valid after the request was made. */
const RESET_LINK_LIFETIME_MIN = 60

/**
 * Decide whether a password reset may proceed for the record `getResetPwd` returned.
 *
 * Every rejection throws the same `throwForbiddenError()` (403), so a caller cannot tell an unknown
 * address, an account with no reset pending, a wrong hash and an expired link apart. The hash is compared
 * in constant time through `matchesStoredToken`: the stored value is the digest of the token (`tokenDigest`), or a raw
 * 50-character token written before the upgrade, and a stored digest is never accepted through a raw comparison, so
 * submitting the stored digest itself is a wrong hash. Extracted from `updatePassword` with the order of the checks
 * unchanged, only to keep that resolver inside its complexity budget.
 *
 * Only a record that is corrupt is reported to Sentry, and the report carries no address. An account with no
 * reset pending is the ordinary state of nearly every account, and this mutation is anonymous: reporting it
 * would burn the consumer's Sentry quota on any caller's say-so, bury the real faults and send real users'
 * addresses to a third party.
 *
 * A stored date that is not a date fails closed (403), like a missing one: comparing an Invalid Date's elapsed
 * minutes gives `NaN`, and a `NaN` is never over the limit, so the link would not expire.
 *
 * A stored hash that is empty is no secret and fails closed too, like a missing one: an empty submitted `hash` equals
 * an empty stored one and the `hash` argument accepts `''`. `createGetResetPwd` already maps an empty stored hash to `null`,
 * but `createUpdatePasswordMutation` takes an injectable reader and this function is the compare itself, so
 * it refuses an empty hash on its own account rather than trusting every reader to have done it.
 *
 * @param resetPwd - the stored reset state, or `null` when no account matches the address
 * @param hash - the reset hash the caller sent
 */
export function assertResetAllowed(resetPwd: IResetPwdRecord | null, hash: string): asserts resetPwd is IResetPwdRecord {
	// check if email is present in db
	if (resetPwd === null) {
		throw throwForbiddenError() // don't reveal whether the email is present, for privacy
	}

	// No usable reset state. This is NOT an internal error as far as the caller is concerned:
	// answering 500 here while an unknown address answers 403 turns this mutation into an
	// account-enumeration oracle, because every registered account that has never requested a
	// reset lands on this branch (getResetPwd yields resetHash === null whenever
	// account.resetDateReq is undefined). Same 403 as the unknown-address path; the orphan
	// state is reported to Sentry instead of to the caller.
	//
	// Reported only when a reset IS pending (`resetDateReq` is defined) and its hash is unusable: that is real
	// corruption. With no date `resetHash === null` is simply "no reset requested", which is not an event.
	// An empty string is unusable like a missing hash, whichever reader produced the record.
	if (resetPwd.resetHash === null || resetPwd.resetHash === '') {
		if (resetPwd.resetDateReq !== undefined) {
			Sentry.captureMessage('[updatePassword] reset pending but no usable resetHash')
		}
		throw throwForbiddenError()
	}
	// A stored `null` date is not typed as possible, but a lean read returns exactly that for an explicit
	// null in the document, so the guard is reachable. Read as unknown to keep the check honest.
	const resetDateReq: unknown = resetPwd.resetDateReq
	if (resetDateReq === null) {
		Sentry.captureMessage('[updatePassword] resetHash set but resetDateReq missing')
		throw throwForbiddenError()
	}

	// check if hash is missing or invalid
	// A `hash` that is not a string (a consumer's direct call; GraphQL types it `String!`) is a wrong hash: 403 as it was
	// before tokens were stored as digests, not the TypeError `prepareToken` throws for it.
	if (typeof hash !== 'string' || !matchesStoredToken(prepareToken(hash), resetPwd.resetHash)) {
		throw throwForbiddenError() // don't reveal whether the email is present, for privacy
	}

	// check if the request was made within 1 hour
	const dt1 = parseStoredDate(resetPwd.resetDateReq)
	if (dt1 === null || DateLib.minElapsed(dt1) > RESET_LINK_LIFETIME_MIN) {
		throw throwForbiddenError() // The link is no longer valid
	}
}
