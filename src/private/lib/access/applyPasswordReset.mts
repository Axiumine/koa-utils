import type { TRevokeSessions } from '@lib/access/accessPaths.mjs'
import type { TGetResetPwd } from '@private/lib/access/db/getResetPwd.mjs'
import type { TRemoveResetReq } from '@private/lib/access/db/removeResetReq.mjs'
import type { TUpdatePasswordDb } from '@private/lib/access/db/updatePasswordDb.mjs'
import { runRevoke } from '@private/lib/access/revokeSessionsStep.mjs'
import { throwInternalError } from '@throw/throwInternalError.mjs'
import type { ClientSession, Types } from 'mongoose'

import { assertResetAllowed } from './assertResetAllowed.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ revokeSessions: maybeRevoke }` */
/** The reader and writers the reset transaction needs, all bound to the same model and paths by the caller. */
export interface IApplyPasswordResetDeps {
	getResetPwd: TGetResetPwd
	updatePasswordDb: TUpdatePasswordDb
	removeResetReq: TRemoveResetReq
	/** Ends the sessions of the account; called as the last step of the transaction. `undefined`: the flow has none. */
	revokeSessions?: TRevokeSessions | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/** Normalised inputs the transaction body works on, bundled to keep it within the max-params budget. */
export interface IApplyPasswordResetInput {
	uEmail: string
	hash: string
	password: string
}

/**
 * The transactional core of `updatePassword`: validate the reset hash, apply the new password, clear the request and end
 * the sessions of the account. Extracted from the resolver only to keep it inside its complexity budget.
 * Returns the account holder's name and `_id`: the caller mails the post-commit confirmation with the name and runs the
 * second revoke with the `_id`.
 *
 * The revoke is the last step of the callback, after `removeResetReq`, on purpose: it shortens the time between the
 * revoke and the commit, and a failure aborts the whole transaction (password unchanged, link still valid). The driver
 * can run the callback again, and every run revokes again, so the function must be idempotent.
 */
export async function applyPasswordReset(
	deps: IApplyPasswordResetDeps,
	session: ClientSession,
	input: IApplyPasswordResetInput
): Promise<{ name: string; id: Types.ObjectId }> {
	const { uEmail, hash, password } = input
	const resetPwd = await deps.getResetPwd(session, uEmail)

	assertResetAllowed(resetPwd, hash)

	// typed unknown on purpose: the writer is injected, and a falsy result (not a thrown error) has always meant failure
	const update: unknown = await deps.updatePasswordDb(session, resetPwd._id, password)
	if (!update) {
		throw throwInternalError() // "System error while updating the password."
	}

	// delete password reset request data from db
	await deps.removeResetReq(session, uEmail)

	// First revoke (called REV0 in the specs): end every session of the account, last step of the transaction. `false` /
	// omitted in the flow means no function.
	if (deps.revokeSessions !== undefined) {
		await runRevoke(deps.revokeSessions, resetPwd._id)
	}

	// the confirmation email and the second revoke are after the commit, not here
	return { name: resetPwd.name, id: resetPwd._id }
}
