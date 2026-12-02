import { readPath } from './pathTools.mjs'

/**
 * Order two lean rows by `_id`, byte by byte over the text of the id (24 lower-case hex digits for an ObjectId).
 *
 * `emailChangeHashVerify` reads the rows that hold one pending address with no sort in the query (a sort on `_id`
 * makes the server walk the whole `_id` index when nothing indexes the address) and puts them in this order in
 * memory, so the row struck on a miss and the row confirmed when two rows share a hash do not depend on the
 * server's natural order. No locale is involved, and the answer is 0 only for two equal ids, so the order is the
 * same on every host. A row with no `_id` reads as the text `undefined` and sorts after every ObjectId.
 */
export function compareById(a: unknown, b: unknown): number {
	return Buffer.compare(Buffer.from(String(readPath(a, '_id'))), Buffer.from(String(readPath(b, '_id'))))
}
