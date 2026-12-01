import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import type { TRevokeSessions } from '@lib/access/accessPaths.mjs'
import { checkEmailLen } from '@lib/checkEmailLen.mjs'
import { checkPwdLen } from '@lib/checkPwdLen.mjs'
import { tryCatchRethrow } from '@lib/tryCatchRethrow.mjs'
import { applyPasswordReset } from '@private/lib/access/applyPasswordReset.mjs'
import { getResetPwd, TGetResetPwd } from '@private/lib/access/db/getResetPwd.mjs'
import removeResetReq, { TRemoveResetReq } from '@private/lib/access/db/removeResetReq.mjs'
import updatePasswordDb, { TUpdatePasswordDb } from '@private/lib/access/db/updatePasswordDb.mjs'
import { defaultRevokeSessions } from '@private/lib/access/defaultRevokeSessions.mjs'
import { revokeAfterCommit } from '@private/lib/access/revokeSessionsStep.mjs'
import * as Sentry from '@private/lib/sentry.mjs'
import { GraphQLBoolean, GraphQLError, GraphQLNonNull, GraphQLString } from 'graphql'
import mongoose, { Types } from 'mongoose'

/** Arguments accepted by the `updatePassword` mutation. Exported so a consumer re-exporting the bound mutation can name its type. */
export interface IUpdatePasswordArgs {
	email: string
	hash: string
	password: string
}

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ revokeSessions: maybeRevoke }` */
/** Readers and writers the resolver needs, all bound to the same model + paths by the caller. */
export interface IUpdatePasswordDeps {
	getResetPwd: TGetResetPwd
	updatePasswordDb: TUpdatePasswordDb
	removeResetReq: TRemoveResetReq
	/**
	 * Ends the sessions of the account whose password was reset. Omitted: the package default (`revokeUserSessions`, a no-op
	 * with a warning when the `redis` peer is not installed). `false`: none. A function: yours, called with the account `_id`.
	 *
	 * It runs at least twice per reset (inside the transaction, where a rejection aborts the reset, and again after the commit,
	 * where a rejection only goes to Sentry), and once more for every re-run of the transaction callback. Make it idempotent
	 * and fast: each call is cut off after 3 seconds.
	 */
	revokeSessions?: TRevokeSessions | false | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/**
 * Change the password of an account holding a valid, unexpired reset hash.
 *
 * The collection and field layout live entirely in the injected reader/writers, so the same resolver
 * serves any account model. In particular the cleanup unsets whatever `resetClear` names, which is not
 * necessarily the two leaf paths this resolver reads — see `removeResetReq`.
 *
 * A committed reset ends every session of the account (`deps.revokeSessions`). The first revoke is the last step inside the
 * transaction: if it fails, the reset is aborted, the password is unchanged and the link stays valid. The second revoke runs
 * after the commit, before the confirmation mail; if it fails, the failure goes to Sentry and the answer is still `true`.
 */
export const createUpdatePasswordMutation = (deps: IUpdatePasswordDeps) => {
	return {
		description: "changes the user's password",
		type: new GraphQLNonNull(GraphQLBoolean),
		args: {
			email: { type: new GraphQLNonNull(GraphQLString) },
			hash: { type: new GraphQLNonNull(GraphQLString) },
			password: { type: new GraphQLNonNull(GraphQLString) }
		},
		async resolve(_: unknown, args: IUpdatePasswordArgs) {
			const { email, hash, password } = args

			const uEmail = email.trim().toLowerCase()
			checkEmailLen(uEmail)
			checkPwdLen(password)

			// read at call time: a member of `deps` that the caller replaced after creating the mutation is the one that runs (a
			// consumer spec or a hot swap relies on it). `false` means no revoke, an omitted option means the package default
			const revoke = deps.revokeSessions === false ? undefined : (deps.revokeSessions ?? defaultRevokeSessions)
			const resetDeps = { ...deps, revokeSessions: revoke }

			// Set only once the transaction has actually persisted the new password. Carries the user's
			// name to the post-commit confirmation email and the account `_id` to the second revoke.
			let confirmTo: { name: string; id: Types.ObjectId } | null = null

			const session = await mongoose.startSession()

			try {
				await session.withTransaction(async () => {
					confirmTo = await applyPasswordReset(resetDeps, session, { uEmail, hash, password })
				})
			} catch (e: unknown) {
				tryCatchRethrow(e as GraphQLError | Error)
			} finally {
				await session.endSession()
			}

			// Reached only on a committed transaction: tryCatchRethrow above always throws.
			//
			// Two things follow the commit, in this order: the second revoke, then the mail.
			//
			// The second revoke ends the sessions again, now that the new password is live. The first one ran before the
			// commit, so a login that read the mark between that revoke and the commit, and did not conflict with the
			// reset, holds a session stamped with the first revoke's mark: the second write replaces that mark. A failure
			// goes to Sentry and does not change the answer, because the password is already live and the first revoke
			// already ended every older session. It runs before the mail, so a slow mail provider never delays it.
			//
			// The send sits here rather than inside the callback because session.withTransaction re-runs
			// its callback on a transient error, and a retried commit therefore mailed the user a second
			// "your password was changed" notice. It is still awaited — unlike resetPwd there is no timing
			// oracle to close here, since reaching this point at all requires a valid reset hash.
			//
			// A delivery failure no longer fails the request. It used to abort the transaction and answer
			// 500, rolling back the password change with it — consistent, but it made the mail provider a
			// hard dependency: with SocketLabs down, nobody could complete a reset at all. The password is
			// committed by the time we get here, so the failure goes to Sentry and the caller still gets
			// true. The confirmation is a notice, not part of the operation.
			//
			// Don't "restore" the abort: there is no transaction left to abort at this point. Rethrowing
			// would report 500 for a password that is already live, and compensating would mean writing
			// back the old bcrypt hash, which this flow never reads. Moving the send back inside the
			// callback brings back the duplicate notice AND lets a mail go out for a commit that then
			// fails — an email cannot be recalled.
			const committed = confirmTo as { name: string; id: Types.ObjectId } | null
			if (committed !== null) {
				await revokeAfterCommit(revoke, committed.id)
				try {
					const SocketLabsObj = new SocketLabsLib()
					await SocketLabsObj.sendResetPwdConfirmation(uEmail, committed.name)
				} catch (e: unknown) {
					Sentry.captureException(e)
				}
			}

			return true
		}
	}
}

/** Shape of the bound mutation, for the modules that take it as a dependency. */
export type TUpdatePasswordMutation = ReturnType<typeof createUpdatePasswordMutation>

/** `UserBase`-bound default — the mutation every existing consumer already imports. */
export const updatePassword: TUpdatePasswordMutation = createUpdatePasswordMutation({
	getResetPwd,
	updatePasswordDb,
	removeResetReq
})
