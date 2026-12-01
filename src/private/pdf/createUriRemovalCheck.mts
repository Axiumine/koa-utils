import type { PDFObject } from 'mupdf'

import { createJoinCheck, createUriCheck, type IReading, scriptDecision, TOO_LONG } from './createScriptUriCheck.mjs'
import type { TCount } from './createValueCounter.mjs'

// An address, as the checks read it, that starts with a scheme: letters, then letters, digits, `+`, `.` or `-`, and a colon
const SCHEME = /^[a-z][a-z0-9+.-]*:/

// The byte order marks of a string written in UTF-16 (big and little endian) and in UTF-8, as the bytes of the address read
// as latin1: `þÿ`, `ÿþ` and `ï»¿`. Such a string holds a text that the bytes do not show (the zero bytes of UTF-16 are
// skipped, and the mark is no scheme), so as bytes it reads as an address with no scheme of its own, which a `/Base` would
// join to a web address
const MARKS = ['\u00fe\u00ff', '\u00ff\u00fe', '\u00ef\u00bb\u00bf']

// Whether the bytes of an address start with a byte order mark, once what a viewer skips is taken out and the case is ignored
const hasMark = ({ address }: IReading) => MARKS.some((mark) => address.startsWith(mark))

// Two separators in front of an address, in either direction: `\\host\share`, or `//host/path`. Where no scheme names
// the protocol, this is the way to a network share (a Windows path), and no base changes that for a viewer that ignores it
const SHARE = /^[\\/]{2}/

/**
 * The answer for one reading of an address (as bytes, or as text), against the allowed schemes, each with its colon.
 *
 * An address with a scheme of its own (lower case letters and a colon, as written) is allowed when that scheme is on the
 * list. One without is judged as the viewer builds it, the `/Base` in front of it, and it must also pass as it stands: a
 * viewer that does not join the base reads `HTTPS://example.example` or `ht tps://example.example` as an address of its
 * own, so when the address has a scheme once the characters a viewer skips are taken out, that scheme must be on the list
 * too. No scheme in the base and none in the address is no allowed scheme: the address is removed. So is an address that
 * starts with two separators, whatever the base says, and any address that is too long to be read (`TOO_LONG`), as is every
 * address with no scheme of its own after a base that is too long to be read.
 */
function createAllowCheck(base: IReading, prefixes: readonly string[]) {
	const joins = base === TOO_LONG ? [] : prefixes.map((prefix) => createJoinCheck(base.address, prefix))
	const isAllowed = (address: string) => prefixes.some((prefix) => address.startsWith(prefix))
	return (reading: IReading) => {
		if (reading === TOO_LONG) return false
		const { address, hasScheme } = reading
		if (hasScheme) return isAllowed(address)
		const joined = joins.some((follows) => follows(address))
		return joined && !SHARE.test(address) && (isAllowed(address) || !SCHEME.test(address))
	}
}

/**
 * Build the check that tells whether the address of a URI action is to be removed: its scheme is not on the list of
 * allowed ones, or it runs a script and `removesScripts` is set. The address is read as `createUriCheck` reads it (the same
 * reader, the same `/Base`, the same limit of 64 KiB for a string: a longer one reads as a script address, which is on no
 * list of links, so it goes; each read is counted, once for both questions).
 *
 * An address that is not a string or a name, or an empty one, has no scheme and no address: with no `/Base` it is removed
 * (nothing is lost, the action opens nothing). An address stays only when the bytes and the text of the string both are
 * allowed, and a string that starts with a byte order mark (UTF-16 or UTF-8) is removed whatever the `/Base` is: its bytes
 * show no scheme, so a base that is a listed web address would otherwise let it stay as a relative address.
 *
 * @param base the `/URI` `/Base` entry of the catalog, a string or a name; any other value is no base
 * @param count called for each read, with the number of units that read costs
 * @param schemes the schemes that may stay, in lower case and without the colon (`https`)
 * @param removesScripts remove a `javascript:` address even when `javascript` is on the list
 * @returns a function of the `/URI` entry of an action, true when its action is to be removed
 * @throws what `count` throws, when a read takes the file over its limit
 */
export function createUriRemovalCheck(base: PDFObject, count: TCount, schemes: readonly string[], removesScripts: boolean) {
	const prefixes = schemes.map((scheme) => `${scheme}:`)
	return createUriCheck(base, count, (readings) => {
		const rawAllowed = createAllowCheck(readings[0], prefixes)
		const textAllowed = createAllowCheck(readings[1], prefixes)
		const isScript = removesScripts ? scriptDecision(readings) : () => false
		return (uri) => hasMark(uri[0]) || !(rawAllowed(uri[0]) && textAllowed(uri[1])) || isScript(uri)
	})
}
