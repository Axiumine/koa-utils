import * as Sentry from '@private/lib/sentry.mjs'

/**
 * Send a notification mail without making the caller wait for it, and without letting it fail the caller.
 *
 * Two problems it closes, both on routes an unauthenticated caller can reach:
 *
 * - Timing. A guard that awaited its mail answered slowly exactly when the address was registered (the send is
 *   an HTTP call with a long timeout and retries) and at once when it was not, so the response time was an
 *   account-existence oracle. `resetPwd` closed the same oracle the same way.
 * - Crash. A bare `void mailer.x()` leaves a rejected promise nobody handles, and Node ends the process on an
 *   unhandled rejection. `wrongHashMessage` rejects for more than 5 strikes (the fallback of a mailer with no `wrongHashNotice`), so one request could end it.
 *
 * `send` runs in a microtask, not inline. A mailer is consumer code and can throw before it returns a promise
 * (its constructor reads the environment); the `.then` wrapper turns that throw into the same rejection a
 * failed send gives, so one `.catch` covers both. Whatever goes wrong is reported through the Sentry facade
 * and goes nowhere else: the caller's answer never depends on the mail.
 */
export function notify(send: () => Promise<unknown>): void {
	void Promise.resolve()
		.then(send)
		.catch((e: unknown) => {
			Sentry.captureException(e)
		})
}
