/**
 * Tests for private/lib/access/notify.mts
 *
 * Detach a mail send from the caller: the caller never waits, never sees a failure.
 *
 * Branches:
 * - send resolves → nothing reported
 * - send rejects → Sentry.captureException once, no unhandledRejection
 * - send throws before it returns a promise (consumer mailer, constructor reads env) → same report
 * - send never settles → notify still returns at once
 *
 * SECURITY: pin the crash. A bare `void mailer.x()` left a rejected promise nobody handled → Node end the
 * process on the unhandledRejection, one unauthenticated request enough once `wrongHashMessage` threw.
 */
import { notify } from '@private/lib/access/notify.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { flushDetached } from '../../../helpers/flushDetached.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'

/** Run body with an unhandledRejection listener → reasons seen before body settle. */
async function unhandledDuring(body: () => Promise<void>): Promise<unknown[]> {
	const unhandled: unknown[] = []
	const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
	process.on('unhandledRejection', onUnhandled)
	try {
		await body()
		// rejection nobody handled surface after the microtask drain
		await flushDetached()
	} finally {
		process.off('unhandledRejection', onUnhandled)
	}
	return unhandled
}

describe('notify', () => {
	it('returns undefined at once and does not call send inline', async () => {
		const send = sinon.stub().resolves()

		const result = notify(send)

		expect(result).to.equal(undefined)
		// microtask, not inline: caller path never include the send
		expect(send.called).to.equal(false)
		await flushDetached()
		expect(send.calledOnce).to.equal(true)
	})

	it('a send that resolves reports nothing', async () => {
		const send = sinon.stub().resolves('sent')

		const events = await probeSentry(async () => {
			notify(send)
			await flushDetached()
		})

		expect(send.calledOnce).to.equal(true)
		expect(events).to.deep.equal([])
	})

	it('SECURITY: a send that rejects is reported once and leaves no unhandled rejection', async () => {
		const send = sinon.stub().rejects(new Error('socketlabs down'))
		let events: Awaited<ReturnType<typeof probeSentry>> = []

		const unhandled = await unhandledDuring(async () => {
			events = await probeSentry(async () => {
				notify(send)
				await flushDetached()
			})
		})

		expect(unhandled).to.deep.equal([])
		expect(events.map((e) => e.exceptionMessage)).to.deep.equal(['socketlabs down'])
	})

	it('SECURITY: a send that throws before it returns a promise is reported once, nothing thrown at the caller', async () => {
		const send = sinon.stub().throws(new Error('constructor refused APP_DOMAIN'))
		let events: Awaited<ReturnType<typeof probeSentry>> = []

		const unhandled = await unhandledDuring(async () => {
			events = await probeSentry(async () => {
				expect(() => notify(send)).to.not.throw()
				await flushDetached()
			})
		})

		expect(unhandled).to.deep.equal([])
		expect(events.map((e) => e.exceptionMessage)).to.deep.equal(['constructor refused APP_DOMAIN'])
	})

	it('a send that never settles does not hold the caller', async () => {
		const send = sinon.stub().returns(new Promise(() => undefined))

		const events = await probeSentry(async () => {
			notify(send)
			await flushDetached()
		})

		expect(send.calledOnce).to.equal(true)
		expect(events).to.deep.equal([])
	})
})
