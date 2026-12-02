import { defaultVerifyEmailMailer, IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'

import { EMAIL_CHECK_LINK } from './Constants.mjs'
import { notify } from './notify.mjs'

/**
 * The account carries the tombstone flag.
 *
 * Sends `accountDisabled`, not an `accountDeleted` of its own: `SocketLabsLib` has no such template, so a
 * deleted account is told it is disabled. That is the shipped copy, left as it is here on purpose — this is
 * the guard, not the place to invent a message.
 *
 * Like every other counter-less branch it mails on each request, which is why the mailer is injected and the
 * default one is debounced. See `createMailThrottle`. The send is detached (`notify`), so the response time
 * does not depend on the mail provider.
 */
export const createHandleIfAccountDeleted = (mailer: IVerifyEmailMailer) =>
	function handleIfAccountDeleted(email: string, deleted: boolean = false): Promise<void> {
		if (deleted) {
			notify(() => mailer.accountDisabled(email))
			return Promise.reject(new Error(EMAIL_CHECK_LINK))
		}
		return Promise.resolve()
	}

/** Signature of the bound guard, for the modules that take it as a dependency. */
export type THandleIfAccountDeleted = ReturnType<typeof createHandleIfAccountDeleted>

/** `UserBase`-bound default — the behaviour every existing consumer already imports, now debounced. */
export const handleIfAccountDeleted: THandleIfAccountDeleted = createHandleIfAccountDeleted(defaultVerifyEmailMailer)
