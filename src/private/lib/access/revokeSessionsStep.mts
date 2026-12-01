import type { TRevokeSessions } from '@lib/access/accessPaths.mjs'
import { SESSION_STAMP_DEADLINE_MS } from '@private/lib/access/sessionStamp.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { withDeadline } from '@private/lib/withDeadline.mjs'
import { Types } from 'mongoose'

/**
 * One revoke call under the deadline. It rejects when `revoke` rejects, or when it is still pending after the deadline (the
 * call itself is not stopped: a late `SETEX` ends sessions, which is the safe direction). Inside a Mongo transaction the
 * rejection aborts the transaction.
 *
 * @param revoke the revoke function of the flow
 * @param id     the `_id` of the account whose sessions end
 */
export async function runRevoke(revoke: TRevokeSessions, id: Types.ObjectId): Promise<void> {
	await withDeadline(revoke(id), SESSION_STAMP_DEADLINE_MS, 'revokeSessions timed out')
}

/**
 * The second revoke of a reset, after the commit. `undefined` (the flow has none) skips it. A failure, or a call still pending
 * at the deadline, goes to Sentry and does not change the answer: the password is already changed and the first revoke
 * already ended every older session.
 *
 * @param revoke the revoke function of the flow, or `undefined` for none
 * @param id     the `_id` of the account whose sessions end
 */
export async function revokeAfterCommit(revoke: TRevokeSessions | undefined, id: Types.ObjectId): Promise<void> {
	if (revoke === undefined) {
		return
	}
	try {
		await runRevoke(revoke, id)
	} catch (e) {
		Sentry.captureException(e)
	}
}
