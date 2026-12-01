import { assertReEncodeOptions } from '@private/files/assertReEncodeOptions.mjs'
import { expect } from 'chai'

describe('assertReEncodeOptions', () => {
	it('accepts an empty object and both known keys', () => {
		expect(() => assertReEncodeOptions({})).to.not.throw()
		expect(() => assertReEncodeOptions({ maxPixels: 1000, maxWaiting: 5 })).to.not.throw()
	})

	// misspelt key → default limit applies in silence, caller believes its own is in force
	it('SECURITY: rejects a misspelt key, the default limit would apply in silence', () => {
		expect(() => assertReEncodeOptions({ maxPixel: 1000 } as never)).to.throw(TypeError, 'Unknown key in options: maxPixel')
		expect(() => assertReEncodeOptions({ maxwaiting: 1 } as never)).to.throw(TypeError, 'Unknown key in options: maxwaiting')
	})

	// webpLossless = key of private reEncode only → never reachable from the public functions
	it('rejects the key of the private encoder, webpLossless', () => {
		expect(() => assertReEncodeOptions({ webpLossless: false } as never)).to.throw(TypeError, 'Unknown key in options: webpLossless')
	})

	// cast: JS caller may pass anything
	for (const value of [null, 5, 'maxPixels']) {
		it(`rejects ${JSON.stringify(value)}: not an object`, () => {
			expect(() => assertReEncodeOptions(value as never)).to.throw(TypeError, 'Invalid options: expected an object')
		})
	}

	it('rejects a limit that is not a whole number from 1', () => {
		expect(() => assertReEncodeOptions({ maxPixels: 0 })).to.throw(TypeError, 'Invalid maxPixels')
		expect(() => assertReEncodeOptions({ maxWaiting: Number.NaN })).to.throw(TypeError, 'Invalid maxWaiting')
	})
})
