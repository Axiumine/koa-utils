import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import mongoose, { Types } from 'mongoose'
import sinon from 'sinon'

describe('graphQL/models/MongoDB/UserBase', () => {
	it('UserBase -> collection "user" with nested login + account.email', () => {
		expect(UserBase.modelName).to.equal('UserBase')
		expect(UserBase.collection.collectionName).to.equal('user')
		expect(UserBase.schema.path('login.email')).to.exist
		expect(UserBase.schema.path('login.password')).to.exist
		expect(UserBase.schema.path('account.email.valid')).to.exist
		expect(UserBase.schema.path('account.registrationDate')).to.exist
	})

	it('account.resetHash is its own String path, distinct from account.email.hash', () => {
		// The password-reset token must never share the email-verification slot: different lifetime,
		// different throttle, different trust domain. See docs/code/graphql-models.md.
		expect(UserBase.schema.path('account.resetHash')).to.exist
		expect(UserBase.schema.path('account.resetHash').instance).to.equal('String')
		expect(UserBase.schema.path('account.email.hash').instance).to.equal('String')
	})

	it('account.disabled and account.deleted are Boolean, matching IUserBaseSchema', () => {
		// Regression guard. account.disabled was declared `type: String` while the interface said
		// boolean. Mongoose then cast a stored `false` to the string 'false' on hydrated reads —
		// truthy — so infoUserForLogin + _finalizeLoginCheck refused login to users who were not
		// disabled, and mailed them an "account disabled" notice. Storing `false` through Mongoose
		// wrote the string too, so the flag could not be cleared through this model at all.
		expect(UserBase.schema.path('account.disabled').instance).to.equal('Boolean')
		expect(UserBase.schema.path('account.deleted').instance).to.equal('Boolean')
	})

	it('casts the legacy string flags back to booleans on a hydrated read', () => {
		// What the schema change buys on un-migrated data: .exec() reads self-heal. .lean() reads do
		// not — Mongoose casting never runs there — which is why the stored values still have to go
		// through scripts/migrate-account-disabled-to-boolean.mjs.
		const path = UserBase.schema.path('account.disabled')

		expect(path.cast('false')).to.equal(false)
		expect(path.cast('true')).to.equal(true)
		expect(path.cast(false)).to.equal(false)
		expect(path.cast(true)).to.equal(true)
	})

	// path → [instance, required]. Required flags = observable contract: a flipped flag either lets a
	// half-built row in or refuses a valid one.
	const FIELDS: Record<string, [string, boolean]> = {
		login: ['Embedded', true],
		'login.email': ['String', true],
		'login.password': ['String', true],
		'login.firstLogin': ['Date', false],
		'login.lastLogin': ['Date', false],
		account: ['Embedded', true],
		'account.email': ['Embedded', true],
		'account.email.valid': ['Boolean', true],
		'account.email.dateLastReq': ['Date', false],
		'account.email.requestTimes': ['Number', false],
		'account.email.hash': ['String', false],
		'account.email.newEmailTmp': ['String', false],
		'account.onboardingStep': ['String', false],
		'account.onboardingDone': ['Boolean', false],
		'account.rememberMe': ['Boolean', false],
		'account.registrationDate': ['Date', true],
		'account.accountValidDate': ['Date', false],
		'account.newsletter': ['Boolean', false],
		'account.resetDateReq': ['Date', false],
		'account.resetHash': ['String', false],
		'account.disabled': ['Boolean', false],
		'account.deleted': ['Boolean', false],
		personalData: ['Embedded', false],
		'personalData.name': ['String', true],
		__v: ['Number', false]
	}

	for (const [path, [instance, required]] of Object.entries(FIELDS)) {
		it(`${path} is a ${required ? 'required' : 'optional'} ${instance}`, () => {
			const schemaType = UserBase.schema.path(path)

			expect(schemaType, `${path} missing`).to.exist
			expect(schemaType.instance).to.equal(instance)
			expect(schemaType.isRequired).to.equal(required)
		})
	}

	it('declares exactly these top-level and nested paths, nothing more', () => {
		// deliberate: singleNestedPaths = runtime prop, absent from mongoose typings
		const { singleNestedPaths } = UserBase.schema as unknown as { singleNestedPaths: object }
		const declared = [...Object.keys(UserBase.schema.paths), ...Object.keys(singleNestedPaths)]
		const expected = [...Object.keys(FIELDS), '_id']

		expect([...new Set(declared)].sort()).to.deep.equal([...expected].sort())
	})

	// Index list = contract. Mutants drop an option or a key. Real-server build + conflicts: userIndexes.mongod.spec.mts.
	describe('indexes', () => {
		it('declares exactly two: unique login.email, sparse account.email.newEmailTmp', () => {
			expect(UserBase.schema.indexes()).to.deep.equal([
				[{ 'login.email': 1 }, { unique: true }],
				[{ 'account.email.newEmailTmp': 1 }, { sparse: true }]
			])
		})

		it('no index is declared on a secret path, a token slot or a flag', () => {
			const keys = UserBase.schema.indexes().flatMap(([key]) => Object.keys(key))

			for (const path of ['login.password', 'account.email.hash', 'account.resetHash', 'account.disabled', 'account.deleted']) {
				expect(keys).to.not.include(path)
			}
		})

		// wiring: failure of one index → one console.error line, label of this model. Event emitted by mongoose once per index.
		it('reports an index the server refused to build, through console.error, with the model name', () => {
			const consoleError = sinon.stub(console, 'error')
			try {
				UserBase.emit('index-single-done', Object.assign(new Error('E11000'), { code: 11000, codeName: 'DuplicateKey' }), { 'login.email': 1 }, { unique: true })

				expect(consoleError.callCount).to.equal(1)
				expect(String(consoleError.firstCall.args[0])).to.contain('[koa-utils] UserBase: the index {"login.email":1} {"unique":true} was not built')
			} finally {
				consoleError.restore()
			}
		})
	})

	describe('secret paths: select false + toJSON', () => {
		const SECRETS = ['login.password', 'account.email.hash', 'account.resetHash']

		// full row, every secret set
		const fullRow = () => ({
			login: { email: 'a@test.com', password: '$2b$14$bcrypt-hash', lastLogin: new Date(0) },
			account: {
				email: { valid: true, hash: 'EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k', newEmailTmp: 'n@test.com' },
				resetHash: 'IFAi40KLfIJ2zyR7NuTlEttWUeXLNHLCU9nuiTqKx1A',
				resetDateReq: new Date(0),
				registrationDate: new Date(0)
			},
			personalData: { name: 'n' }
		})

		const has = (obj: unknown, path: string): boolean => {
			let cur: unknown = obj
			for (const key of path.split('.')) {
				if (cur === null || typeof cur !== 'object' || !(key in cur)) return false
				cur = (cur as Record<string, unknown>)[key]
			}
			return true
		}

		// deliberate: `selected` + singleNestedPaths = runtime props, absent from mongoose typings
		const selectedOf = (path: string) => (UserBase.schema.path(path) as unknown as { selected?: boolean }).selected

		it('exactly login.password, account.email.hash and account.resetHash are select false, no other path is hidden', () => {
			const { singleNestedPaths } = UserBase.schema as unknown as { singleNestedPaths: object }
			const hidden = [...Object.keys(UserBase.schema.paths), ...Object.keys(singleNestedPaths)].filter(
				(path) => UserBase.schema.path(path)?.options?.['select'] === false
			)

			expect([...new Set(hidden)].sort()).to.deep.equal([...SECRETS].sort())
			for (const path of SECRETS) {
				expect(selectedOf(path), path).to.equal(false)
			}
		})

		it('the other credential-adjacent paths stay readable: login.email, the email-change target, the dates', () => {
			for (const path of ['login.email', 'account.email.newEmailTmp', 'account.email.dateLastReq', 'account.resetDateReq']) {
				expect(selectedOf(path), path).to.not.equal(false)
			}
		})

		it('toJSON drops the three secrets and keeps every other field', () => {
			const json = new UserBase(fullRow()).toJSON() as unknown as Record<string, Record<string, unknown>>

			for (const path of SECRETS) {
				expect(has(json, path), path).to.equal(false)
			}
			expect(json['login']).to.deep.equal({ email: 'a@test.com', lastLogin: new Date(0) })
			expect(json['account']).to.deep.equal({
				email: { valid: true, newEmailTmp: 'n@test.com' },
				resetDateReq: new Date(0),
				registrationDate: new Date(0)
			})
			expect(json['personalData']).to.deep.equal({ name: 'n' })
		})

		it('JSON.stringify of a document, what ctx.body sends, holds none of the three secret values', () => {
			const text = JSON.stringify(new UserBase(fullRow()))

			expect(text).to.not.include('bcrypt-hash')
			expect(text).to.not.include('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
			expect(text).to.not.include('IFAi40KLfIJ2zyR7NuTlEttWUeXLNHLCU9nuiTqKx1A')
			expect(text).to.include('a@test.com')
		})

		it('toObject is unchanged: it keeps the three secrets, a copy made through it carries every field', () => {
			const obj = new UserBase(fullRow()).toObject()

			for (const path of SECRETS) {
				expect(has(obj, path), path).to.equal(true)
			}
		})

		it('toJSON does not change the document itself, only the plain copy', () => {
			const doc = new UserBase(fullRow())

			doc.toJSON()

			expect(doc.login.password).to.equal('$2b$14$bcrypt-hash')
			expect(doc.account.email.hash).to.equal('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
			expect(doc.account.resetHash).to.equal('IFAi40KLfIJ2zyR7NuTlEttWUeXLNHLCU9nuiTqKx1A')
		})

		// pin documented limit, not wanted behaviour: mongoose run the schema transform once per root doc,
		// sub-document serialised alone print its secret → never hand doc.login / doc.account to a client
		it('a sub-document serialised on its own still prints its secret (documented limit of toJSON)', () => {
			const doc = new UserBase(fullRow())

			expect(JSON.stringify(doc.login)).to.include('$2b$14$bcrypt-hash')
			expect(JSON.stringify(doc.account.email)).to.include('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
			expect(JSON.stringify(doc.account)).to.include('IFAi40KLfIJ2zyR7NuTlEttWUeXLNHLCU9nuiTqKx1A')
		})

		// schema toJSON option replace the global one in mongoose option merge → model chain it (omitSecretPaths)
		it('a global toJSON transform of the consumer still runs on this model, and the secrets still go', () => {
			const saved = mongoose.get('toJSON')
			mongoose.set('toJSON', {
				transform: (_doc: unknown, ret: Record<string, Record<string, unknown>>) => {
					ret['viaGlobal'] = { ran: true }
					ret['login']!['password'] = 'readded'
					ret['account']!['resetHash'] = 'readded'
				}
			} as never)
			try {
				const json = new UserBase(fullRow()).toJSON() as unknown as Record<string, unknown>

				expect(json['viaGlobal']).to.deep.equal({ ran: true })
				expect(JSON.stringify(json)).to.not.include('readded')
				expect(JSON.stringify(json)).to.not.include('bcrypt-hash')
				for (const path of SECRETS) {
					expect(has(json, path), path).to.equal(false)
				}
			} finally {
				mongoose.set('toJSON', saved)
			}
		})

		// pin documented limit, not wanted behaviour: global transform returning mongoose internals (`doc._doc`, spread of it,
		// object holding `doc.login` / `doc.account` / `doc.get('account')`) → delete run on sub-docs whose getters live on
		// prototype → secrets stay in output. `ret`, copy of `ret`, `toObject()`, JSON round trip, mutate `ret` → safe.
		// Lead decision: narrow claim in docs, no deep copy (would change what `doc.toJSON()` return).
		it('a global toJSON transform that returns doc._doc (mongoose internals) defeats the delete: documented limit', () => {
			const saved = mongoose.get('toJSON')
			try {
				for (const [label, transform] of [
					['doc._doc', (doc: { _doc: unknown }) => doc._doc],
					['a spread of doc._doc', (doc: { _doc: object }) => ({ ...doc._doc })],
					['a hand-built object holding doc.login and doc.account', (doc: { login: unknown; account: unknown }) => ({ login: doc.login, account: doc.account })],
					['a hand-built object holding doc.get(...)', (doc: { get: (path: string) => unknown }) => ({ login: doc.get('login'), account: doc.get('account') })]
				] as const) {
					mongoose.set('toJSON', { transform } as never)

					const text = JSON.stringify(new UserBase(fullRow()).toJSON())

					expect(text, label).to.include('$2b$14$bcrypt-hash')
					expect(text, label).to.include('EKaF1UNg403qvnJKWFFkQlp-Lf-zSvsJmW71lzTD-0k')
					expect(text, label).to.include('IFAi40KLfIJ2zyR7NuTlEttWUeXLNHLCU9nuiTqKx1A')
				}
				// same global transform returning `ret` or a plain copy of it: safe, the secrets go
				for (const transform of [
					(_doc: unknown, ret: object) => ret,
					(_doc: unknown, ret: object) => ({ ...ret }),
					(doc: { toObject: () => object }) => doc.toObject(),
					(_doc: unknown, ret: object) => JSON.parse(JSON.stringify(ret)) as object
				]) {
					mongoose.set('toJSON', { transform } as never)

					const json = new UserBase(fullRow()).toJSON() as unknown as Record<string, unknown>

					for (const path of SECRETS) {
						expect(has(json, path), path).to.equal(false)
					}
				}
			} finally {
				mongoose.set('toJSON', saved)
			}
		})

		// doc hydrated with partial projection → any parent can be missing
		const PARTIAL: Array<[string, Record<string, unknown>]> = [
			['only _id', {}],
			['no login', { account: { email: { valid: true, hash: 'h' }, resetHash: 'r' } }],
			['no account', { login: { email: 'a@test.com', password: 'p' } }],
			['account without email', { login: { password: 'p' }, account: { resetHash: 'r' } }],
			['account.email without hash', { account: { email: { valid: true }, resetHash: 'r' } }],
			['login without password', { login: { email: 'a@test.com' }, account: { email: { hash: 'h' } } }],
			['account without resetHash', { account: { email: { hash: 'h' } } }],
			['login and account empty', { login: {}, account: {} }]
		]

		for (const [label, fields] of PARTIAL) {
			it(`toJSON of a document with ${label}: no throw, no secret, no parent invented`, () => {
				const doc = UserBase.hydrate({ _id: new Types.ObjectId(), ...fields })

				const json = doc.toJSON() as unknown as Record<string, unknown>

				for (const path of SECRETS) {
					expect(has(json, path), path).to.equal(false)
				}
				expect('login' in json).to.equal('login' in fields)
				expect('account' in json).to.equal('account' in fields)
			})
		}

		it('a document hydrated from a query that selected a secret holds it, toObject too, and toJSON still leaves it out', () => {
			const doc = UserBase.hydrate({ _id: new Types.ObjectId(), ...fullRow() })

			expect(doc.login.password).to.equal('$2b$14$bcrypt-hash')
			expect(has(doc.toObject(), 'login.password')).to.equal(true)
			expect(has(doc.toJSON(), 'login.password')).to.equal(false)
		})
	})

	it('sub-documents carry no _id of their own', () => {
		const doc = new UserBase({
			login: { email: 'a@test.com', password: 'x' },
			account: { email: { valid: true }, registrationDate: new Date() },
			personalData: { name: 'n' }
		})

		expect(doc.toObject().login).to.not.have.property('_id')
		expect(doc.toObject().account).to.not.have.property('_id')
		expect(doc.toObject().account.email).to.not.have.property('_id')
		expect(doc.toObject().personalData).to.not.have.property('_id')
	})

	it('an empty document fails validation on login and account only', async () => {
		let thrown: { errors: Record<string, unknown> } | undefined
		try {
			await new UserBase({}).validate()
		} catch (e) {
			thrown = e as { errors: Record<string, unknown> }
		}

		expect(Object.keys(thrown?.errors ?? {}).sort()).to.deep.equal(['account', 'login'])
	})

	it('a fully populated document validates', async () => {
		const doc = new UserBase({
			login: { email: 'a@test.com', password: 'x' },
			account: { email: { valid: false }, registrationDate: new Date() }
		})

		await doc.validate()
	})
})
