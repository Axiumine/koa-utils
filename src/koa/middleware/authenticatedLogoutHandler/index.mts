import { IContextLogout } from '@context/IContextLogout.mjs'
import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { isValidUuidV4 } from '@lib/isValidUuidV4.mjs'
import { clearRefreshCookies } from '@private/lib/clearRefreshCookies.mjs'
import { loadEnv } from '@private/lib/loadEnv.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'
import { refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import { verifyIntrospectionCode } from '@private/lib/verifyIntrospectionCode.mjs'
import { throwAlreadyDone } from '@throw/throwAlreadyDone.mjs'
import { throwPreconditionFailedNoAuthCookie } from '@throw/throwPreconditionFailedNoAuthCookie.mjs'
import Keygrip from 'keygrip'
import { Next } from 'koa'

import { verifySignedRefreshToken } from '../authenticatedAuthorizationHandler/verifySignedRefreshToken.mjs'

loadEnv()

const requireIntrospectionOrThrow = (header: IContextLogout['request']['header'], throwOnFail: () => never): true => {
	if (typeof header !== 'undefined' && verifyIntrospectionCode(header['x-introspectioncode'])) {
		return true
	}
	throw throwOnFail()
}

const extractBearerAccessToken = (authorization: string | undefined): string =>
	authorization?.startsWith('Bearer access:') && isValidUuidV4(authorization.slice('Bearer access:'.length))
		? authorization.replace('Bearer ', '')
		: ''

const logoutHandler = (keys: Keygrip) => async (ctx: IContextLogout, next: Next) => {
	/***************************
	 * CLIENT:
	 * - in authorization: ctx.request.header.authorization = Bearer ACCESS_TOKEN_HERE (optional)
	 * - in cookie: ctx.request.header.cookie = refresh_cookie=TOKEN_HERE
	 */
	let introspection = false

	// refresh
	const cookie = ctx.request.header?.cookie // refresh
	if (typeof cookie === 'undefined') {
		introspection = requireIntrospectionOrThrow(ctx.request.header, throwPreconditionFailedNoAuthCookie)
	}

	const authorization = ctx.request.header?.authorization // access, optional

	if (!introspection) {
		const refreshToken = verifySignedRefreshToken(ctx as unknown as IContextRefresh, keys)
		const prefix = redisKeyPrefix()
		const redRefreshSession = await redisClient.hGet(`${prefix}${refreshToken}`, 'id')
		if (redRefreshSession == null) {
			// The session is gone but the signed httpOnly cookie is still in the browser, and only a Set-Cookie
			// can remove it: expire it here, because the throw below stops the request before the logout mutation.
			clearRefreshCookies(ctx, refreshCookieMode())
			throw throwAlreadyDone()
		}
		// keep the other keys of ctx.state: earlier middleware (request id, locale, tracing) put them there.
		// A hand-built context may have no state at all (the handler used to create it): give it one.
		const maybeState: Partial<IContextLogout> = ctx
		maybeState.state ??= {} as IContextLogout['state']
		ctx.state.user = {
			refreshToken: refreshToken
		}

		// Access Token, optional: with no Authorization header extractBearerAccessToken answers '' and this is skipped
		// The 'Bearer access:' prefix must be checked before building the Redis key:
		// without this check the client controls the entire key and could reach refresh: entries.
		// The suffix is checked too: the prefix alone still leaves the rest of the key client-controlled.
		// Tokens with the wrong prefix, or a suffix that is not a v4 uuid, are ignored rather than
		// rejected: the access token remains optional here.
		const accessToken = extractBearerAccessToken(authorization)
		if (accessToken !== '') {
			const redAccessSession = await redisClient.hGet(`${prefix}${accessToken}`, 'id') // 'access:' already present
			if (redAccessSession != null) {
				ctx.state.user.accessToken = accessToken
			} // else no problem, session could be expired
		}
	} // else introspection
	return next() as Promise<unknown>
}

export const authenticatedLogoutHandler = (keys: Keygrip) => {
	// a bad REFRESH_COOKIE_HOST_PREFIX stops the app at start, not at the first logout
	refreshCookieMode()

	return logoutHandler(keys)
}
