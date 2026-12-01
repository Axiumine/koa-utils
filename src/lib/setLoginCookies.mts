import { IContextLogin } from '@context/IContextLogin.mjs'
import { refreshTokenOptions } from '@lib/tokenOptions.mjs'
import { REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import { carriesHostPair } from '@private/lib/readCookiePair.mjs'
import { REFRESH_COOKIE_HOST_NAME, REFRESH_COOKIE_NAME, refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'

/**
 * Sets the refresh cookie on the response of a login or a refresh. The name follows `REFRESH_COOKIE_HOST_PREFIX`
 * (`refreshCookieMode()`, read at each call):
 * - unset, empty or `false`: `refresh_token`, one `cookies.set` call.
 * - `true`: `__Host-refresh_token`, and the old `refresh_token` pair expired.
 * - `migrate`: `__Host-refresh_token`, and the old pair. When the request carries a complete `__Host-refresh_token` pair
 *   (only the host itself can have set it, so this browser and this proxy handle the new name), the old pair is expired.
 *   Otherwise the old pair is set too, with the same value, so a browser or a proxy rule that drops the new cookie leaves the
 *   user where they are today. A context with no request header counts as not proven.
 *
 * @param ctx the Koa context: `cookies`, and `request.header.cookie` when there is one
 * @param refreshToken the refresh token, the value of the cookie
 * @throws Error that names `REFRESH_COOKIE_HOST_PREFIX` when it holds an unknown value
 */
export function setLoginCookies(ctx: IContextLogin, refreshToken: string) {
	const mode = refreshCookieMode()
	const options = {
		...refreshTokenOptions,
		maxAge: REFRESH_TOKEN_EXPIRY * 1000 // maxAge is in milliseconds
	}
	if (mode === 'off') {
		ctx.cookies.set(REFRESH_COOKIE_NAME, refreshToken, options)
		return
	}

	ctx.cookies.set(REFRESH_COOKIE_HOST_NAME, refreshToken, options)
	if (mode === 'host' || carriesHostPair(ctx.request?.header?.cookie)) {
		ctx.cookies.set(REFRESH_COOKIE_NAME, '', refreshTokenOptions)
	} else {
		ctx.cookies.set(REFRESH_COOKIE_NAME, refreshToken, options)
	}
	// if remember me, generate ?
}
