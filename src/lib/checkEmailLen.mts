import { EMAIL_MAX_LEN } from '@lib/Constants.mjs'
import { assertNoLoneSurrogate } from '@private/lib/assertNoLoneSurrogate.mjs'
import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

/**
 * Reject an empty address, one over `EMAIL_MAX_LEN`, and one that holds an unpaired UTF-16 surrogate.
 *
 * The surrogate check (`assertNoLoneSurrogate`) is what keeps `encodeURI` in the link builders from throwing `URIError` on
 * it, which would reach the client as a 500 and a Sentry event instead of the 400 it is. The link builders of the mail
 * library run the same check themselves, for a caller that never went through here.
 */
export function checkEmailLen(email: string) {
	if (email === '') {
		throw throwErrorWrongUserInput('Email cannot be empty')
	} else if (email.length > EMAIL_MAX_LEN) {
		throw throwErrorWrongUserInput(`Email cannot exceed ${EMAIL_MAX_LEN} characters`)
	}
	assertNoLoneSurrogate(email)
}
