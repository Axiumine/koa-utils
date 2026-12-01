import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { optionalNotice } from '@private/lib/access/optionalNotice.mjs'

import { createMailThrottle, TMailThrottle } from './createMailThrottle.mjs'

/**
 * Every notification the email-verification chain sends.
 *
 * Each guard used to construct its own `SocketLabsLib` inline, which made no branch of the chain drivable
 * from an integration suite: with real credentials in `.env` the only two paths reachable without mailing
 * a real person were "address not found" and the bad-DB guard. Everything else was unit-tests-with-mocks
 * only — including the success path, since `enableEmailAccess` sent the welcome mail itself.
 *
 * Structural, not nominal: any object carrying the six required methods satisfies it, `SocketLabsLib` included.
 * `sendWelcome` is the only one not reachable unauthenticated, and the only one the debounce leaves alone.
 *
 * `registrationPending`, `wrongHashNotice` and `emailChangeRequestTooOld` are optional, so a mailer written before they existed
 * still satisfies the interface. A caller that wants one uses the older method when the mailer has no such member. See each member.
 */
export interface IVerifyEmailMailer {
	/** The address is already verified. No counter guards this branch — see {@link createMailThrottle}. */
	emailAlreadyValid(email: string): Promise<unknown>
	/** The hash in the link does not match the stored one. `times` is the strike this attempt makes. */
	wrongHash(email: string, times: number): Promise<unknown>
	/**
	 * The strike counter reached 5. No guard of the package calls it any more: a wrong hash is counted but never disposes of a
	 * registration. It stays so that a mailer written against 11.x still satisfies the interface.
	 */
	tooMuchVerifyRequests(email: string): Promise<unknown>
	/** The link is older than the 3-day window. */
	hashReqTooOld(email: string): Promise<unknown>
	/** The account is disabled — or deleted: there is no `accountDeleted` template, so both guards send this one. */
	accountDisabled(email: string): Promise<unknown>
	/** The account has just been activated through the activation link. Success path only, so never debounced. */
	sendWelcome(email: string): Promise<unknown>
	/**
	 * Optional. Somebody tried to sign up with an address that is registered but not confirmed yet: tells its owner that the
	 * password reset of the site finishes the registration. `signUp` sends it, after its transaction, in place of
	 * `emailAlreadyValid`, which is also what it sends when the mailer has no such member.
	 */
	registrationPending?: (email: string) => Promise<unknown>
	/**
	 * Optional. The hash in the link does not match the stored one, said without a count of attempts left. The
	 * activation route and the email-change flow send it, in place of `wrongHash`, while the strike is at most 5, and use `wrongHash`
	 * when the mailer has no such member.
	 */
	wrongHashNotice?: (email: string) => Promise<unknown>
	/**
	 * Optional. The link to confirm a change of email is older than 3 days: the address on the account has not changed, and the
	 * way on is to ask for the change again. The email-change flow sends it, in place of `hashReqTooOld`, which speaks of an
	 * activation link and of registering again, and uses `hashReqTooOld` when the mailer has no such member.
	 */
	emailChangeRequestTooOld?: (email: string) => Promise<unknown>
}

/**
 * SocketLabs, constructed per call exactly as the guards did inline.
 *
 * Per call rather than once at module load because the constructor reads `process.env` (server id, API key,
 * platform name, domain, sender) and builds a client from it — hoisting that to import time would pin
 * whatever the environment held when the module was first resolved.
 */
export const socketLabsVerifyEmailMailer: IVerifyEmailMailer = {
	emailAlreadyValid: (email) => new SocketLabsLib().emailAlreadyValid(email),
	wrongHash: (email, times) => new SocketLabsLib().wrongHash(email, times),
	tooMuchVerifyRequests: (email) => new SocketLabsLib().tooMuchVerifyRequests(email),
	hashReqTooOld: (email) => new SocketLabsLib().hashReqTooOld(email),
	accountDisabled: (email) => new SocketLabsLib().accountDisabled(email),
	sendWelcome: (email) => new SocketLabsLib().sendWelcome(email),
	registrationPending: (email) => new SocketLabsLib().registrationPending(email),
	wrongHashNotice: (email) => new SocketLabsLib().wrongHashNotice(email),
	emailChangeRequestTooOld: (email) => new SocketLabsLib().emailChangeRequestTooOld(email)
}

