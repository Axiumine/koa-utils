/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ dbHash: maybeHash }` */
import { defaultVerifyEmailMailer, IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import mongoose from 'mongoose'

import { EMAIL_CHECK_LINK, MAX_WRONG_HASH_MAILS } from './Constants.mjs'
import { incReqTimes, TIncReqTimes } from './db/incReqTimes.mjs'
import { matchesStoredToken, prepareToken } from './matchesStoredToken.mjs'
import { notify } from './notify.mjs'
import { optionalNotice } from './optionalNotice.mjs'

interface IHandleIfHashBadArgs {
	uId: mongoose.Types.ObjectId
	uEmail: string
	hash: string
	requestTimes?: number | undefined // but the check is already performed
	dbHash?: string | undefined
}

/**
 * The hash in the activation url is wrong.
 *
 * The hash is compared in constant time through `matchesStoredToken`. `dbHash` is what is stored: the digest of the
 * token (`tokenDigest`), or a raw 50-character token from before the upgrade. The submitted hash is never compared with
 * a stored digest as it stands, so submitting the stored digest itself fails. An unset, empty or oddly shaped `dbHash`
 * never matches, so a stored `''` is no secret a caller can supply by sending `''`. A submitted hash that is not a string
 * is struck like any wrong hash (this guard owns that case, `prepareToken` would throw on it).
 *
 * The strike counter is bumped through an injected writer so the guard can serve a model other than
 * `UserBase`: the counter path itself lives in the verify-email `paths` map the writer was built with. The count only
 * measures; no number of wrong hashes locks the account or disposes of the registration, because the hash has 250 random
 * bits and a counter that deleted a pending sign-up let anybody who knows the address delete it with five requests.
 *
 * The warning mail goes through an injected mailer for the same reason plus one more — a constructed-in-place
 * SocketLabs client made this branch unreachable from an integration suite without sending for real. It is sent only
 * while this attempt's strike is at most `MAX_WRONG_HASH_MAILS` (5), as the email-change flow does: the optional
 * `wrongHashNotice`, which counts nothing down, or `wrongHash(email, strike)` when the mailer has no such member. The
 * mail is detached (`notify`): the strike is written first and awaited, the send is not, so the response time does not
 * depend on the mail provider.
 */
export const createHandleIfHashBad = (incReqTimesFn: TIncReqTimes, mailer: IVerifyEmailMailer) =>
	async function handleIfHashBad({ uId, uEmail, hash, requestTimes = 0, dbHash }: IHandleIfHashBadArgs) {
		// A value that is not a string (a consumer's direct call; GraphQL types it `String!`) is a wrong hash, struck like any
		// other, as it was before tokens were stored as digests: `prepareToken` would throw a TypeError for it, a 500.
		if (typeof hash !== 'string' || !matchesStoredToken(prepareToken(hash), dbHash)) {
			// hash failed
			await incReqTimesFn(uId)

			const strike = requestTimes + 1
			if (strike <= MAX_WRONG_HASH_MAILS) {
				const wrongHashNotice = optionalNotice(mailer, (m) => m.wrongHashNotice)
				notify(() => (wrongHashNotice === undefined ? mailer.wrongHash(uEmail, strike) : wrongHashNotice(uEmail)))
			}
			throw new Error(EMAIL_CHECK_LINK)
		}
	}

/** Signature of the bound guard, for the modules that take it as a dependency. */
export type THandleIfHashBad = ReturnType<typeof createHandleIfHashBad>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const handleIfHashBad: THandleIfHashBad = createHandleIfHashBad(incReqTimes, defaultVerifyEmailMailer)
