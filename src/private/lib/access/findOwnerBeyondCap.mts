import type { IEmailChangeHashVerifyDeps } from '../../../graphQL/schema/mutations/emailChangeHashVerify.mjs'
import { compareById } from './compareById.mjs'
import { MAX_PENDING_ROWS } from './Constants.mjs'
import { IPreparedToken, isLegacyToken, matchesStoredToken } from './matchesStoredToken.mjs'
import { readPath } from './pathTools.mjs'

/**
 * Read the rows that hold the pending address `uEmail` and whose stored token is exactly `stored`, as lean rows with
 * `projection`. An indexed read of the address, filtered by one equality on the token slot.
 *
 * `stored` is always a string this package computed (the digest of the submitted token, or the submitted token itself after
 * `isLegacyToken` accepted its shape), so the filter holds no operator and needs no `mongoose.trusted`.
 */
async function readByStoredValue(
	deps: IEmailChangeHashVerifyDeps,
	uEmail: string,
	projection: string,
	stored: string
): Promise<unknown[]> {
	const { paths } = deps

	// Field names come from the factory `paths` argument the consuming developer supplies at startup, never from request data.
	// nosemgrep: koa-utils.nosql-injection.dynamic-filter-key
	return deps.model
		.find({ [paths.newEmailTmp]: uEmail, [paths.hash]: stored })
		.select(projection)
		.limit(MAX_PENDING_ROWS)
		.lean()
}

/**
 * The first of `rows` (lowest `_id`) whose stored token the submitted one matches, through `matchesStoredToken`. The database
 * already compared the text, but its compare is not constant time and is not the rule for a token (a stored value of any other
 * shape never matches), so a row it handed back is a candidate and nothing more.
 */
function firstVerified(rows: unknown[], paths: IEmailChangeHashVerifyDeps['paths'], submitted: IPreparedToken): unknown {
	return rows.toSorted(compareById).find((row) => matchesStoredToken(submitted, readPath(row, paths.hash)))
}

/**
 * Find the row of the owner of the link when more rows than the cap hold the pending address, and the owner's row was not among
 * the ones examined. `undefined` when no row holds the submitted token.
 *
 * Only called past the cap, and only for a submitted token (a hash that is not a string never gets here). Two reads, in this order:
 * 1. by the digest of the submitted token (`prepared.tokenDigest`): the shape every token the package writes has;
 * 2. by the submitted text itself, and only when that text is exactly 50 characters of `[0-9a-v]` (`isLegacyToken`): a token minted
 *    before the upgrade is stored raw. A digest must never be matched as if it were a raw token, in code or in a query, so a
 *    submitted value of any other shape, a stored digest sent back as the token included, is never put into a filter as it stands.
 *
 * A row found this way is not trusted on the database's comparison: it goes through `matchesStoredToken` like every examined row,
 * and the caller then runs the normal valid-hash path on it (freshness, deleted, disabled, address free). Nothing is struck or
 * mailed on a miss, as before: whoever holds no valid token still gets `false`.
 *
 * It costs two more reads of the rows that hold the address, so an anonymous caller who sends a wrong hash for a polluted address
 * pays them; the pollution is the abnormal case, and it is already reported to Sentry by the caller.
 */
export async function findOwnerBeyondCap(
	deps: IEmailChangeHashVerifyDeps,
	uEmail: string,
	submitted: IPreparedToken,
	projection: string
): Promise<unknown> {
	const { paths } = deps
	const byDigest = firstVerified(await readByStoredValue(deps, uEmail, projection, submitted.tokenDigest), paths, submitted)
	if (byDigest !== undefined || !isLegacyToken(submitted.raw)) {
		return byDigest
	}
	return firstVerified(await readByStoredValue(deps, uEmail, projection, submitted.raw), paths, submitted)
}
