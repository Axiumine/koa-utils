import { isStampCurrent } from '@lib/access/isStampCurrent.mjs'
import { ensureUserStamp } from '@lib/Redis/ensureUserStamp.mjs'
import { throwRefreshTokenExpiredOrDeleted } from '@throw/throwRefreshTokenExpiredOrDeleted.mjs'
import { Types } from 'mongoose'

/**
 * Throws the 498 of an expired refresh token unless the refresh hash is valid under the user's current mark, and returns
 * that mark. The mark is ensured, not just read: a legacy session (no `stamp` field) of a user with no mark gets a seed,
 * so the successor session it makes carries a stamp and its lineage is stamped from then on.
 *
 * @param redData the refresh hash as read from Redis
 * @param userId  the user id of that hash, already parsed
 * @returns the mark the hash was validated against
 */
export async function requireRefreshStamp(redData: Record<string, string>, userId: Types.ObjectId): Promise<string> {
	const mark = await ensureUserStamp(userId)
	if (!isStampCurrent(redData['stamp'], mark)) {
		throw throwRefreshTokenExpiredOrDeleted()
	}

	return mark
}
