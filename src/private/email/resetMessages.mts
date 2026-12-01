import { assertNoLoneSurrogate } from '@private/lib/assertNoLoneSurrogate.mjs'

import { escapeHtml } from './escapeHtml.mjs'
import { FALLBACK_FOOTER, standaloneHeader } from './htmlFrame.mjs'
import type { IEmailContent } from './IEmailContent.mjs'
import { fixName, htmlLink, httpLinkBase, linkRoot } from './messageParts.mjs'

/** Password-reset request. `link` is the finished reset URL. */
export function resetMessage(platformName: string, link: string, name: string): IEmailContent {
	const nameFixed = fixName(name)
	return {
		subject: `Password reset for ${platformName}`,
		textBody: `Hi${nameFixed}, you or someone else has requested a password reset. You can change your login password
      by copying this link ${link} into your browser. The Team.`,
		htmlBody: `Hi${escapeHtml(nameFixed)},<br>you or someone else has requested a password reset.<br><br>
      You can change your password by clicking the link:<br>${htmlLink(link)}
      <br><br>The Team.`
	}
}

/** Confirmation that the new password is set, linking to the platform home. */
export function resetConfirmationMessage(platformName: string, linkBase: string, name: string): IEmailContent {
	const base = httpLinkBase(linkBase)
	const nameFixed = fixName(name)
	return {
		subject: `Password reset for ${platformName}`,
		textBody: `Hi${nameFixed}, you have confirmed your new password. You can now log in at: ${base}. The Team.`,
		htmlBody: `Hi${escapeHtml(nameFixed)},<br>you have confirmed your new password.<br><br>You can now log in at:<br>${htmlLink(base, platformName)}<br><br>The Team.`
	}
}

/** Recipient of the legacy confirmation mail: the address, the greeting name and the reset hash. */
interface ILegacyRecipient {
	email: string
	name: string
	hash: string
}

/**
 * A value in the query string of the legacy reset link. `encodeURI` is for a whole URL and leaves `+` (read back as a
 * space), `&` and `#` (cut the value), `=` and `?` in place; `encodeURIComponent` escapes them. `@` is put back
 * because a query allows it and the link of an ordinary address then stays as `encodeURI` always wrote it.
 */
function queryValue(value: string): string {
	return encodeURIComponent(value).replaceAll('%40', '@')
}

/**
 * Legacy confirmation mail whose HTML part is a full standalone document. The reset URL carries the hash and
 * the address in its query string, each through {@link queryValue}; it only appears in the HTML part, so it is
 * escaped there. The path is joined to the base with a single slash, whatever the base ends in. A bad base answers 500, then
 * an address with an unpaired surrogate answers 400 (`assertNoLoneSurrogate`).
 */
export function resetConfirmationHashMessage(platformName: string, linkBase: string, to: ILegacyRecipient): IEmailContent {
	const base = httpLinkBase(linkBase)
	// `encodeURIComponent` throws `URIError` on an unpaired surrogate: answer the typed 400 of `checkEmailLen` instead
	assertNoLoneSurrogate(to.email)
	const subject = `Password change confirmation for ${platformName}`
	const linkReset = `${linkRoot(base)}/index.php?q=reset&hash=${queryValue(to.hash)}&email=${queryValue(to.email)}`
	return {
		subject,
		textBody: 'Hi ' + to.name + ', you have confirmed your new password. You can now log in at: ' + base + ' . ',
		htmlBody:
			standaloneHeader(subject) +
			'Hi ' +
			escapeHtml(to.name) +
			',<br>you have confirmed your new password.<br><br>You can now log in at:<br> ' +
			htmlLink(linkReset) +
			'<br><br>The Team' +
			FALLBACK_FOOTER
	}
}
