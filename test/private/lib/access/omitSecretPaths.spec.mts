/**
 * Tests for private/lib/access/omitSecretPaths.mts
 *
 * `toJSON` transform of the user schemas: delete each dotted secret path from the plain object, tolerate any partial shape.
 * Pinned:
 * - 2-level + 3-level path → parent split at last dot (first dot would delete the wrong key)
 * - only the leaf goes, siblings stay, input path list never mutated
 * - missing parent at each depth, null parent, non-object parent, leaf already absent → no throw, nothing created
 * - SECURITY: array of paths all applied, order irrelevant; same object returned (mongoose reads the return value)
 * - string parent: unguarded `Reflect.deleteProperty` throws on non-object → guard on object type is observable
 */
import { createOmitSecretPaths } from '@private/lib/access/omitSecretPaths.mjs'
import { expect } from 'chai'

const PATHS = ['login.password', 'account.email.hash', 'account.resetHash'] as const

const full = () => ({
	login: { email: 'a@b.c', password: 'bcrypt-hash', lastLogin: 1 },
	account: {
		email: { valid: true, hash: 'digest', newEmailTmp: 'n@b.c' },
		resetHash: 'reset-digest',
		resetDateReq: 2
	},
	personalData: { name: 'Ann' }
})

describe('createOmitSecretPaths', () => {
	const transform = createOmitSecretPaths(PATHS)

	it('deletes each secret path and nothing else, 2 and 3 levels deep', () => {
		const out = transform(undefined, full())

		expect(out).to.deep.equal({
			login: { email: 'a@b.c', lastLogin: 1 },
			account: { email: { valid: true, newEmailTmp: 'n@b.c' }, resetDateReq: 2 },
			personalData: { name: 'Ann' }
		})
	})

	it('returns the very object it was given, which is what mongoose serialises', () => {
		const ret = full()

		expect(transform(undefined, ret)).to.equal(ret)
		expect(ret.login).to.not.have.property('password')
	})

	it('deletes the key itself: it is not left as undefined', () => {
		const out = transform(undefined, full()) as { login: object; account: { email: object } }

		expect(Object.keys(out.login)).to.not.include('password')
		expect(Object.keys(out.account.email)).to.not.include('hash')
		expect(Object.keys(out.account)).to.not.include('resetHash')
	})

	it('a path list is applied whole: one path, two paths, and none', () => {
		expect(createOmitSecretPaths(['login.password'])(undefined, full())).to.deep.include({
			login: { email: 'a@b.c', lastLogin: 1 }
		})
		expect((createOmitSecretPaths(['login.password'])(undefined, full()) as ReturnType<typeof full>).account.resetHash).to.equal(
			'reset-digest'
		)
		expect(createOmitSecretPaths([])(undefined, full())).to.deep.equal(full())
	})

	it('does not change the list it was built from', () => {
		const list = [...PATHS]

		createOmitSecretPaths(list)(undefined, full())

		expect(list).to.deep.equal([...PATHS])
	})

	describe('a partial document, such as a query with a projection returns', () => {
		const shapes: Array<[string, Record<string, unknown>]> = [
			['empty', {}],
			['no login, no account', { personalData: { name: 'Ann' } }],
			['no login', { account: { email: { valid: true, hash: 'digest' }, resetHash: 'r' } }],
			['no account', { login: { email: 'a@b.c', password: 'p' } }],
			['account without email', { login: { password: 'p' }, account: { resetHash: 'r' } }],
			['account.email without hash', { login: { password: 'p' }, account: { email: { valid: true }, resetHash: 'r' } }],
			['login without password', { login: { email: 'a@b.c' }, account: { email: { hash: 'h' } } }],
			['account without resetHash', { login: { password: 'p' }, account: { email: { hash: 'h' } } }],
			['empty login and account', { login: {}, account: {} }],
			['empty account.email', { login: { password: 'p' }, account: { email: {} } }]
		]

		for (const [label, shape] of shapes) {
			it(`${label}: no throw, no secret left, nothing created`, () => {
				const before = JSON.stringify(shape)
				const out = transform(undefined, JSON.parse(before) as Record<string, unknown>)
				const text = JSON.stringify(out)

				expect(text).to.not.match(/"password"|"hash"|"resetHash"/)
				// no parent invented to hold a delete
				expect(Object.keys(out).sort()).to.deep.equal(Object.keys(shape).sort())
				for (const parent of ['login', 'account']) {
					expect(parent in out, parent).to.equal(parent in shape)
				}
				const acc = out['account'] as Record<string, unknown> | undefined
				const accIn = shape['account'] as Record<string, unknown> | undefined
				expect(acc !== undefined && 'email' in acc, 'account.email').to.equal(accIn !== undefined && 'email' in accIn)
			})
		}

		it('an extra key next to the secrets survives in every shape', () => {
			const out = transform(undefined, { login: { password: 'p', keep: 1 }, account: { email: { hash: 'h', keep: 2 }, keep: 3 } })

			expect(out).to.deep.equal({ login: { keep: 1 }, account: { email: { keep: 2 }, keep: 3 } })
		})
	})

	describe('a parent that is not an object holding the secret', () => {
		it('null: no throw, the null stays', () => {
			const out = transform(undefined, { login: null, account: { email: null } })

			expect(out).to.deep.equal({ login: null, account: { email: null } })
		})

		it('a string, a number, a boolean: no throw, untouched; a falsy secret under a real parent is still deleted', () => {
			const out = transform(undefined, { login: 'text', account: { email: 5, resetHash: false } })

			expect(out).to.deep.equal({ login: 'text', account: { email: 5 } })
			expect(transform(undefined, { login: true, account: { email: false } })).to.deep.equal({ login: true, account: { email: false } })
		})

		it('a string parent: Reflect.deleteProperty would throw on a non-object, the guard keeps it from running', () => {
			expect(() => createOmitSecretPaths(['login.length'])(undefined, { login: 'text' })).to.not.throw()
			expect(() => createOmitSecretPaths(['login.0'])(undefined, { login: 'text' })).to.not.throw()
		})

		it('an array holding the leaf name is an object like any other', () => {
			const holder = Object.assign([1], { password: 'p' })

			createOmitSecretPaths(['login.password'])(undefined, { login: holder })

			expect(holder).to.not.have.property('password')
			expect(holder).to.have.length(1)
		})
	})

	describe('the path split', () => {
		it('3 segments: the parent is everything before the last dot, the leaf everything after it', () => {
			const ret = { a: { b: { c: 1, d: 2 }, c: 3 }, c: 4 }

			createOmitSecretPaths(['a.b.c'])(undefined, ret)

			expect(ret).to.deep.equal({ a: { b: { d: 2 }, c: 3 }, c: 4 })
		})

		it('2 segments: the parent is the first key', () => {
			const ret = { a: { b: 1, c: 2 }, b: 3 }

			createOmitSecretPaths(['a.b'])(undefined, ret)

			expect(ret).to.deep.equal({ a: { c: 2 }, b: 3 })
		})

		it('4 segments: deepest key goes, its parents all stay', () => {
			const ret = { a: { b: { c: { d: 1, e: 2 } } } }

			createOmitSecretPaths(['a.b.c.d'])(undefined, ret)

			expect(ret).to.deep.equal({ a: { b: { c: { e: 2 } } } })
		})
	})

	describe('as the transform of a real schema (mongoose calls it for the document and for every sub-document)', () => {
		it('a sub-document call, whose plain object has no such parent, changes nothing', () => {
			const sub = { email: 'a@b.c', password: 'p' }

			expect(transform(undefined, sub)).to.deep.equal({ email: 'a@b.c', password: 'p' })
		})
	})
})
