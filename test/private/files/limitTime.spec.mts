/**
 * Tests for private/files/limitTime.mts
 *
 * `sharp` = sealed ESM namespace → no stub. Prototype of a pipeline = plain mutable object → `timeout` spied there, 1 spy sees
 * the seconds handed to the real method. Absent method (sharp < 0.29.2) = `timeout` hidden on prototype for 1 spec.
 */
import { createLimitTime, limitTime } from '@private/files/limitTime.mjs'
import { expect } from 'chai'
import sharp from 'sharp'
import sinon from 'sinon'

// cast: `timeout` typed as the method it is, so sinon accepts spy + stub on it
const prototypeOfPipeline = () => Object.getPrototypeOf(sharp()) as { timeout: () => void }

describe('limitTime', () => {
	afterEach(() => {
		sinon.restore()
	})

	// ms → whole seconds, rounded UP. `floor` turn 1..999 into 0 = no limit at all (SECURITY)
	for (const [ms, seconds] of [
		[1, 1],
		[999, 1],
		[1000, 1],
		[1001, 2],
		[1999, 2],
		[2000, 2],
		[120_000, 120],
		[3_600_000, 3600]
	] as const) {
		it(`SECURITY: ${ms} ms is handed to sharp as ${seconds} s`, () => {
			const spy = sinon.spy(prototypeOfPipeline(), 'timeout')

			createLimitTime()(sharp(), ms)

			expect(spy.args).to.deep.equal([[{ seconds }]])
		})
	}

	it('answers the pipeline sharp gives back, so the chain goes on', () => {
		const image = sharp()

		expect(createLimitTime()(image, 5000)).to.equal(image)
	})

	it('the function reEncode uses sets the limit too', () => {
		const spy = sinon.spy(prototypeOfPipeline(), 'timeout')

		limitTime(sharp(), 2500)

		expect(spy.args).to.deep.equal([[{ seconds: 3 }]])
	})

	describe('sharp without a timeout method', () => {
		let warn: sinon.SinonStub

		beforeEach(() => {
			warn = sinon.stub(console, 'warn')
			sinon.stub(prototypeOfPipeline(), 'timeout').value(undefined)
		})

		it('answers the pipeline as it is and does not throw', () => {
			const image = sharp()

			expect(createLimitTime()(image, 5000)).to.equal(image)
		})

		it('warns once per function, not once per call, with the whole text that says the limit is not in force', () => {
			const limit = createLimitTime()

			limit(sharp(), 5000)
			limit(sharp(), 5000)
			limit(sharp(), 5000)

			// whole text: each half of the message is its own literal in src
			expect(warn.args).to.deep.equal([
				[
					'The installed `sharp` has no `timeout` method (it came in 0.29.2), so the time limit of the image re-encode is not in force. ' +
						'Update `sharp`, and rate limit the uploads meanwhile.'
				]
			])
		})

		it('each function built has its own flag', () => {
			createLimitTime()(sharp(), 5000)
			createLimitTime()(sharp(), 5000)

			expect(warn.callCount).to.equal(2)
		})
	})

	it('does not warn when the method is there', () => {
		const warn = sinon.stub(console, 'warn')

		createLimitTime()(sharp(), 5000)

		expect(warn.called).to.equal(false)
	})
})
