import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose from 'mongoose'

// Script = repo-only CLI (`scripts/migrate-account-disabled-to-boolean.mjs`), outside c8 include. No unit surface →
// run it as subprocess vs in-memory mongod. Why this spec exist: old update matched by `_id` alone → value changed
// after read got overwritten with stale mapped value → a disabled account silently came back enabled.
// Race = preload for child: wrap `Collection.prototype.updateOne`. 1st call touching RACE_PATH → other writer set
// RACE_VALUE on same doc first, then real call continue. Trigger read `$set` / `$unset`, not filter → fire even if
// guard dropped from filter (else spec green without guard = pin nothing).
// Same `mongodb` instance as script: createRequire from script path → shared CJS cache.
const SCRIPT = resolve(process.cwd(), 'scripts/migrate-account-disabled-to-boolean.mjs')
const DB_NAME = 'migrateAccountDisabledSpec'
const PRELOAD = `
import { createRequire } from 'node:module'
const { Collection } = createRequire(process.env.SCRIPT_PATH)('mongodb')
const updateOne = Collection.prototype.updateOne
let raced = false
Collection.prototype.updateOne = async function (filter, update, ...rest) {
	const touched = update.$set ?? update.$unset ?? {}
	if (!raced && process.env.RACE_PATH in touched) {
		raced = true
		await updateOne.call(this, { _id: filter._id }, { $set: { [process.env.RACE_PATH]: process.env.RACE_VALUE } })
	}
	return updateOne.call(this, filter, update, ...rest)
}
`

interface IRace {
	path: string
	value: string
}

