import { ensureUserStamp } from '@lib/Redis/ensureUserStamp.mjs'
import { SESSION_STAMP_DEADLINE_MS } from '@private/lib/access/sessionStamp.mjs'
import { withDeadline } from '@private/lib/withDeadline.mjs'
import { Types } from 'mongoose'

/**
 * The user's mark for a login, ensured under a deadline. The three login resolvers call it inside the Mongo transaction,
 * after the credentials were checked and before the `lastLogin` write: Redis is not told to wait for ever while the
 * transaction is open, and nothing is locked yet. A failure or a timeout rejects, so the login answers 500 and writes
 * nothing.
 *
 * @param userId the `_id` of the account that is logging in
 */
export async function ensureLoginStamp(userId: Types.ObjectId): Promise<string> {
	return withDeadline(ensureUserStamp(userId), SESSION_STAMP_DEADLINE_MS, 'Redis stamp read timed out')
}
