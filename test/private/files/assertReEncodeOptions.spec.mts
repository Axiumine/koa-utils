import { assertReEncodeOptions } from '@private/files/assertReEncodeOptions.mjs'
import { expect } from 'chai'

describe('assertReEncodeOptions', () => {
	it('accepts an empty object and every known key', () => {
		expect(() => assertReEncodeOptions({})).to.not.throw()
		expect(() => assertReEncodeOptions({ maxPixels: 1000, maxWaiting: 5 })).to.not.throw()
		expect(() => assertReEncodeOptions({ maxPixels: 1000, maxWaiting: 5, timeout: 1000, maxOutputBytes: 1 })).to.not.throw()
	})

	// key missing from known list → option refused by key check. Each key alone must pass
	for (const key of ['timeout', 'maxOutputBytes'] as const) {
		it(`knows the key ${key}`, () => {
			expect(() => assertReEncodeOptions({ [key]: 1000 })).to.not.throw()
		})
	}

	// misspelt → default timeout (120 s) applies in silence, no cap at all
	it('SECURITY: rejects a misspelt timeout or maxOutputBytes', () => {
		expect(() => assertReEncodeOptions({ timeOut: 1000 } as never)).to.throw(TypeError, 'Unknown key in options: timeOut')
		expect(() => assertReEncodeOptions({ maxOutputByte: 1 } as never)).to.throw(TypeError, 'Unknown key in options: maxOutputByte')
	})

	// private encoder keys, never reachable from the 3 public functions
	it('rejects the mode of the private encoder', () => {
		expect(() => assertReEncodeOptions({ mode: 0o600 } as never)).to.throw(TypeError, 'Unknown key in options: mode')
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
		expect(() => assertReEncodeOptions({ timeout: 3_600_001 })).to.throw(TypeError, 'Invalid timeout')
		expect(() => assertReEncodeOptions({ maxOutputBytes: 0 })).to.throw(TypeError, 'Invalid maxOutputBytes')
	})
})