describe('scripts/migrate-account-disabled-to-boolean', () => {
	let server: MongoMemoryServer
	let client: InstanceType<typeof mongoose.mongo.MongoClient>
	let dir: string
	let preloadUrl: string

	before(async function () {
		this.timeout(60000)
		server = await MongoMemoryServer.create()
		client = new mongoose.mongo.MongoClient(server.getUri())
		await client.connect()
		dir = mkdtempSync(join(tmpdir(), 'migrate-spec-'))
		writeFileSync(join(dir, 'race.mjs'), PRELOAD)
		preloadUrl = pathToFileURL(join(dir, 'race.mjs')).href
	})

	after(async () => {
		await client.close()
		await server.stop()
		rmSync(dir, { recursive: true, force: true })
	})

	beforeEach(async () => {
		await client.db(DB_NAME).dropDatabase()
	})

	const users = () => client.db(DB_NAME).collection('user')

	// apply=false → no `--apply` flag = the script default (dry run)
	function run(race?: IRace, apply = true) {
		const env: NodeJS.ProcessEnv = { ...process.env, MONGO_URI: server.getUri(), SCRIPT_PATH: SCRIPT }
		const args = [SCRIPT, `--db=${DB_NAME}`, '--collections=user']
		if (apply) args.splice(1, 0, '--apply')
		if (race) {
			env['RACE_PATH'] = race.path
			env['RACE_VALUE'] = race.value
			args.unshift('--import', preloadUrl)
		}
		const res = spawnSync(process.execPath, args, { env, encoding: 'utf8' })

		return { status: res.status, out: res.stdout + res.stderr }
	}

	// 2 docs, same stale value. 1st in cursor order (natural order = insert order) = the one the race hit.
	async function seed(account: Record<string, string>) {
		const raced = new mongoose.Types.ObjectId()
		const other = new mongoose.Types.ObjectId()
		await users().insertMany([
			{ _id: raced, account },
			{ _id: other, account }
		])

		return { raced, other }
	}

	it('no race: every string value is migrated, exit 0 (baseline)', async function () {
		this.timeout(30000)
		const { raced, other } = await seed({ disabled: 'false', deleted: '' })
		const { status, out } = run()

		expect(status, out).to.equal(0)
		expect(out).to.not.contain('changed while the script ran')
		for (const _id of [raced, other]) {
			const doc = await users().findOne({ _id })
			expect(doc?.['account']).to.deep.equal({ disabled: false })
		}
	})

	it('SECURITY: $set — a flag changed to "true" after the read is NOT overwritten with false, is listed, exit 2', async function () {
		this.timeout(30000)
		const { raced, other } = await seed({ disabled: 'false' })
		const { status, out } = run({ path: 'account.disabled', value: 'true' })

		expect(status, out).to.equal(2)
		expect(out).to.contain('1 document(s) changed while the script ran')
		expect(out).to.contain(`_id=${raced.toHexString()} value read="false"`)
		expect(out).to.not.contain(`_id=${other.toHexString()}`)
		expect(out).to.contain('Exit code 2')
		// concurrent write kept: still the string 'true' (old code stored boolean false here → account re-enabled)
		expect((await users().findOne({ _id: raced }))?.['account']).to.deep.equal({ disabled: 'true' })
		// untouched doc still migrated
		expect((await users().findOne({ _id: other }))?.['account']).to.deep.equal({ disabled: false })
	})

	it('SECURITY: $unset — a value changed to "true" after the read is NOT unset, is listed, exit 2', async function () {
		this.timeout(30000)
		const { raced, other } = await seed({ deleted: '' })
		const { status, out } = run({ path: 'account.deleted', value: 'true' })

		expect(status, out).to.equal(2)
		expect(out).to.contain('1 document(s) changed while the script ran')
		expect(out).to.contain(`_id=${raced.toHexString()} value read=""`)
		expect((await users().findOne({ _id: raced }))?.['account']).to.deep.equal({ deleted: 'true' })
		expect((await users().findOne({ _id: other }))?.['account']).to.deep.equal({})
	})

	it('a re-run after a concurrent change migrates what the first run left, exit 0', async function () {
		this.timeout(60000)
		const { raced } = await seed({ disabled: 'false' })
		expect(run({ path: 'account.disabled', value: 'true' }).status).to.equal(2)
		const second = run()

		expect(second.status, second.out).to.equal(0)
		expect((await users().findOne({ _id: raced }))?.['account']).to.deep.equal({ disabled: true })
	})

	it('dry run (no --apply): writes nothing, counts what would change, exit 0', async function () {
		this.timeout(30000)
		const first = new mongoose.Types.ObjectId()
		const second = new mongoose.Types.ObjectId()
		await users().insertMany([
			{ _id: first, account: { disabled: 'false', deleted: '' } },
			{ _id: second, account: { disabled: 'TRUE' } }
		])
		const { status, out } = run(undefined, false)

		expect(status, out).to.equal(0)
		expect(out).to.contain('=== DRY RUN: nothing will be written ===')
		expect(out).to.contain('Dry run complete. Re-run with --apply to write.')
		expect(out).to.not.contain('=== APPLY')
		expect(out).to.contain('- user.account.disabled: 1 -> true, 1 -> false, 0 removed (empty)')
		expect(out).to.contain('- user.account.deleted: 0 -> true, 0 -> false, 1 removed (empty)')
		expect(out).to.not.contain('changed while the script ran')
		// stored docs untouched: still the original strings
		expect((await users().findOne({ _id: first }))?.['account']).to.deep.equal({ disabled: 'false', deleted: '' })
		expect((await users().findOne({ _id: second }))?.['account']).to.deep.equal({ disabled: 'TRUE' })
	})

	it('dry run on a clean collection: reports "already clean", exit 0', async function () {
		this.timeout(30000)
		await users().insertOne({ account: { disabled: true } })
		const { status, out } = run(undefined, false)

		expect(status, out).to.equal(0)
		expect(out).to.contain('- user.account.disabled: already clean')
		expect(out).to.contain('- user.account.deleted: already clean')
	})

	it('every document raced: header still printed with 0 counts, document listed as changed, exit 2', async function () {
		this.timeout(30000)
		const only = new mongoose.Types.ObjectId()
		await users().insertOne({ _id: only, account: { disabled: 'false' } })
		const { status, out } = run({ path: 'account.disabled', value: 'true' })

		expect(status, out).to.equal(2)
		// touched = 0 but changed > 0 → not "already clean"
		expect(out).to.contain('- user.account.disabled: 0 -> true, 0 -> false, 0 removed (empty)')
		expect(out).to.not.contain('- user.account.disabled: already clean')
		expect(out).to.contain('1 document(s) changed while the script ran')
		expect(out).to.contain(`_id=${only.toHexString()} value read="false"`)
		expect((await users().findOne({ _id: only }))?.['account']).to.deep.equal({ disabled: 'true' })
	})
})
