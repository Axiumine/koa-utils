import { isDeepStrictEqual } from 'node:util'

import { type IVerifyEmailPaths, resolveVerifyEmailPaths, type TAccessModel } from '@lib/access/accessPaths.mjs'

/** Name of the index this helper creates. Fixed, so that a second call finds the first one's index. */
const INDEX_NAME = 'pendingRegistrationTtl'

/**
 * Life of an activation link: 3 days, the window `handleIfMoreThan3DaysPassed` judges. A pending row must outlive it, or the
 * server would delete it while its link still works. (The guard counts calendar days, so on a daylight-saving change the
 * link can live an hour longer than 72 hours: leave a margin.)
 */
const LINK_LIFE_SECONDS = 3 * 24 * 60 * 60

/** The largest `expireAfterSeconds` MongoDB takes (a signed 32-bit integer). */
const MAX_EXPIRE_AFTER_SECONDS = 2_147_483_647

/** What {@link ensurePendingRegistrationTtl} needs. */
export interface IPendingRegistrationTtlOptions {
	/**
	 * How long a pending registration lives, in seconds, counted from its `dateLastReq` (the moment its activation link was
	 * last issued). A whole number, longer than 3 days (259200) and at most 2147483647. MongoDB deletes the row when it is
	 * older than this, checked about once a minute.
	 */
	expireAfterSeconds: number
	/**
	 * The field paths of your model. Pass the same `paths` you give `createVerifyEmailFlow`: only `valid` and `dateLastReq` are
	 * read. Omitted means the `UserBase` layout (`account.email.valid`, `account.email.dateLastReq`).
	 */
	paths?: Partial<IVerifyEmailPaths>
}

/** What {@link ensurePendingRegistrationTtl} did. */
export interface IPendingRegistrationTtlResult {
	/** Name of the index that holds the rule. `pendingRegistrationTtl`, unless a matching index already existed under another name. */
	name: string
	/** `true` when this call built the index, `false` when an index with the wanted options was already there. */
	created: boolean
}

/** The index options as listIndexes returns them, less the ones that never differ between two equal definitions. */
function comparableOptions(index: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(index).filter(([option]) => option !== 'v' && option !== 'name'))
}

/** The options as one line of JSON, the three that matter first, in a fixed order (the server lists them in its own). */
function describeOptions(options: Record<string, unknown>): string {
	const { key, expireAfterSeconds, partialFilterExpression, ...others } = options
	return JSON.stringify({ key, expireAfterSeconds, partialFilterExpression, ...others })
}

function checkLife(expireAfterSeconds: number): void {
	if (!Number.isInteger(expireAfterSeconds) || expireAfterSeconds > MAX_EXPIRE_AFTER_SECONDS) {
		throw new RangeError(
			`ensurePendingRegistrationTtl: expireAfterSeconds must be a whole number of seconds, at most ${MAX_EXPIRE_AFTER_SECONDS}, got ${String(expireAfterSeconds)}`
		)
	}
	if (expireAfterSeconds <= LINK_LIFE_SECONDS) {
		throw new RangeError(
			`ensurePendingRegistrationTtl: expireAfterSeconds must be longer than 3 days (${LINK_LIFE_SECONDS} seconds), the life of the activation link, got ${expireAfterSeconds}`
		)
	}
}

/** A path must be a non-empty string: anything else would build an index on a key that is not a field. */
function checkPath(name: 'valid' | 'dateLastReq', path: unknown): void {
	if (typeof path !== 'string' || path === '') {
		throw new TypeError(
			`ensurePendingRegistrationTtl: paths.${name} must be a non-empty string, got ${path === '' ? 'an empty string' : typeof path}`
		)
	}
}

