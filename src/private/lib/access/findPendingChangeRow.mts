import * as Sentry from '@private/lib/sentry.mjs'

import type { IEmailChangeHashVerifyDeps } from '../../../graphQL/schema/mutations/emailChangeHashVerify.mjs'
import { compareById } from './compareById.mjs'
import { MAX_PENDING_ROWS } from './Constants.mjs'
import { findOwnerBeyondCap } from './findOwnerBeyondCap.mjs'
import { IPreparedToken, matchesStoredToken, prepareToken } from './matchesStoredToken.mjs'
import { buildProjection, readPath } from './pathTools.mjs'

/** The row of a pending email change, and whether the submitted hash matched its stored one. */
export interface IPendingChangeRow {
	/** The lean row, as read with the projection built from `deps.paths`. */
	row: unknown
	/** The submitted hash matches the value stored on `row` (`matchesStoredToken`, constant time). */
	hashMatches: boolean
}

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
 * Read the pending email-change row addressed by `uEmail`, or resolve `null` when no account holds that address, or when the
 * address is held by more rows than the cap and no row holds the submitted token (see below).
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
 * The read is capped at `MAX_PENDING_ROWS` and carries no sort. A `.sort({ _id: 1 })` on top of it makes the planner walk the `_id`
 * index and fetch every document when nothing indexes the field, which is slower than the scan itself on a route an anonymous
 * caller can hit. `UserBase` declares a sparse index on `account.email.newEmailTmp`, so on the default model the read is an index
 * read; a consumer model without such an index (own model, `autoIndex` off, or the index refused by the server) still scans the
 * collection, as `findOne` did for an address nobody holds. The at most 101 rows read are put in `_id` order here instead
 * (`compareById`), so the row struck when no hash matches, and the row confirmed when two rows hold the same hash, never depend
 * on the server's natural order. Up to the cap every row that holds the address is read and compared; only past the cap does the
 * server's order decide which of them are examined.
 *
 * A cap is what an attacker with many accounts can aim at: if the cap were a silent cut, enough squatters on
 * one address would push the real owner's row past it and hide it from its own valid hash. So past the cap the
 * outcome is loud and fails closed. More than the cap is reported to Sentry with a fixed text (no address), and
 * then a hash that matches none of the examined rows is judged against no row at all: nothing is struck, nobody
 * is mailed, nothing is confirmed, the answer is `null`. A hash that does match an examined row is still
 * honoured, since the hash proves its owner. Striking the first row instead would let the squatters' own rows
 * absorb the strikes of a victim whose row sits past the cap.
 *
 * The owner's link still wins over the cap. Past the cap, when no examined row matches, `findOwnerBeyondCap` reads the rows that hold
 * the address and the digest of the submitted token (and, for a submitted token of exactly 50 characters of `[0-9a-v]`, the
 * submitted text itself, for a row written before the upgrade). A row found that way goes through `matchesStoredToken` like every
 * other row and then through the normal valid-hash path; a submitted value that is a stored digest is never put in a filter as it
 * stands. Whoever holds no valid token still gets `null`, with nothing struck and nobody mailed.
 *
 * The submitted hash is hashed once (`prepareToken`), however many rows are compared: it is the requester's
 * to size (`hash: String!` has no length cap), so hashing it again for each row would make one anonymous
 * request cost up to 100 times the hashing a single row costs. Each stored value is digested per compare, and
 * those are database values, not request data. A `hash` that is not a string matches no row and is hashed not at
 * all: like the activation guard and the reset check, this reader answers it as a wrong hash.
 */
export async function findPendingChangeRow(
	deps: IEmailChangeHashVerifyDeps,
	uEmail: string,
	hash: string
): Promise<IPendingChangeRow | null> {
	const { paths } = deps
	const projection = buildProjection([paths.hash, paths.dateLastReq, paths.requestTimes, paths.deleted, paths.disabled])

	// Field name comes from the factory `paths` argument the consuming developer supplies at startup, never from request data.
	// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key
	const rows: unknown[] = await deps.model
		.find({ [paths.newEmailTmp]: uEmail })
		.select(projection)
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
	const examinedMatch = submitted === undefined ? undefined : examined.find((row) => hashMatchesRow(row, paths, submitted))

	// Past the cap a miss is not proof that the hash is wrong: the row it belongs to may be one not examined, so it is looked for
	// by its token. Only then, and only for a token: a hash that is not a string matches no row.
	const matching =
		examinedMatch ??
		(overCap && submitted !== undefined ? await findOwnerBeyondCap(deps, uEmail, submitted, projection) : undefined)
	const row = matching ?? (overCap ? undefined : examined[0])

	return row === undefined ? null : { row, hashMatches: matching !== undefined }
}
