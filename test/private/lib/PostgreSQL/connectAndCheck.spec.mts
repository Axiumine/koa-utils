import { connectAndCheck } from '@private/lib/PostgreSQL/connectAndCheck.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { recordingLogger } from '../../../helpers/recordingLogger.mjs'

describe('connectAndCheck', () => {
	let clock: sinon.SinonFakeTimers

	beforeEach(() => {
		clock = sinon.useFakeTimers()
	})

	afterEach(() => {
		clock.restore()
	})

	it('rejects with a TypeError and arms no timer for a client that is no EventEmitter', async () => {
		// timer armed before watch → after connectTimeoutMs reject promise nobody observe → unhandledRejection → process exit
		const log = recordingLogger()
		const counts: string[] = []
		let connects = 0
		// cast: client w/o on/removeListener = deliberate invalid input, spec feed partial fake
		const client = { connect: () => Promise.resolve(), query: () => Promise.resolve({ rows: [] }), end: () => Promise.resolve() } as never
		let caught: unknown
		try {
			await connectAndCheck(
				client,
				() => {
					connects += 1
					return Promise.resolve()
				},
				{ connectTimeoutMs: 300, logger: log.logger, count: (name) => void counts.push(name) }
			)
		} catch (error) {
			caught = error
		}
		expect(caught).to.be.instanceOf(TypeError)
		expect(clock.countTimers()).to.equal(0)
		await clock.tickAsync(300)
		expect(connects).to.equal(0)
		expect(counts).to.deep.equal([])
		expect(log.calls).to.deep.equal([])
	})

	it('rejects with a TypeError, before a timer or a connect, for a client that has on but no removeListener', async () => {
		// on ok + removeListener missing → old watch pass, connect run, live client made, then stop() throw bare TypeError → client never ended → leak per checkout
		const log = recordingLogger()
		const counts: string[] = []
		const calls = { on: 0, connect: 0, end: 0 }
		// cast: client w/o removeListener = deliberate invalid input, spec feed partial fake
		const client = {
			on: () => void (calls.on += 1),
			connect: () => Promise.resolve(),
			query: () => Promise.resolve({ rows: [{ TimeZone: 'UTC' }] }),
			end: () => {
				calls.end += 1
				return Promise.resolve()
			}
		} as never
		let caught: unknown
		try {
			await connectAndCheck(
				client,
				() => {
					calls.connect += 1
					return Promise.resolve()
				},
				{ connectTimeoutMs: 300, logger: log.logger, count: (name) => void counts.push(name) }
			)
		} catch (error) {
			caught = error
		}
		expect(caught).to.be.instanceOf(TypeError)
		expect((caught as TypeError).message).to.equal('the Client of the driver must be an EventEmitter: it needs on and removeListener')
		expect(clock.countTimers()).to.equal(0)
		expect(calls).to.deep.equal({ on: 0, connect: 0, end: 0 })
		expect(counts).to.deep.equal([])
		expect(log.calls).to.deep.equal([])
	})
})
