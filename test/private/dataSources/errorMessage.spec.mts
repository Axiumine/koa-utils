/**
 * Tests for private/dataSources/errorMessage.mts
 *
 * errorMessage(value) → never empty text for driver 'error' listeners (pgClient, redisClient).
 * Error → message. Empty message → inner AggregateError messages → code → name. Non-Error → fixed 'not an Error'.
 * Since Node 20 dual-stack connect (localhost) fail = AggregateError, message '', code ECONNREFUSED → cause must still show.
 * node-redis emit it on 'error' event. pg reject connect() with it instead, so pgClient listener never see it.
 * Never print value itself: driver error can hold connection options, non-Error could be anything.
 * Listener must never throw → hostile value (throwing getter, revoked Proxy, throwing toString) → 'unreadable error' / placeholder.
 * Error from other realm (vm context, Jest sandbox) → `instanceof Error` false → cause lost again. Recognised by brand
 * (Error.isError), AggregateError by `errors` array. Look-alike plain object (message only) still not an Error.
 */
import { errorMessage } from '@private/dataSources/errorMessage.mjs'
import { expect } from 'chai'
import net from 'node:net'
import vm from 'node:vm'

// ---------------------------------------------------------------------------

describe('errorMessage', () => {
	it('returns the message of an Error', () => {
		expect(errorMessage(new Error('read ECONNRESET'))).to.equal('read ECONNRESET')
	})

	it('returns the message of an Error subclass', () => {
		expect(errorMessage(new TypeError('bad type'))).to.equal('bad type')
	})

	it('a non-empty message wins over the code, the name and the errors an AggregateError holds', () => {
		const error = Object.assign(new AggregateError([new Error('inner')], 'outer message'), { code: 'ECONNREFUSED' })

		expect(errorMessage(error)).to.equal('outer message')
	})

	it('an empty message gives the code of the error', () => {
		expect(errorMessage(Object.assign(new Error(''), { code: 'ECONNRESET' }))).to.equal('ECONNRESET')
	})

	it('an empty message and no code give the name of the error', () => {
		expect(errorMessage(new Error(''))).to.equal('Error')
		expect(errorMessage(new TypeError(''))).to.equal('TypeError')
	})

	it('an AggregateError with an empty message gives the messages of the errors it holds, joined', () => {
		const error = new AggregateError([new Error('connect ECONNREFUSED ::1:1'), new Error('connect ECONNREFUSED 127.0.0.1:1')])

		expect(errorMessage(error)).to.equal('connect ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1')
	})

	it('an AggregateError skips an inner empty message and an inner non-Error value', () => {
		// 'look-alike' + string → not Error → skipped, never read.
		const error = new AggregateError([new Error(''), { message: 'look-alike' }, 'a string', new Error('real one')])

		expect(errorMessage(error)).to.equal('real one')
	})

	it('an AggregateError that holds nothing readable gives its code, else its name', () => {
		expect(errorMessage(Object.assign(new AggregateError([new Error('')]), { code: 'ECONNREFUSED' }))).to.equal('ECONNREFUSED')
		expect(errorMessage(new AggregateError([]))).to.equal('AggregateError')
	})

	it('a real refused connect to localhost still gives its cause, as the Redis listener gets it', async () => {
		// port: bind then close → nothing listens. 'localhost' → 2+ addresses on a dual-stack host → AggregateError, message ''.
		const server = net.createServer()
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const { port } = server.address() as net.AddressInfo
		await new Promise((resolve) => server.close(resolve))

		const error = await new Promise<Error>((resolve) => {
			net.connect(port, 'localhost').once('error', resolve)
		})

		expect(errorMessage(error)).to.match(/ECONNREFUSED/)
	})

	describe('an Error of another realm', () => {
		// vm context → own Error, AggregateError, Array → `instanceof Error` false here
		const foreign = (source: string): unknown => vm.runInNewContext(source)

		it('is not an instance of Error here: the reason instanceof alone loses it', () => {
			expect(foreign('new Error("x")') instanceof Error).to.equal(false)
			expect(foreign('new AggregateError([])') instanceof AggregateError).to.equal(false)
		})

		it('gives its message', () => {
			expect(errorMessage(foreign('new Error("from other realm")'))).to.equal('from other realm')
			expect(errorMessage(foreign('new TypeError("bad type")'))).to.equal('bad type')
		})

		it('an empty message gives its code, then its name', () => {
			expect(errorMessage(foreign('Object.assign(new Error(""), { code: "ECONNRESET" })'))).to.equal('ECONNRESET')
			expect(errorMessage(foreign('new RangeError("")'))).to.equal('RangeError')
		})

		it('an AggregateError with an empty message gives the messages of the errors it holds, joined', () => {
			const error = foreign('new AggregateError([new Error("connect ECONNREFUSED ::1:1"), new Error("connect ECONNREFUSED 127.0.0.1:1")])')

			expect(errorMessage(error)).to.equal('connect ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1')
		})

		it('an AggregateError of this realm may hold errors of another realm', () => {
			const error = new AggregateError([foreign('new Error("inner from other realm")'), foreign('({ message: "look-alike" })')])

			expect(errorMessage(error)).to.equal('inner from other realm')
		})

		it('a look-alike object of another realm is still not an Error', () => {
			expect(errorMessage(foreign('({ message: "look-alike", name: "Error", stack: "x" })'))).to.equal('not an Error')
		})
	})

	it('an Error that does not have the brand but inherits from Error.prototype is read as an Error', () => {
		// Object.create → no internal Error slot → Error.isError false, instanceof true. Same as before the realm fix.
		const inherited = Object.create(Error.prototype, { message: { value: 'inherits only' } }) as unknown

		expect(errorMessage(inherited)).to.equal('inherits only')
	})

	it('an errors property that is not an array is ignored', () => {
		// string would iterate chars, object has no map → both must give the next fallback, never print the value.
		expect(errorMessage(Object.assign(new Error(''), { errors: 'abc', code: 'ECONNREFUSED' }))).to.equal('ECONNREFUSED')
		expect(errorMessage(Object.assign(new Error(''), { errors: { map: () => ['x'] } }))).to.equal('Error')
	})

	it('does not throw for an Error whose errors getter throws', () => {
		const error = new Error('')
		Object.defineProperty(error, 'errors', {
			get() {
				throw new Error('getter boom')
			}
		})

		expect(errorMessage(error)).to.equal('unreadable error')
	})

	it('a message, a code and a name that are not strings count as missing', () => {
		// cast: spec feed deliberately wrong shapes → fallback must pick next field, never print the object.
		const nonStringMessage = Object.assign(new Error(''), { message: { password: 'hunter2' } as never })
		const nonStringCode = Object.assign(new Error(''), { code: { password: 'hunter2' } })
		const nonStringName = Object.assign(new Error(''), { name: 42 as never })

		expect(errorMessage(nonStringMessage)).to.equal('Error')
		expect(errorMessage(nonStringCode)).to.equal('Error')
		expect(errorMessage(nonStringName)).to.equal('unreadable error')
	})

	it('an Error with an empty message, no code and an empty name gives the unreadable placeholder', () => {
		expect(errorMessage(Object.assign(new Error(''), { name: '' }))).to.equal('unreadable error')
	})

	it('returns the placeholder for a string, an object, null and undefined', () => {
		expect(errorMessage('boom')).to.equal('not an Error')
		expect(errorMessage({ message: 'look-alike' })).to.equal('not an Error')
		expect(errorMessage(null)).to.equal('not an Error')
		expect(errorMessage(undefined)).to.equal('not an Error')
	})

	it('does not print or convert a value that holds connection settings', () => {
		const withOptions = { options: { host: 'db.internal.example', password: 'hunter2' } }

		expect(errorMessage(withOptions)).to.equal('not an Error')
	})

	it('does not throw for a value whose conversion to string throws', () => {
		const hostile = Object.create(null) as object
		const throwing = {
			toString() {
				throw new Error('toString boom')
			}
		}

		expect(errorMessage(hostile)).to.equal('not an Error')
		expect(errorMessage(throwing)).to.equal('not an Error')
	})

	it('does not throw for an Error whose message getter throws', () => {
		const error = new Error('x')
		Object.defineProperty(error, 'message', {
			get() {
				throw new Error('getter boom')
			}
		})

		expect(errorMessage(error)).to.equal('unreadable error')
	})

	it('does not throw for a revoked Proxy', () => {
		// revoked Proxy → even `instanceof` throw TypeError → outer catch.
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()

		expect(errorMessage(proxy)).to.equal('unreadable error')
	})
})
