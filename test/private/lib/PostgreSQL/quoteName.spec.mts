import { quoteName } from '@private/lib/PostgreSQL/quoteName.mjs'
import { expect } from 'chai'

describe('quoteName', () => {
	it('quotes a plain name and keeps its case', () => {
		expect(quoteName('app')).to.equal('"app"')
		expect(quoteName('Sales')).to.equal('"Sales"')
		expect(quoteName('_a$1')).to.equal('"_a$1"')
	})

	it('quotes each part of schema.name apart, with the dot outside the quotes', () => {
		expect(quoteName('app.orders')).to.equal('"app"."orders"')
		expect(quoteName('Sales.Orders')).to.equal('"Sales"."Orders"')
		expect(quoteName('s$.t$')).to.equal('"s$"."t$"')
	})

	it('adds exactly two quotes per part and changes no other character', () => {
		for (const name of ['a', 'A', 'a.b', 'A.B', 'x'.repeat(63), `${'x'.repeat(63)}.${'Y'.repeat(63)}`]) {
			const quoted = quoteName(name)
			expect(quoted.replaceAll('"', ''), name).to.equal(name)
			expect(quoted.split('"').length - 1, name).to.equal(2 * name.split('.').length)
		}
	})
})
