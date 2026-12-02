import { DEFAULT_VERIFY_EMAIL_PATHS, IVerifyEmailPaths, TAccessModel } from '@lib/access/accessPaths.mjs'
import { defaultVerifyEmailMailer, IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { buildUnset } from '@private/lib/access/pathTools.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import mongoose from 'mongoose'

/**
 * Mark the address verified, clear the pending-verification fields, welcome the user.
 *
 * The welcome mail goes through an injected mailer so the success path is drivable from an integration suite
 * without a real send. It is never debounced: it fires once per account, on the one path that already required
 * a valid hash. See `throttleMailer`.
 *
 * The guard chain judged a snapshot read earlier, so this write is conditional on the row still being unverified
 * and its result is read. Two requests with the same valid link that both read before either wrote used to
 * both activate and both send the welcome; a row removed between the read and the write used to be welcomed
 * and redirected to the success page all the same. Now only the request that actually flips the flag goes
 * on: one that matched nothing throws `EMAIL_CHECK_LINK` (the redirect every other refused link gets) and
 * sends no welcome.
 */
export const createEnableEmailAccess = (model: TAccessModel, paths: IVerifyEmailPaths, mailer: IVerifyEmailMailer) =>
	async function enableEmailAccess(_id: mongoose.Types.ObjectId, email: string) {
		// Field names come from the `paths` map fixed when the flow is built, never from request data; only the values do.
		// `mongoose.trusted`: `sanitizeFilter` (see `MongoDBConnect`) would otherwise turn `{ $ne: true }` into `{ $eq: { $ne: true } }`,
		// which matches nothing and would refuse every activation. The operator is fixed here, never request data.
		// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key, koa-utils.nosql-injection.mass-assignment-update-doc
		const result = await model.updateOne(
			{ _id, [paths.valid]: mongoose.trusted({ $ne: true }) },
			{
				$set: { [paths.valid]: true },
				$unset: buildUnset(paths.verifyClear)
			},
			{
				runValidators: true
			}
		)

		// Another request got there first, or the row is gone: this one activated nothing, so it welcomes nobody.
		if (result.matchedCount !== 1) {
			throw new Error(EMAIL_CHECK_LINK)
		}

		try {
			await mailer.sendWelcome(email)
		} catch (e: unknown) {
			Sentry.captureException(e)
		}
	}

/** Signature of the bound writer, for the modules that take it as a dependency. */
export type TEnableEmailAccess = ReturnType<typeof createEnableEmailAccess>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const enableEmailAccess: TEnableEmailAccess = createEnableEmailAccess(
	UserBase,
	DEFAULT_VERIFY_EMAIL_PATHS,
	defaultVerifyEmailMailer
)
