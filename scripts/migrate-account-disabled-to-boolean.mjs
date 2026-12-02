#!/usr/bin/env node
/**
 * Migrate `account.disabled` (and `account.deleted`) from string to boolean.
 *
 * APPLIES TO
 * Package `@axiumine/koa-utils`.
 *
 *   Affected:  every version up to and including 5.0.3 (tag `v5.0.3`) — the schema declared
 *              `account.disabled` as `{ type: String }`, so databases written by any of them can
 *              hold the strings 'true'/'false' in that field.
 *   Fixed in:  5.1.0 (tag `v5.1.0`), which ships the `{ type: Boolean }` schema. Run this script
 *              once per database as part of that upgrade, before deploying 5.1.0. See the
 *              "Migration required" section under 5.1.0 in `CHANGELOG.md`.
 *
 * A database only ever written by 5.1.0 or later never needs this. Running it anyway is safe and
 * idempotent: it only touches fields whose stored `$type` is `string`.
 *
 * CONCURRENT WRITES
 * The script reads a document, then writes the value it derived from that read. Every write carries the
 * value that was read in its filter (a compare-and-set), so a field that changed in between (an operator
 * or the running app set it to something else) is NOT overwritten with the stale mapped value. Such a
 * document is counted as "changed while the script ran", listed by `_id`, and the exit code is 2: re-run
 * the script, which migrates whatever string is left. Without that guard a flag set to 'true' (or to
 * boolean true) between the read and the write was overwritten, and a disabled account came back enabled.
 *
 * WHY
 * `UserBaseSchema` / `UserAdminKoaUtilsSchema` declared `account.disabled` as `{ type: String }`
 * while both TypeScript interfaces typed it `boolean`. Consequences, all verified against a real
 * mongod:
 *
 *   - Writing `false` through Mongoose stored the STRING 'false'.
 *   - A hydrated read (`.exec()`, no `.lean()`) cast a stored boolean `false` to 'false' too.
 *   - Every consumer tests the flag with a bare `if (account.disabled)`. 'false' is truthy, so a
 *     user explicitly marked NOT disabled was refused login with 403 and mailed an
 *     "account disabled" notice.
 *
 * The schema now says `Boolean`, which repairs hydrated reads. It does NOT repair the stored data,
 * and `.lean()` readers (`userData4VerifyEmail`, `emailChangeHashVerify`) bypass casting entirely —
 * they still see the raw string. This script rewrites the values in place. Run it once, on every
 * database, as part of the upgrade.
 *
 * MAPPING
 *   'true'  (any case) -> true
 *   'false' (any case) -> false
 *   ''                 -> field removed (never meant anything)
 *   any other string   -> LEFT ALONE and reported. A value nobody planned for is not something a
 *                         migration should guess at; decide per row, then re-run.
 *   already boolean    -> untouched
 *
 * USAGE
 *   MONGO_URI='mongodb://host:27017/dbname' node scripts/migrate-account-disabled-to-boolean.mjs
 *   ...                  put any authentication credentials in the MONGO_URI connection string
 *   ... --apply          actually write (default is a dry run that changes nothing)
 *   ... --db=<name>      database name, when the URI carries none
 *   ... --collections=user,userAdmin
 *
 * Requires `mongodb`, which ships as a dependency of the `mongoose` peer — no extra install.
 * Take a backup first. This edits user access flags.
 */
import { MongoClient } from 'mongodb'

const FIELDS = ['account.disabled', 'account.deleted']
const DEFAULT_COLLECTIONS = ['user', 'userAdmin']

function parseArgs(argv) {
	const apply = argv.includes('--apply')
	const get = (name) => {
		const hit = argv.find((a) => a.startsWith(`--${name}=`))
		return hit ? hit.slice(name.length + 3) : undefined
	}
	const collections = get('collections')

	return {
		apply,
		dbName: get('db'),
		collections: collections ? collections.split(',').map((c) => c.trim()).filter(Boolean) : DEFAULT_COLLECTIONS
	}
}

