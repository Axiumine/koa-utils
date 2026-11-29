import { replaceExtension } from '@private/files/replaceExtension.mjs'
import { expect } from 'chai'

describe('replaceExtension', () => {
	it('swaps only the last extension, dots in folders and name untouched', () => {
		expect(replaceExtension('/a.b/my.photo.jpeg', 'webp')).to.equal('/a.b/my.photo.webp')
	})

	it('returns a path without a dot unchanged', () => {
		expect(replaceExtension('/a/photo', 'webp')).to.equal('/a/photo')
	})

	it('a dot in a folder name is not an extension', () => {
		expect(replaceExtension('/srv/app.v2/tmp/photo', 'webp')).to.equal('/srv/app.v2/tmp/photo')
	})
})
