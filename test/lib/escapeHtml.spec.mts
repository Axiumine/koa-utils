/**
 * Spec lib/escapeHtml.mts
 *
 * Public export → same encoder as mails. Contract = HTML text + QUOTED attr value. Limits pinned too: URL, unquoted attr.
 */
import { escapeHtml } from '@lib/escapeHtml.mjs'
import { escapeHtml as mailEscapeHtml } from '@private/email/escapeHtml.mjs'
import { expect } from 'chai'

describe('lib/escapeHtml', () => {
	it('escapes each of & < > " and the apostrophe to its own entity', () => {
		expect(escapeHtml('&')).to.equal('&amp;')
		expect(escapeHtml('<')).to.equal('&lt;')
		expect(escapeHtml('>')).to.equal('&gt;')
		expect(escapeHtml('"')).to.equal('&quot;')
		expect(escapeHtml("'")).to.equal('&#39;')
	})

	it('gives the same text as the encoder of the package mails for hostile and plain input', () => {
		// drift guard → public export must stay the mail encoder, not a 2nd copy
		const inputs = ['<script>alert("x")</script>', "x' onmouseover='alert(1)", '&lt;', 'Zoë 日本 😀', '', '"><img src=x onerror=alert(1) x=']
		for (const input of inputs) {
			expect(escapeHtml(input), input).to.equal(mailEscapeHtml(input))
		}
		expect(escapeHtml(7)).to.equal(mailEscapeHtml(7))
	})

	it('makes a tag inert in HTML text', () => {
		expect(escapeHtml('<b>Tom & Jerry</b>')).to.equal('&lt;b&gt;Tom &amp; Jerry&lt;/b&gt;')
	})

	it('keeps a value inside a double-quoted attribute', () => {
		const attr = `<input value="${escapeHtml('"><img src=x onerror=alert(1) x=')}">`
		expect(attr).to.equal('<input value="&quot;&gt;&lt;img src=x onerror=alert(1) x=">')
	})

	it('keeps a value inside a single-quoted attribute', () => {
		const attr = `<input value='${escapeHtml("x' onmouseover='alert(1)")}'>`
		expect(attr).to.equal("<input value='x&#39; onmouseover=&#39;alert(1)'>")
	})

	it('escapes the ampersand first so an entity typed by a user shows as typed', () => {
		expect(escapeHtml('&lt;')).to.equal('&amp;lt;')
		expect(escapeHtml('&amp;')).to.equal('&amp;amp;')
	})

	it('leaves letters, digits, spaces and non-ASCII text untouched', () => {
		expect(escapeHtml('Zoë 日本 émoji 😀 abc 123')).to.equal('Zoë 日本 émoji 😀 abc 123')
	})

	it('returns the empty string for the empty string', () => {
		expect(escapeHtml('')).to.equal('')
	})

	it('accepts a number and returns its decimal text', () => {
		expect(escapeHtml(42)).to.equal('42')
		expect(escapeHtml(-1.5)).to.equal('-1.5')
	})

	it('stringifies a non-string at runtime and does not throw', () => {
		// JS caller pass Error → String(value) → text, then escaped
		expect(escapeHtml(new Error('<b>') as unknown as string)).to.equal('Error: &lt;b&gt;')
	})

	describe('what it is NOT for (documented limits, docs/code/lib-core.md)', () => {
		it('lets a javascript: URL through, so a URL needs a scheme check first', () => {
			expect(escapeHtml('javascript:alert(1)')).to.equal('javascript:alert(1)')
			expect(escapeHtml('data:text/html;base64,PHNjcmlwdD4=')).to.equal('data:text/html;base64,PHNjcmlwdD4=')
		})

		it('does not encode a space, so an UNQUOTED attribute value can still gain an attribute', () => {
			expect(escapeHtml('x onmouseover=alert(1)')).to.equal('x onmouseover=alert(1)')
		})
	})
})
