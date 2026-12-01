import { EMAIL_MAX_LEN } from '@lib/Constants.mjs'
import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

/**
 * A UTF-16 surrogate that is not half of a pair. `\p{Cs}` under the `u` flag matches only an unpaired one, since a
 * pair reads as one astral code point. `String.prototype.isWellFormed` would say the same, but the build targets
 * ES2023, whose typings do not declare it.
 */
const LONE_SURROGATE = /\p{Cs}/u

/**
 * Reject an empty address, one over `EMAIL_MAX_LEN`, and one that holds an unpaired UTF-16 surrogate.
 *
 * The surrogate check is what keeps `encodeURI` in the link builders from throwing `URIError` on it, which would
 * reach the client as a 500 and a Sentry event instead of the 400 it is.
 */
export function checkEmailLen(email: string) {
	if (email === '') {
		throw throwErrorWrongUserInput('Email cannot be empty')
	} else if (email.length > EMAIL_MAX_LEN) {
		throw throwErrorWrongUserInput(`Email cannot exceed ${EMAIL_MAX_LEN} characters`)
	} else if (LONE_SURROGATE.test(email)) {
		throw throwErrorWrongUserInput('Email contains invalid characters')
	}
}
