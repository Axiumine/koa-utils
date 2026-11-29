import type { PDFObject } from 'mupdf'

/** Remove every entry of a dictionary, so that nothing it held stays reachable through it. */
export function clearDictionary(dictionary: PDFObject) {
	// listed first: deleting while MuPDF walks the entries would skip some
	const keys = new Set<string>()
	dictionary.forEach((_value, key) => keys.add(String(key)))
	for (const key of keys) dictionary.delete(key)
}

/**
 * Call `visit` on `root`, when it is a dictionary, and on every dictionary written inside it. References are not
 * followed: each referenced object is an entry of the cross-reference table, which the caller walks. A list instead of
 * recursion, so that the nesting of a hostile file cannot exhaust the stack.
 */
export function visitDictionaries(root: PDFObject, visit: (dictionary: PDFObject) => void) {
	const pending = [root]
	for (let object = pending.pop(); object !== undefined; object = pending.pop()) {
		if (object.isDictionary()) visit(object)
		object.forEach((child) => {
			if (!child.isIndirect()) pending.push(child)
		})
	}
}
