import { EventEmitter } from 'node:events'

import { assertEmitter } from '@private/lib/PostgreSQL/assertEmitter.mjs'
import { expect } from 'chai'

const MESSAGE = 'the Client of the driver must be an EventEmitter: it needs on and removeListener'

// cast: partial client = deliberate invalid input, spec feed it to the guard
const asClient = (members: Record<string, unknown>): Parameters<typeof assertEmitter>[0] => members as never

describe('assertEmitter', () => {
	it('passes an EventEmitter and a hand-written client that has both members', () => {
		expect(() => {
			assertEmitter(asClient({ on: () => undefined, removeListener: () => undefined }))
		}).to.not.throw()
		expect(() => {
			assertEmitter(new EventEmitter())
		}).to.not.throw()
	})

	const partials: [string, Record<string, unknown>][] = [
		['neither', {}],
		['on only', { on: () => undefined }],
		['removeListener only', { removeListener: () => undefined }],
		['on that is no function', { on: 1, removeListener: () => undefined }],
		['removeListener that is no function', { on: () => undefined, removeListener: 'x' }]
	]
	for (const [name, members] of partials) {
		it(`throws the fixed TypeError for a client with ${name}`, () => {
			expect(() => {
				assertEmitter(asClient(members))
			}).to.throw(TypeError, MESSAGE)
		})
	}

	it('calls neither member while it checks', () => {
		let calls = 0
		const members = {
			on: () => void (calls += 1),
			removeListener: () => void (calls += 1)
		}
		assertEmitter(asClient(members))
		expect(calls).to.equal(0)
	})
})
