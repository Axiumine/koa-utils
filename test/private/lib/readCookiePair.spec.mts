/**
 * Tests for private/lib/readCookiePair.mts
 *
 * 1 reader for the signed refresh cookie pair. Count by name, last value wins in `token` / `signature`, caller refuse count > 1.
 * Name arg → pair `<name>` + `<name>.sig`, nothing else read.
 */
import { carriesHostPair, isCompletePair, readCookiePair, readRefreshCookiePair } from '@private/lib/readCookiePair.mjs'
import { expect } from 'chai'

// Built from code points: a typed U+00A0 is invisible in the source. Every one of them is stripped by String.prototype.trim().
const NBSP = String.fromCharCode(0xa0)
const UNICODE_SPACES = [0xa0, 0x2000, 0x2003, 0x3000, 0xfeff, 0x85, 0x0b, 0x0c, 0x1680, 0x202f, 0x205f].map((code) =>
	String.fromCharCode(code)
)

describe('private/lib/readCookiePair', () => {
	it('reads the value and the signature of one pair, each counted once', () => {
		expect(readCookiePair('refresh_token=abc; refresh_token.sig=XYZ', 'refresh_token')).to.deep.equal({
			token: 'abc',
			signature: 'XYZ',
			tokenCount: 1,
			signatureCount: 1
		})
	})

	it('answers undefined and 0 when the names are absent', () => {
		expect(readCookiePair('other=1', 'refresh_token')).to.deep.equal({
			token: undefined,
			signature: undefined,
			tokenCount: 0,
			signatureCount: 0
		})
		expect(readCookiePair('', 'refresh_token')).to.deep.equal({ token: undefined, signature: undefined, tokenCount: 0, signatureCount: 0 })
	})

	it('counts each name apart: only the value, only the signature', () => {
		expect(readCookiePair('refresh_token=abc', 'refresh_token')).to.deep.equal({
			token: 'abc',
			signature: undefined,
			tokenCount: 1,
			signatureCount: 0
		})
		expect(readCookiePair('refresh_token.sig=XYZ', 'refresh_token')).to.deep.equal({
			token: undefined,
			signature: 'XYZ',
			tokenCount: 0,
			signatureCount: 1
		})
	})

	it('counts every occurrence, keeps the last value', () => {
		const pair = readCookiePair('refresh_token=a; refresh_token.sig=1; refresh_token=b; refresh_token.sig=2; refresh_token=c', 'refresh_token')
		expect(pair).to.deep.equal({ token: 'c', signature: '2', tokenCount: 3, signatureCount: 2 })
	})

	it('counts an empty value and a name with no "=" as present', () => {
		const pair = readCookiePair('refresh_token=; refresh_token.sig=; refresh_token', 'refresh_token')
		expect(pair.tokenCount).to.equal(2)
		expect(pair.signatureCount).to.equal(1)
		expect(pair.token).to.equal(undefined)
		expect(pair.signature).to.equal('')
	})

	it('trims the space after ";" and keeps text up to the next "="', () => {
		// value cut at 2nd "=": as the parser did before, base64 padding never appears in a uuid or a Keygrip signature
		expect(readCookiePair('  refresh_token=a=b ;refresh_token.sig=c', 'refresh_token')).to.deep.equal({
			token: 'a',
			signature: 'c',
			tokenCount: 1,
			signatureCount: 1
		})
	})

	it('strips spaces and tabs around a pair, in any mix, front and back', () => {
		expect(readCookiePair('\trefresh_token=a\t ; \t refresh_token.sig=b \t', 'refresh_token')).to.deep.equal({
			token: 'a',
			signature: 'b',
			tokenCount: 1,
			signatureCount: 1
		})
		expect(readCookiePair(' \t \trefresh_token=a;refresh_token.sig=b', 'refresh_token').tokenCount).to.equal(1)
		expect(readCookiePair('refresh_token=a;refresh_token.sig=b\t\t  ', 'refresh_token').signature).to.equal('b')
	})

	it('a header, or a piece of it, that is only spaces and tabs holds no cookie', () => {
		// both loops must stop at the ends of the text
		for (const header of [' ', '\t', ' \t \t', ';', ' ; \t ;', 'refresh_token=a; \t ']) {
			const pair = readCookiePair(header, 'refresh_token')
			expect(pair.signatureCount, JSON.stringify(header)).to.equal(0)
			expect(pair.tokenCount, JSON.stringify(header)).to.equal(header.startsWith('refresh_token') ? 1 : 0)
		}
	})

	it('SECURITY: a name that starts with any other white space is another name, so it counts for neither name of the pair', () => {
		// String.prototype.trim() strip U+00A0 + every Unicode space, Node read header bytes as latin1 → 0xA0 byte + '__Host-refresh_token'
		// was read as the __Host- cookie, which a browser never treats as __Host- and a sibling subdomain can therefore set
		for (const name of ['__Host-refresh_token', 'refresh_token']) {
			for (const space of UNICODE_SPACES) {
				const label = `${JSON.stringify(space)} before ${name}`
				expect(readCookiePair(`${space}${name}=a; ${space}${name}.sig=b`, name), label).to.deep.equal({
					token: undefined,
					signature: undefined,
					tokenCount: 0,
					signatureCount: 0
				})
				// behind a real space or tab, and in the middle of a header, the same
				expect(readCookiePair(`other=1; \t${space}${name}=a; ${space}${name}.sig=b`, name).tokenCount, label).to.equal(0)
			}
		}
	})

	it('a space that is not an ASCII space or tab is no padding of the value either', () => {
		// trim() also cut the back: a value that end in U+00A0 is another value
		const [ideographic, emSpace] = [String.fromCharCode(0x3000), String.fromCharCode(0x2003)]

		expect(readCookiePair(`refresh_token=a${NBSP}; refresh_token.sig=b${ideographic}${emSpace}`, 'refresh_token')).to.deep.equal({
			token: `a${NBSP}`,
			signature: `b${ideographic}${emSpace}`,
			tokenCount: 1,
			signatureCount: 1
		})
	})

	it('the real name still counts when a look-alike with a leading U+00A0 sits next to it', () => {
		const pair = readCookiePair(`${NBSP}__Host-refresh_token=evil; __Host-refresh_token=a; __Host-refresh_token.sig=b`, '__Host-refresh_token')

		expect(pair).to.deep.equal({ token: 'a', signature: 'b', tokenCount: 1, signatureCount: 1 })
	})

	it('reads the name it is given, and only that pair', () => {
		const header = 'refresh_token=old; refresh_token.sig=oldsig; __Host-refresh_token=new; __Host-refresh_token.sig=newsig'
		expect(readCookiePair(header, '__Host-refresh_token')).to.deep.equal({
			token: 'new',
			signature: 'newsig',
			tokenCount: 1,
			signatureCount: 1
		})
		expect(readCookiePair(header, 'refresh_token')).to.deep.equal({ token: 'old', signature: 'oldsig', tokenCount: 1, signatureCount: 1 })
	})

	it('ignores names that only start or end like the pair', () => {
		const header = 'refresh_token2=a; refresh_token.sig2=b; xrefresh_token=c; x.refresh_token.sig=d; refresh_token.sig.sig=e'
		expect(readCookiePair(header, 'refresh_token')).to.deep.equal({ token: undefined, signature: undefined, tokenCount: 0, signatureCount: 0 })
	})

	it('never lets the request pick a property: Object.prototype names change nothing', () => {
		// regression guard: parser once copied each pair into 1 object under the client name → `constructor` / `__proto__` writable
		const pair = readCookiePair('__proto__=x; constructor=y; toString=z; refresh_token=a; refresh_token.sig=b', 'refresh_token')
		expect(pair).to.deep.equal({ token: 'a', signature: 'b', tokenCount: 1, signatureCount: 1 })
		expect(Object.keys(pair).sort()).to.deep.equal(['signature', 'signatureCount', 'token', 'tokenCount'])
	})

	it('is case sensitive, as cookie names are', () => {
		expect(readCookiePair('Refresh_Token=a; REFRESH_TOKEN.SIG=b', 'refresh_token')).to.deep.equal({
			token: undefined,
			signature: undefined,
			tokenCount: 0,
			signatureCount: 0
		})
	})
})

