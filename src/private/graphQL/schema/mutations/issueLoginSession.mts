import { IContextLogin } from '@context/IContextLogin.mjs'
import { setLoginCookies } from '@lib/setLoginCookies.mjs'
import { accessTokenExpiry, generateAccessToken, generateRefreshToken } from '@lib/tokens.mjs'
import { Types } from 'mongoose'

import { setRedisLoginSession } from './setRedisLoginSession.mjs'

/**
 * Creates the login session of an authenticated user: a new access/refresh token pair, both stored in Redis
 * (`setRedisLoginSession`), and the refresh cookie on the response. Returns the access token.
 * Call it once per login, after the database transaction has committed. The transaction callback can be
 * re-run by the MongoDB driver, so a session created inside it would be created once per run, with its
 * earlier Redis keys and `Set-Cookie` headers left behind.
 *
 * `stamp` is the user's mark as the login transaction read it (`ensureLoginStamp`), taken from the last run of the callback.
 * Both session hashes carry it. Do not read the mark again here: a revoke that landed after the transaction read must
 * leave this session stamped with the older mark, dead at its first use.
 */
export async function issueLoginSession(ctx: IContextLogin, userId: Types.ObjectId, stamp: string): Promise<string> {
	const accessToken = generateAccessToken()
	const refreshToken = generateRefreshToken()
	const accTokenExp = accessTokenExpiry()

	await setRedisLoginSession(userId, { accessToken, accTokenExp, refreshToken, stamp })
	setLoginCookies(ctx, refreshToken)

	return accessToken
}