/**
 * Make MongoDB delete a pending registration that nobody activated: a partial TTL index on the `dateLastReq` path, for the rows
 * whose `valid` path is `false`.
 *
 * Off unless you call it, once, after the connection is open (at start-up, or from a migration). Nothing in the package calls
 * it, and `UserBase` declares no such index.
 *
 * **The server deletes the row.** It does so whatever `onAbandon` of your verify-email flow says: a flow set to `'keep'` or
 * `'soft-delete'` loses its rows here all the same, and a row flagged `disabled` or `deleted` that is still pending goes with
 * the rest (the index tests only `valid`). Do not call this when other rows depend on a pending registration or when you
 * soft-delete on purpose. It is a hard delete, with no mail and no hook, and a deleted row frees its address.
 *
 * A row is in the scope of the index only while `valid` is exactly `false` and `dateLastReq` is a date: an activated row
 * (`valid` is `true`), a row with no `valid` field, an invited user with no `dateLastReq`, and a row whose date is not a date
 * are never touched. Activation and a password reset take a row out of scope by setting `valid` to `true`.
 *
 * What it does, in order:
 * 1. Refuses a life that is not a whole number of seconds, is over 2147483647, or is 3 days (259200) or less, with a `RangeError`,
 *    and a `valid` or `dateLastReq` path that is not a non-empty string, with a `TypeError`. Nothing is sent to the database first.
 * 2. Creates the collection if it does not exist.
 * 3. Reads the indexes. One that has the wanted options (the same key, `expireAfterSeconds` and `partialFilterExpression`, and no
 *    other option), under any name, is left alone: `{ created: false }`. This is the idempotent second call. On a collection
 *    created with a default collation the server lists that collation on every index, so the wanted options carry it and the
 *    second call is still a no-op there. An index with an explicitly different collation is other options.
 * 4. An index on the same key, or under the same name, with **other** options is reported with an `Error` that names it and its
 *    options, and nothing is changed. Drop it (`model.collection.dropIndex(name)`) and call again to change the life.
 * 5. Otherwise builds the index (named `pendingRegistrationTtl`) and answers `{ created: true }`.
 *
 * On a collection that already holds old pending rows, the first build is followed within about a minute by the deletion of
 * every row older than the life. It cannot be undone. Count them first: `Model.countDocuments({ 'account.email.valid': false,
 * 'account.email.dateLastReq': mongoose.trusted({ $lt: cutoff }) })`, where `cutoff` is `new Date(Date.now() - expireAfterSeconds * 1000)`
 * (the operator needs `trusted` under the connection's `sanitizeFilter`). `Model.syncIndexes()` drops every index the schema does
 * not declare, this one included: call this helper after it.
 *
 * It bounds the stock of pending rows, not the rate of sign-ups: each `signUp` still costs one bcrypt hash and one insert.
 *
 * ```ts
 * import { ensurePendingRegistrationTtl } from '@axiumine/koa-utils/lib/db/ensurePendingRegistrationTtl'
 *
 * await ensurePendingRegistrationTtl(UserBase, { expireAfterSeconds: 7 * 24 * 60 * 60 })
 * ```
 *
 * @throws {RangeError} `expireAfterSeconds` is out of range.
 * @throws {TypeError} `paths.valid` or `paths.dateLastReq` is not a non-empty string (an explicit `undefined` included).
 * @throws {Error} An index with the same key or name and other options exists, or MongoDB refused the build.
 */
export async function ensurePendingRegistrationTtl(
	model: TAccessModel,
	options: IPendingRegistrationTtlOptions
): Promise<IPendingRegistrationTtlResult> {
	const { expireAfterSeconds } = options
	checkLife(expireAfterSeconds)

	const { valid, dateLastReq } = resolveVerifyEmailPaths(options.paths)
	checkPath('valid', valid)
	checkPath('dateLastReq', dateLastReq)
	const key: Record<string, 1> = { [dateLastReq]: 1 }

	await model.createCollection()

	// On a collection created with a default collation the server lists that collation on every index, also on one built without
	// asking for it. The wanted options carry it too, so a second call is "already there", while an index with another collation
	// still reads as other options.
	const { collation } = (await model.collection.options()) as { collation?: unknown }
	const wanted = {
		key,
		expireAfterSeconds,
		partialFilterExpression: { [valid]: false },
		...(collation === undefined ? {} : { collation })
	}
	const present = await model.collection.indexes()
	const taken = present.filter((index) => index['name'] === INDEX_NAME || isDeepStrictEqual(index['key'], key))
	const same = taken.find((index) => isDeepStrictEqual(comparableOptions(index), wanted))
	if (same !== undefined) {
		return { name: String(same['name']), created: false }
	}

	const clash = taken[0]
	if (clash !== undefined) {
		throw new Error(
			`ensurePendingRegistrationTtl: the index "${String(clash['name'])}" on ${JSON.stringify(clash['key'])} already exists with other options ` +
				`${describeOptions(comparableOptions(clash))}; wanted ${describeOptions(wanted)}. Nothing was changed. ` +
				`Drop it with model.collection.dropIndex("${String(clash['name'])}") and call again.`
		)
	}

	// three-parameter form: index options apart from command options (the two-parameter one is deprecated in the driver)
	await model.collection.createIndex(
		key,
		{ name: INDEX_NAME, expireAfterSeconds, partialFilterExpression: wanted.partialFilterExpression },
		undefined
	)

	return { name: INDEX_NAME, created: true }
}
