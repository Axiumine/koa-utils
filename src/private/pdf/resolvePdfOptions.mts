import { assertWholeNumber } from '@private/files/assertWholeNumber.mjs'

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

// A misspelt key must not pass in silence: the caller would believe something is removed
export function assertKnownKeys(value: unknown, known: string[], name: string) {
	if (typeof value !== 'object' || value === null) {
		throw new TypeError(`Invalid ${name}: expected an object`)
	}
	const unknownKey = Object.keys(value).find((key) => !known.includes(key))
	if (unknownKey !== undefined) {
		throw new TypeError(`Unknown key in ${name}: ${unknownKey}`)
	}
}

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
 * @throws TypeError for an unknown key, a `strip` value that is not a boolean or a `timeout` that is not a whole number of
 * milliseconds
 */
export function resolvePdfOptions(options: IReEncodePdfOptions): { strip: TPdfStrip; timeout: number } {
	assertKnownKeys(options, ['strip', 'timeout'], 'reEncode')
	const { strip = {}, timeout = DEFAULT_TIMEOUT } = options
	assertWholeNumber(timeout, 'reEncode.timeout', MAX_TIMEOUT)
	return { strip: resolveStrip(strip), timeout }
}
