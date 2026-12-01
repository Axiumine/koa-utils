import { inspect } from 'node:util'

import { hideConnectionString } from '@private/lib/PostgreSQL/hideConnectionString.mjs'
import { expect } from 'chai'

const URL_TEXT = 'postgres://app_role:S3cret-Pw@db.example:5432/app?sslmode=verify-full'

describe('hideConnectionString', () => {
	it('SECURITY: makes connectionString non-enumerable, so inspect and JSON.stringify of the pool print no URL and no password', () => {
		const pool = { options: { connectionString: URL_TEXT, max: 4 } }
		hideConnectionString(pool)
		expect(Object.keys(pool.options)).to.deep.equal(['max'])
		for (const text of [inspect(pool, { depth: 6 }), JSON.stringify(pool), JSON.stringify(pool.options)]) {
			expect(text).to.not.contain('S3cret-Pw')
			expect(text).to.not.contain('postgres://')
		}
	})

	it('keeps the value, and keeps it readable, writable and configurable by name', () => {
		const pool = { options: { connectionString: URL_TEXT } }
		hideConnectionString(pool)
		expect(pool.options.connectionString).to.equal(URL_TEXT)
		expect(Object.getOwnPropertyDescriptor(pool.options, 'connectionString')).to.deep.equal({
			value: URL_TEXT,
			writable: true,
			enumerable: false,
			configurable: true
		})
	})

	it('does not touch the other settings', () => {
		const pool = { options: { connectionString: URL_TEXT, max: 4, application_name: 'app' } }
		hideConnectionString(pool)
		expect({ ...pool.options }).to.deep.equal({ max: 4, application_name: 'app' })
		expect(Object.getOwnPropertyDescriptor(pool.options, 'max')?.enumerable).to.equal(true)
	})

	it('is a no-op for a pool with no options object', () => {
		// undefined, null, string, number → none is an object to define a property on
		for (const options of [undefined, null, 'text', 7]) expect(() => hideConnectionString({ options })).to.not.throw()
		expect(() => hideConnectionString({})).to.not.throw()
	})

	describe('options that cannot be redefined', () => {
		// pool exist already when hide run → throw here = pool leak + undocumented error. Hide best effort: leave as is
		const locked: [string, () => Record<string, unknown>][] = [
			['a frozen options object', () => Object.freeze({ connectionString: URL_TEXT, max: 4 })],
			['a sealed options object', () => Object.seal({ connectionString: URL_TEXT, max: 4 })],
			[
				'a non-configurable connectionString',
				() => Object.defineProperty({ max: 4 }, 'connectionString', { value: URL_TEXT, enumerable: true, configurable: false })
			]
		]

		for (const [name, make] of locked) {
			it(`does not throw for ${name}, and leaves the setting as it was`, () => {
				const options = make()
				const before = Object.getOwnPropertyDescriptor(options, 'connectionString')
				expect(() => hideConnectionString({ options })).to.not.throw()
				expect(Object.getOwnPropertyDescriptor(options, 'connectionString')).to.deep.equal(before)
				expect(options['connectionString']).to.equal(URL_TEXT)
				expect(Object.keys(options)).to.include('connectionString')
			})
		}
	})

	it('is a no-op for options with no own connectionString: nothing is created, the inherited one is left alone', () => {
		const bare: Record<string, unknown> = { max: 4 }
		hideConnectionString({ options: bare })
		expect(Object.getOwnPropertyNames(bare)).to.deep.equal(['max'])
		const inherited: Record<string, unknown> = Object.create({ connectionString: URL_TEXT }) as Record<string, unknown>
		hideConnectionString({ options: inherited })
		expect(Object.getOwnPropertyNames(inherited)).to.deep.equal([])
		expect(inherited['connectionString']).to.equal(URL_TEXT)
	})
})
