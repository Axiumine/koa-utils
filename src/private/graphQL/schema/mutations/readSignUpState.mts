import { DEFAULT_VERIFY_EMAIL_PATHS } from '@lib/access/accessPaths.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { buildProjection, readPath } from '@private/lib/access/pathTools.mjs'
import { ClientSession } from 'mongoose'

/**
 * What `signUp` needs to know of a row that already holds the address, exactly as the database stores it.
 *
 * The three values are NOT coerced. A `.lean()` read casts nothing, so a legacy string `'false'` in `disabled` is truthy here
 * as it is for every other reader (`handleIfAccountDisabled`, `userData4VerifyEmail`, `_finalizeLoginCheck`); the migration
 * script is the fix, never a coercion at a call site.
 */
export interface ISignUpState {
	valid: unknown
	disabled: unknown
	deleted: unknown
}

const PATHS = DEFAULT_VERIFY_EMAIL_PATHS
const PROJECTION = buildProjection([PATHS.valid, PATHS.disabled, PATHS.deleted])

/**
 * Read the confirmation and lock flags of the account that holds `uEmail`, inside `session`, or `null` when no row holds it.
 *
 * A private reader of its own, and `userExist` (public) keeps its signature: `signUp` has to tell a confirmed account from a
 * pending one and from a locked one, and `userExist` answers only "a row exists". Lean, and a read only: this function writes
 * nothing, and neither does the sign-up that calls it on an address that is taken. None of the three paths is a secret one
 * (`select: false`), so the projection needs no `+path`.
 */
export async function readSignUpState(uEmail: string, session: ClientSession): Promise<ISignUpState | null> {
	const row = await UserBase.findOne({ 'login.email': uEmail }, PROJECTION).session(session).lean()

	if (row === null) return null

	return { valid: readPath(row, PATHS.valid), disabled: readPath(row, PATHS.disabled), deleted: readPath(row, PATHS.deleted) }
}
