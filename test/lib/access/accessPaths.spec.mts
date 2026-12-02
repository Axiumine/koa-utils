/**
 * Tests for lib/access/accessPaths.mts
 *
 * Defaults = published contract: exactly what the flows did before they took a `paths`
 * map → a change here silently repoint every consumer not overriding the key.
 * Asserted literally, not derived, on purpose.
 */
import {
	DEFAULT_RESET_PWD_PATHS,
	DEFAULT_VERIFY_EMAIL_PATHS,
	resolveResetPwdPaths,
	resolveVerifyEmailPaths
} from '../../../dist/lib/access/accessPaths.mjs'
import { expect } from 'chai'

describe('DEFAULT_RESET_PWD_PATHS', () => {
	it('is the UserBase layout, verbatim', () => {
		expect(DEFAULT_RESET_PWD_PATHS).to.deep.equal({
			email: 'login.email',
			password: 'login.password',
			name: 'personalData.name',
			resetDateReq: 'account.resetDateReq',
			resetHash: 'account.resetHash',
			deleted: 'account.deleted',
			disabled: 'account.disabled',
			valid: 'account.email.valid',
			resetClear: ['account.resetDateReq', 'account.resetHash']
		})
	})

	it('points valid at the slot the activation flow flips, so a reset verifies the same field', () => {
		expect(DEFAULT_RESET_PWD_PATHS.valid).to.equal(DEFAULT_VERIFY_EMAIL_PATHS.valid)
	})

	it('does not name any activation token slot: a reset path never reads or writes them', () => {
		// 2-hash invariant. Reset paths name `valid` only → hash, requestTimes, dateLastReq stay untouchable from reset.
		const resetPaths = Object.values(DEFAULT_RESET_PWD_PATHS).flat()
		for (const slot of ['hash', 'requestTimes', 'dateLastReq', 'newEmailTmp'] as const) {
			expect(resetPaths, slot).to.not.include(DEFAULT_VERIFY_EMAIL_PATHS[slot])
		}
		for (const path of DEFAULT_VERIFY_EMAIL_PATHS.verifyClear) {
			expect(resetPaths).to.not.include(path)
		}
	})

	it('points the account-state flags at the same slots the verification flow guards', () => {
		// Both flows must agree on what "account gone / locked out" mean. Different fields →
		// a reset succeed on an account the verify-email chain refuse.
		expect(DEFAULT_RESET_PWD_PATHS.deleted).to.equal(DEFAULT_VERIFY_EMAIL_PATHS.deleted)
		expect(DEFAULT_RESET_PWD_PATHS.disabled).to.equal(DEFAULT_VERIFY_EMAIL_PATHS.disabled)
	})

	it('is frozen, so a consumer cannot mutate the defaults of every other consumer', () => {
		expect(Object.isFrozen(DEFAULT_RESET_PWD_PATHS)).to.equal(true)
		expect(Object.isFrozen(DEFAULT_RESET_PWD_PATHS.resetClear)).to.equal(true)
	})

	it('keeps resetHash disjoint from the verification hash slot', () => {
		expect(DEFAULT_RESET_PWD_PATHS.resetHash).to.not.equal(DEFAULT_VERIFY_EMAIL_PATHS.hash)
	})
})

