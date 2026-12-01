import { isStampCurrent } from '@lib/access/isStampCurrent.mjs'
import { readUserStamp } from '@lib/Redis/readUserStamp.mjs'
import { throwAccessTokenExpiredOrDeleted } from '@throw/throwAccessTokenExpiredOrDeleted.mjs'
import { Types } from 'mongoose'

/**
 * Throws the 498 of an expired access token unless the access hash is valid under the user's current mark. One `GET`, made
 * after the hash was read: it is the point at which a revoke is seen. The answer is the same 498 as for an expired token, so
 * the caller cannot tell a revoked session from an unknown one.
 *
 * @param redData the access hash as read from Redis
 * @param userId  the user id of that hash, already parsed
 */
export async function assertAccessStamp(redData: Record<string, string>, userId: Types.ObjectId): Promise<void> {
	const mark = await readUserStamp(userId)
	if (!isStampCurrent(redData['stamp'], mark)) {
		throw throwAccessTokenExpiredOrDeleted()
	}
}
