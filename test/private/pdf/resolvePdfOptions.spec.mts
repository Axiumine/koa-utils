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

	it('lets the web and mail through unless told otherwise', () => {
		expect(resolvePdfOptions({}).linkSchemes).to.deep.equal(['http', 'https', 'mailto'])
		expect(resolvePdfOptions({ linkSchemes: undefined }).linkSchemes).to.deep.equal(['http', 'https', 'mailto'])
	})

	it('takes the list of schemes of the caller, empty included, as a copy', () => {
		const given = ['https', 'tel', 'x-app+v2.1']
		const { linkSchemes } = resolvePdfOptions({ linkSchemes: given })

		expect(linkSchemes).to.deep.equal(['https', 'tel', 'x-app+v2.1'])
		expect(linkSchemes).to.not.equal(given)
		expect(resolvePdfOptions({ linkSchemes: [] }).linkSchemes).to.deep.equal([])
	})

	const RANGE = 'Invalid reEncode.timeout: expected a whole number from 1 to 2147483647'
	const SCHEMES = 'Invalid reEncode.linkSchemes: expected a list of schemes in lower case, such as "https"'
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
		{ options: { linkSchemes: 'https' }, message: SCHEMES },
		{ options: { linkSchemes: null }, message: SCHEMES },
		{ options: { linkSchemes: [5] }, message: SCHEMES },
		{ options: { linkSchemes: ['https', null] }, message: SCHEMES },
		{ options: { linkSchemes: ['HTTPS'] }, message: SCHEMES },
		{ options: { linkSchemes: ['https:'] }, message: SCHEMES },
		{ options: { linkSchemes: [''] }, message: SCHEMES },
		{ options: { linkSchemes: ['1app'] }, message: SCHEMES },
		{ options: { linkSchemes: ['my app'] }, message: SCHEMES },
		// holes: `every` skips them → sparse list used to pass. Hole = undefined, fail
		{ options: { linkSchemes: new Array<string>(3) }, message: SCHEMES },
		{ options: { linkSchemes: Object.assign(['https'], { 2: 'http' }) }, message: SCHEMES },
		{ options: { linkSchemes: Object.assign(new Array<string>(1), { length: 2 }) }, message: SCHEMES },
		{ options: { linkschemes: ['https'] }, message: 'Unknown key in reEncode: linkschemes' },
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
