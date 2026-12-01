import { accessTokenOptions, refreshTokenOptions } from '@lib/tokenOptions.mjs'
import { expect } from 'chai'
import { dotenvConfigRanOnFreshImport } from '../helpers/dotenvProbe.mjs'

describe('tokenOptions', () => {
	it('access + refresh share same base shape', () => {
		expect(accessTokenOptions).to.deep.equal(refreshTokenOptions)
	})

	it('httpOnly = true', () => {
		expect(accessTokenOptions.httpOnly).to.equal(true)
		expect(refreshTokenOptions.httpOnly).to.equal(true)
	})

	it('sameSite = Strict', () => {
		expect(accessTokenOptions.sameSite).to.equal('Strict')
		expect(refreshTokenOptions.sameSite).to.equal('Strict')
	})

	it('secure = false (TLS terminated at Nginx, see CLAUDE.md)', () => {
		expect(accessTokenOptions.secure).to.equal(false)
		expect(refreshTokenOptions.secure).to.equal(false)
	})

	it('no expirationDate: it is not an HTTP cookie attribute, the cookies library ignored it', () => {
		expect(accessTokenOptions).to.not.have.property('expirationDate')
		expect(refreshTokenOptions).to.not.have.property('expirationDate')
	})

	it('loads the dotenv file when the module is evaluated', async () => {
		expect(await dotenvConfigRanOnFreshImport(new URL('../../dist/lib/tokenOptions.mjs', import.meta.url).href)).to.equal(true)
	})

	it('refreshTokenOptions has exactly the base keys (covers closing brace)', () => {
		const keys = Object.keys(refreshTokenOptions)
		expect(keys.sort()).to.deep.equal(['httpOnly', 'sameSite', 'secure'])
	})
})
