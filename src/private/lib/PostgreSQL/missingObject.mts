import type { IRoleAssertionSubject } from '@lib/PostgreSQL/error/IRoleAssertionSubject.mjs'
import type { ITxClient } from '@lib/PostgreSQL/tx/ITxClient.mjs'

import { catalogRows } from './catalogRows.mjs'
import type { IRoleObjectCheck } from './IRoleObjectCheck.mjs'
import { quoteName } from './quoteName.mjs'
import { ROLE_CATALOG_SQL } from './ROLE_CATALOG_SQL.mjs'

/**
 * The two bound values of a check. A function check passes the quoted schema and the bare function name, which the
 * statement compares with `p.proname` as it is; the others pass the quoted object (a schema, or `schema.name`) and the
 * privilege.
 */
function valuesOf(check: IRoleObjectCheck): string[] {
	if (check.kind !== 'function') return [quoteName(check.object), check.privilege]
	const dot = check.object.indexOf('.')
	return [quoteName(check.object.slice(0, dot)), check.object.slice(dot + 1)]
}

/**
 * The object and the privilege of a check on a schema, a function, or a table, view or sequence, as a subject, unless
 * the answer is exactly one row whose `held` is the boolean `true`. A missing object, a `NULL`, a `false`, a second row
 * and a value that is not a boolean are all a missing grant. The schema and the table are bound as quoted identifiers, so
 * their case is compared exactly (see `quoteName`); the subject names the object as the caller wrote it.
 */
export async function missingObject(client: ITxClient, check: IRoleObjectCheck): Promise<IRoleAssertionSubject | undefined> {
	const rows = await catalogRows(client, ROLE_CATALOG_SQL.grant[check.kind], valuesOf(check))
	return rows.length === 1 && rows[0]?.['held'] === true ? undefined : { object: check.object, privilege: check.privilege }
}
