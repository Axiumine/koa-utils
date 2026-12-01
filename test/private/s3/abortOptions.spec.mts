// abortOptions: signal + timeoutMs + own signal → 1 abortSignal for client.send. Nothing set → undefined.
import { abortOptions } from '@private/s3/abortOptions.mjs'
import { expect } from 'chai'
import { once } from 'node:events'
import sinon from 'sinon'

describe('private/s3/abortOptions', () => {
	afterEach(() => {
		sinon.restore()
	})

	const caught = (run: () => unknown) => {
		try {
			run()
		} catch (e) {
			return e as Error
		}
		return expect.fail('expected a throw')
	}

	// abortSignal of result, never undefined
	const signalOf = (result: ReturnType<typeof abortOptions>) => {
		if (result === undefined) return expect.fail('expected options')
		return result.abortSignal
	}

	it('answers undefined when nothing is set, so the call sends what it sent before', () => {
		const timeout = sinon.spy(AbortSignal, 'timeout')

		expect(abortOptions({})).to.equal(undefined)
		expect(abortOptions({ signal: undefined, timeoutMs: undefined })).to.equal(undefined)
		expect(abortOptions({}, undefined)).to.equal(undefined)
		expect(timeout.called).to.equal(false)
	})

	it('follows the signal of the caller, reason included', () => {
		const caller = new AbortController()
		const abortSignal = signalOf(abortOptions({ signal: caller.signal }))
		expect(abortSignal.aborted).to.equal(false)

		const reason = new Error('mine')
		caller.abort(reason)

		expect(abortSignal.aborted).to.equal(true)
		expect(abortSignal.reason).to.equal(reason)
	})

	it('a signal that is aborted already gives a signal that is aborted already', () => {
		expect(signalOf(abortOptions({ signal: AbortSignal.abort() })).aborted).to.equal(true)
		expect(signalOf(abortOptions({}, AbortSignal.abort())).aborted).to.equal(true)
	})

	it('follows the own signal', () => {
		const own = new AbortController()
		const abortSignal = signalOf(abortOptions({}, own.signal))
		expect(abortSignal.aborted).to.equal(false)

		own.abort()

		expect(abortSignal.aborted).to.equal(true)
	})

	it('aborts after timeoutMs, counted from the call, with a TimeoutError as reason', async () => {
		const timeout = sinon.spy(AbortSignal, 'timeout')
		const abortSignal = signalOf(abortOptions({ timeoutMs: 20 }))

		expect(timeout.calledOnceWithExactly(20)).to.equal(true)
		expect(abortSignal.aborted).to.equal(false)
		await once(abortSignal, 'abort')

		expect((abortSignal.reason as Error).name).to.equal('TimeoutError')
	})

	it('accepts the longest delay of a timer and hands it on as it is', () => {
		const timeout = sinon.spy(AbortSignal, 'timeout')

		expect(signalOf(abortOptions({ timeoutMs: 2_147_483_647 })).aborted).to.equal(false)
		expect(timeout.calledOnceWithExactly(2_147_483_647)).to.equal(true)
	})

	it('joins the three: the first to abort aborts the result', () => {
		const caller = new AbortController()
		const own = new AbortController()
		const joined = signalOf(abortOptions({ signal: caller.signal, timeoutMs: 2_147_483_647 }, own.signal))
		const other = signalOf(abortOptions({ signal: new AbortController().signal, timeoutMs: 2_147_483_647 }, own.signal))
		expect([joined.aborted, other.aborted]).to.deep.equal([false, false])

		caller.abort()
		expect([joined.aborted, other.aborted]).to.deep.equal([true, false])

		own.abort()
		expect(other.aborted).to.equal(true)
	})

	for (const timeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, null, '5']) {
		it(`timeoutMs ${String(timeoutMs)} → TypeError, no timer started`, () => {
			const timeout = sinon.spy(AbortSignal, 'timeout')

			const err = caught(() => abortOptions({ timeoutMs: timeoutMs as number }))

			expect(err).to.be.instanceOf(TypeError)
			expect(err.message).to.equal('Invalid timeoutMs: expected a whole number from 1 to 2147483647')
			expect(timeout.called).to.equal(false)
		})
	}

	for (const signal of [null, {}, 'abort', { aborted: false }]) {
		it(`a signal that is not an AbortSignal (${JSON.stringify(signal)}) → TypeError`, () => {
			expect(caught(() => abortOptions({ signal: signal as AbortSignal }))).to.be.instanceOf(TypeError)
		})
	}
})
