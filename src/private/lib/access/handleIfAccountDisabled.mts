import { defaultVerifyEmailMailer, IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'

import { EMAIL_CHECK_LINK } from './Constants.mjs'
import { notify } from './notify.mjs'

/**
 * The account carries the lockout flag.
 *
 * Byte-identical to `handleIfAccountDeleted` apart from the flag it reads, because there is only one
 * template for both states. Kept as two guards so the chain reads as the two distinct conditions it checks.
 *
 * Counter-less like the rest, so the mailer is injected and the default one is debounced. See
 * `createMailThrottle`. The send is detached (`notify`), so the response time does not depend on the mail
 * provider.
 */
export const createHandleIfAccountDisabled = (mailer: IVerifyEmailMailer) =>
	function handleIfAccountDisabled(email: string, disabled: boolean = false): Promise<void> {
		if (disabled) {
			notify(() => mailer.accountDisabled(email))
			return Promise.reject(new Error(EMAIL_CHECK_LINK))
		}
		return Promise.resolve()
	}

/** Signature of the bound guard, for the modules that take it as a dependency. */
export type THandleIfAccountDisabled = ReturnType<typeof createHandleIfAccountDisabled>

/** `UserBase`-bound default — the behaviour every existing consumer already imports, now debounced. */
export const handleIfAccountDisabled: THandleIfAccountDisabled = createHandleIfAccountDisabled(defaultVerifyEmailMailer)
