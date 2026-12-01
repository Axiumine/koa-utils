/**
 * Spec private/lib/checkEmailSyntax.mts
 *
 * Conservative syntax gate. Each forbidden char tested in local part, domain, at both ends → every
 * regex piece (class members, anchors, quantifiers) has a spec that dies without it.
 */
import { checkEmailSyntax } from '@private/lib/checkEmailSyntax.mjs'
import { expect } from 'chai'

import { expectGraphQLError } from '../../helpers/assertGraphQLError.mjs'

const expectRejected = (email: string, label: string): void => {
	try {
		expectGraphQLError(() => checkEmailSyntax(email), 400, 'Bad Request', 'Email format is invalid')
	} catch (e) {
		throw new Error(`${label}: ${(e as Error).message}`, { cause: e })
	}
}

describe('checkEmailSyntax', () => {
	const accepted: [string, string][] = [
		['plain', 'a@b.it'],
		['one-char parts', 'a@b'],
		['several chars each side', 'john@gmail.com'],
		['no dot in domain', 'root@localhost'],
		['plus tag', 'john+tag@gmail.com'],
		['hash in local part', 'a#b@example.com'],
		['slash in local part', 'a/b@example.com'],
		['question mark in local part', 'a?b@example.com'],
		['apostrophe and ampersand', "o'brien&co@example.com"],
		['dots and dashes', 'first.last-name_1@sub.example-host.co.uk'],
		['BMP non-ASCII', 'josé@bücher.example'],
		['astral character', '😀@x.com'],
		['at the longest length', `${'a'.repeat(120)}@${'b'.repeat(120)}.com`]
	]

	for (const [label, email] of accepted) {
		it(`accepts ${label}`, () => {
			expect(() => checkEmailSyntax(email)).to.not.throw()
		})
	}

	it('returns nothing for an accepted address', () => {
		expect(checkEmailSyntax('a@b.it')).to.equal(undefined)
	})

	describe('rejects with 400 "Email format is invalid"', () => {
		const structural: [string, string][] = [
			['the empty string', ''],
			['no @', 'john.gmail.com'],
			['@ only', '@'],
			['empty local part', '@example.com'],
			['empty domain', 'john@'],
			['two @ side by side', 'a@@b.com'],
			['two @ apart', 'a@b@c.com'],
			['three @', 'a@b@c@d.com']
		]

		for (const [label, email] of structural) {
			it(label, () => expectRejected(email, label))
		}

		// space/NBSP/U+2028 are `\s` but not control; BEL/DEL/U+0085 are control but not `\s`; tab/LF are both
		const forbidden: [string, string][] = [
			['space', ' '],
			['tab', '\t'],
			['line feed', '\n'],
			['carriage return', '\r'],
			['no-break space', ' '],
			['line separator', ' '],
			['ideographic space', '　'],
			['NUL', '\u0000'],
			['BEL', '\u0007'],
			['ESC', '\u001b'],
			['DEL', '\u007f'],
			['C1 control NEL', '\u0085'],
			['comma', ','],
			['semicolon', ';'],
			['less-than', '<'],
			['greater-than', '>']
		]

		for (const [label, c] of forbidden) {
			it(`${label} inside the local part`, () => expectRejected(`a${c}b@example.com`, label))
			it(`${label} inside the domain`, () => expectRejected(`a@exa${c}mple.com`, label))
			it(`${label} before the address`, () => expectRejected(`${c}a@example.com`, label))
			it(`${label} after the address`, () => expectRejected(`a@example.com${c}`, label))
			it(`${label} as the whole local part`, () => expectRejected(`${c}@example.com`, label))
			it(`${label} as the whole domain`, () => expectRejected(`a@${c}`, label))
		}

		it('a header-injection shape', () => expectRejected('a@example.com\r\nBcc: victim@example.com', 'crlf'))
		it('a list of addresses', () => expectRejected('a@example.com,b@example.com', 'list'))
		it('an angle-bracket form', () => expectRejected('<a@example.com>', 'angle'))
	})
})
