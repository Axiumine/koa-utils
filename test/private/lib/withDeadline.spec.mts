import { withDeadline } from '@private/lib/withDeadline.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

describe('private/lib/withDeadline', () => {
	let clock: sinon.SinonFakeTimers

	beforeEach(() => {
		clock = sinon.useFakeTimers()
	})

	afterEach(() => {
		sinon.restore()
	})

	const never = () => new Promise<string>(() => {})
	const caught = async (run: Promise<unknown>) => {
		try {
			await run
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a rejection')
	}

	it('gives what the work gives, and leaves no timer behind', async () => {
		expect(await withDeadline(Promise.resolve('done'), 10, 'late')).to.equal('done')
		expect(clock.countTimers()).to.equal(0)
	})

	it('passes the rejection of the work on, and leaves no timer behind', async () => {
		const cause = new Error('own')

		expect(await caught(withDeadline(Promise.reject(cause), 10, 'late'))).to.equal(cause)
		expect(clock.countTimers()).to.equal(0)
	})

	it('rejects with the message at the deadline, not before', async () => {
		let error: Error | undefined
		const run = withDeadline(never(), 100, 'late').catch((e: Error) => (error = e))

		await clock.tickAsync(99)
		expect(error).to.equal(undefined)
		await clock.tickAsync(1)
		await run

		expect(error?.message).to.equal('late')
		expect(clock.countTimers()).to.equal(0)
	})

	it('a delay longer than a timer takes waits the longest one instead of firing at once', async () => {
		let error: Error | undefined
		const run = withDeadline(never(), 2 ** 40, 'late').catch((e: Error) => (error = e))

		await clock.tickAsync(2_147_483_646)
		expect(error).to.equal(undefined)
		await clock.tickAsync(1)
		await run

		expect(error?.message).to.equal('late')
	})
})
