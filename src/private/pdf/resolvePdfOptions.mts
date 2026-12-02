import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'
import { assertKnownKeys } from '@private/lib/assertKnownKeys.mjs'

import type { IPdfStripOptions, IReEncodePdfOptions } from '../../files/reEncodePdf.mjs'

export type TPdfCategory = keyof IPdfStripOptions

/** the categories a call removes */
export type TPdfStrip = ReadonlySet<TPdfCategory>

// Active content and hidden data go by default, content a reader sees stays
const DEFAULTS: Record<TPdfCategory, boolean> = {
	javaScript: true,
	actions: true,
	embeddedFiles: true,
	multimedia: true,
	metadata: true,
	links: false,
	forms: false,
	annotations: false
}

const DEFAULT_TIMEOUT = 30_000
// the longest delay a timer of Node takes
const MAX_TIMEOUT = 2_147_483_647
const DEFAULT_MAX_WAITING = 100

// The schemes of the addresses that stay in a file: the web and mail. An address of any other scheme, or with none, loses
// its action
const DEFAULT_LINK_SCHEMES: readonly string[] = ['http', 'https', 'mailto']

// A scheme as the checks compare it: lower case, so that one entry stands for every way of writing it
const SCHEME_NAME = /^[a-z][a-z0-9+.-]*$/

const isSchemeName = (scheme: unknown) => typeof scheme === 'string' && SCHEME_NAME.test(scheme)

// `every` skips the holes of a sparse array (`new Array(3)`, `['https', , 'http']`), so the list is copied first: a hole reads as
// `undefined` there and fails the test
const isSchemeList = (value: unknown): value is string[] => Array.isArray(value) && Array.from(value).every(isSchemeName)

function resolveLinkSchemes(schemes: unknown): readonly string[] {
	if (!isSchemeList(schemes)) {
		throw new TypeError('Invalid reEncode.linkSchemes: expected a list of schemes in lower case, such as "https"')
	}
	return [...schemes]
}

// A misspelt key must not pass in silence: the caller would believe something is removed
function resolveStrip(strip: IPdfStripOptions): TPdfStrip {
	assertKnownKeys(strip, Object.keys(DEFAULTS), 'strip')

	const wanted = Object.entries(strip).filter(([, value]) => value !== undefined)
	for (const [name, value] of wanted) {
		if (typeof value !== 'boolean') {
			throw new TypeError(`Invalid strip.${name}: expected a boolean`)
		}
	}

	const resolved = Object.entries({ ...DEFAULTS, ...Object.fromEntries(wanted) })
	return new Set(resolved.filter(([, removed]) => removed).map(([name]) => name as TPdfCategory))
}

/**
 * Check the options of a PDF re-encode and fill in the defaults.
 *
 * @throws TypeError for an unknown key, a `strip` value that is not a boolean, a `timeout` that is not a whole number of
 * milliseconds, a `maxWaiting` that is not a whole number of calls or a `linkSchemes` that is not a list of schemes in lower
 * case (letters first, then letters, digits, `+`, `.` or `-`)
 */
export function resolvePdfOptions(options: IReEncodePdfOptions): {
	strip: TPdfStrip
	timeout: number
	maxWaiting: number
	linkSchemes: readonly string[]
} {
	assertKnownKeys(options, ['strip', 'timeout', 'maxWaiting', 'linkSchemes'], 'reEncode')
	const { strip = {}, timeout = DEFAULT_TIMEOUT, maxWaiting = DEFAULT_MAX_WAITING, linkSchemes = DEFAULT_LINK_SCHEMES } = options
	assertWholeNumber(timeout, 'reEncode.timeout', MAX_TIMEOUT)
	assertWholeNumber(maxWaiting, 'reEncode.maxWaiting')
	return { strip: resolveStrip(strip), timeout, maxWaiting, linkSchemes: resolveLinkSchemes(linkSchemes) }
}
