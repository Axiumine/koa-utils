import type { PDFObject } from 'mupdf'

import type { TCount } from './createValueCounter.mjs'

// bytes that cost as much as one value of the file: copying and decoding them is what the walk spends on a value
const BYTES_PER_VALUE = 64

// The most bytes of a string that are decoded as a type. The longest type, `RichMediaExecute`, is 16 characters, which a
// string writes in 34 bytes (UTF-16 with its byte order mark): no type comes near 64. A longer string is no known type
const MAX_TYPE_BYTES = 64

// a read of `length` costs one unit for each 64 of them, and a type of an ordinary length costs none: it is not counted
function charge(count: TCount, length: number) {
	const weight = Math.floor(length / BYTES_PER_VALUE)
	if (weight > 0) count(weight)
}

/**
 * The text of a name or of a string, and an empty one for any other value. MuPDF answers `asName()` for a name only and
 * `asString()` for a string only, and an empty text for the other. A type that is written as a string is read like the
 * name (`/S (URI)` like `/S /URI`), so that a rule that reads one only is not bypassed by writing the other: fail closed.
 *
 * A name and a string are counted, one unit of `count` for each 64 characters of a name and for each 64 bytes of a string, and
 * a type of an ordinary length (under 64) is not counted at all: the walk counted its entry. The entry behind a reference is read each time something points at it, so
 * a long one that a thousand objects share would cost the time of the file multiplied by its length. A name is at most 4 095
 * bytes (MuPDF cuts a longer one when it reads the file). A string is copied out of MuPDF once, as bytes, and counted; a
 * string of more than 64 bytes is no type and is not decoded: it reads as empty, whatever its first bytes say. Any other
 * value (a number, a dictionary, a missing entry) reads as empty and costs nothing here.
 *
 * @param object the value of the entry (`/S`, `/Subtype`); a missing entry is a null object
 * @param count called once for each name and each string of 64 bytes or more, with the number of units the read costs
 * @throws what `count` throws, when the read takes the file over its limit
 */
export function readNameOrString(object: PDFObject, count: TCount) {
	const name = object.asName()
	if (name !== '') {
		charge(count, name.length)
		return name
	}
	if (!object.isString()) return ''
	const bytes = object.asByteString()
	charge(count, bytes.length)
	return bytes.length > MAX_TYPE_BYTES ? '' : object.asString()
}
