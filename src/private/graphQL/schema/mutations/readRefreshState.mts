import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { throwRefreshTokenRequired } from '@throw/throwRefreshTokenRequired.mjs'

/**
 * What the `refresh` resolver needs from `ctx.state.user`, or the 499 of a missing refresh session. Fail closed: refresh needs
 * the refresh session key, the user id and the stamp. Of this package's middleware only `authenticatedAuthorizationHandler`
 * sets all three, after the signed cookie and the Redis lookup: `authenticatedResourceHandler` sets the id but no
 * `refreshToken`, `authenticatedLogoutHandler` the `refreshToken` but no id. Anything else came through another guard (or
 * none) and must not mint a 90-day session. A `stamp` that is missing or empty gets the same 499: a successor without a stamp
 * would be a legacy session, valid again after a revoke.
 *
 * @param ctx the Koa context of the refresh request
 * @returns the key of the session being rotated, the user id as text, and the stamp the successor inherits
 */
export function readRefreshState(ctx: IContextRefresh): { oldRefresh: string; userId: string; stamp: string } {
	const stateUser = ctx.state.user as Partial<IContextRefresh['state']['user']> | undefined
	const oldRefresh = stateUser?.refreshToken
	const id = stateUser?.id
	const stamp = stateUser?.stamp
	if (typeof oldRefresh !== 'string' || oldRefresh === '' || id == null || typeof stamp !== 'string' || stamp === '') {
		throw throwRefreshTokenRequired()
	}

	return { oldRefresh, userId: id.toString(), stamp }
}
