/**
 * Tests for private/dataSources/withRedisDeadline.mts
 *
 * Chain `exec()` under REDIS_COMMAND_TIMEOUT (default 5000), read at call time. '0' → no bound, work returned as is.
 * Go through `withDeadline` (clamp), never a raw timer → fake timers count what is armed.
 */
import { withRedisDeadline } from '@private/dataSources/withRedisDeadline.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

const NAME = 'REDIS_COMMAND_TIMEOUT'

describe('private/dataSources/withRedisDeadline', () => {
	let clock: sinon.SinonFakeTimers
	let saved: string | undefined

	beforeEach(() => {
		saved = process.env[NAME]
		delete process.env[NAME]
		clock = sinon.useFakeTimers()
	})

	afterEach(() => {
		sinon.restore()
		if (saved === undefined) delete process.env[NAME]
		else process.env[NAME] = saved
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

	it('gives what the work gives and leaves no timer behind', async () => {
		expect(await withRedisDeadline(Promise.resolve('done'))).to.equal('done')
		expect(clock.countTimers()).to.equal(0)
	})

	it('passes the rejection of the work on', async () => {
		const cause = new Error('own')

		expect(await caught(withRedisDeadline(Promise.reject(cause)))).to.equal(cause)
	})

	it('rejects after 5000 ms by default, naming the wait, not before', async () => {
		let error: Error | undefined
		const run = withRedisDeadline(never()).catch((e: Error) => (error = e))

		await clock.tickAsync(4999)
		expect(error).to.equal(undefined)
		await clock.tickAsync(1)
		await run

		expect(error?.message).to.equal('Redis did not answer in 5000 ms')
	})

	it('uses REDIS_COMMAND_TIMEOUT', async () => {
		process.env[NAME] = '120'
		let error: Error | undefined
		const run = withRedisDeadline(never()).catch((e: Error) => (error = e))

		await clock.tickAsync(119)
		expect(error).to.equal(undefined)
		await clock.tickAsync(1)
		await run

		expect(error?.message).to.equal('Redis did not answer in 120 ms')
	})

	it('reads the variable at each call', async () => {
		process.env[NAME] = '50'
		const first = withRedisDeadline(never()).catch((e: Error) => e.message)
		process.env[NAME] = '70'
		const second = withRedisDeadline(never()).catch((e: Error) => e.message)

		await clock.tickAsync(70)

		expect([await first, await second]).to.deep.equal(['Redis did not answer in 50 ms', 'Redis did not answer in 70 ms'])
	})

	it('0 means no bound: the work comes back as it is, no timer armed, however long it stays pending', async () => {
		process.env[NAME] = '0'
		const work = never()

		const result = withRedisDeadline(work)

		expect(result).to.equal(work)
		expect(clock.countTimers()).to.equal(0)
		await clock.tickAsync(2 ** 31)
		expect(clock.countTimers()).to.equal(0)
	})

	it('a value that is not a run of digits gives the default of 5000 ms', async () => {
		process.env[NAME] = '2s'
		let error: Error | undefined
		const run = withRedisDeadline(never()).catch((e: Error) => (error = e))

		await clock.tickAsync(4999)
		expect(error).to.equal(undefined)
		await clock.tickAsync(1)
		await run

		expect(error?.message).to.equal('Redis did not answer in 5000 ms')
	})
})
