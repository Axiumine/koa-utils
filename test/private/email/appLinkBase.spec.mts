/**
 * Spec private/email/appLinkBase.mts
 *
 * readAppLinkBase = plain read of APP_DOMAIN, never check, never throw (SocketLabsLib ctor use it, built at module scope).
 * isAppLinkBaseUsable = same text through the test httpLinkBase apply before a link is built → signUp ask before any write.
 */
import { isAppLinkBaseUsable, readAppLinkBase } from '@private/email/appLinkBase.mjs'
import { httpLinkBase } from '@private/email/messageParts.mjs'
import { expect } from 'chai'

/** Set APP_DOMAIN (`undefined` = unset) for the body, restore after. */
function withDomain<T>(domain: string | undefined, body: () => T): T {
	const saved = process.env['APP_DOMAIN']
	if (domain === undefined) delete process.env['APP_DOMAIN']
	else process.env['APP_DOMAIN'] = domain
	try {
		return body()
	} finally {
		if (saved === undefined) delete process.env['APP_DOMAIN']
		else process.env['APP_DOMAIN'] = saved
	}
}

const USABLE = ['https://app.example.com', 'http://localhost:3000', 'https://app.example.com/base/', 'https://app.example.com/']

const UNUSABLE: [string, string | undefined][] = [
	['unset (reads as the text "undefined")', undefined],
	['empty', ''],
	['no scheme', 'example.com'],
	['scheme-relative', '//example.com'],
	['javascript: scheme', 'javascript:alert(1)'],
	['data: scheme', 'data:text/html,x'],
	['ftp: scheme', 'ftp://example.com'],
	['user name and password', 'https://user:secret@example.com'],
	['user name only', 'https://good@evil.example'],
	['leading space', ' https://example.com'],
	['tab inside the scheme', 'java\tscript:alert(1)'],
	['backslash', 'https://example.com\\@evil.example']
]

describe('readAppLinkBase', () => {
	it('returns APP_DOMAIN as written, trailing slash and path included', () => {
		expect(withDomain('https://app.example.com/base/', readAppLinkBase)).to.equal('https://app.example.com/base/')
	})

	it('returns the text "undefined" when the variable is unset, as the SocketLabsLib constructor always read it', () => {
		expect(withDomain(undefined, readAppLinkBase)).to.equal('undefined')
	})

	it('never throws, whatever the value', () => {
		for (const [, value] of UNUSABLE) {
			expect(() => withDomain(value, readAppLinkBase)).to.not.throw()
		}
	})
})

describe('isAppLinkBaseUsable', () => {
	for (const domain of USABLE) {
		it(`true for ${domain}`, () => {
			expect(withDomain(domain, isAppLinkBaseUsable)).to.equal(true)
		})
	}

	for (const [label, domain] of UNUSABLE) {
		it(`false for ${label}`, () => {
			expect(withDomain(domain, isAppLinkBaseUsable)).to.equal(false)
		})
	}

	it('judges what httpLinkBase judges: the value it refuses is one httpLinkBase throws on, and the reverse', () => {
		for (const domain of [...USABLE, ...UNUSABLE.map(([, value]) => value)]) {
			const usable = withDomain(domain, isAppLinkBaseUsable)
			let accepted = true
			try {
				withDomain(domain, () => httpLinkBase(readAppLinkBase()))
			} catch {
				accepted = false
			}

			expect(usable, String(domain)).to.equal(accepted)
		}
	})
})
