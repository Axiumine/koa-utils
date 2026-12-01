import type { TRevokeSessions } from '@lib/access/accessPaths.mjs'
import { importOptional } from '@private/lib/importOptional.mjs'
import * as Sentry from '@private/lib/sentry.mjs'

/** What the loader answers: the one function of `lib/Redis/revokeUserSessions` the adapter calls. */
interface IRevokeModule {
	revokeUserSessions: (userId: string | { toHexString(): string }) => Promise<void>
}

const NOT_INSTALLED_WARNING =
	'The `redis` peer is not installed, so the sessions of this account were not ended by the password reset. ' +
	'Install `redis` and call `RedisConnect()` in this process, or pass `revokeSessions: false` (or your own function) ' +
	'to `createResetPwdFlow` / `createUpdatePasswordMutation`.'

/**
 * The default `revokeSessions` of the password-reset flow: `revokeUserSessions`, loaded when it is first needed.
 *
 * `redis` is an optional peer and `revokeUserSessions` imports it, so it is loaded at call time through `importOptional`,
 * and neither `updatePassword` nor `createResetPwdFlow` loads `redis` at import. When `redis` is not installed the revoke
 * is a no-op, because no session of this package can exist without it; the reset still succeeds. The no-op is not silent:
 * the first time one adapter meets it, it reports once to Sentry (`captureMessage`) and once to `console.warn`. A deployment
 * that serves the reset from a process without `redis`, while another process holds the sessions, must pass its own
 * `revokeSessions`.
 *
 * Any other load failure is rethrown. A revoke failure is rethrown too, so the reset is aborted by the caller.
 *
 * @param load replaces the loader; `null` stands for "`redis` not installed". The flag of "already reported" lives in the
 *             closure, so each adapter reports once.
 */
export function createDefaultRevokeSessions(
	load: () => Promise<IRevokeModule | null> = () => importOptional('redis', () => import('@lib/Redis/revokeUserSessions.mjs'))
): TRevokeSessions {
	let reported = false

	return async (userId) => {
		const loaded = await load()
		if (loaded === null) {
			if (!reported) {
				reported = true
				Sentry.captureMessage(NOT_INSTALLED_WARNING)
				console.warn(NOT_INSTALLED_WARNING)
			}

			return
		}
		await loaded.revokeUserSessions(userId)
	}
}

/** The adapter the reset flow uses when `revokeSessions` is left out. One instance, so one report per process. */
export const defaultRevokeSessions: TRevokeSessions = createDefaultRevokeSessions()