/** What a stored value should become. `undefined` means "leave it alone". */
function decide(value) {
	if (typeof value !== 'string') return undefined

	const norm = value.trim().toLowerCase()
	if (norm === 'true') return { set: true }
	if (norm === 'false') return { set: false }
	if (norm === '') return { unset: true }

	return undefined
}

async function migrateField(coll, field, apply) {
	const cursor = coll.find({ [field]: { $type: 'string' } }, { projection: { [field]: 1 } })
	const stats = { toTrue: 0, toFalse: 0, toUnset: 0, skipped: [], changed: [] }

	for await (const doc of cursor) {
		const [root, leaf] = field.split('.')
		const value = doc[root]?.[leaf]
		const verdict = decide(value)

		if (verdict === undefined) {
			stats.skipped.push({ _id: doc._id, value })
			continue
		}

		// Compare-and-set: the filter holds the value read above, so a field changed since then no longer matches.
		const filter = { _id: doc._id, [field]: value }
		const update = verdict.unset ? { $unset: { [field]: '' } } : { $set: { [field]: verdict.set } }

		if (apply) {
			const result = await coll.updateOne(filter, update)
			if (result.matchedCount === 0) {
				stats.changed.push({ _id: doc._id, value })
				continue
			}
		}

		if (verdict.unset) stats.toUnset++
		else if (verdict.set) stats.toTrue++
		else stats.toFalse++
	}

	return stats
}

async function main() {
	const { apply, dbName, collections } = parseArgs(process.argv.slice(2))
	const uri = process.env.MONGO_URI

	if (!uri) {
		console.error('MONGO_URI is not set. Refusing to guess a connection string.')
		process.exit(1)
	}

	console.log('@axiumine/koa-utils — account.disabled/account.deleted: string -> boolean')
	console.log('required once when upgrading to 5.1.0 from 5.0.3 or earlier; see CHANGELOG.md "Migration required"\n')
	console.log(apply ? '=== APPLY: documents will be modified ===' : '=== DRY RUN: nothing will be written ===')
	console.log(`collections: ${collections.join(', ')}`)

	const client = new MongoClient(uri)
	let exitCode = 0

	try {
		await client.connect()
		const db = client.db(dbName)
		console.log(`database:    ${db.databaseName}\n`)

		for (const name of collections) {
			const exists = await db.listCollections({ name }).hasNext()
			if (!exists) {
				console.log(`- ${name}: collection absent, skipped`)
				continue
			}

			const coll = db.collection(name)
			for (const field of FIELDS) {
				const { toTrue, toFalse, toUnset, skipped, changed } = await migrateField(coll, field, apply)
				const touched = toTrue + toFalse + toUnset

				if (touched === 0 && skipped.length === 0 && changed.length === 0) {
					console.log(`- ${name}.${field}: already clean`)
					continue
				}

				console.log(`- ${name}.${field}: ${toTrue} -> true, ${toFalse} -> false, ${toUnset} removed (empty)`)

				if (skipped.length > 0) {
					exitCode = 2
					console.log(`  ${skipped.length} value(s) NOT recognised — left untouched, fix them by hand:`)
					for (const s of skipped) console.log(`    _id=${s._id} value=${JSON.stringify(s.value)}`)
				}

				if (changed.length > 0) {
					exitCode = 2
					console.log(`  ${changed.length} document(s) changed while the script ran — NOT written, re-run the script:`)
					for (const c of changed) console.log(`    _id=${c._id} value read=${JSON.stringify(c.value)}`)
				}
			}
		}

		console.log(apply ? '\nDone.' : '\nDry run complete. Re-run with --apply to write.')
		if (exitCode === 2) console.log('Exit code 2: unrecognised or concurrently changed values remain. Resolve them, then re-run.')
	} finally {
		await client.close()
	}

	process.exit(exitCode)
}

await main()
