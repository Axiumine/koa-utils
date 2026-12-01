import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

/**
 * `local@domain`: exactly one `@`, both sides non-empty, and in neither a whitespace character (`\s`), a control
 * character (`\p{Cc}`) or one of `,` `;` `<` `>`. Deliberately not RFC 5322: it rejects what no mail provider
 * accepts and what turns an address into a list or a header (`a@b.com,c@d.com`, `<a@b.com>`, a line break), and
 * accepts every address that is merely unusual (`a#b@x.com`, `john+tag@x.com`, `root@localhost`).
 */
const EMAIL_SYNTAX = /^[^\s\p{Cc},;<>@]+@[^\s\p{Cc},;<>@]+$/u

/**
 * Throw `throwErrorWrongUserInput('Email format is invalid')` (400) unless `email` has the shape of an address.
 * Takes the normalised address (lower-cased, trimmed) and runs after `checkEmailLen`, which has already ruled out
 * the empty string, an over-long one and an unpaired surrogate.
 */
export function checkEmailSyntax(email: string): void {
	if (!EMAIL_SYNTAX.test(email)) {
		throw throwErrorWrongUserInput('Email format is invalid')
	}
}
