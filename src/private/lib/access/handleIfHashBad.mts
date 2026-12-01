/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ dbHash: maybeHash }` */
import { defaultVerifyEmailMailer, IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import mongoose from 'mongoose'

import { EMAIL_CHECK_LINK } from './Constants.mjs'
import { incReqTimes, TIncReqTimes } from './db/incReqTimes.mjs'
import { notify } from './notify.mjs'
import { safeEqualSecret } from './safeEqualSecret.mjs'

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
 * The hash is compared in constant time through `safeEqualSecret`; an unset or empty `dbHash` never matches,
 * so a stored `''` is no secret a caller can supply by sending `''`.
 *
 * The strike counter is bumped through an injected writer so the guard can serve a model other than
 * `UserBase`: the counter path itself lives in the verify-email `paths` map the writer was built with.
 *
 * The warning mail goes through an injected mailer for the same reason plus one more — a constructed-in-place
 * SocketLabs client made this branch unreachable from an integration suite without sending for real. The
 * mail is detached (`notify`): the strike is written first and awaited, the send is not, so the response
 * time does not depend on the mail provider.
 */
export const createHandleIfHashBad = (incReqTimesFn: TIncReqTimes, mailer: IVerifyEmailMailer) =>
	async function handleIfHashBad({ uId, uEmail, hash, requestTimes = 0, dbHash }: IHandleIfHashBadArgs) {
		if (dbHash === '' || !safeEqualSecret(hash, dbHash)) {
			// hash failed
			await incReqTimesFn(uId)

			notify(() => mailer.wrongHash(uEmail, requestTimes + 1))
			throw new Error(EMAIL_CHECK_LINK)
		}
	}

/** Signature of the bound guard, for the modules that take it as a dependency. */
export type THandleIfHashBad = ReturnType<typeof createHandleIfHashBad>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const handleIfHashBad: THandleIfHashBad = createHandleIfHashBad(incReqTimes, defaultVerifyEmailMailer)
