import { IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import { StringLib } from '@lib/StringLib.mjs'
import { isDuplicateKeyError } from '@private/lib/isDuplicateKeyError.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { Types } from 'mongoose'

import type { IEmailChangeHashVerifyDeps } from '../../../graphQL/schema/mutations/emailChangeHashVerify.mjs'
import { MAX_WRONG_HASH_MAILS } from './Constants.mjs'
import { findPendingChangeRow } from './findPendingChangeRow.mjs'
import { notify } from './notify.mjs'
import { optionalNotice } from './optionalNotice.mjs'
import { readPath } from './pathTools.mjs'

/**
 * Everything the `emailChangeHashVerify` branch handlers need, bundled so each stays within the max-params
 * budget: the bound deps, the lean document just read with its `_id`, the lowercased email and the resolved
 * mailer, plus whether the submitted hash matched the stored one. The `deps` type is imported as a type only,
 * so there is no runtime cycle with the mutation.
 */
export interface IVerifyContext {
	deps: IEmailChangeHashVerifyDeps
	user: unknown
	uId: Types.ObjectId
	uEmail: string
	mailer: IVerifyEmailMailer
	/** The submitted hash matches the value stored on `user` (`matchesStoredToken`, constant time); never true for a missing, empty or malformed stored value. */
	hashMatches: boolean
}

/**
 * Read the pending email-change row addressed by `uEmail` and bundle it into the context the handlers take, or resolve `null`
 * when no account holds that address, or when the address is held by more rows than the cap and no row holds the submitted token.
 *
 * The read itself, with its cap, its Sentry signal past the cap and the owner's link winning over it, is `findPendingChangeRow`
 * (`./findPendingChangeRow.mts`): see there for the reasoning. Moved out of this file to keep it inside the FTA score target.
 */
export async function loadVerifyContext(
	deps: IEmailChangeHashVerifyDeps,
	mailer: IVerifyEmailMailer,
	uEmail: string,
	hash: string
): Promise<IVerifyContext | null> {
	const found = await findPendingChangeRow(deps, uEmail, hash)

	if (found === null) {
		return null
	}

	return {
		deps,
		user: found.row,
		uId: readPath(found.row, '_id') as Types.ObjectId,
		uEmail,
		mailer,
		hashMatches: found.hashMatches
	}
}

/**
 * The submitted hash does not match the stored one: count the attempt and warn the account owner.
 * Moved out of `emailChangeHashVerify.mts` to keep that file inside the FTA score target.
 *
 * The warning is the optional `wrongHashNotice` of the mailer, which counts nothing down: this flow has no lockout, so a text
 * that promised "attempts remaining" would be false. A mailer without that member gets the older `wrongHash(email, strike)`, with
 * the strike this attempt makes (`requestTimes + 1`, as `handleIfHashBad` does). The mail is detached (`notify`): a failing or
 * throwing mailer is reported to Sentry, never an unhandled rejection that ends the process. Past 5 strikes no warning is sent at
 * all (`MAX_WRONG_HASH_MAILS`; the older template refuses a count over 5 by throwing): the counter keeps climbing, the hash stays
 * guessable only in theory (250 random bits), and the owner has already been told five times. No strike limit disposes of or
 * cancels the pending change, which would only let anybody cancel it.
 */
export async function handleHashMismatch(ctx: IVerifyContext) {
	// hash failed
	const requestTimes = readPath(ctx.user, ctx.deps.paths.requestTimes) as number | undefined

	if (typeof requestTimes === 'undefined') {
		throw throwInternalError()
	}

	await ctx.deps.incReqTimes(ctx.uId)

	const strike = requestTimes + 1
	if (strike <= MAX_WRONG_HASH_MAILS) {
		const wrongHashNotice = optionalNotice(ctx.mailer, (m) => m.wrongHashNotice)
		notify(() => (wrongHashNotice === undefined ? ctx.mailer.wrongHash(ctx.uEmail, strike) : wrongHashNotice(ctx.uEmail)))
	}
	return false
}

/**
 * The submitted hash matches: enforce the freshness/account guards and, if the target email is still
 * free, accept it. Moved out of `emailChangeHashVerify.mts` to keep that file inside the FTA score target.
 * The two notifications are detached (`notify`), so a failing mailer cannot leave an unhandled rejection.
 *
 * A link older than 3 days is answered with the optional `emailChangeRequestTooOld` notice, which speaks of the change of address
 * and never of the activation link or of registering again; a mailer without that member gets `hashReqTooOld`. The address-free
 * check and the write are two operations, so two pending changes for one address can both pass the check; the unique index on
 * the login address (declared by `UserBase`, when the server could build it) makes the second write fail with a duplicate key,
 * which is answered `false`, the same as the sequential "address taken" answer. Any other error of the write goes on to the caller.
 */
export async function handleValidHash(ctx: IVerifyContext) {
	const { deps, user, uId, uEmail, mailer } = ctx
	const { paths } = deps
	const dateLastReq = readPath(user, paths.dateLastReq) as Date | undefined

	if (typeof dateLastReq === 'undefined') {
		// Planned: report 'dateLastReq is undefined' to Sentry before throwing. Not wired up yet.
		throw throwInternalError()
	}

	// if dateLastReq is older than 3 days, warn and stop
	const StrLibObj = new StringLib()
	const now = new Date()
	const day3ago = new Date(now.setDate(now.getDate() - 3))

	if (StrLibObj.isoToTimestamp(day3ago) > StrLibObj.isoToTimestamp(dateLastReq)) {
		// dateLastReq too old then 3 days

		const tooOld = optionalNotice(mailer, (m) => m.emailChangeRequestTooOld)
		notify(() => (tooOld === undefined ? mailer.hashReqTooOld(uEmail) : tooOld(uEmail)))
		return false
	}

	// account is deleted -> maybe by admin for any reason
	// Read raw: this is a .lean() query, so Mongoose casting never runs and these are real booleans
	// only on data that scripts/migrate-account-disabled-to-boolean.mjs has been through. A legacy
	// string 'false' is truthy and blocks here — migrate, don't coerce.
	if (readPath(user, paths.deleted)) {
		return false
	}
	// if account is disabled, for any reason
	if (readPath(user, paths.disabled)) {
		notify(() => mailer.accountDisabled(uEmail))
		return false
	}

	// valid request. meanwhile, has some user registered with this email address ??
	// Field name comes from the factory `paths` argument the consuming developer supplies at startup, never from request data.
	// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key
	const qty = await deps.model.countDocuments({ [paths.email]: uEmail })
	if (qty > 0) {
		return false
	}

	// accept new email
	try {
		await deps.confirmNewEmail(uId, uEmail)
	} catch (e: unknown) {
		// The unique index on the login address refused the write: another account took the address between the check and the write.
		if (isDuplicateKeyError(e)) {
			return false
		}
		throw e
	}
	return true
}
