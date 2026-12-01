import { throwInternalError } from '@throw/throwInternalError.mjs'

import { escapeHtml } from './escapeHtml.mjs'
import { FALLBACK_FOOTER, standaloneHeader } from './htmlFrame.mjs'
import type { IEmailContent } from './IEmailContent.mjs'

function paragraph(subject: string, text: string): IEmailContent {
	return { subject, textBody: text, htmlBody: `<p>${text}</p>` }
}

export const ACCOUNT_DISABLED = paragraph(
	'Your account has been disabled',
	'Hi, we are sorry but your account has been disabled. Contact us for more information.'
)

export const ACCOUNT_BANNED = paragraph(
	'Your account has been banned',
	'Hi, we are sorry but your account has been banned. Contact us for more information.'
)

export const EMAIL_ALREADY_VALID = paragraph('Account already valid', 'Hi, your account is already valid, you can log in.')

/**
 * A sign-up was tried again on an address that is registered but not confirmed. It says how to finish: the password reset of
 * the site, which confirms the address as well. It never mentions the activation link, because an owner sent back to that
 * link may activate a password somebody else chose when they registered the address first.
 */
export const REGISTRATION_PENDING = paragraph(
	'Registration not completed',
	'Hi, somebody tried to register this address again, but the address is not confirmed yet. To finish, use the password reset of the site: it confirms your address and sets your password. If it was not you, you can ignore this mail.'
)

/**
 * Activation link expired. The row may still exist (`onAbandon` `'keep'` or `'soft-delete'`), and then a new registration is
 * answered "already registered" (409). The mail names the password reset of the site for that case, but only as something to
 * try, and the contact of the site if it does not help, because the reset is a way back under `'keep'` only: a `'soft-delete'`
 * tombstone (`account.deleted`) is refused by sign-up, activation and the reset alike until the consumer handles it.
 */
export const HASH_REQ_TOO_OLD = paragraph(
	'Activation link expired',
	'Hi, the activation link you are trying to use is older than 3 days and has expired. Repeat the registration request. If the site tells you that the address is already registered, try the password reset of the site, or contact the site if that does not help.'
)

/**
 * The link of an email change is older than 3 days. It is about the change of address, so it names neither the activation link
 * nor a new registration: the address on the account was not changed, and the way on is to ask for the change again.
 */
export const EMAIL_CHANGE_REQUEST_TOO_OLD = paragraph(
	'Email change link expired',
	'Hi, the link to confirm your new email address is older than 3 days and has expired, so your email address has not been changed. If you still want to change it, ask for the change again from your account.'
)

/** Too many verification attempts. The HTML part words the limit differently from the text part. */
export const TOO_MUCH_VERIFY_REQUESTS: IEmailContent = {
	subject: 'Too many attempts to verify your email',
	textBody: 'Hi, you have made more than 5 attempts to verify your email. You need to repeat the registration request.',
	htmlBody: '<p>Hi, you have made 5 or more attempts to verify your email. You need to repeat the registration request.</p>'
}

/** Wrong activation link. Past 5 attempts it throws instead; `times` is a number, so the remaining count needs no escaping. */
export function wrongHashMessage(times: number): IEmailContent {
	if (times > 5) throwInternalError()
	return paragraph(
		'Wrong activation link',
		`Hi, you or someone else is trying to verify your email with a wrong link. You have ${5 - times} attempts remaining.`
	)
}

/** Wrong activation link, said with no count of attempts left: a wrong link never locks anything, and the right one keeps working until it expires. */
export const WRONG_HASH_NOTICE = paragraph(
	'Wrong activation link',
	'Hi, you or someone else is trying to verify your email with a wrong link. If it was not you, you can ignore this mail: the correct link in your own mail still works until it expires.'
)

/** Dev-team alert. `err` goes into the HTML part escaped and into the text part as is. */
export function alertDevMessage(platformName: string, err: string): IEmailContent {
	return {
		subject: `${platformName} error 500`,
		textBody: 'error 500 ' + err,
		htmlBody: '<p>error 500 <br><br>' + escapeHtml(err) + '</p>'
	}
}

/** Report notice for the dev team. Name, surname and id come from user data, so the HTML part escapes them. */
export function postReportedMessage(idPost: number | string, name: string, surname: string, userId: string): IEmailContent {
	const subject = 'Post ' + idPost + ' reported'
	return {
		subject,
		textBody: 'Hi, post ' + idPost + ' has been reported by ' + name + ' ' + surname + ' (id: ' + userId + ').',
		htmlBody:
			standaloneHeader(subject) +
			'Hi, post ' +
			escapeHtml(idPost) +
			' has been reported by ' +
			escapeHtml(name) +
			' ' +
			escapeHtml(surname) +
			' (id: ' +
			escapeHtml(userId) +
			').' +
			FALLBACK_FOOTER
	}
}
