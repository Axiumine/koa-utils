import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

/**
 * A UTF-16 surrogate that is not half of a pair. `\p{Cs}` under the `u` flag matches only an unpaired one, since a
 * pair reads as one astral code point. `String.prototype.isWellFormed` would say the same, but the build targets
 * ES2023, whose typings do not declare it.
 */
const LONE_SURROGATE = /\p{Cs}/u

/**
 * Throw `throwErrorWrongUserInput('Email contains invalid characters')` (400) when `email` holds an unpaired UTF-16 surrogate.
 *
 * `encodeURI` and `encodeURIComponent` throw `URIError` on one, which would reach the client as a 500 and a Sentry event
 * instead of the 400 it is. One check for both places that need it: `checkEmailLen`, in front of every resolver, and the link
 * builders of the mail library, which a consumer can call with an address no resolver has checked.
 */
export function assertNoLoneSurrogate(email: string): void {
	if (LONE_SURROGATE.test(email)) {
		throw throwErrorWrongUserInput('Email contains invalid characters')
	}
}
