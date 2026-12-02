/**
 * Writes a name that passed `isRoleName` or `isQualifiedName` as the text of a quoted identifier, each dot-separated
 * part in double quotes: `Sales.Orders` becomes `"Sales"."Orders"`, `app` becomes `"app"`. PostgreSQL folds an unquoted
 * identifier to lower case, so `to_regclass('Sales.Orders')` finds `sales.orders`; the quoted text is read exactly, so
 * the catalog functions find the object of that very spelling or none. The parts are letters, digits, `_` and `$`
 * (checked before), so none holds a double quote or a dot and no escape is needed. The result is a bound value, never
 * part of the statement.
 */
export function quoteName(name: string): string {
	return name
		.split('.')
		.map((part) => `"${part}"`)
		.join('.')
}
