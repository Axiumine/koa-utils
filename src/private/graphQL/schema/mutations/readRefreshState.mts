import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { throwRefreshTokenRequired } from '@throw/throwRefreshTokenRequired.mjs'

// The shape `parseSessionUserId` and `userStampKey` accept, on lower-cased text. Written out here, with no `mongoose` import:
// `refresh` must not pull `mongoose` into its runtime reach (`peer-reach.json`).
const USER_ID_HEX = /^[0-9a-f]{24}$/

// The text of a user id, read structurally: a string as it is, an ObjectId (or anything with a `toHexString` method) by that
// method. `toString` is never called: an object may throw from it, or answer an object.
function userIdText(id: unknown): unknown {
	if (typeof id === 'object' && id !== null && 'toHexString' in id && typeof id.toHexString === 'function') {
		return (id as { toHexString(): unknown }).toHexString()
	}

	return id
}

// The user id as 24 lower-case hex digits, or `undefined` for anything that is not one.
function userIdHex(id: unknown): string | undefined {
	const text = userIdText(id)
	if (typeof text !== 'string') {
		return undefined
	}

	const hex = text.toLowerCase()
	return USER_ID_HEX.test(hex) ? hex : undefined
}

/**
 * What the `refresh` resolver needs from `ctx.state.user`, or the 499 of a missing refresh session. Fail closed: refresh needs
 * the refresh session key, the user id and the stamp. Of this package's middleware only `authenticatedAuthorizationHandler`
 * sets all three, after the signed cookie and the Redis lookup: `authenticatedResourceHandler` sets the id but no
 * `refreshToken`, `authenticatedLogoutHandler` the `refreshToken` but no id. Anything else came through another guard (or
 * none) and must not mint a 90-day session. A `stamp` that is missing or empty gets the same 499: a successor without a stamp
 * would be a legacy session, valid again after a revoke.
 *
 * The id must be an ObjectId (anything with a `toHexString` method) or a string, and its text must be exactly 24 hexadecimal
 * digits, any case. Anything else gets the same 499, before anything is written: the package's own guards answer 498 at the
 * first use of a session whose id is not 24 hex digits, so such a session could never work behind them. The returned `userId`
 * is that text in lower case, and `refresh` writes it into both new hashes.
 *
 * @param ctx the Koa context of the refresh request
 * @returns the key of the session being rotated, the user id as 24 lower-case hex digits, and the stamp the successor inherits
 */
export function readRefreshState(ctx: IContextRefresh): { oldRefresh: string; userId: string; stamp: string } {
	const stateUser = ctx.state.user as Partial<IContextRefresh['state']['user']> | undefined
	const oldRefresh = stateUser?.refreshToken
	const userId = userIdHex(stateUser?.id)
	const stamp = stateUser?.stamp
	if (typeof oldRefresh !== 'string' || oldRefresh === '' || userId === undefined || typeof stamp !== 'string' || stamp === '') {
		throw throwRefreshTokenRequired()
	}

	return { oldRefresh, userId, stamp }
}
