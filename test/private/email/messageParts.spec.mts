/**
 * Spec private/email/messageParts.mts
 *
 * fixName, htmlLink (escape href + text), httpLinkBase (scheme check on parsed URL),
 * linkRoot (checked base, no trailing slash), confirmationLink (base check + slash edges + encodeURI + # ? / escape).
 */
import { confirmationLink, fixName, htmlLink, httpLinkBase, linkRoot } from '@private/email/messageParts.mjs'
import { expect } from 'chai'

import { expectGraphQLError } from '../../helpers/assertGraphQLError.mjs'

/** every bad base → same 500: throwInternalError(), no extra text */
const expectRejected = (fn: () => unknown, label: string): void => {
	try {
		expectGraphQLError(fn, 500, 'Internal Server Error', 'Error reported to Dev Team.')
	} catch (e) {
		throw new Error(`${label}: ${(e as Error).message}`, { cause: e })
	}
}

describe('fixName', () => {
	it('returns a leading space plus the name', () => {
		expect(fixName('Alice')).to.equal(' Alice')
	})

	it('returns the empty string for the empty name', () => {
		expect(fixName('')).to.equal('')
	})

	it('does not escape: plain-text part use it raw', () => {
		expect(fixName('<b>')).to.equal(' <b>')
	})
})

describe('htmlLink', () => {
	it('uses the link as visible text when no text is given', () => {
		expect(htmlLink('https://x.example.com/a')).to.equal(
			"<a target='_blank' href='https://x.example.com/a'>https://x.example.com/a</a>"
		)
	})

	it('uses the given text as visible text', () => {
		expect(htmlLink('https://x.example.com', 'Home')).to.equal("<a target='_blank' href='https://x.example.com'>Home</a>")
	})

	it('escapes the href so a quote cannot close the attribute', () => {
		const html = htmlLink("https://x.example.com/?a=1&b='2'\"><script>")
		expect(html).to.equal(
			"<a target='_blank' href='https://x.example.com/?a=1&amp;b=&#39;2&#39;&quot;&gt;&lt;script&gt;'>" +
				'https://x.example.com/?a=1&amp;b=&#39;2&#39;&quot;&gt;&lt;script&gt;</a>'
		)
	})

	it('escapes the visible text', () => {
		const html = htmlLink('https://x.example.com', '<b>Tom & "Jerry"</b>')
		expect(html).to.equal(
			"<a target='_blank' href='https://x.example.com'>&lt;b&gt;Tom &amp; &quot;Jerry&quot;&lt;/b&gt;</a>"
		)
	})
})

describe('linkRoot', () => {
	it('drops every trailing slash of the base', () => {
		expect(linkRoot('https://a.example.com/')).to.equal('https://a.example.com')
		expect(linkRoot('https://a.example.com///')).to.equal('https://a.example.com')
	})

	it('keeps a base without a trailing slash as it is', () => {
		expect(linkRoot('https://a.example.com')).to.equal('https://a.example.com')
		expect(linkRoot('HTTPS://A.Example.com')).to.equal('HTTPS://A.Example.com')
	})

	it('keeps slashes inside the base, a path included', () => {
		expect(linkRoot('https://a.example.com/app/')).to.equal('https://a.example.com/app')
		expect(linkRoot('https://a.example.com/a//b/')).to.equal('https://a.example.com/a//b')
	})

	it('rejects every base httpLinkBase rejects, with the same 500', () => {
		expectRejected(() => linkRoot('javascript:alert(1)//'), 'javascript:')
		expectRejected(() => linkRoot('//evil.example'), 'scheme-relative')
		expectRejected(() => linkRoot('https://good@evil.example'), 'userinfo')
		expectRejected(() => linkRoot(''), 'empty')
		expectRejected(() => linkRoot(undefined as unknown as string), 'undefined')
	})
})

