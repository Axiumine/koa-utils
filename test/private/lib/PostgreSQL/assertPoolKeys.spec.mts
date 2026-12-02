import { assertPoolKeys } from '@private/lib/PostgreSQL/assertPoolKeys.mjs'
import { expect } from 'chai'

// every key of ICreatePoolOptions. New option → add here AND in assertPoolKeys: Record type there fail compile first
const KNOWN = [
	'driver',
	'url',
	'max',
	'applicationName',
	'logger',
	'counter',
	'connectTimeoutMs',
	'keepAlive',
	'keepAliveInitialDelayMs',
	'checkoutTimeoutMs',
	'requireTls'
]

describe('assertPoolKeys', () => {
	for (const key of KNOWN) {
		it(`accepts ${key}, with a value and with undefined`, () => {
			expect(() => assertPoolKeys({ [key]: 1 }), key).to.not.throw()
			expect(() => assertPoolKeys({ [key]: undefined }), key).to.not.throw()
		})
	}

	it('accepts all of them together, and an empty object', () => {
		expect(() => assertPoolKeys(Object.fromEntries(KNOWN.map((key) => [key, 1])))).to.not.throw()
		expect(() => assertPoolKeys({})).to.not.throw()
	})

	it('refuses a key outside the list with the message of the shared helper, case and spelling exact', () => {
		for (const key of ['requireTLS', 'RequireTls', 'ssl', 'connectionString', 'checkoutTimeout', 'max ', '']) {
			expect(() => assertPoolKeys({ [key]: true }), key).to.throw(TypeError, `Unknown key in options: ${key}`)
		}
	})

	it('refuses an unknown key beside known ones, and one whose value is undefined', () => {
		expect(() => assertPoolKeys({ max: 1, requireTLS: true })).to.throw(TypeError, 'Unknown key in options: requireTLS')
		expect(() => assertPoolKeys({ requireTLS: undefined })).to.throw(TypeError, 'Unknown key in options: requireTLS')
	})

	it('refuses what is not an object', () => {
		for (const value of [null, undefined, 'options', 42, true, Symbol('x')]) {
			expect(() => assertPoolKeys(value), String(typeof value)).to.throw(TypeError, 'Invalid options: expected an object')
		}
	})
})
