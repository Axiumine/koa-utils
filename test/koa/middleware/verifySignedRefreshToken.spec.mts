import { expect } from 'chai'
import Keygrip from 'keygrip'

import { verifySignedRefreshToken } from '../../../dist/koa/middleware/authenticatedAuthorizationHandler/verifySignedRefreshToken.mjs'
import { expectGraphQLError } from '../../helpers/assertGraphQLError.mjs'
import { setRefreshCookieMode } from '../../helpers/refreshCookieEnv.mjs'

describe('verifySignedRefreshToken', () => {
	const keys = new Keygrip(['k1'])
	const token = '27119032-9043-4a9f-bd4c-9d06fd576290'
	const sig = keys.sign(`refresh_token=${token}`)

	const makeCtx = (cookie?: string) => ({
		request: { header: cookie !== undefined ? { cookie } : {} }
	}) as never

	it('returns refresh:<uuid> (prefix already included) for valid cookie + signature', () => {
		const ctx = makeCtx(`refresh_token=${token}; refresh_token.sig=${sig}`)
		expect(verifySignedRefreshToken(ctx, keys)).to.equal(`refresh:${token}`)
	})

	it('ignores an unrelated cookie after the signed pair', () => {
		// trailing cookie → kill `else if (true)`: mutant write 'val' over signature → 401
		const ctx = makeCtx(`refresh_token=${token}; refresh_token.sig=${sig}; other=val`)
		expect(verifySignedRefreshToken(ctx, keys)).to.equal(`refresh:${token}`)
	})

	it('ignores cookies named after Object.prototype members before the signed pair', () => {
		// Regression guard: the parser once copied every pair into one object under its client-chosen name.
		// Only `refresh_token` and `refresh_token.sig` may be read; any other name must change nothing.
		const ctx = makeCtx(`__proto__=x; constructor=y; toString=z; refresh_token=${token}; refresh_token.sig=${sig}`)
		expect(verifySignedRefreshToken(ctx, keys)).to.equal(`refresh:${token}`)
	})

	it('throws 412 Precondition Failed when no cookie header at all', () => {
		expectGraphQLError(
			() => verifySignedRefreshToken(makeCtx(), keys),
			412,
			'Precondition Failed',
			'No authorization cookie.'
		)
	})

	it('throws 499 Token Required when refresh_token cookie missing', () => {
		expectGraphQLError(
			() => verifySignedRefreshToken(makeCtx('other=val'), keys),
			499,
			'Token Required',
			'Refresh Token Required.'
		)
	})

	it('throws 499 Signature Required when sig cookie missing', () => {
		expectGraphQLError(
			() => verifySignedRefreshToken(makeCtx(`refresh_token=${token}`), keys),
			499,
			'Token Required',
			'Refresh Token Signature Required.'
		)
	})

	describe('duplicate cookies (B-31): a request with 2 pairs is refused, last one no longer wins', () => {
		const planted = '11111111-1111-4111-8111-111111111111'
		const plantedSig = keys.sign(`refresh_token=${planted}`)
		const duplicate = (cookie: string) =>
			expectGraphQLError(() => verifySignedRefreshToken(makeCtx(cookie), keys), 401, 'Unauthorized', 'Duplicate Refresh Cookie')

		it('refuses 2 refresh_token cookies, both signed validly, in either order', () => {
			// planted pair valid under app.keys → old last-wins parse authenticated as whichever came last
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token=${planted}`)
			duplicate(`refresh_token=${planted}; refresh_token=${token}; refresh_token.sig=${sig}`)
		})

		it('refuses 2 refresh_token.sig cookies', () => {
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token.sig=${plantedSig}`)
			duplicate(`refresh_token.sig=BOGUS; refresh_token=${token}; refresh_token.sig=${sig}`)
		})

		it('refuses 2 full pairs, equal or not', () => {
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token=${planted}; refresh_token.sig=${plantedSig}`)
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token=${token}; refresh_token.sig=${sig}`)
		})

		it('counts by name: an empty value counts as a cookie', () => {
			// empty planted value → still a 2nd occurrence → 401, not 499 and not a silent override
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token=`)
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token.sig=`)
			duplicate(`refresh_token=; refresh_token=; refresh_token.sig=${sig}`)
		})

		it('counts a name with no "=" as a cookie too', () => {
			duplicate(`refresh_token=${token}; refresh_token.sig=${sig}; refresh_token`)
		})

		it('refuses before the signature is checked: 2 bogus pairs answer Duplicate, not Invalid signature', () => {
			duplicate('refresh_token=a; refresh_token=b; refresh_token.sig=BOGUS')
		})

		it('refuses before the missing-cookie checks: a duplicated name with no partner answers Duplicate', () => {
			duplicate('refresh_token=a; refresh_token=b')
			duplicate('refresh_token.sig=a; refresh_token.sig=b')
		})

		it('does not mix up the 2 names: 1 refresh_token + 1 refresh_token.sig is not a duplicate', () => {
			expect(verifySignedRefreshToken(makeCtx(`refresh_token.sig=${sig}; refresh_token=${token}`), keys)).to.equal(`refresh:${token}`)
		})

		it('ignores a cookie whose name only starts with the name: refresh_token2, refresh_token.sig2, xrefresh_token', () => {
			const cookie = `refresh_token2=a; refresh_token.sig2=b; xrefresh_token=c; refresh_token=${token}; refresh_token.sig=${sig}`
			expect(verifySignedRefreshToken(makeCtx(cookie), keys)).to.equal(`refresh:${token}`)
		})
	})

	it('throws 401 Unauthorized when signature does not match', () => {
		expectGraphQLError(
			() =>
				verifySignedRefreshToken(
					makeCtx(`refresh_token=${token}; refresh_token.sig=BOGUS`),
					keys
				),
			401,
			'Unauthorized',
			'Invalid Refresh Cookie signature'
		)
	})

	describe('REFRESH_COOKIE_HOST_PREFIX: which pair is read', () => {
		const hostToken = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
		const hostSig = keys.sign(`__Host-refresh_token=${hostToken}`)
		const hostPair = `__Host-refresh_token=${hostToken}; __Host-refresh_token.sig=${hostSig}`
		const oldPair = `refresh_token=${token}; refresh_token.sig=${sig}`
		// pair that a sibling subdomain plants for the parent domain, signed with nothing the server knows
		const planted = 'refresh_token=planted-1; refresh_token=planted-2; refresh_token.sig=x; refresh_token.sig=y'
		// built from code points: a typed U+00A0 is invisible in the source. trim() strip each, an RFC 6265 pair is padded by SP + HTAB only
		const LOOK_ALIKE_SPACES = [0xa0, 0x2000, 0xfeff, 0x3000].map((code) => String.fromCharCode(code))

		const invalid = (cookie: string) =>
			expectGraphQLError(() => verifySignedRefreshToken(makeCtx(cookie), keys), 401, 'Unauthorized', 'Invalid Refresh Cookie signature')
		const duplicate = (cookie: string) =>
			expectGraphQLError(() => verifySignedRefreshToken(makeCtx(cookie), keys), 401, 'Unauthorized', 'Duplicate Refresh Cookie')
		const tokenRequired = (cookie: string) =>
			expectGraphQLError(() => verifySignedRefreshToken(makeCtx(cookie), keys), 499, 'Token Required', 'Refresh Token Required.')
		const sigRequired = (cookie: string) =>
			expectGraphQLError(
				() => verifySignedRefreshToken(makeCtx(cookie), keys),
				499,
				'Token Required',
				'Refresh Token Signature Required.'
			)

		describe('off', () => {
			it('reads the old pair and ignores a complete __Host- pair beside it', () => {
				expect(verifySignedRefreshToken(makeCtx(`${hostPair}; ${oldPair}`), keys)).to.equal(`refresh:${token}`)
			})

			it('a __Host- pair alone is no session: 499 Token Required', () => {
				tokenRequired(hostPair)
			})

			for (const value of [undefined, '', 'false']) {
				it(`the same for ${JSON.stringify(value)}`, () => {
					setRefreshCookieMode(value)
					expect(verifySignedRefreshToken(makeCtx(`${hostPair}; ${oldPair}`), keys)).to.equal(`refresh:${token}`)
				})
			}
		})

		describe('true', () => {
			beforeEach(() => setRefreshCookieMode('true'))

			it('reads the __Host- pair and answers refresh:<uuid> with the token of that pair', () => {
				expect(verifySignedRefreshToken(makeCtx(hostPair), keys)).to.equal(`refresh:${hostToken}`)
			})

			it('ignores a complete old pair beside it, before or after', () => {
				expect(verifySignedRefreshToken(makeCtx(`${oldPair}; ${hostPair}`), keys)).to.equal(`refresh:${hostToken}`)
				expect(verifySignedRefreshToken(makeCtx(`${hostPair}; ${oldPair}`), keys)).to.equal(`refresh:${hostToken}`)
			})

			it('ignores a planted old pair with duplicates beside a complete __Host- pair: neither a duplicate nor an error', () => {
				expect(verifySignedRefreshToken(makeCtx(`${planted}; ${hostPair}`), keys)).to.equal(`refresh:${hostToken}`)
				expect(verifySignedRefreshToken(makeCtx(`${hostPair}; ${planted}`), keys)).to.equal(`refresh:${hostToken}`)
			})

			it('a planted or old pair alone gives no session: 499 Token Required', () => {
				tokenRequired(planted)
				tokenRequired(oldPair)
			})

			it('a half __Host- pair does not fall back to the old pair', () => {
				tokenRequired(`__Host-refresh_token.sig=${hostSig}; ${oldPair}`)
				sigRequired(`__Host-refresh_token=${hostToken}; ${oldPair}`)
			})

			it('refuses duplicates of either __Host- name with 401, before the signature', () => {
				duplicate(`${hostPair}; __Host-refresh_token=${hostToken}`)
				duplicate(`${hostPair}; __Host-refresh_token.sig=${hostSig}`)
				duplicate('__Host-refresh_token=a; __Host-refresh_token=b; __Host-refresh_token.sig=BOGUS')
				duplicate(`${hostPair}; __Host-refresh_token=`)
			})

			it('SECURITY: the signature is checked over the name of the pair: an old-name signature on a __Host- cookie is refused', () => {
				// the pair signed under refresh_token never verifies under __Host-refresh_token
				invalid(`__Host-refresh_token=${token}; __Host-refresh_token.sig=${sig}`)
			})

			it('with no Cookie header it still answers 412', () => {
				expectGraphQLError(() => verifySignedRefreshToken(makeCtx(), keys), 412, 'Precondition Failed', 'No authorization cookie.')
			})

			it('SECURITY: a validly signed pair whose names start with U+00A0 or another Unicode space is no __Host- pair: 499, fixation refused', () => {
				// trim() strip U+00A0; Node read header bytes as latin1 → <0xA0>__Host-refresh_token was read as the __Host- cookie.
				// Browser does not treat it as __Host- → sibling subdomain can set it, signed with its own session → fixation.
				for (const space of LOOK_ALIKE_SPACES) {
					tokenRequired(`${space}__Host-refresh_token=${hostToken}; ${space}__Host-refresh_token.sig=${hostSig}`)
					tokenRequired(`${space}__Host-refresh_token=${hostToken}; ${space}__Host-refresh_token.sig=${hostSig}; ${oldPair}`)
				}
			})

			it('a look-alike pair beside the real __Host- pair counts for nothing: the real one is read, no 401 Duplicate', () => {
				for (const space of LOOK_ALIKE_SPACES) {
					const lookAlike = `${space}__Host-refresh_token=evil; ${space}__Host-refresh_token.sig=evil`
					expect(verifySignedRefreshToken(makeCtx(`${lookAlike}; ${hostPair}`), keys)).to.equal(`refresh:${hostToken}`)
				}
			})

			it('a space or a tab before a name is still stripped', () => {
				expect(verifySignedRefreshToken(makeCtx(` __Host-refresh_token=${hostToken};\t__Host-refresh_token.sig=${hostSig}`), keys)).to.equal(
					`refresh:${hostToken}`
				)
			})
		})

		describe('migrate', () => {
			beforeEach(() => setRefreshCookieMode('migrate'))

			it('SECURITY: a look-alike __Host- pair (leading U+00A0 or another Unicode space) is not one: the old pair is read, or 499 without it', () => {
				for (const space of LOOK_ALIKE_SPACES) {
					const lookAlike = `${space}__Host-refresh_token=${hostToken}; ${space}__Host-refresh_token.sig=${hostSig}`
					expect(verifySignedRefreshToken(makeCtx(`${lookAlike}; ${oldPair}`), keys)).to.equal(`refresh:${token}`)
					tokenRequired(lookAlike)
				}
			})

			it('reads the __Host- pair when it is complete, and ignores the old pair beside it', () => {
				expect(verifySignedRefreshToken(makeCtx(`${oldPair}; ${hostPair}`), keys)).to.equal(`refresh:${hostToken}`)
				expect(verifySignedRefreshToken(makeCtx(`${hostPair}; ${oldPair}`), keys)).to.equal(`refresh:${hostToken}`)
			})

			it('ignores a planted old pair with duplicates beside a complete __Host- pair', () => {
				expect(verifySignedRefreshToken(makeCtx(`${planted}; ${hostPair}`), keys)).to.equal(`refresh:${hostToken}`)
			})

			it('a planted pair alone is read as today: 401 Duplicate', () => {
				duplicate(planted)
			})

			it('reads the old pair as today when there is no __Host- cookie', () => {
				expect(verifySignedRefreshToken(makeCtx(oldPair), keys)).to.equal(`refresh:${token}`)
			})

			it('a half __Host- pair does not hide the old pair: token only, signature only', () => {
				// proxy rule that secure 1 of the 2 names would lock every user out otherwise
				expect(verifySignedRefreshToken(makeCtx(`__Host-refresh_token=${hostToken}; ${oldPair}`), keys)).to.equal(`refresh:${token}`)
				expect(verifySignedRefreshToken(makeCtx(`__Host-refresh_token.sig=${hostSig}; ${oldPair}`), keys)).to.equal(`refresh:${token}`)
			})

			it('refuses duplicates of either __Host- name with 401 when that pair is the complete one', () => {
				duplicate(`${hostPair}; __Host-refresh_token=${hostToken}; ${oldPair}`)
				duplicate(`${hostPair}; __Host-refresh_token.sig=${hostSig}`)
			})

			it('refuses duplicates of the old pair when no __Host- pair is complete', () => {
				duplicate(`${oldPair}; refresh_token=${token}`)
				duplicate(`__Host-refresh_token=${hostToken}; ${oldPair}; refresh_token.sig=${sig}`)
			})

			it('SECURITY: the signature is checked over the name of the pair that was picked', () => {
				invalid(`__Host-refresh_token=${token}; __Host-refresh_token.sig=${sig}`)
				// old cookie carrying a token signed under the __Host- name: refused too
				invalid(`refresh_token=${hostToken}; refresh_token.sig=${hostSig}`)
			})

			it('nothing at all: 499 Token Required, as with the old name', () => {
				tokenRequired('other=1')
			})
		})

		describe('a bad value', () => {
			it('SECURITY: throws an Error that names the variable, at each call', () => {
				setRefreshCookieMode('yes')

				expect(() => verifySignedRefreshToken(makeCtx(oldPair), keys)).to.throw(Error, 'REFRESH_COOKIE_HOST_PREFIX')
			})

			it('throws also when the request has no Cookie header (not 412)', () => {
				setRefreshCookieMode('yes')

				expect(() => verifySignedRefreshToken(makeCtx(), keys)).to.throw(Error, 'REFRESH_COOKIE_HOST_PREFIX')
			})
		})
	})
})
