import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { defaultVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import { checkEmailLen } from '@lib/checkEmailLen.mjs'
import { checkPwdLen } from '@lib/checkPwdLen.mjs'
import { registerNewUser } from '@lib/db/registerNewUser.mjs'
import { userExist } from '@lib/db/userExist.mjs'
import { tryCatchRethrow } from '@lib/tryCatchRethrow.mjs'
import { checkEmailSyntax } from '@private/lib/checkEmailSyntax.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { throwConflictError } from '@throw/throwConflictError.mjs'
import { GraphQLBoolean, GraphQLError, GraphQLNonNull, GraphQLString } from 'graphql'
import mongoose from 'mongoose'

/** Arguments accepted by the `signUp` mutation. Exported so a consumer re-exporting the bound mutation can name its type. */
export interface ISignUpArgs {
	email: string
	password: string
}

/**
 * Mail the activation link of an account that has just been committed.
 *
 * A failed send does not undo the sign-up: it is reported to Sentry and `signUp` still answers `true`. Both
 * ways it can fail are covered: the send resolves `false` (what `SocketLabsLib` does on a transport failure,
 * after reporting the rejection itself) or it rejects (an unusable `APP_DOMAIN`, a throwing client). What a failed
 * mail should do to the account is not decided yet, so nothing here rolls the row back or raises an error.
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

		const session = await mongoose.startSession()
		// Stryker disable next-line BooleanLiteral: uExist is assigned from userExist() at the top of the transaction callback before its only read, so the initial value is never observed
		let uExist = false
		// Filled by the transaction callback. A property of an object, not a `let`: the type stays `string | undefined`
		// after the callback, where a closure-assigned `let` would be narrowed to its initial `undefined`.
		const created: { hash?: string } = {}
		try {
			await session.withTransaction(async () => {
				/********************************************
				 * First, search if the user does not exist
				 */
				uExist = await userExist(uEmail, session)
				if (uExist) {
					// Debounced per address, process-wide: signUp is unauthenticated, so an unthrottled notice here
					// lets anyone make the platform mail the owner of a registered address once per request.
					await defaultVerifyEmailMailer.emailAlreadyValid(uEmail)
					throw throwConflictError()
				}

				/*********************************************
				 * ok, new user. create user obj for DB. generate hash password
				 */
				created.hash = await registerNewUser(uEmail, password, session)
			})
		} catch (e: unknown) {
			tryCatchRethrow(e as GraphQLError | Error)
		} finally {
			await session.endSession()
		}

		/************************************
		 * send email
		 *
		 * Reached only after the transaction committed: tryCatchRethrow above always throws. Not inside the
		 * callback, which the driver re-runs on a transient commit error: there a retry mailed the user a second
		 * link with a new hash, and only the last one was valid. `created.hash` is the hash of the run that committed.
		 * Awaited, as before: the response still waits for the send, and a failure is reported inside the helper.
		 */
		if (created.hash !== undefined) {
			await mailActivationLink(uEmail, created.hash)
		}

		return true
	}
}
