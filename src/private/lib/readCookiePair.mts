import {
	REFRESH_COOKIE_HOST_NAME,
	REFRESH_COOKIE_NAME,
	type TRefreshCookieMode,
	type TRefreshCookieName
} from './refreshCookieMode.mjs'

/** A signed cookie as it sits in a `Cookie` header: the value and the signature, and how often each name occurs. */
export interface ICookiePair {
	/** The value of the last cookie named `name`, `undefined` when there is none. */
	token: string | undefined
	/** The value of the last cookie named `<name>.sig`, `undefined` when there is none. */
	signature: string | undefined
	/** How many cookies are named `name`, an empty value included. */
	tokenCount: number
	/** How many cookies are named `<name>.sig`, an empty value included. */
	signatureCount: number
}

const isSpaceOrTab = (character: string): boolean => character === ' ' || character === '\t'

/**
 * Removes the spaces and tabs around one `name=value` pair, and nothing else. This is the only white space RFC 6265 puts
 * around a pair. `String.prototype.trim()` is wrong here: it also strips U+00A0 and the other Unicode spaces, and Node decodes
 * the bytes of a header as latin1, so a cookie named `<0xA0>__Host-refresh_token` (which a browser does not treat as `__Host-`,
 * and so a sibling subdomain can set) would be read as `__Host-refresh_token`.
 *
 * `charAt` answers `''` past either end, so neither loop needs a bound.
 */
function stripSpaceAndTab(text: string): string {
	let start = 0
	while (isSpaceOrTab(text.charAt(start))) {
		start++
	}
	let end = text.length
	while (isSpaceOrTab(text.charAt(end - 1))) {
		end--
	}

	return text.slice(start, end)
}

/**
 * Reads one signed cookie, `name` and `<name>.sig`, from the raw `Cookie` header. The one place that reads the refresh cookie
 * pair: `verifySignedRefreshToken` (and so both middleware that use it) refuses a pair that occurs more than once.
 *
 * A cookie is counted by its name, so an empty value (`name=`) counts as present. Only the two names asked for are looked at,
 * each into its own variable: copying every pair into one object under its client-chosen name would let the request pick the
 * property written, `constructor` included. The value is the text between the first `=` and the next `=` or `;`, as the
 * package read it before. Only spaces and tabs are stripped around a pair (`stripSpaceAndTab`): a name that starts with any other
 * character, U+00A0 or U+FEFF included, is another name and counts for neither of the two.
 *
 * @param header the raw `Cookie` request header
 * @param name the cookie name; its signature cookie is `<name>.sig`
 * @returns the last value of each of the two names, and how many cookies carry each name
 */
export function readCookiePair(header: string, name: string): ICookiePair {
	const signatureName = `${name}.sig`
	let token: string | undefined
	let signature: string | undefined
	let tokenCount = 0
	let signatureCount = 0
	for (const cookie of header.split(';')) {
		const [key, value] = stripSpaceAndTab(cookie).split('=')
		if (key === name) {
			token = value
			tokenCount++
		} else if (key === signatureName) {
			signature = value
			signatureCount++
		}
	}

	return { token, signature, tokenCount, signatureCount }
}

/** The refresh cookie pair that a request is read as, with the name it was found under. */
export interface IRefreshCookiePair extends ICookiePair {
	/** The name of the pair that was picked: the cookie is `name`, its signature `<name>.sig`. */
	name: TRefreshCookieName
}

/** A pair is complete when both of its names occur (an empty value counts as present). */
export function isCompletePair(pair: ICookiePair): boolean {
	return pair.tokenCount > 0 && pair.signatureCount > 0
}

/**
 * Whether the request carries a complete `__Host-refresh_token` pair. Only the host itself can have set it, so this browser and
 * this proxy handle the `__Host-` name. A request with no `Cookie` header is not proven.
 *
 * @param header the raw `Cookie` request header, `undefined` when the request has none
 */
export function carriesHostPair(header: string | undefined): boolean {
	return header !== undefined && isCompletePair(readCookiePair(header, REFRESH_COOKIE_HOST_NAME))
}

/**
 * Picks the refresh cookie pair of a request by the mode of the `__Host-` prefix, and reads it with `readCookiePair`.
 * - `off`: the `refresh_token` pair.
 * - `host`: the `__Host-refresh_token` pair only. A `refresh_token` pair in the same request is ignored: it is neither a
 *   duplicate nor an error.
 * - `migrate`: the `__Host-refresh_token` pair when it is complete; otherwise the `refresh_token` pair. A half `__Host-` pair
 *   must not hide the old one: a proxy rule that secures only one of the two names would otherwise lock every user out.
 *
 * The caller refuses a pair whose `tokenCount` or `signatureCount` is more than 1, and verifies the signature over
 * `<name>=<token>` with the `name` returned here.
 *
 * @param header the raw `Cookie` request header
 * @param mode the mode that `refreshCookieMode()` answered
 */
export function readRefreshCookiePair(header: string, mode: TRefreshCookieMode): IRefreshCookiePair {
	if (mode !== 'off') {
		const host = readCookiePair(header, REFRESH_COOKIE_HOST_NAME)
		if (mode === 'host' || isCompletePair(host)) {
			return { name: REFRESH_COOKIE_HOST_NAME, ...host }
		}
	}

	return { name: REFRESH_COOKIE_NAME, ...readCookiePair(header, REFRESH_COOKIE_NAME) }
}
