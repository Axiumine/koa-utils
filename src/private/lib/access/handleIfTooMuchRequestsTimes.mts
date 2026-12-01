import { defaultVerifyEmailMailer, IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'

import { EMAIL_CHECK_LINK } from './Constants.mjs'
import deleteUserByEmail, { TDeleteUserByEmail } from './db/deleteUserByEmail.mjs'
import { notify } from './notify.mjs'

/**
 * Five wrong-hash attempts dispose of the pending account.
 *
 * Disposal runs through an injected writer so the guard can serve a model other than `UserBase`, and so the
 * *policy* is the caller's: hard delete, tombstone flag or nothing. See `createAbandonUser`. Under `'keep'`
 * the strike count keeps climbing past 5, so this branch repeats — which is the other reason the mail is
 * injected and the default binding is debounced.
 *
 * The mail is detached (`notify`) and the disposal is awaited, so the response time does not depend on the mail
 * provider. The writer is told why (`'strikes'`): the default ones then delete only a row that still has
 * those strikes when the write runs, not one re-armed or activated since this guard read it.
 */
export const createHandleIfTooMuchRequestsTimes = (deleteUserByEmailFn: TDeleteUserByEmail, mailer: IVerifyEmailMailer) =>
	async function handleIfTooMuchRequestsTimes(
		uEmail: string,
		requestTimes: number = 99 // but it is already handled
	) {
		if (requestTimes >= 5) {
			notify(() => mailer.tooMuchVerifyRequests(uEmail))

			await deleteUserByEmailFn(uEmail, 'strikes')

			throw new Error(EMAIL_CHECK_LINK)
		}
	}

/** Signature of the bound guard, for the modules that take it as a dependency. */
export type THandleIfTooMuchRequestsTimes = ReturnType<typeof createHandleIfTooMuchRequestsTimes>

/** `UserBase`-bound default — the behaviour every existing consumer already imports. */
export const handleIfTooMuchRequestsTimes: THandleIfTooMuchRequestsTimes = createHandleIfTooMuchRequestsTimes(
	deleteUserByEmail,
	defaultVerifyEmailMailer
)
