/**
 * Tests for private/lib/access/revokeSessionsStep.mts
 *
 * runRevoke = revoke under 3000 ms deadline (reject on revoke error or timeout). revokeAfterCommit = same, but undefined skip,
 * error → Sentry, never throw.
 */
import { revokeAfterCommit, runRevoke } from '@private/lib/access/revokeSessionsStep.mjs'
import * as Sentry from '@sentry/node'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

const ID = new Types.ObjectId('0123456789abcdef01234567')

// Sentry export sealed → no stub. Fake client on current scope: Sentry.captureException → scope → client.captureException.
function spyOnSentry() {
	const captureException = sinon.stub()
	const scope = Sentry.getCurrentScope()
	const previous = scope.getClient()
	scope.setClient({ captureException } as never)
	return { captureException, restore: () => scope.setClient(previous as never) }
}

const never = () => new Promise<unknown>(() => {})

describe('private/lib/access/revokeSessionsStep', () => {
	let clock: sinon.SinonFakeTimers
	let sentry: ReturnType<typeof spyOnSentry>

	beforeEach(() => {
		clock = sinon.useFakeTimers()
		sentry = spyOnSentry()
	})

	afterEach(() => {
		sentry.restore()
		sinon.restore()
	})

	describe('runRevoke', () => {
		it('calls revoke once with the account id and resolves with nothing', async () => {
			const revoke = sinon.stub().resolves('anything')

			expect(await runRevoke(revoke, ID)).to.equal(undefined)
			expect(revoke.args).to.deep.equal([[ID]])
		})

		it('rejects with the error of revoke', async () => {
			const cause = new Error('refused')

			let caught: unknown
			try {
				await runRevoke(sinon.stub().rejects(cause), ID)
			} catch (e) {
				caught = e
			}

			expect(caught).to.equal(cause)
		})

		it('rejects when revoke throws before it returns a promise', async () => {
			const cause = new Error('sync')

			let caught: unknown
			try {
				await runRevoke(() => {
					throw cause
				}, ID)
			} catch (e) {
				caught = e
			}

			expect(caught).to.equal(cause)
		})

		it('is still pending at 2999 ms and rejects at 3000 ms with its own message', async () => {
			let error: Error | undefined
			const run = runRevoke(never, ID).catch((e: Error) => (error = e))

			await clock.tickAsync(2999)
			expect(error).to.equal(undefined)
			await clock.tickAsync(1)
			await run

			expect(error?.message).to.equal('revokeSessions timed out')
			expect(clock.countTimers()).to.equal(0)
		})

		it('leaves no timer behind when revoke settles first', async () => {
			await runRevoke(() => Promise.resolve(), ID)

			expect(clock.countTimers()).to.equal(0)
		})
	})

	describe('revokeAfterCommit', () => {
		it('does nothing for undefined', async () => {
			await revokeAfterCommit(undefined, ID)

			expect(sentry.captureException.called).to.equal(false)
			expect(clock.countTimers()).to.equal(0)
		})

		it('calls revoke once with the account id and reports nothing on success', async () => {
			const revoke = sinon.stub().resolves(undefined)

			await revokeAfterCommit(revoke, ID)

			expect(revoke.args).to.deep.equal([[ID]])
			expect(sentry.captureException.called).to.equal(false)
		})

		it('sends a failure to Sentry and does not throw', async () => {
			const cause = new Error('refused')

			await revokeAfterCommit(sinon.stub().rejects(cause), ID)

			expect(sentry.captureException.callCount).to.equal(1)
			expect(sentry.captureException.firstCall.args[0]).to.equal(cause)
		})

		it('cuts a hung revoke at 3000 ms and sends the timeout to Sentry', async () => {
			const run = revokeAfterCommit(never, ID)

			await clock.tickAsync(2999)
			expect(sentry.captureException.called).to.equal(false)
			await clock.tickAsync(1)
			await run

			expect(sentry.captureException.callCount).to.equal(1)
			expect((sentry.captureException.firstCall.args[0] as Error).message).to.equal('revokeSessions timed out')
		})
	})
})
