import type { IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'

/** A notice as a mailer offers it: the address in, the send out. */
type TNotice = (email: string) => Promise<unknown>

/**
 * The optional notice that `pick` selects from `mailer` (`(m) => m.wrongHashNotice`), as a function bound to the mailer, or
 * `undefined` when the mailer has none.
 *
 * A mailer written before a notice existed does not have it, and every caller then falls back to the older method the notice
 * replaces. The notice is called on `mailer`, so a mailer built as a class whose methods read `this` keeps working. The
 * member is read when this function runs, so a caller that asks on every call sees a member added or removed meanwhile.
 */
export function optionalNotice(
	mailer: IVerifyEmailMailer,
	pick: (m: IVerifyEmailMailer) => TNotice | undefined
): TNotice | undefined {
	const notice = pick(mailer)
	return notice === undefined ? undefined : (email) => notice.call(mailer, email)
}