describe('confirmationLink', () => {
	it('joins base, path, encoded email and hash', () => {
		expect(confirmationLink('https://a.example.com', '/check/verify-email', 'u@x.com', 'h1')).to.equal(
			'https://a.example.com/check/verify-email/u@x.com/h1'
		)
	})

	it('drops every trailing slash of the base', () => {
		expect(confirmationLink('https://a.example.com///', '/p', 'u@x.com', 'h')).to.equal('https://a.example.com/p/u@x.com/h')
	})

	it('keeps slashes inside the base', () => {
		expect(confirmationLink('https://a.example.com/app/', '/p', 'u@x.com', 'h')).to.equal('https://a.example.com/app/p/u@x.com/h')
	})

	it('keeps a base that has no trailing slash as it is', () => {
		expect(confirmationLink('https://a.example.com', '/p', 'u@x.com', 'h')).to.equal('https://a.example.com/p/u@x.com/h')
	})

	it('rejects an empty base instead of emitting a host-less link', () => {
		expectRejected(() => confirmationLink('', '/p', 'u@x.com', 'h'), 'empty')
	})

	it('rejects a base that is not an http(s) URL, before any join', () => {
		expectRejected(() => confirmationLink('javascript:alert(1)//', '/p', 'u@x.com', 'h'), 'javascript:')
		expectRejected(() => confirmationLink('//evil.example', '/p', 'u@x.com', 'h'), 'scheme-relative')
		expectRejected(() => confirmationLink('https://good@evil.example', '/p', 'u@x.com', 'h'), 'userinfo')
	})

	it('accepts an http base as well as https', () => {
		expect(confirmationLink('http://localhost:3000/', '/p', 'u@x.com', 'h')).to.equal('http://localhost:3000/p/u@x.com/h')
	})

	it('drops every leading slash of the path and adds exactly one', () => {
		expect(confirmationLink('https://a.example.com', '///p//q', 'u@x.com', 'h')).to.equal('https://a.example.com/p//q/u@x.com/h')
	})

	it('adds the missing leading slash of the path', () => {
		expect(confirmationLink('https://a.example.com', 'p', 'u@x.com', 'h')).to.equal('https://a.example.com/p/u@x.com/h')
	})

	it('encodes the email with encodeURI and leaves the hash as given', () => {
		expect(confirmationLink('https://a.example.com', '/p', 'a b+c"d@x.com', 'h"1')).to.equal(
			'https://a.example.com/p/a%20b+c%22d@x.com/h"1'
		)
	})

	// encodeURI keeps # ? / → fragment / query / extra segment → route /p/:email/:hash never matched
	it('writes # as %23, ? as %3F and / as %2F in the email segment', () => {
		expect(confirmationLink('https://a.example.com', '/p', 'a#b@x.com', 'h')).to.equal('https://a.example.com/p/a%23b@x.com/h')
		expect(confirmationLink('https://a.example.com', '/p', 'a?b@x.com', 'h')).to.equal('https://a.example.com/p/a%3Fb@x.com/h')
		expect(confirmationLink('https://a.example.com', '/p', 'a/b@x.com', 'h')).to.equal('https://a.example.com/p/a%2Fb@x.com/h')
	})

	it('writes every # ? / of the email, not only the first of each', () => {
		expect(confirmationLink('https://a.example.com', '/p', 'a#b#c?d?e/f/g@x.com', 'h')).to.equal(
			'https://a.example.com/p/a%23b%23c%3Fd%3Fe%2Ff%2Fg@x.com/h'
		)
	})

	it('leaves @ + and the other characters encodeURI keeps as they are, so an ordinary link is unchanged', () => {
		expect(confirmationLink('https://a.example.com', '/p', "o'brien+tag&x=1;y:z$w,v!~*()@x.com", 'h')).to.equal(
			"https://a.example.com/p/o'brien+tag&x=1;y:z$w,v!~*()@x.com/h"
		)
		expect(confirmationLink('https://a.example.com', '/p', 'first.last-1_2@sub.x.com', 'h')).to.equal(
			'https://a.example.com/p/first.last-1_2@sub.x.com/h'
		)
	})

	it('still escapes % itself, so an encoded # in the address cannot become a real one', () => {
		expect(confirmationLink('https://a.example.com', '/p', 'a%23b@x.com', 'h')).to.equal('https://a.example.com/p/a%2523b@x.com/h')
	})

	it('gives a link a URL parser reads as four path segments, no query, no fragment, address intact', () => {
		for (const email of ['a#b@x.com', 'a/b@x.com', 'a?b@x.com', 'a#b/c?d@x.com', 'john+tag@x.com']) {
			const url = new URL(confirmationLink('https://a.example.com', '/p', email, 'h'))
			const segments = url.pathname.split('/')
			expect(segments, email).to.have.length(4)
			expect(decodeURIComponent(segments[2] ?? ''), email).to.equal(email)
			expect(url.search, email).to.equal('')
			expect(url.hash, email).to.equal('')
		}
	})

	// encodeURI throw URIError on lone surrogate → raw rejection for caller who skipped `checkEmailLen`. Typed 400 instead.
	it('answers the typed 400 of checkEmailLen for an address with a lone surrogate, not a URIError', () => {
		for (const email of ['\ud800@x.com', 'a\udc00b@x.com', 'a@x.com\ud83d']) {
			expectGraphQLError(
				() => confirmationLink('https://a.example.com', '/p', email, 'h'),
				400,
				'Bad Request',
				'Email contains invalid characters'
			)
		}
	})

	it('still builds the link of a well-formed pair (astral character)', () => {
		expect(confirmationLink('https://a.example.com', '/p', '😀@x.com', 'h')).to.equal(
			'https://a.example.com/p/%F0%9F%98%80@x.com/h'
		)
	})

	it('a bad base answers 500 before a lone surrogate answers 400', () => {
		expectGraphQLError(
			() => confirmationLink('javascript:alert(1)', '/p', '\ud800@x.com', 'h'),
			500,
			'Internal Server Error',
			'Error reported to Dev Team.'
		)
	})
})

