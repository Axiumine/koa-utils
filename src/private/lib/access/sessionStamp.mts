import { randomBytes } from 'node:crypto'

import { REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import { redisKeyPrefix } from '@private/lib/redisKeyPrefix.mjs'

/** A user id as the stamp helpers take it: an ObjectId (structurally) or its hexadecimal text. */
type TStampUserId = string | { toHexString(): string }

/**
 * Life of the per-user mark, in seconds: the refresh lifetime plus one day. Every login and every refresh renews it, so it
 * outlives every session issued under it (a session lives at most `REFRESH_TOKEN_EXPIRY` from its issue).
 */
export const STAMP_TTL_SECONDS = REFRESH_TOKEN_EXPIRY + 86400

/** How long a Redis call that runs inside a Mongo transaction, or after a commit, may stay pending. */
export const SESSION_STAMP_DEADLINE_MS = 3000

// The same shape `parseSessionUserId` accepts, but lower case only: the text is lower-cased first, so 'ABC...' and the
// ObjectId of the same bytes give one key. No `mongoose` import here: this file is reached from `lib/Redis/*`.
const USER_ID_HEX = /^[0-9a-f]{24}$/

/**
 * The Redis key of the user's mark: `<REDIS_KEY>stamp:<24 lower-case hex digits>`. `REDIS_KEY` is read at call time, as
 * the rest of the package does (`redisKeyPrefix`).
 *
 * @throws TypeError unless `userId` is an ObjectId or 24 hexadecimal digits, so a typo never revokes nothing silently
 * @throws Error when `REDIS_KEY` is unset, after the check of `userId`
 */
export function userStampKey(userId: TStampUserId): string {
	const hex = (typeof userId === 'string' ? userId : userId.toHexString()).toLowerCase()
	if (!USER_ID_HEX.test(hex)) {
		throw new TypeError('userId must be an ObjectId or a string of 24 hexadecimal digits')
	}

	return `${redisKeyPrefix()}stamp:${hex}`
}

/**
 * A fresh mark: `kind` followed by 32 random hex digits. `'s'` is a seed written at first login, `'r'` a revoke mark.
 * Always random, never a counter: a counter that restarted after a key loss would make revoked sessions valid again.
 */
export function newStamp(kind: 's' | 'r'): string {
	return kind + randomBytes(16).toString('hex')
}