/**
 * Wrap a mailer so each guard notification is asked of `throttle` first, keyed `<method>:<address>`, the
 * address lower-cased and trimmed for the key only (the mail still goes to the address as given). Mongo matches
 * case-sensitively, but a caller can spell one address many ways, and with the raw spelling in the key every
 * variant got its own window and its own mail: the 15-minute limit held for one spelling only.
 *
 * A dropped send resolves `undefined` and is invisible to the caller: the guard still throws, so the
 * request still gets the same redirect it always did. Only the mail is suppressed.
 *
 * The three optional notices (`registrationPending`, `wrongHashNotice`, `emailChangeRequestTooOld`) are debounced under their own
 * keys, and the result has them only when the wrapped mailer does: a throttled mailer without them still lets the caller fall back to the older
 * method, and that one is debounced under its own key as before. Whether a notice is offered is read once, when the wrapper is
 * built; the member that runs is read when the notice is sent, so one replaced on the wrapped mailer afterwards is the one called,
 * and one removed afterwards resolves `undefined`.
 *
 * `sendWelcome` passes straight through. It fires once, on the success path, at the moment the account is
 * activated — debouncing it could silently swallow the welcome mail of an address that re-registered
 * inside the window. A second unauthenticated request for the same link does not reach it twice: the
 * activation write is conditional on the row still being unverified, and one that lost that race sends nothing.
 */
export const throttleMailer = (mailer: IVerifyEmailMailer, throttle: TMailThrottle): IVerifyEmailMailer => {
	const gated = async (kind: string, email: string, deliver: () => Promise<unknown> | undefined): Promise<unknown> =>
		(await throttle(`${kind}:${email.toLowerCase().trim()}`)) ? deliver() : undefined

	// Whether a notice is offered is decided once, here, from what the wrapped mailer has now. Which function is called is
	// decided when the notice is sent: the member is read inside the gated callback, so one added, replaced or removed on the
	// wrapped mailer meanwhile is the one that runs (a removed one resolves `undefined`, like a suppressed send).
	const offersRegistrationPending = optionalNotice(mailer, (m) => m.registrationPending) !== undefined
	const offersWrongHashNotice = optionalNotice(mailer, (m) => m.wrongHashNotice) !== undefined
	const offersEmailChangeRequestTooOld = optionalNotice(mailer, (m) => m.emailChangeRequestTooOld) !== undefined

	return {
		emailAlreadyValid: (email) => gated('emailAlreadyValid', email, () => mailer.emailAlreadyValid(email)),
		wrongHash: (email, times) => gated('wrongHash', email, () => mailer.wrongHash(email, times)),
		tooMuchVerifyRequests: (email) => gated('tooMuchVerifyRequests', email, () => mailer.tooMuchVerifyRequests(email)),
		hashReqTooOld: (email) => gated('hashReqTooOld', email, () => mailer.hashReqTooOld(email)),
		accountDisabled: (email) => gated('accountDisabled', email, () => mailer.accountDisabled(email)),
		sendWelcome: (email) => mailer.sendWelcome(email),
		...(offersRegistrationPending
			? {
					registrationPending: (email: string) =>
						gated('registrationPending', email, () => optionalNotice(mailer, (m) => m.registrationPending)?.(email))
				}
			: {}),
		...(offersWrongHashNotice
			? {
					wrongHashNotice: (email: string) =>
						gated('wrongHashNotice', email, () => optionalNotice(mailer, (m) => m.wrongHashNotice)?.(email))
				}
			: {}),
		...(offersEmailChangeRequestTooOld
			? {
					emailChangeRequestTooOld: (email: string) =>
						gated('emailChangeRequestTooOld', email, () => optionalNotice(mailer, (m) => m.emailChangeRequestTooOld)?.(email))
				}
			: {})
	}
}

/**
 * What the `UserBase`-bound guard exports mail through: SocketLabs, debounced on the default window.
 *
 * One shared throttle for the whole process, because these bindings are one shared chain — the
 * `routerVerifyEmail` export every existing consumer imports. `createVerifyEmailFlow` does not use this
 * value; it builds its own mailer and its own throttle per flow.
 */
export const defaultVerifyEmailMailer: IVerifyEmailMailer = throttleMailer(socketLabsVerifyEmailMailer, createMailThrottle())
