import { createGetResetPwd } from '@private/lib/access/db/getResetPwd.mjs'
import { createRemoveResetReq } from '@private/lib/access/db/removeResetReq.mjs'
import { createSaveResetReq } from '@private/lib/access/db/saveResetReq.mjs'
import { createUpdatePasswordDb } from '@private/lib/access/db/updatePasswordDb.mjs'

import { createResetPwdMutation, TResetPwdMutation } from '../../graphQL/schema/mutations/resetPwd.mjs'
import { createUpdatePasswordMutation, TUpdatePasswordMutation } from '../../graphQL/schema/mutations/updatePassword.mjs'
import { IResetPwdPaths, resolveResetPwdPaths, TAccessModel, TRevokeSessions } from './accessPaths.mjs'
import { IResetPwdMailer } from './resetPwdMailer.mjs'

/* eslint-disable sonarjs/no-redundant-optional -- under exactOptionalPropertyTypes `?: T` rejects an explicit `undefined`, so `| undefined` is what lets a caller pass `{ revokeSessions: maybeRevoke }` */
/** What the factory needs: the account model, plus any path that differs from the default layout. */
export interface ICreateResetPwdFlowArgs {
	model: TAccessModel
	paths?: Partial<IResetPwdPaths>
	/**
	 * Where the reset link points. Omitted means SocketLabs on `APP_DOMAIN`, the pre-existing behaviour.
	 *
	 * Pass `createResetPwdMailer(base, path)` when this process mails more than one audience. The flow is
	 * already per-model, so per-flow is the right granularity: the collection and the front end that
	 * serves it are the same choice made twice.
	 */
	mailer?: IResetPwdMailer
	/**
	 * Ends the sessions of an account whose password was reset. Omitted means the package default: `revokeUserSessions`
	 * (`@axiumine/koa-utils/lib/Redis/revokeUserSessions`), which needs `RedisConnect()` called in this process and the same
	 * `REDIS_KEY` and Redis as the process that serves the sessions. With the `redis` peer not installed the default does
	 * nothing but warn once (Sentry message and `console.warn`). `false` means none. A function means yours: it receives the
	 * account `_id`.
	 *
	 * Pass your own function, or `false`, when this process does not hold the sessions (a split deployment), when the account
	 * `_id` is not an ObjectId or 24 hexadecimal digits, or when your sessions live elsewhere.
	 *
	 * The function runs at least twice per reset: inside the database transaction (a rejection aborts the reset, the password
	 * stays unchanged and the link stays valid), and again after the commit (a rejection only goes to Sentry); the driver can
	 * also re-run the transaction callback, and each run calls it again. So it must be idempotent and fast: each call is cut
	 * off after 3 seconds.
	 */
	revokeSessions?: TRevokeSessions | false | undefined
}
/* eslint-enable sonarjs/no-redundant-optional -- end of the exactOptionalPropertyTypes block above */

/** The two mutations the flow exposes, bound to the model and paths passed in. */
export interface IResetPwdFlow {
	resetPwd: TResetPwdMutation
	updatePassword: TUpdatePasswordMutation
}

/**
 * Build the password-reset mutations against any mongoose model.
 *
 * The package's own `resetPwd` / `updatePassword` exports are this factory applied to `UserBase` with
 * `DEFAULT_RESET_PWD_PATHS`, so switching to it changes nothing until a path is overridden.
 *
 * Every key of `paths` is optional and falls back to the default layout. `resetClear` is the one to
 * look at twice: it is the list of paths the cleanup `$unset`s, and it is NOT derived from
 * `resetDateReq` + `resetHash`. A schema storing the request as one required-members subdocument under
 * `validationLevel: 'strict'` is left invalid by unsetting a single member, and the write is rejected —
 * such a schema must pass the container path instead. See `IResetPwdPaths.resetClear`.
 *
 * A reset also verifies the address: `updatePassword` sets `paths.valid` (default `account.email.valid`) to `true` in the
 * same `$set` that writes the new password, because the reset link proves the inbox as the activation link does. A flow with
 * its own layout inherits that default path from the plain spread over `DEFAULT_RESET_PWD_PATHS`, so it must pass its own
 * `valid` path, or `valid: undefined` to write nothing; otherwise its reset writes `account.email.valid` into its
 * documents (only `strict: true`, the default, drops the field; a schema with `strict: 'throw'` and a validator that forbids
 * unknown fields refuse every reset, answered 500 with the password unchanged). Only that one path is written: a reset
 * never reads or writes the activation hash (`IVerifyEmailPaths.hash`), `requestTimes` or `dateLastReq`. Activation by reset
 * does not call `IVerifyEmailMailer.sendWelcome` or any other activation step, so a consumer that does work on activation
 * must handle the reset path too.
 *
 * ```ts
 * const { resetPwd, updatePassword } = createResetPwdFlow({
 *     model: Account,
 *     paths: { email: 'mail', password: 'pwd', name: 'profile.fullName', resetClear: ['resetPwd'], valid: 'verified' }
 * })
 * ```
 */
export const createResetPwdFlow = ({ model, paths, mailer, revokeSessions }: ICreateResetPwdFlowArgs): IResetPwdFlow => {
	const resolved = resolveResetPwdPaths(paths)

	const getResetPwd = createGetResetPwd(model, resolved)

	return {
		resetPwd: createResetPwdMutation({
			getResetPwd,
			saveResetReq: createSaveResetReq(model, resolved),
			mailer
		}),
		updatePassword: createUpdatePasswordMutation({
			getResetPwd,
			updatePasswordDb: createUpdatePasswordDb(model, resolved),
			removeResetReq: createRemoveResetReq(model, resolved),
			revokeSessions
		})
	}
}
