import { DEFAULT_RESET_PWD_PATHS, IResetPwdPaths, TAccessModel } from '@lib/access/accessPaths.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { IMongoDBError } from '@lib/MongoDB/IMongoDBError.mjs'
import { throwMongoDBErrors } from '@lib/MongoDB/throwMongoErrors.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { ClientSession, Types } from 'mongoose'

/**
 * Store a pending password reset. `hash` is the raw token that goes into the mail; the row stores `tokenDigest(hash)`.
 */
export const createSaveResetReq = (model: TAccessModel, paths: IResetPwdPaths) =>
	async function saveResetReq(session: ClientSession, _id: Types.ObjectId, now: Date, hash: string) {
		try {
			// Field names come from the `paths` map fixed when the flow is built, never from request data; only the values do.
			// nosemgrep: koa-utils.nosql-injection.mass-assignment-update-doc
			await model.updateOne(
				{ _id },
				{
					$set: {
						[paths.resetDateReq]: now,
						// the reset slot, never the email-verification one: writing the verification slot
						// here invalidated any pending activation or email-change link, and left a live
						// reset token in the field those flows compare against.
						[paths.resetHash]: tokenDigest(hash)
					}
				},
				{ session, runValidators: true }
			)
		} catch (e) {
			throw throwMongoDBErrors(e as IMongoDBError)
		}
	}

/** Signature of the bound writer, for the modules that take it as a dependency. */
export type TSaveResetReq = ReturnType<typeof createSaveResetReq>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const saveResetReq: TSaveResetReq = createSaveResetReq(UserBase, DEFAULT_RESET_PWD_PATHS)