describe('private/lib/readCookiePair — isCompletePair', () => {
	const pair = (tokenCount: number, signatureCount: number) => ({ token: undefined, signature: undefined, tokenCount, signatureCount })

	it('is complete when both names occur at least once', () => {
		expect(isCompletePair(pair(1, 1))).to.equal(true)
		expect(isCompletePair(pair(2, 3))).to.equal(true)
	})

	it('is not complete when one name, or both, never occur', () => {
		expect(isCompletePair(pair(0, 1))).to.equal(false)
		expect(isCompletePair(pair(1, 0))).to.equal(false)
		expect(isCompletePair(pair(0, 0))).to.equal(false)
	})
})

describe('private/lib/readCookiePair — carriesHostPair', () => {
	it('is true for a complete __Host- pair, whatever else the header holds', () => {
		expect(carriesHostPair('__Host-refresh_token=a; __Host-refresh_token.sig=b')).to.equal(true)
		expect(carriesHostPair('refresh_token=o; refresh_token.sig=p; __Host-refresh_token.sig=b; __Host-refresh_token=a')).to.equal(true)
	})

	it('counts by key: an empty value is present', () => {
		expect(carriesHostPair('__Host-refresh_token=; __Host-refresh_token.sig=')).to.equal(true)
	})

	it('is false for a half __Host- pair', () => {
		expect(carriesHostPair('__Host-refresh_token=a')).to.equal(false)
		expect(carriesHostPair('__Host-refresh_token.sig=b')).to.equal(false)
	})

	it('is false when only the old pair is there', () => {
		expect(carriesHostPair('refresh_token=o; refresh_token.sig=p')).to.equal(false)
	})

	it('is false for no header, and for an empty one', () => {
		expect(carriesHostPair(undefined)).to.equal(false)
		expect(carriesHostPair('')).to.equal(false)
	})

	it('SECURITY: is false for a pair whose names start with U+00A0 or another Unicode space, which a sibling subdomain can set', () => {
		for (const space of UNICODE_SPACES) {
			expect(carriesHostPair(`${space}__Host-refresh_token=a; ${space}__Host-refresh_token.sig=b`), JSON.stringify(space)).to.equal(false)
		}
		expect(carriesHostPair(`${NBSP}__Host-refresh_token=a; __Host-refresh_token.sig=b`)).to.equal(false)
	})

	it('is still true behind a space or a tab', () => {
		expect(carriesHostPair(' __Host-refresh_token=a;\t__Host-refresh_token.sig=b')).to.equal(true)
	})
})

