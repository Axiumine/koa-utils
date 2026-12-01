import { ILoginSet } from '@lib/db/login/ILoginSet.mjs'
import { ILoginSetPaths } from '@lib/db/login/ILoginSetPaths.mjs'
import { ILoginUnset } from '@lib/db/login/ILoginUnset.mjs'
import { ILoginUnsetPaths } from '@lib/db/login/ILoginUnsetPaths.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose, { Connection, Types } from 'mongoose'

// Type-only files → runtime part = real `updateOne` vs in-memory mongod, public API only. Type part = `yarn typecheck:tests`.
// Own connection (`createConnection`) + `UserBase.schema` on own model → global mongoose state untouched.
// Row read back via raw driver collection (no schema, no cast) → see exactly what server stored.
// Why dotted keys: nested `login` payload → Mongoose write whole `login` sub-document → `login.email` and `login.password`
// deleted → account locked out. Spec pin that dotted types never do that, and that deprecated nested types still do.
describe('ILoginSetPaths / ILoginUnsetPaths (dotted keys)', () => {
	const when = new Date('2026-01-01T00:00:00.000Z')
	const earlier = new Date('2025-06-01T00:00:00.000Z')
	let server: MongoMemoryServer
	let conn: Connection
	let Users: typeof UserBase
	let _id: Types.ObjectId

	before(async function () {
		this.timeout(60000)
		server = await MongoMemoryServer.create()
		conn = await mongoose.createConnection(server.getUri(), { dbName: 'loginPathsSpec' }).asPromise()
		Users = conn.model('UserBaseLoginPaths', UserBase.schema)
	})

	after(async () => {
		await conn.close()
		await server.stop()
	})

	// fresh row per test. rememberMe true → unset has something to remove. `disabled` = untouched witness.
	// collection wiped first: every row use login.email 'a@b.c' and the schema declare unique index on it → 2nd row would be refused
	beforeEach(async () => {
		await Users.collection.deleteMany({})
		_id = new Types.ObjectId()
		await Users.collection.insertOne({
			_id,
			login: { email: 'a@b.c', password: 'bcrypt-hash', firstLogin: earlier },
			account: { rememberMe: true, disabled: false }
		})
	})

	const stored = async () => await Users.collection.findOne({ _id })

	it('SECURITY: dotted $set changes single paths only, login.email and login.password stay', async () => {
		const dbSet: ILoginSetPaths = { 'login.firstLogin': when, 'login.lastLogin': when, 'account.rememberMe': false }
		const res = await Users.updateOne({ _id }, { $set: dbSet })

		expect(res.modifiedCount).to.equal(1)
		const doc = await stored()
		expect(doc?.['login']).to.deep.equal({ email: 'a@b.c', password: 'bcrypt-hash', firstLogin: when, lastLogin: when })
		expect(doc?.['account']).to.deep.equal({ rememberMe: false, disabled: false })
	})

	it('dotted $unset removes account.rememberMe only', async () => {
		const dbUnset: ILoginUnsetPaths = { 'account.rememberMe': 1 }
		await Users.updateOne({ _id }, { $unset: dbUnset })

		const doc = await stored()
		expect(doc?.['account']).to.deep.equal({ disabled: false })
		expect(doc?.['login']).to.deep.equal({ email: 'a@b.c', password: 'bcrypt-hash', firstLogin: earlier })
	})

	it('dotted $set and $unset in one update: no path conflict, both applied', async () => {
		const dbSet: ILoginSetPaths = { 'login.lastLogin': when }
		const dbUnset: ILoginUnsetPaths = { 'account.rememberMe': 1 }
		const res = await Users.updateOne({ _id }, { $set: dbSet, $unset: dbUnset })

		expect(res.modifiedCount).to.equal(1)
		const doc = await stored()
		expect(doc?.['login']).to.deep.equal({ email: 'a@b.c', password: 'bcrypt-hash', firstLogin: earlier, lastLogin: when })
		expect(doc?.['account']).to.deep.equal({ disabled: false })
	})

	it('nested shapes are not part of the new types (compile-time)', () => {
		// @ts-expect-error nested `login` = whole sub-document write, not a key of ILoginSetPaths
		const nestedSet: ILoginSetPaths = { login: { lastLogin: when } }
		// @ts-expect-error rememberMe lives at account.rememberMe, not login.rememberMe
		const wrongPath: ILoginSetPaths = { 'login.rememberMe': true }
		// @ts-expect-error nested `login` = whole field unset, not a key of ILoginUnsetPaths
		const nestedUnset: ILoginUnsetPaths = { login: { rememberMe: 1 } }

		expect([nestedSet, wrongPath, nestedUnset]).to.have.length(3)
	})

	// Why old types deprecated. Same server, same row, nested payload → destructive result.
	describe('deprecated nested shapes (kept exported, unchanged)', () => {
		it('ILoginSet in a $set replaces the whole login sub-document: login.email and login.password are gone', async () => {
			// rememberMe false nested under `login` → witness: row has account.rememberMe true
			const nested: ILoginSet = { login: { lastLogin: when, rememberMe: false } }
			await Users.updateOne({ _id }, { $set: nested })

			const doc = await stored()
			expect(doc?.['login']).to.deep.equal({ lastLogin: when })
			// rememberMe dropped without message → no `login.rememberMe` key, account.rememberMe still true
			expect(doc?.['login']).to.not.have.property('rememberMe')
			expect(doc?.['account']).to.deep.equal({ rememberMe: true, disabled: false })
		})

		it('ILoginUnset in an $unset removes the whole login field, and account.rememberMe stays', async () => {
			const nested: ILoginUnset = { login: { rememberMe: 1 } }
			await Users.updateOne({ _id }, { $unset: nested })

			const doc = await stored()
			expect(doc).to.not.have.property('login')
			expect(doc?.['account']).to.deep.equal({ rememberMe: true, disabled: false })
		})
	})
})
