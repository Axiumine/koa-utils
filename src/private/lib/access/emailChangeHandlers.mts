import { IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import { StringLib } from '@lib/StringLib.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { Types } from 'mongoose'

import type { IEmailChangeHashVerifyDeps } from '../../../graphQL/schema/mutations/emailChangeHashVerify.mjs'
import { compareById } from './compareById.mjs'
import { MAX_WRONG_HASH_MAILS } from './Constants.mjs'
import { IPreparedToken, matchesStoredToken, prepareToken } from './matchesStoredToken.mjs'
import { notify } from './notify.mjs'
import { buildProjection, readPath } from './pathTools.mjs'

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
 * Most rows examined for one pending address. A real address has one or two (the owner, plus someone who asked
 * for the same new address), so 100 is far above any honest case; the cap only bounds the work one anonymous
 * request can cause when a collection is polluted. One row more than this is read, to tell "exactly the cap"
 * from "more than the cap".
 */
const MAX_PENDING_ROWS = 100

/** Reported when more rows than `MAX_PENDING_ROWS` hold one pending address. Fixed text: the address is request data. */
const POLLUTED_MESSAGE = '[emailChangeHashVerify] one pending address is held by more rows than the cap'

/**
 * The submitted hash, already prepared, matches the one stored on `row` (`matchesStoredToken`, constant time).
 *
 * The stored value is the digest of the token (`tokenDigest`) or a raw 50-character token written before the upgrade.
 * A stored digest is never accepted through a raw comparison: submitting it as the hash is a wrong hash. A stored hash
 * that is missing, empty or of any other shape never matches: an empty submitted `hash` equals an empty stored one and
 * the GraphQL `hash` argument accepts `''`, so a layout or migration that left `''` there would otherwise let anyone
 * confirm the change by sending `''`.
 */
function hashMatchesRow(row: unknown, paths: IEmailChangeHashVerifyDeps['paths'], submitted: IPreparedToken): boolean {
	return matchesStoredToken(submitted, readPath(row, paths.hash))
}

/**
 * Read the pending email-change row addressed by `uEmail` and bundle it into the context the handlers take,
 * or resolve `null` when no account holds that address, or when the address is held by more rows than the
 * hash could be searched through (see below).
 *
 * Every field the handlers read must be listed in the projection. account.email.requestTimes was missing, and
 * because this is a .lean() read the absent key made handleHashMismatch throw 500 on *every* wrong hash: the
 * strike counter never advanced and the owner never got the wrongHash warning.
 *
 * Nothing in the package keeps `newEmailTmp` unique, so more than one account can hold the same pending
 * address (two users asking for the same new address). Reading just the first row meant the second owner's
 * valid link was judged against the first one's hash, counted as a wrong hash against the first row and
 * mailed a warning to it, and could never confirm. So the candidates are read and the one whose stored hash
 * matches the submitted one is the row the context is built on; when none matches the first in `_id` order is
 * used, so a wrong hash still strikes a real row and warns its owner as before. The hash stays out of the query: a
 * filter on it would be a non-constant-time compare, and a wrong hash would match no row and strike nobody.
 *
 * The read is capped at `MAX_PENDING_ROWS` and carries no sort. `UserBase` has no index on the field behind
 * `paths.newEmailTmp`, so the read is a collection scan, and a `.sort({ _id: 1 })` on top of it makes the planner walk
 * the `_id` index and fetch every document, which is slower than the scan itself on a route an anonymous caller can
 * hit. The scan costs what the old `findOne` cost for an address nobody holds; for a pending address it no longer
 * stops at the first match, because it looks for up to 101 rows. Only an index on that field removes the scan.
 * The at most 101 rows read are put in `_id` order here instead (`compareById`), so the row struck when no hash
 * matches, and the row confirmed when two rows hold the same hash, never depend on the server's natural order. Up to
 * the cap every row that holds the address is read and compared; only past the cap does the server's order decide
 * which of them are examined.
 *
 * A cap is what an attacker with many accounts can aim at: if the cap were a silent cut, enough squatters on
 * one address would push the real owner's row past it and hide it from its own valid hash. So past the cap the
 * outcome is loud and fails closed. More than the cap is reported to Sentry with a fixed text (no address), and
 * then a hash that matches none of the examined rows is judged against no row at all: nothing is struck, nobody
 * is mailed, nothing is confirmed, the answer is `null`. A hash that does match an examined row is still
 * honoured, since the hash proves its owner. Striking the first row instead would let the squatters' own rows
 * absorb the strikes of a victim whose row sits past the cap.
 *
 * The submitted hash is hashed once (`prepareToken`), however many rows are compared: it is the requester's
 * to size (`hash: String!` has no length cap), so hashing it again for each row would make one anonymous
 * request cost up to 100 times the hashing a single row costs. Each stored value is digested per compare, and
 * those are database values, not request data. A `hash` that is not a string matches no row and is hashed not at
 * all: like the activation guard and the reset check, this reader answers it as a wrong hash.
 */
export async function loadVerifyContext(
	deps: IEmailChangeHashVerifyDeps,
	mailer: IVerifyEmailMailer,
	uEmail: string,
	hash: string
): Promise<IVerifyContext | null> {
	const { paths } = deps

	// Field name comes from the factory `paths` argument the consuming developer supplies at startup, never from request data.
	// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key
	const rows: unknown[] = await deps.model
		.find({ [paths.newEmailTmp]: uEmail })
		.select(buildProjection([paths.hash, paths.dateLastReq, paths.requestTimes, paths.deleted, paths.disabled]))
		.limit(MAX_PENDING_ROWS + 1)
		.lean()

	const overCap = rows.length > MAX_PENDING_ROWS
	if (overCap) {
		Sentry.captureMessage(POLLUTED_MESSAGE, 'warning')
	}

	// A `hash` that is not a string (a consumer's direct call; GraphQL types it `String!`) is a wrong hash: no row matches it,
	// so `handleHashMismatch` strikes and mails as it did before tokens were stored as digests, not the TypeError
	// `prepareToken` throws for it (a 500 for a caller who sent a wrong hash).
	const submitted = typeof hash === 'string' ? prepareToken(hash) : undefined
	const examined = rows.toSorted(compareById).slice(0, MAX_PENDING_ROWS)
	const matching = submitted === undefined ? undefined : examined.find((row) => hashMatchesRow(row, paths, submitted))

	// Past the cap a miss is not proof that the hash is wrong: the row it belongs to may be one not examined.
	const user = matching ?? (overCap ? undefined : examined[0])

	if (user === undefined) {
		return null
	}

	return {
		deps,
		user,
		uId: readPath(user, '_id') as Types.ObjectId,
		uEmail,
		mailer,
		hashMatches: matching !== undefined
	}
}

/**
 * The submitted hash does not match the stored one: count the attempt and warn the account owner.
 * Moved out of `emailChangeHashVerify.mts` to keep that file inside the FTA score target.
 *
 * The warning carries the strike this attempt makes (`requestTimes + 1`, as `handleIfHashBad` does), and is
 * detached (`notify`): a failing or throwing mailer is reported to Sentry, never an unhandled rejection that
 * ends the process. Past 5 strikes no warning is sent at all, because `wrongHashMessage` refuses a count over 5
 * by throwing; this flow has no lockout, so the counter keeps climbing while the hash stays guessable only in
 * theory (50 random characters), and the owner has already been told five times.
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
		notify(() => ctx.mailer.wrongHash(ctx.uEmail, strike))
	}
	return false
}

/**
 * The submitted hash matches: enforce the freshness/account guards and, if the target email is still
 * free, accept it. Moved out of `emailChangeHashVerify.mts` to keep that file inside the FTA score target.
 * The two notifications are detached (`notify`), so a failing mailer cannot leave an unhandled rejection.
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

		notify(() => mailer.hashReqTooOld(uEmail))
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
	await deps.confirmNewEmail(uId, uEmail)
	return true
}
