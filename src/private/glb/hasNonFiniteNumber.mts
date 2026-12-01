/**
 * True when a number anywhere in the parsed JSON value is not finite. `JSON.parse` turns a literal outside the range of a
 * double (`1e400`, or a `1` followed by 400 zeros) into `Infinity`. No check of the sanitiser reads such a value as an
 * index, and the Khronos validator cannot turn it into an integer: it throws `Infinity.toInt()` from an async callback
 * outside any `try`, which ends the host process.
 *
 * The walk covers the whole value, `extras` and extension data included, on purpose: the validator reads many fields as
 * indices and this check does not list them, so a narrower walk would have to know the fields of every validator version.
 * A file with `1e400` only inside `extras` is refused too. That is a change of behaviour of its own, separate from the
 * bound on the nesting.
 *
 * The walk uses an explicit stack, so nothing recurses; the children of a node go on it one by one, never spread into
 * `push(...)`, because the width of an array is not bounded and a spread of millions of elements overflows the call stack.
 */
export function hasNonFiniteNumber(root: unknown): boolean {
	const pending: unknown[] = [root]
	while (pending.length > 0) {
		const value = pending.pop()
		if (typeof value === 'number') {
			if (!Number.isFinite(value)) {
				return true
			}
		} else if (typeof value === 'object' && value !== null) {
			for (const child of Object.values(value)) {
				pending.push(child)
			}
		}
	}
	return false
}
