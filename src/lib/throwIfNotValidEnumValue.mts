import { throwErrorWrongUserInput } from '@throw/throwErrorWrongUserInput.mjs'

/**
 * True for the entry `[name, member]` that TypeScript adds to a numeric enum object for the lookup from a number back to
 * its member name: `enum Status { active, blocked }` compiles to `{ active: 0, blocked: 1, 0: 'active', 1: 'blocked' }`.
 * The entry `['1', 'blocked']` is such a reverse mapping because `Status['blocked']` is the number whose text is `'1'`.
 * A string member never matches: what its text names, if anything, is not a number.
 */
function isReverseMapping(byName: ReadonlyMap<string, string | number>, name: string, member: string | number): boolean {
	if (typeof member !== 'string') {
		return false
	}
	const forward = byName.get(member)

	return typeof forward === 'number' && String(forward) === name
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- published signature: removing `T` would break a consumer that passes an explicit type argument, `throwIfNotValidEnumValue<typeof MyEnum>(...)`
export function throwIfNotValidEnumValue<T extends Record<string, string | number>>(
	enumObj: T,
	value: string | number | boolean
): void {
	const entries = Object.entries<string | number>(enumObj)
	const byName = new Map(entries)
	// The reverse-mapping entries are not values of the enum: without the filter a numeric enum accepted its member names.
	// `includes` keeps the comparison of `Object.values(enumObj).includes(value)` (SameValueZero: a `NaN` member matches `NaN`).
	const values = entries.filter(([name, member]) => !isReverseMapping(byName, name, member)).map(([, member]) => member)
	if (!values.includes(value as string | number)) {
		throw throwErrorWrongUserInput('Wrong enum value')
	}
}
