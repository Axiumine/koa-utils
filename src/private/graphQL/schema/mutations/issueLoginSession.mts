import { IContextLogin } from '@context/IContextLogin.mjs'
import { setLoginCookies } from '@lib/setLoginCookies.mjs'
import { accessTokenExpiry, generateAccessToken, generateRefreshToken } from '@lib/tokens.mjs'
import { refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import { Types } from 'mongoose'

import { setRedisLoginSession } from './setRedisLoginSession.mjs'

/**
 * Creates the login session of an authenticated user: a new access/refresh token pair, both stored in Redis
 * (`setRedisLoginSession`), and the refresh cookie on the response. Returns the access token.
 * Throws an `Error` that names `REFRESH_COOKIE_HOST_PREFIX` when the variable holds an unknown value, before anything is written.
 * Call it once per login, after the database transaction has committed. The transaction callback can be
 * re-run by the MongoDB driver, so a session created inside it would be created once per run, with its
 * earlier Redis keys and `Set-Cookie` headers left behind.
 *
 * `stamp` is the user's mark as the login transaction read it (`ensureLoginStamp`), taken from the last run of the callback.
 * Both session hashes carry it. Do not read the mark again here: a revoke that landed after the transaction read must
 * leave this session stamped with the older mark, dead at its first use.
 */
export async function issueLoginSession(ctx: IContextLogin, userId: Types.ObjectId, stamp: string): Promise<string> {
	// A bad REFRESH_COOKIE_HOST_PREFIX throws here, before the first Redis write: `setLoginCookies` would throw it after the
	// session was stored, and that session would be left in Redis with no cookie
	refreshCookieMode()

	const accessToken = generateAccessToken()
	const refreshToken = generateRefreshToken()
	const accTokenExp = accessTokenExpiry()

	await setRedisLoginSession(userId, { accessToken, accTokenExp, refreshToken, stamp })
	setLoginCookies(ctx, refreshToken)

	return accessToken
}
