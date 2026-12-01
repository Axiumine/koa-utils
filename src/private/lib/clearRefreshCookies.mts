import { ICookies } from '@lib/ICookies.mjs'
import { refreshTokenOptions } from '@lib/tokenOptions.mjs'

import { REFRESH_COOKIE_HOST_NAME, REFRESH_COOKIE_NAME, type TRefreshCookieMode } from './refreshCookieMode.mjs'

/**
 * Expires the refresh cookie in the browser (`Set-Cookie` with an empty value; Koa adds the `.sig` cookie when the app has keys).
 * - `off`: `refresh_token` only, exactly one `cookies.set` call.
 * - `migrate` and `host`: both pairs, `__Host-refresh_token` first. A browser keeps whichever pair a past mode left, and
 *   a logout must remove both.
 *
 * Pass the mode that `refreshCookieMode()` answered before anything was written or swallowed, so a bad value is not lost.
 *
 * @param ctx anything with a Koa `cookies` jar
 * @param mode the mode that `refreshCookieMode()` answered
 */
export function clearRefreshCookies(ctx: { cookies: ICookies }, mode: TRefreshCookieMode): void {
	if (mode !== 'off') {
		ctx.cookies.set(REFRESH_COOKIE_HOST_NAME, '', refreshTokenOptions)
	}
	ctx.cookies.set(REFRESH_COOKIE_NAME, '', refreshTokenOptions)
}
