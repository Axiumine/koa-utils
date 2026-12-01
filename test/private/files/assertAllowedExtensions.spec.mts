import { assertAllowedExtensions, SAFE_EXTENSION } from '@private/files/assertAllowedExtensions.mjs'
import { expect } from 'chai'

const MESSAGE = "Invalid allowedExtensions: expected a non-empty array of lower-case extensions such as ['.jpg']"

describe('assertAllowedExtensions', () => {
	it('accepts one extension, several, digits, and 16 characters after the dot', () => {
		expect(() => assertAllowedExtensions(['.jpg'], 'allowedExtensions')).to.not.throw()
		expect(() => assertAllowedExtensions(['.jpg', '.jpeg', '.png'], 'allowedExtensions')).to.not.throw()
		expect(() => assertAllowedExtensions(['.mp4', '.7z'], 'allowedExtensions')).to.not.throw()
		expect(() => assertAllowedExtensions([`.${'a'.repeat(16)}`], 'allowedExtensions')).to.not.throw()
	})

	// empty = refuse every upload. Upper case = never match: client ext lower-cased before compare. No dot / 17 chars / space → never kept in stored name
	for (const value of [
		[],
		['jpg'],
		['.JPG'],
		['.'],
		[`.${'a'.repeat(17)}`],
		['.p hp'],
		['.tar.gz'],
		['.jpg', ''],
		['.jpg', 5],
		// non-string entry that reads as a valid extension once coerced: typeof check is what refuses it
		[['.jpg']],
		['.jpg\n'],
		'.jpg',
		null,
		undefined,
		{ 0: '.jpg', length: 1 }
	]) {
		it(`SECURITY: rejects ${JSON.stringify(value) ?? 'undefined'} with a TypeError`, () => {
			expect(() => assertAllowedExtensions(value, 'allowedExtensions')).to.throw(TypeError, MESSAGE)
		})
	}

	it('names the option it was given', () => {
		expect(() => assertAllowedExtensions([], 'other')).to.throw(TypeError, 'Invalid other: expected')
	})
})

describe('SAFE_EXTENSION', () => {
	// shape the stored name keeps: dot + 1..16 of [a-z0-9]. Anchors matter: no newline, no prefix, no suffix
	it('matches a dot and 1 to 16 lower-case letters or digits only', () => {
		for (const ok of ['.a', '.jpg', '.7z', '.0', `.${'z'.repeat(16)}`]) expect(SAFE_EXTENSION.test(ok), ok).to.equal(true)
		for (const bad of ['', '.', 'jpg', '.JPG', '.j-g', '.j g', '.jpg\n', 'x.jpg', '.jpg.png', `.${'z'.repeat(17)}`, '.\u0000pdf', '.é']) {
			expect(SAFE_EXTENSION.test(bad), JSON.stringify(bad)).to.equal(false)
		}
	})
})
