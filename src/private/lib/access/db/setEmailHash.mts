import { DEFAULT_VERIFY_EMAIL_PATHS, IVerifyEmailPaths, TAccessModel } from '@lib/access/accessPaths.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { emailHash } from '@lib/emailHash.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { ClientSession, Types } from 'mongoose'

/**
 * Issue a new inbox-proof token for an account and return it raw, for the mail.
 * The row stores `tokenDigest(token)` at `paths.hash`; the raw token exists only in the return value.
 */
export const createSetEmailHash = (model: TAccessModel, paths: IVerifyEmailPaths) =>
	async function setEmailHash(session: ClientSession, userId: Types.ObjectId) {
		const hash = emailHash()

		//calculate password hash
		const dtNow = new Date()

		// Field names come from the `paths` map fixed when the flow is built, never from request data; only the values do.
		// nosemgrep: koa-utils.nosql-injection.mass-assignment-update-doc
		await model.updateOne(
			{ _id: userId },
			{
				$set: {
					[paths.hash]: tokenDigest(hash),
					[paths.requestTimes]: 1, // ok
					[paths.dateLastReq]: dtNow
				}
			},
			{ session, runValidators: true }
		)

		// `updateOne` rejects on a driver or validator error, so reaching this line means the write was accepted.
		// A `userId` that matches no document is not an error: the hash is still returned.
		return hash
	}

/** Signature of the bound writer, for the modules that take it as a dependency. */
export type TSetEmailHash = ReturnType<typeof createSetEmailHash>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const setEmailHash: TSetEmailHash = createSetEmailHash(UserBase, DEFAULT_VERIFY_EMAIL_PATHS)
