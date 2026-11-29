// resolvePdfOptions: defaults + refusal of wrong options.
import { resolvePdfOptions } from '@private/pdf/resolvePdfOptions.mjs'
import { expect } from 'chai'

const DEFAULTS = ['javaScript', 'actions', 'embeddedFiles', 'multimedia', 'metadata']

describe('resolvePdfOptions', () => {
	it('by default removes active content and hidden data', () => {
		expect([...resolvePdfOptions({}).strip]).to.deep.equal(DEFAULTS)
		expect([...resolvePdfOptions({ strip: {} }).strip]).to.deep.equal(DEFAULTS)
		expect([...resolvePdfOptions({ strip: undefined }).strip]).to.deep.equal(DEFAULTS)
	})

	it('adds and drops what the caller says, undefined keeps the default', () => {
		const { strip } = resolvePdfOptions({ strip: { actions: false, forms: true, metadata: undefined } })

		expect([...strip]).to.deep.equal(['javaScript', 'embeddedFiles', 'multimedia', 'metadata', 'forms'])
	})

	it('gives a file 30 seconds unless told otherwise', () => {
		expect(resolvePdfOptions({}).timeout).to.equal(30_000)
		expect(resolvePdfOptions({ timeout: undefined }).timeout).to.equal(30_000)
		expect(resolvePdfOptions({ timeout: 1 }).timeout).to.equal(1)
		expect(resolvePdfOptions({ timeout: 2_147_483_647 }).timeout).to.equal(2_147_483_647)
	})

	it('lets 100 calls wait unless told otherwise', () => {
		expect(resolvePdfOptions({}).maxWaiting).to.equal(100)
		expect(resolvePdfOptions({ maxWaiting: undefined }).maxWaiting).to.equal(100)
		expect(resolvePdfOptions({ maxWaiting: 1 }).maxWaiting).to.equal(1)
		expect(resolvePdfOptions({ maxWaiting: Number.MAX_SAFE_INTEGER }).maxWaiting).to.equal(Number.MAX_SAFE_INTEGER)
	})

	const RANGE = 'Invalid reEncode.timeout: expected a whole number from 1 to 2147483647'
	const LINE = `Invalid reEncode.maxWaiting: expected a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`

	const wrong: { options: unknown; message: string }[] = [
		{ options: { timeout: 0 }, message: RANGE },
		{ options: { timeout: 1.5 }, message: RANGE },
		{ options: { timeout: 2_147_483_648 }, message: RANGE },
		{ options: { timeout: '5' }, message: RANGE },
		{ options: { timeout: null }, message: RANGE },
		{ options: { maxWaiting: 0 }, message: LINE },
		{ options: { maxWaiting: 1.5 }, message: LINE },
		{ options: { maxWaiting: Number.POSITIVE_INFINITY }, message: LINE },
		{ options: { maxWaiting: '3' }, message: LINE },
		{ options: { maxwaiting: 3 }, message: 'Unknown key in reEncode: maxwaiting' },
		{ options: { links: true }, message: 'Unknown key in reEncode: links' },
		{ options: { strip: { javascript: false } }, message: 'Unknown key in strip: javascript' },
		{ options: { strip: { links: 'yes' } }, message: 'Invalid strip.links: expected a boolean' },
		{ options: { strip: { links: null } }, message: 'Invalid strip.links: expected a boolean' },
		{ options: { strip: null }, message: 'Invalid strip: expected an object' },
		{ options: { strip: true }, message: 'Invalid strip: expected an object' },
		{ options: 'all', message: 'Invalid reEncode: expected an object' },
		{ options: null, message: 'Invalid reEncode: expected an object' }
	]

	for (const { options, message } of wrong) {
		it(`${JSON.stringify(options)} → TypeError`, () => {
			expect(() => resolvePdfOptions(options as never)).to.throw(TypeError, message)
		})
	}
})
