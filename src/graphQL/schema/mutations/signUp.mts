import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { defaultVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import { checkEmailLen } from '@lib/checkEmailLen.mjs'
import { checkPwdLen } from '@lib/checkPwdLen.mjs'
import { registerNewUser } from '@lib/db/registerNewUser.mjs'
import { tryCatchRethrow } from '@lib/tryCatchRethrow.mjs'
import { isAppLinkBaseUsable } from '@private/email/appLinkBase.mjs'
import { readSignUpState } from '@private/graphQL/schema/mutations/readSignUpState.mjs'
import { optionalNotice } from '@private/lib/access/optionalNotice.mjs'
import { checkEmailSyntax } from '@private/lib/checkEmailSyntax.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwConflictError } from '@throw/throwConflictError.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import { GraphQLBoolean, GraphQLError, GraphQLNonNull, GraphQLString } from 'graphql'
import mongoose from 'mongoose'

/** Arguments accepted by the `signUp` mutation. Exported so a consumer re-exporting the bound mutation can name its type. */
export interface ISignUpArgs {
	email: string
	password: string
}

/** Which notice an address that is already registered gets: `'confirmed'` is the "already valid" one, `'pending'` the "not confirmed yet" one. */
type TNotice = 'confirmed' | 'pending'

/** What the transaction callback decided: the address is taken (notice to send, then 409), or a row was created (hash to mail). */
type TOutcome = { kind: 'taken'; notice: TNotice } | { kind: 'created'; hash: string }

/**
 * Refuse a sign-up whose mail could never be built, before anything is written.
 *
 * The activation mail is built on `APP_DOMAIN`, and a value that is not an absolute `http:` / `https:` URL makes every send
 * fail after the row is committed: an account nobody can activate. Checking it here costs one URL parse, before the session
 * starts and before the password is hashed, and leaves no row. The Sentry text is fixed and carries no value: the value can
 * hold credentials, which is one of the reasons it is refused.
 */
function refuseUnusableLinkBase(): void {
	if (!isAppLinkBaseUsable()) {
		Sentry.captureMessage('[signUp] APP_DOMAIN is not an absolute http(s) URL: sign-up refused before any write', 'error')
		throw throwInternalError()
	}
}

/**
 * Mail the activation link of an account that has just been committed.
 *
 * A failed send does not undo the sign-up: it is reported to Sentry and `signUp` still answers `true`. Both
 * ways it can fail are covered: the send resolves `false` (what `SocketLabsLib` does on a transport failure,
 * after reporting the rejection itself) or it rejects (a throwing client). An unusable `APP_DOMAIN` is not one of them: it is
 * refused before the write. The way back for a user whose mail never came is the password reset of the site, which
 * confirms the address too, so nothing here rolls the row back or raises an error.
 */
async function mailActivationLink(email: string, hash: string): Promise<void> {
	try {
		const sent = await new SocketLabsLib().sendEmailVerify(email, hash)
		if (!sent) {
			Sentry.captureMessage('[signUp] verification mail not sent', 'error')
		}
	} catch (e: unknown) {
		Sentry.captureException(e)
	}
}

/**
 * Send the notice an already registered address gets, after the transaction has ended.
 *
 * The mailer is the default one, debounced per address, per notice, in the memory of the process. A mailer that has no
 * `registrationPending` gets the older "already valid" notice instead. A failure goes to Sentry and nowhere else: the caller
 * throws the 409 whatever happens here, because a 500 for an address that exists would tell it from one that does not.
 */
async function mailNotice(email: string, notice: TNotice): Promise<void> {
	try {
		const pending = notice === 'pending' ? optionalNotice(defaultVerifyEmailMailer, (m) => m.registrationPending) : undefined
		await (pending ?? ((to: string) => defaultVerifyEmailMailer.emailAlreadyValid(to)))(email)
	} catch (e: unknown) {
		Sentry.captureException(e)
	}
}

export const signUp = {
	description: 'Sign Up',
	type: new GraphQLNonNull(GraphQLBoolean),
	args: {
		email: { type: new GraphQLNonNull(GraphQLString) },
		password: { type: new GraphQLNonNull(GraphQLString) }
	},
	async resolve(_: unknown, args: ISignUpArgs) {
		const { email, password } = args

		const uEmail = email.toLowerCase().trim()
		checkEmailLen(uEmail)
		checkEmailSyntax(uEmail)
		checkPwdLen(password)
		refuseUnusableLinkBase()

		const session = await mongoose.startSession()
		// Filled by the transaction callback. A property of an object, not a `let`: the type stays `TOutcome | undefined` after
		// the callback, where a closure-assigned `let` would be narrowed to its initial `undefined`. One slot, assigned on every
		// path of the callback before it returns: the driver runs the callback again after a write conflict or a transient commit
		// error, and a run overwrites whatever an earlier run left, so nothing of a run that rolled back is mailed or answered.
		const attempt: { outcome: TOutcome | undefined } = { outcome: undefined }
		try {
			await session.withTransaction(async () => {
				/********************************************
				 * First, search if the user does not exist
				 */
				const existing = await readSignUpState(uEmail, session)
				if (existing !== null) {
					// The address is taken: nothing is written, whatever the row is. The callback records which notice to send and
					// returns, so that the notice goes out after the transaction and the 409 follows it. A confirmed or locked row
					// (valid, disabled or deleted truthy) gets the "already valid" notice; only a plain unconfirmed row is told
					// the way to finish, through the password reset. Flags are read raw, like every other reader of them.
					attempt.outcome = {
						kind: 'taken',
						notice: existing.valid || existing.disabled || existing.deleted ? 'confirmed' : 'pending'
					}
					return
				}

				/*********************************************
				 * ok, new user. create user obj for DB. generate hash password
				 */
				attempt.outcome = { kind: 'created', hash: await registerNewUser(uEmail, password, session) }
			})
		} catch (e: unknown) {
			tryCatchRethrow(e as GraphQLError | Error)
		} finally {
			await session.endSession()
		}

		const { outcome } = attempt

		/************************************
		 * Notice and 409 for an address that is taken
		 *
		 * Reached only after the transaction ended and the session was closed (`tryCatchRethrow` above always throws), so a
		 * slow provider holds no session. The 409 answers every taken address alike, confirmed or not.
		 */
		if (outcome?.kind === 'taken') {
			await mailNotice(uEmail, outcome.notice)
			throw throwConflictError()
		}

		/************************************
		 * send email
		 *
		 * Reached only after the transaction committed. Not inside the callback, which the driver re-runs on a transient commit
		 * error: there a retry mailed the user a second link with a new hash, and only the last one was valid. `outcome.hash` is
		 * the hash of the run that committed. Awaited, as before: the response still waits for the send, and a failure is
		 * reported inside the helper.
		 */
		if (outcome?.kind === 'created') {
			await mailActivationLink(uEmail, outcome.hash)
		}

		return true
	}
}