describe('private/lib/readCookiePair — readRefreshCookiePair', () => {
	const OLD = 'refresh_token=old; refresh_token.sig=oldsig'
	const HOST = '__Host-refresh_token=new; __Host-refresh_token.sig=newsig'
	const oldPair = { name: 'refresh_token', token: 'old', signature: 'oldsig', tokenCount: 1, signatureCount: 1 }
	const hostPair = { name: '__Host-refresh_token', token: 'new', signature: 'newsig', tokenCount: 1, signatureCount: 1 }
	const none = (name: string) => ({ name, token: undefined, signature: undefined, tokenCount: 0, signatureCount: 0 })

	describe('off', () => {
		it('reads the old pair', () => {
			expect(readRefreshCookiePair(OLD, 'off')).to.deep.equal(oldPair)
		})

		it('ignores a complete __Host- pair beside it', () => {
			expect(readRefreshCookiePair(`${HOST}; ${OLD}`, 'off')).to.deep.equal(oldPair)
		})

		it('with only a __Host- pair, answers the old name with nothing in it', () => {
			expect(readRefreshCookiePair(HOST, 'off')).to.deep.equal(none('refresh_token'))
		})
	})

	describe('host ("true")', () => {
		it('reads the __Host- pair', () => {
			expect(readRefreshCookiePair(HOST, 'host')).to.deep.equal(hostPair)
		})

		it('ignores a planted old pair beside a complete __Host- pair: neither a duplicate nor an error', () => {
			// sibling subdomain can plant refresh_token, never __Host-refresh_token
			const planted = 'refresh_token=x; refresh_token=y; refresh_token.sig=z; refresh_token.sig=w'
			expect(readRefreshCookiePair(`${planted}; ${HOST}`, 'host')).to.deep.equal(hostPair)
			expect(readRefreshCookiePair(`${HOST}; ${planted}`, 'host')).to.deep.equal(hostPair)
		})

		it('a planted old pair alone gives no session: the __Host- name with nothing in it', () => {
			expect(readRefreshCookiePair(OLD, 'host')).to.deep.equal(none('__Host-refresh_token'))
		})

		it('a half __Host- pair stays the __Host- pair, and does not fall back to the old one', () => {
			expect(readRefreshCookiePair(`__Host-refresh_token=new; ${OLD}`, 'host')).to.deep.equal({
				name: '__Host-refresh_token',
				token: 'new',
				signature: undefined,
				tokenCount: 1,
				signatureCount: 0
			})
		})

		it('counts duplicates of each __Host- name', () => {
			const pair = readRefreshCookiePair('__Host-refresh_token=a; __Host-refresh_token=b; __Host-refresh_token.sig=c; __Host-refresh_token.sig=d', 'host')
			expect(pair.tokenCount).to.equal(2)
			expect(pair.signatureCount).to.equal(2)
		})
	})

	describe('migrate', () => {
		it('reads the __Host- pair when it is complete, the old pair beside it ignored', () => {
			expect(readRefreshCookiePair(`${OLD}; ${HOST}`, 'migrate')).to.deep.equal(hostPair)
			expect(readRefreshCookiePair(`${HOST}; ${OLD}`, 'migrate')).to.deep.equal(hostPair)
		})

		it('a planted old pair beside a complete __Host- pair is ignored: neither a duplicate nor an error', () => {
			const planted = 'refresh_token=x; refresh_token=y; refresh_token.sig=z; refresh_token.sig=w'
			expect(readRefreshCookiePair(`${planted}; ${HOST}`, 'migrate')).to.deep.equal(hostPair)
		})

		it('reads the old pair as today when there is no __Host- cookie at all', () => {
			expect(readRefreshCookiePair(OLD, 'migrate')).to.deep.equal(oldPair)
		})

		it('a half __Host- pair does not hide the old pair: token only, signature only', () => {
			// proxy rule that secure 1 of the 2 names would lock every user out otherwise
			expect(readRefreshCookiePair(`__Host-refresh_token=new; ${OLD}`, 'migrate')).to.deep.equal(oldPair)
			expect(readRefreshCookiePair(`${OLD}; __Host-refresh_token.sig=newsig`, 'migrate')).to.deep.equal(oldPair)
		})

		it('a __Host- pair with empty values is complete: counted by key', () => {
			expect(readRefreshCookiePair(`__Host-refresh_token=; __Host-refresh_token.sig=; ${OLD}`, 'migrate').name).to.equal('__Host-refresh_token')
		})

		it('duplicates of the picked pair are counted: the __Host- pair when complete, the old pair if not', () => {
			const hostTwice = readRefreshCookiePair(`${HOST}; __Host-refresh_token=again; ${OLD}`, 'migrate')
			expect(hostTwice.name).to.equal('__Host-refresh_token')
			expect(hostTwice.tokenCount).to.equal(2)
			const oldTwice = readRefreshCookiePair(`${OLD}; refresh_token=again`, 'migrate')
			expect(oldTwice.name).to.equal('refresh_token')
			expect(oldTwice.tokenCount).to.equal(2)
		})

		it('with nothing at all, answers the old name with nothing in it', () => {
			expect(readRefreshCookiePair('other=1', 'migrate')).to.deep.equal(none('refresh_token'))
		})
	})
})
