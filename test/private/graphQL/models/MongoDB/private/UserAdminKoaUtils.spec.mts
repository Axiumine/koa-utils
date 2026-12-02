/**
 * Tests for private/graphQL/models/MongoDB/private/UserAdminKoaUtils.mts
 *
 * Only the schema shape asserted — the model has no behaviour of its own. Flag types matter:
 * infoUserAdminForLogin read with .exec() → Mongoose casting decide what _finalizeLoginCheck see.
 */
import UserAdminKoaUtils from '@private/graphQL/models/MongoDB/private/UserAdminKoaUtils.mjs'
import { expect } from 'chai'
import mongoose, { Types } from 'mongoose'
import sinon from 'sinon'

describe('private/graphQL/models/MongoDB/private/UserAdminKoaUtils', () => {
	it('maps to the "userAdmin" collection with nested login + account.email', () => {
		expect(UserAdminKoaUtils.modelName).to.equal('UserAdminKoaUtils')
		expect(UserAdminKoaUtils.collection.collectionName).to.equal('userAdmin')
		expect(UserAdminKoaUtils.schema.path('login.email')).to.exist
		expect(UserAdminKoaUtils.schema.path('login.password')).to.exist
		expect(UserAdminKoaUtils.schema.path('account.email.valid')).to.exist
	})

	it('account.disabled and account.deleted are Boolean, matching IUserAdminKoaUtilsSchema', () => {
		// Same defect as UserBase: declared `type: String` while the interface said boolean → a stored `false`
		// hydrated to the truthy string 'false' and locked out admins who were not disabled. Existing rows are
		// repaired by scripts/migrate-account-disabled-to-boolean.mjs.
		expect(UserAdminKoaUtils.schema.path('account.disabled').instance).to.equal('Boolean')
		expect(UserAdminKoaUtils.schema.path('account.deleted').instance).to.equal('Boolean')
	})

	// Index list = contract. Admin never read by email-change flow → no newEmailTmp index here. Real-server build: userIndexes.mongod.spec.mts.
	describe('indexes', () => {
		it('declares exactly one: unique login.email', () => {
			expect(UserAdminKoaUtils.schema.indexes()).to.deep.equal([[{ 'login.email': 1 }, { unique: true }]])
		})

		it('reports an index the server refused to build, through console.error, with the model name', () => {
			const consoleError = sinon.stub(console, 'error')
			try {
				UserAdminKoaUtils.emit(
					'index-single-done',
					Object.assign(new Error('E11000'), { code: 11000, codeName: 'DuplicateKey' }),
					{ 'login.email': 1 },
					{ unique: true }
				)

				expect(consoleError.callCount).to.equal(1)
				expect(String(consoleError.firstCall.args[0])).to.contain(
					'[koa-utils] UserAdminKoaUtils: the index {"login.email":1} {"unique":true} was not built'
				)
			} finally {
				consoleError.restore()
			}
		})
	})

	// Schema shape = contract. Table: path → [instance, required]. Mutants flip required, drop type.
	const SHAPE: Array<[string, string, boolean]> = [
		['login', 'Embedded', true],
		['login.email', 'String', true],
		['login.password', 'String', true],
		['login.firstLogin', 'Date', false],
		['login.lastLogin', 'Date', false],
		['account', 'Embedded', true],
		['account.email', 'Embedded', true],
		['account.email.valid', 'Boolean', true],
		['account.email.dateLastReq', 'Date', false],
		['account.email.requestTimes', 'Number', false],
		['account.email.hash', 'String', false],
		['account.email.newEmailTmp', 'String', false],
		['account.rememberMe', 'Boolean', false],
		['account.registrationDate', 'Date', true],
		['account.accountValidDate', 'Date', false],
		['account.newsletter', 'Boolean', false],
		['account.resetDateReq', 'Date', false],
		['account.disabled', 'Boolean', false],
		['account.deleted', 'Boolean', false],
		['personalData', 'Embedded', true],
		['personalData.name', 'String', true],
		['personalData.surname', 'String', true],
		['__v', 'Number', false]
	]

	for (const [path, instance, required] of SHAPE) {
		it(`schema path ${path} is ${instance}, ${required ? 'required' : 'optional'}`, () => {
			const schemaType = UserAdminKoaUtils.schema.path(path)
			expect(schemaType.instance).to.equal(instance)
			expect(schemaType.isRequired).to.equal(required)
			expect(schemaType.options['required']).to.equal(required)
		})
	}

	describe('secret paths: select false + toJSON', () => {
		const SECRETS = ['login.password', 'account.email.hash']

		const fullRow = () => ({
			login: { email: 'root@b.c', password: '$2b$14$bcrypt-hash' },
			account: { email: { valid: true, hash: 'EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k' }, registrationDate: new Date(0) },
			personalData: { name: 'n', surname: 's' }
		})

		const has = (obj: unknown, path: string): boolean => {
			let cur: unknown = obj
			for (const key of path.split('.')) {
				if (cur === null || typeof cur !== 'object' || !(key in cur)) return false
				cur = (cur as Record<string, unknown>)[key]
			}
			return true
		}

		it('exactly login.password and account.email.hash are select false, no other path is hidden', () => {
			const { singleNestedPaths } = UserAdminKoaUtils.schema as unknown as { singleNestedPaths: object }
			const hidden = [...Object.keys(UserAdminKoaUtils.schema.paths), ...Object.keys(singleNestedPaths)].filter(
				(path) => UserAdminKoaUtils.schema.path(path)?.options?.['select'] === false
			)

			expect([...new Set(hidden)].sort()).to.deep.equal([...SECRETS].sort())
			for (const path of SECRETS) {
				// deliberate: `selected` = runtime prop, absent from mongoose typings
				expect((UserAdminKoaUtils.schema.path(path) as unknown as { selected?: boolean }).selected, path).to.equal(false)
			}
		})

		it('this model has no reset slot, so there is nothing else to hide', () => {
			expect(UserAdminKoaUtils.schema.path('account.resetHash')).to.equal(undefined)
		})

		it('toJSON drops the two secrets and keeps every other field; toObject keeps both', () => {
			const doc = new UserAdminKoaUtils(fullRow())
			const json = doc.toJSON() as unknown as Record<string, unknown>

			for (const path of SECRETS) {
				expect(has(json, path), `toJSON ${path}`).to.equal(false)
				expect(has(doc.toObject(), path), `toObject ${path}`).to.equal(true)
			}
			expect(json['login']).to.deep.equal({ email: 'root@b.c' })
			expect(json['account']).to.deep.equal({ email: { valid: true }, registrationDate: new Date(0) })
			expect(json['personalData']).to.deep.equal({ name: 'n', surname: 's' })
			expect(JSON.stringify(doc)).to.not.include('bcrypt-hash')
		})

		// pin documented limit, not wanted behaviour: mongoose run the schema transform once per root doc,
		// sub-document serialised alone print its secret → never hand doc.login / doc.account to a client
		it('a sub-document serialised on its own still prints its secret (documented limit of toJSON)', () => {
			const doc = new UserAdminKoaUtils(fullRow())

			expect(JSON.stringify(doc.login)).to.include('bcrypt-hash')
			expect(JSON.stringify(doc.account.email)).to.include('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
			expect(JSON.stringify(doc.account)).to.include('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
		})

		// schema toJSON option replace the global one in mongoose option merge → model chain it (omitSecretPaths)
		it('a global toJSON transform of the consumer still runs on this model, and the secrets still go', () => {
			const saved = mongoose.get('toJSON')
			mongoose.set('toJSON', {
				transform: (_doc: unknown, ret: Record<string, Record<string, unknown>>) => {
					ret['viaGlobal'] = { ran: true }
					ret['login']!['password'] = 'readded'
				}
			} as never)
			try {
				const json = new UserAdminKoaUtils(fullRow()).toJSON() as unknown as Record<string, unknown>

				expect(json['viaGlobal']).to.deep.equal({ ran: true })
				expect(JSON.stringify(json)).to.not.include('readded')
				expect(JSON.stringify(json)).to.not.include('bcrypt-hash')
				expect(json['login']).to.deep.equal({ email: 'root@b.c' })
			} finally {
				mongoose.set('toJSON', saved)
			}
		})

		const PARTIAL: Array<[string, Record<string, unknown>]> = [
			['only _id', {}],
			['no login', { account: { email: { valid: true, hash: 'h' } } }],
			['no account', { login: { email: 'root@b.c', password: 'p' } }],
			['account without email', { login: { password: 'p' }, account: {} }],
			['account.email without hash', { account: { email: { valid: true } } }],
			['login without password', { login: { email: 'root@b.c' }, account: { email: { hash: 'h' } } }]
		]

		for (const [label, fields] of PARTIAL) {
			it(`toJSON of a document with ${label}: no throw, no secret, no parent invented`, () => {
				const json = UserAdminKoaUtils.hydrate({ _id: new Types.ObjectId(), ...fields }).toJSON() as unknown as Record<string, unknown>

				for (const path of SECRETS) {
					expect(has(json, path), path).to.equal(false)
				}
				expect('login' in json).to.equal('login' in fields)
				expect('account' in json).to.equal('account' in fields)
			})
		}
	})

	it('nested objects declare _id:false → hydrated doc has no _id on login, account, account.email, personalData', () => {
		const doc = new UserAdminKoaUtils({
			login: { email: 'a@b.c', password: 'x' },
			account: { email: { valid: true }, registrationDate: new Date(0) },
			personalData: { name: 'n', surname: 's' }
		}).toObject() as unknown as Record<string, Record<string, unknown>>
		expect(doc['login']).to.not.have.property('_id')
		expect(doc['account']).to.not.have.property('_id')
		expect(doc['account']?.['email']).to.not.have.property('_id')
		expect(doc['personalData']).to.not.have.property('_id')
	})
})