describe('resolveResetPwdPaths', () => {
	it('with no argument returns the defaults', () => {
		expect(resolveResetPwdPaths()).to.deep.equal({ ...DEFAULT_RESET_PWD_PATHS })
	})

	it('overrides only the keys supplied', () => {
		const resolved = resolveResetPwdPaths({ email: 'mail', name: 'profile.fullName' })
		expect(resolved.email).to.equal('mail')
		expect(resolved.name).to.equal('profile.fullName')
		expect(resolved.password).to.equal('login.password')
		expect(resolved.resetClear).to.deep.equal(['account.resetDateReq', 'account.resetHash'])
	})

	it('takes resetClear as given — it is never derived from the leaf paths', () => {
		// strict-subdocument layout: 1 container path to unset, 2 leaves to read
		const resolved = resolveResetPwdPaths({
			resetDateReq: 'resetPwd.resetDateReq',
			resetHash: 'resetPwd.resetHash',
			resetClear: ['resetPwd']
		})
		expect(resolved.resetClear).to.deep.equal(['resetPwd'])
	})

	it('does not return the frozen default object itself', () => {
		expect(resolveResetPwdPaths()).to.not.equal(DEFAULT_RESET_PWD_PATHS)
	})

	it('a layout that overrides email but not valid inherits the default valid path', () => {
		// hazard documented in lib-access.md + JSDoc: plain spread → own layout still writes account.email.valid
		expect(resolveResetPwdPaths({ email: 'mail' }).valid).to.equal('account.email.valid')
	})

	it('takes its own valid path, and an explicit undefined switches the write off', () => {
		expect(resolveResetPwdPaths({ valid: 'state.verified' }).valid).to.equal('state.verified')

		const off = resolveResetPwdPaths({ valid: undefined })
		expect(off.valid).to.equal(undefined)
		expect('valid' in off).to.equal(true)
		// other keys keep default
		expect(off.password).to.equal('login.password')
	})
})

describe('DEFAULT_VERIFY_EMAIL_PATHS', () => {
	it('is the UserBase layout, verbatim', () => {
		expect(DEFAULT_VERIFY_EMAIL_PATHS).to.deep.equal({
			email: 'login.email',
			valid: 'account.email.valid',
			hash: 'account.email.hash',
			dateLastReq: 'account.email.dateLastReq',
			requestTimes: 'account.email.requestTimes',
			newEmailTmp: 'account.email.newEmailTmp',
			deleted: 'account.deleted',
			disabled: 'account.disabled',
			verifyClear: ['account.email.hash', 'account.email.dateLastReq', 'account.email.requestTimes'],
			emailChangeClear: [
				'account.email.hash',
				'account.email.dateLastReq',
				'account.email.requestTimes',
				'account.email.newEmailTmp'
			]
		})
	})

	it('is frozen, including both clear lists', () => {
		expect(Object.isFrozen(DEFAULT_VERIFY_EMAIL_PATHS)).to.equal(true)
		expect(Object.isFrozen(DEFAULT_VERIFY_EMAIL_PATHS.verifyClear)).to.equal(true)
		expect(Object.isFrozen(DEFAULT_VERIFY_EMAIL_PATHS.emailChangeClear)).to.equal(true)
	})

	it('never clears the live email address or the valid flag', () => {
		for (const path of [...DEFAULT_VERIFY_EMAIL_PATHS.verifyClear, ...DEFAULT_VERIFY_EMAIL_PATHS.emailChangeClear]) {
			expect(path).to.not.equal(DEFAULT_VERIFY_EMAIL_PATHS.email)
			expect(path).to.not.equal(DEFAULT_VERIFY_EMAIL_PATHS.valid)
		}
	})
})

describe('resolveVerifyEmailPaths', () => {
	it('with no argument returns the defaults', () => {
		expect(resolveVerifyEmailPaths()).to.deep.equal({ ...DEFAULT_VERIFY_EMAIL_PATHS })
	})

	it('overrides only the keys supplied', () => {
		const resolved = resolveVerifyEmailPaths({ email: 'mail', verifyClear: ['verification'] })
		expect(resolved.email).to.equal('mail')
		expect(resolved.verifyClear).to.deep.equal(['verification'])
		expect(resolved.emailChangeClear).to.deep.equal(DEFAULT_VERIFY_EMAIL_PATHS.emailChangeClear)
		expect(resolved.hash).to.equal('account.email.hash')
	})

	it('does not return the frozen default object itself', () => {
		expect(resolveVerifyEmailPaths()).to.not.equal(DEFAULT_VERIFY_EMAIL_PATHS)
	})
})
