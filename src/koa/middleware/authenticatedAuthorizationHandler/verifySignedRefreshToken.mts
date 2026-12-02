import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { readRefreshCookiePair } from '@private/lib/readCookiePair.mjs'
import { refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import { throwPreconditionFailedNoAuthCookie } from '@throw/throwPreconditionFailedNoAuthCookie.mjs'
import { throwRefreshTokenRequired } from '@throw/throwRefreshTokenRequired.mjs'
import { throwRefreshTokenSignatureRequired } from '@throw/throwRefreshTokenSignatureRequired.mjs'
import { throwUnauthorizedError } from '@throw/throwUnauthorizedError.mjs'
import Keygrip from 'keygrip'

export function verifySignedRefreshToken(ctx: IContextRefresh, keys: Keygrip): string {
	// @todo must check the cookie or the header or both, and what to do if one of the two is missing ??

	// REFRESH_COOKIE_HOST_PREFIX picks the pair that is read: `refresh_token` when it is off, `__Host-refresh_token` when it is
	// `true`, the `__Host-` pair when it is complete and `refresh_token` if not when it is `migrate`. Read it now, at each call
	// and never kept (see refreshCookieMode): a bad value is an error here, not a request that looks like a missing cookie.
	const mode = refreshCookieMode()
	const cookieHeader = ctx.request.header?.cookie

	if (cookieHeader === undefined) {
		throw throwPreconditionFailedNoAuthCookie()
	}

	// A browser can hold two cookies of one name (a sibling subdomain can plant one for the parent domain, or an old one
	// outlives a change of path). The last one used to win, so a planted pair could replace the real one. The request is
	// refused before the signature is looked at: the server cannot tell which of the two is the real one.
	// Only the picked pair is looked at, and the signature was made under its name.
	const { name, token: refreshToken, signature, tokenCount, signatureCount } = readRefreshCookiePair(cookieHeader, mode)
	if (tokenCount > 1 || signatureCount > 1) {
		throw throwUnauthorizedError('Duplicate Refresh Cookie')
	}
	/**
	 * 'refresh_token=27119032-9043-4a9f-bd4c-9d06fd576290; refresh_token.sig=P1gZO6-49xVEMkiMqkOjJ2Cxaf3mQb18GaflDsjibuv4fFWYIOzcW26didnVJ1aridyY40CFzDtufzI6zI8jkQ'
	 */
	if (!refreshToken) {
		throw throwRefreshTokenRequired()
	}
	if (!signature) {
		throw throwRefreshTokenSignatureRequired()
	}

	// Verify signature
	// Verify signature with Keygrip
	const index = keys.index(`${name}=${refreshToken}`, signature)

	if (index === -1) {
		// Signature invalid
		throw throwUnauthorizedError('Invalid Refresh Cookie signature')
	}

	return `refresh:${refreshToken}`
}