describe('httpLinkBase', () => {
	const accepted: [string, string][] = [
		['https', 'https://a.example.com'],
		['http', 'http://a.example.com'],
		['http with port', 'http://localhost:3000'],
		['uppercase scheme and host', 'HTTPS://A.EXAMPLE.COM'],
		['mixed-case scheme', 'hTtPs://a.example.com'],
		['trailing slash', 'https://a.example.com/'],
		['path', 'https://a.example.com/app/'],
		['IPv6 host', 'http://[::1]:8080'],
		['query with quote and ampersand', "https://a.example.com/?a=1&b='2'"],
		['non-ASCII host', 'https://bücher.example']
	]

	for (const [label, base] of accepted) {
		it(`returns an ${label} base exactly as given`, () => {
			expect(httpLinkBase(base)).to.equal(base)
		})
	}

	// each = other scheme | no scheme | userinfo | string parser reads differently than written
	const rejected: [string, unknown][] = [
		['javascript: scheme', 'javascript:alert(1)'],
		['javascript: scheme in mixed case', 'JaVaScRiPt:alert(1)'],
		['javascript: scheme in upper case', 'JAVASCRIPT:alert(1)'],
		['javascript: scheme after a space', ' javascript:alert(1)'],
		['javascript: scheme after a newline', '\njavascript:alert(1)'],
		['javascript: scheme with a tab inside', 'java\tscript:alert(1)'],
		['javascript: scheme with a newline inside', 'java\nscript:alert(1)'],
		['javascript: scheme with a carriage return inside', 'java\rscript:alert(1)'],
		['javascript: scheme after a control character', '\u0001javascript:alert(1)'],
		['data: scheme', 'data:text/html,<script>alert(1)</script>'],
		['vbscript: scheme', 'vbscript:msgbox(1)'],
		['file: scheme', 'file:///etc/passwd'],
		['ftp: scheme', 'ftp://a.example.com'],
		['mailto: scheme', 'mailto:a@example.com'],
		['ws: scheme', 'ws://a.example.com'],
		['wss: scheme', 'wss://a.example.com'],
		['blob: scheme', 'blob:https://a.example.com/uuid'],
		['scheme-relative URL', '//evil.example'],
		['absolute path', '/check/verify-email'],
		['relative path', 'check/verify-email'],
		['host without a scheme', 'example.com'],
		['host and port without a scheme', 'localhost:3000'],
		['scheme with no host', 'https:'],
		['empty string', ''],
		['the string an unset APP_DOMAIN becomes', 'undefined'],
		['user name before the host', 'https://good@evil.example'],
		['user name and password before the host', 'https://good:secret@evil.example'],
		['password only before the host', 'https://:secret@evil.example'],
		['leading space', ' https://a.example.com'],
		['trailing space', 'https://a.example.com '],
		['space inside', 'https://a.example.com/a b'],
		['leading newline', '\nhttps://a.example.com'],
		['trailing newline', 'https://a.example.com\n'],
		['tab inside the scheme', 'ht\ttps://a.example.com'],
		['newline inside the host', 'https://a.example\n.com'],
		['leading control character', '\u0001https://a.example.com'],
		['trailing control character', 'https://a.example.com\u0001'],
		['DEL', 'https://a.example.com/\u007f'],
		['C1 control character', 'https://a.example.com/\u0085'],
		['no-break space', 'https://a.example.com/\u00a0'],
		['backslash after the host', 'https://a.example.com\\evil.example'],
		['backslash after the scheme', 'https:\\\\evil.example'],
		['undefined', undefined],
		['null', null],
		['a number', 123]
	]

	for (const [label, base] of rejected) {
		it(`rejects ${label} with the generic 500`, () => {
			expectRejected(() => httpLinkBase(base as string), label)
		})
	}

	it('rejects on the parsed URL, not on a string prefix: a prefix that looks like https still fails', () => {
		// "https://" + trusted-looking name, host = after "@"
		expectRejected(() => httpLinkBase('https://a.example.com@evil.example'), 'lookalike prefix')
		// "http" prefix, other scheme
		expectRejected(() => httpLinkBase('httpx://a.example.com'), 'httpx')
		expectRejected(() => httpLinkBase('http-evil://a.example.com'), 'http-evil')
	})

	it('does not alter or normalise an accepted base', () => {
		// parsed form 'https://a.example.com/' lowercase + slash → caller text emitted as written
		expect(httpLinkBase('HTTPS://A.Example.com')).to.equal('HTTPS://A.Example.com')
	})
})
