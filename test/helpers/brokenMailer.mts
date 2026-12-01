/**
 * Break one fake-mailer method on purpose, run code under test, report what leaked.
 *
 * Mail send is detached (`notify`): a mailer that rejects, throws before it returns a promise, or never settles
 * must change nothing the caller observe, and must never become an unhandledRejection (Node end the process).
 * Failure that matter reach Sentry once; a hang reach nowhere and must not hold the caller.
 */
import sinon from 'sinon'

import { flushDetached } from './flushDetached.mjs'
import { ISentryProbeEvent, probeSentry } from './sentryProbe.mjs'

export type TMailerFailure = 'rejects' | 'throws' | 'hangs'

export const MAILER_FAILURES: readonly TMailerFailure[] = ['rejects', 'throws', 'hangs']

/** Make `stub` fail as `how`. Returns the message Sentry must show, undefined when nothing is reportable (hang). */
export function breakMailerStub(stub: sinon.SinonStub, how: TMailerFailure): string | undefined {
	const message = `mailer ${how}`
	if (how === 'rejects') {
		stub.rejects(new Error(message))
		return message
	}
	if (how === 'throws') {
		stub.throws(new Error(message))
		return message
	}
	stub.returns(new Promise(() => undefined))
	return undefined
}

export interface IBrokenMailerRun {
	/** What `run` threw or rejected with, undefined when it resolved. */
	thrown: unknown
	/** Sentry events seen while `run` and the detached sends settled. */
	events: ISentryProbeEvent[]
	/** unhandledRejection reasons seen over the same span. */
	unhandled: unknown[]
}

/** Run `run` under a Sentry probe and an unhandledRejection listener, then let detached sends settle. */
export async function runWithBrokenMailer(run: () => Promise<unknown>): Promise<IBrokenMailerRun> {
	const unhandled: unknown[] = []
	const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
	let thrown: unknown
	let events: ISentryProbeEvent[] = []
	process.on('unhandledRejection', onUnhandled)
	try {
		events = await probeSentry(async () => {
			try {
				await run()
			} catch (e) {
				thrown = e
			}
			await flushDetached()
		})
	} finally {
		process.off('unhandledRejection', onUnhandled)
	}
	return { thrown, events, unhandled }
}
