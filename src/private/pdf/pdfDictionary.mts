import type { PDFObject } from 'mupdf'

import type { TCount } from './createValueCounter.mjs'

// Removing a key makes MuPDF search the entries and move the ones after it: a step for each entry the dictionary holds, and
// a step costs about a 250th of what reading a value does (2 ns against 0.5 us, measured). A key is charged one value for
// each 64 entries, which is more than its steps cost: a dictionary of up to 64 entries pays 1 for each key it holds
const ENTRIES_PER_VALUE = 64

/**
 * Remove every entry of a dictionary, so that nothing it held stays reachable through it.
 *
 * Removing the keys one by one takes time that grows with the square of their number (200 000 keys: 32 s in the file of 2 MB
 * that holds them), so each removal is counted with a weight that grows with the number of entries. An ordinary action or
 * annotation, of some tens of keys, costs 2 values for each key, and the dictionary of a hostile file is refused after a
 * thousand or so removals (200 000 keys: 1 253).
 *
 * @param dictionary the dictionary to empty; the callers check that it is one
 * @param count called for each entry read, with 1, and for each entry removed, with the weight of the removal; what it throws
 * stops the clearing with the entries that are left
 */
export function clearDictionary(dictionary: PDFObject, count: TCount) {
	// listed first: deleting while MuPDF walks the entries would skip some
	const keys = new Set<string>()
	dictionary.forEach((_value, key) => {
		count()
		keys.add(String(key))
	})
	const weight = Math.ceil(keys.size / ENTRIES_PER_VALUE)
	for (const key of keys) {
		count(weight)
		dictionary.delete(key)
	}
}

/**
 * Call `visit` on `root`, when it is a dictionary, and on every dictionary written inside it. References are not
 * followed: each referenced object is an entry of the cross-reference table, which the caller walks. A list instead of
 * recursion, so that the nesting of a hostile file cannot exhaust the stack.
 *
 * Only the dictionaries and the arrays written inside an object are kept in the list. A name, a number or a string holds
 * nothing to visit, and an array of millions of them, which a few kilobytes of a compressed file can hold, would cost a
 * wrapper in the memory of JavaScript for each if they were kept.
 *
 * @param root the object the walk starts from
 * @param visit called once for `root`, when it is a dictionary, and once for every dictionary written inside it
 * @param count called for each entry of each dictionary and array read, before anything is done with it
 */
export function visitDictionaries(root: PDFObject, visit: (dictionary: PDFObject) => void, count: () => void) {
	const pending = [root]
	for (let object = pending.pop(); object !== undefined; object = pending.pop()) {
		if (object.isDictionary()) visit(object)
		object.forEach((child) => {
			count()
			if (!child.isIndirect() && (child.isDictionary() || child.isArray())) pending.push(child)
		})
	}
}
