import { assertFolder } from '@private/files/assertFolder.mjs'
import { expect } from 'chai'

describe('private/files/assertFolder', () => {
	for (const value of ['/tmp', '.', 'relative/dir']) {
		it(`${value} passes`, () => {
			expect(() => assertFolder(value, 'dir')).to.not.throw()
		})
	}

	// '' → path.join gives a name in the cwd
	for (const value of ['', undefined, null, 5, {}]) {
		it(`${JSON.stringify(value)} → TypeError naming the option`, () => {
			expect(() => assertFolder(value, 'tempDir')).to.throw(TypeError, 'Invalid tempDir: expected the path of a folder')
		})
	}
})
