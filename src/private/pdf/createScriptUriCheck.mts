import type { PDFObject } from 'mupdf'

import type { TCount } from './createValueCounter.mjs'

const SCRIPT = 'javascript:'

// what a viewer skips in front of a scheme, and inside it: control characters and white space
const SKIPPED = /[\p{Cc}\s]/gu

// An address that starts, as it is written, with letters and a colon has a scheme of its own and the base is not put in
// front of it. MuPDF tells it the same way (`fz_is_external_link`: lower case letters, then a colon), and it asks for one
// letter more than MuPDF does: `:alert(1)` has no scheme in any other viewer. A scheme in upper case, or after a space, is
// not one here and the base goes in front of it, as it does in MuPDF
const OWN_SCHEME = /^[a-z]+:/

// bytes that cost as much as one value of the file: copying, decoding and searching them is what the walk spends on a value
const BYTES_PER_VALUE = 64

// The most bytes of an address that are read as text, and tested. No address of a link is near it (browsers stop at 2 000 to
// 64 000 characters), and a string of megabytes in a file of a few kilobytes is a hostile one: each copy of it that the
// checks make (as text, in lower case, without its white space) is memory that neither the heap limit of the thread nor the
// limit of the WebAssembly module sees. A longer string is not looked at, and is read as a script address: fail closed
const MAX_ADDRESS_BYTES = 64 * 1024

const normalize = (address: string) => address.replaceAll(SKIPPED, '').toLowerCase()

/** An address as the checks read it: without what a viewer skips, and whether it has a scheme of its own. */
export interface IReading {
	address: string
	hasScheme: boolean
}

const reading = (written: string): IReading => ({ address: normalize(written), hasScheme: OWN_SCHEME.test(written) })

/** What a string that is too long reads as: the script address itself. Compared by identity, never by its text. */
export const TOO_LONG = reading(SCRIPT)

// A value read as the checks need it: a pair of its readings, as bytes, which keep every control character as written, and as
// text, which decodes a string written in UTF-16 or UTF-8. A name reads once, the same twice: it is read as well as a string,
// which fails closed (`/URI /javascript#3Aalert#281#29`), and MuPDF answers `asName()` for a name only and `asByteString()`
// for a string only. A value that is neither reads as empty. The bytes are counted before anything is done
// with them: a string of megabytes, read again for each action that reaches it, would cost the time of the file multiplied by
// its size. The string is copied out of the WebAssembly module once, as bytes, and nothing else is made of it when it is too
// long: it is not decoded (a second copy in the module and a third in the heap), searched or lower-cased
function createReader(count: TCount) {
	// counts the bytes read, and tells whether there are too many of them to be looked at
	const isTooLong = (length: number) => {
		count(Math.floor(length / BYTES_PER_VALUE))
		return length > MAX_ADDRESS_BYTES
	}
	return (value: PDFObject) => {
		const name = value.asName()
		if (name !== '') {
			if (isTooLong(name.length)) return [TOO_LONG, TOO_LONG] as const
			const read = reading(name)
			return [read, read] as const
		}
		const bytes = value.asByteString()
		if (isTooLong(bytes.length)) return [TOO_LONG, TOO_LONG] as const
		return [reading(Buffer.from(bytes).toString('latin1')), reading(value.asString())] as const
	}
}

// Tells whether `uri` starts with `prefix` (a scheme and its colon, `javascript:`) once it follows the (normalized) `base`,
// from the base alone: a base that starts like the prefix decides for every address, a base that is the start of the prefix
// leaves the rest of it to the address, any other base never gives one. Nothing of the base is copied for each address: a
// base of megabytes would cost the time of the actions of the file multiplied by its size
export function createJoinCheck(base: string, prefix: string = SCRIPT) {
	if (base.startsWith(prefix)) return () => true
	if (!prefix.startsWith(base)) return () => false
	const rest = prefix.slice(base.length)
	return (uri: string) => uri.startsWith(rest)
}

/**
 * Give the same answer for an address that is an indirect object each time it is asked for, and work it out once for each
 * object number: a string of megabytes that thousands of actions share is read once. An address written inside its action is
 * worked out each time.
 */
function answerOncePerObject(answer: (uri: PDFObject) => boolean) {
	const answers = new Map<number, boolean>()
	return (uri: PDFObject) => {
		if (!uri.isIndirect()) return answer(uri)
		const number = uri.asIndirect()
		let known = answers.get(number)
		if (known === undefined) {
			known = answer(uri)
			answers.set(number, known)
		}
		return known
	}
}

// a script address by itself, or joined to the base when it has no scheme of its own
const createScriptCheck = (base: string) => {
	const joins = createJoinCheck(base)
	return ({ address, hasScheme }: IReading) => address.startsWith(SCRIPT) || (!hasScheme && joins(address))
}

/** The two readings of a value, as bytes and as text. */
type TReadings = readonly [IReading, IReading]

/** What a check of the addresses of a file decides from: given the readings of the `/Base`, a function of the readings of an address. */
export type TDecision = (base: TReadings) => (uri: TReadings) => boolean

/**
 * The decision that tells whether the address of a URI action is a `javascript:` one, which runs a script. The scheme is
 * compared without its case, and after control characters and white space are taken out, the way a viewer skips them.
 *
 * An address with no scheme of its own is read as the viewer builds it: the `/Base` of the catalog `/URI` dictionary in
 * front of it, so `/Base (javascript)` with `/URI (:alert(1))` is a script address. An address that starts with a scheme of
 * its own (`https://example.example/`) is not joined to the base, so a base that starts like a script address takes away
 * the addresses that have no scheme and leaves the ones that have. The base is read once, by `createUriCheck`.
 */
export const scriptDecision: TDecision = ([rawBase, textBase]) => {
	const rawCheck = createScriptCheck(rawBase.address)
	const textCheck = createScriptCheck(textBase.address)
	return ([raw, text]) => rawCheck(raw) || textCheck(text)
}

/**
 * Build a check of the `/URI` entry of an action, from a decision on the readings of its address. Each string is read as
 * bytes and as text, a name once, and each read is counted: one unit of `count` for each 64 bytes. A string of more than 64
 * KiB is copied out of MuPDF once, as bytes, and counted, and is not read as text: it reads as a script address, and as a
 * base it makes every address that has no scheme of its own a script address (fail closed; no link is that long). The
 * memory a hostile string can take is then its own size, once, and not a few times that. A name is the same, with its one
 * copy as text.
 *
 * An address that is an indirect object is read once for each object number, so a string of megabytes that thousands of
 * actions share is read once. An address written inside its action is read each time its action is visited, and an action
 * that thousands of objects of one reference each lead to is visited as often: it is the count that ends that, at the
 * first read over the limit of the file, as the bytes of one string are read again each time. Build a new check for each
 * walk of the document, with the counter of that walk. One check for all the decisions about an address: the string is read
 * once, not once for each decision.
 *
 * @param base the `/URI` `/Base` entry of the catalog, a string or a name; any other value is no base
 * @param count called for each read, with the number of units that read costs
 * @param decide the decision, built once from the readings of the base
 * @returns a function of the `/URI` entry of an action, a string or a name; any other value reads as empty
 * @throws what `count` throws, when a read takes the file over its limit
 */
export function createUriCheck(base: PDFObject, count: TCount, decide: TDecision) {
	const read = createReader(count)
	const judge = decide(read(base))
	return answerOncePerObject((uri) => judge(read(uri)))
}
