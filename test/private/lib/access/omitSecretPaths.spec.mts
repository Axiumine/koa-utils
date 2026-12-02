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
 * - global toJSON transform of consumer: chained first, call time, delete last. Non-function ignored, undefined result keeps ret
 */
import { createOmitSecretPaths } from '@private/lib/access/omitSecretPaths.mjs'
import { expect } from 'chai'
import mongoose from 'mongoose'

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

	describe('a plain object that has none of the parents', () => {
		// claims only what it proves: transform walk paths from the root it gets. Whether mongoose ever hand it a sub-document → no (see model specs)
		it('is returned unchanged, whatever keys it holds', () => {
			const sub = { email: 'a@b.c', password: 'p' }

			expect(transform(undefined, sub)).to.deep.equal({ email: 'a@b.c', password: 'p' })
		})
	})

	// mongoose merge global toJSON option under the schema one → schema `transform` replace the global `transform`.
	// Chain: global first (call time), secret paths deleted last from what is returned.
	describe('a global toJSON transform of the consumer (mongoose.set("toJSON", { transform }))', () => {
		const saved = mongoose.get('toJSON')

		afterEach(() => {
			mongoose.set('toJSON', saved)
		})

		const withGlobal = (value: unknown) => mongoose.set('toJSON', value as never)

		it('none set: the plain delete, as before', () => {
			withGlobal(undefined)

			expect(transform(undefined, full())).to.deep.equal({
				login: { email: 'a@b.c', lastLogin: 1 },
				account: { email: { valid: true, newEmailTmp: 'n@b.c' }, resetDateReq: 2 },
				personalData: { name: 'Ann' }
			})
		})

		it('options without a transform: ignored, the plain delete', () => {
			withGlobal({ virtuals: true })

			expect(JSON.stringify(transform(undefined, full()))).to.not.match(/bcrypt-hash|"hash"|reset-digest/)
		})

		it('a function runs first with (doc, ret, options), and what it changes in place is kept', () => {
			const calls: unknown[][] = []
			withGlobal({
				transform: (...args: unknown[]) => {
					calls.push(args)
					const target = args[1] as Record<string, unknown>
					target['renamed'] = true
				}
			})
			const doc = { is: 'doc' }
			const opts = { json: true }
			const ret = full()

			const out = transform(doc, ret, opts) as Record<string, unknown>

			expect(calls).to.have.length(1)
			expect(calls[0]![0]).to.equal(doc)
			expect(calls[0]![1]).to.equal(ret)
			expect(calls[0]![2]).to.equal(opts)
			expect(out).to.equal(ret)
			expect(out['renamed']).to.equal(true)
			expect(out).to.not.have.nested.property('login.password')
		})

		it('what it returns replaces ret, and the secrets are deleted from that, not from the discarded one', () => {
			const replacement = { id: 'x', login: { email: 'a@b.c', password: 'still-here' }, account: { resetHash: 'again' } }
			withGlobal({ transform: () => replacement })
			const ret = full()

			const out = transform(undefined, ret)

			expect(out).to.equal(replacement)
			expect(out).to.deep.equal({ id: 'x', login: { email: 'a@b.c' }, account: {} })
			// the discarded object is left as the transform got it
			expect(ret.login.password).to.equal('bcrypt-hash')
		})

		it('a result of undefined keeps ret, as mongoose does', () => {
			withGlobal({ transform: () => undefined })
			const ret = full()

			expect(transform(undefined, ret)).to.equal(ret)
			expect(ret).to.not.have.nested.property('login.password')
		})

		it('SECURITY: secrets a global transform adds back are removed: the delete runs last', () => {
			withGlobal({
				transform: (_doc: unknown, ret: Record<string, Record<string, unknown>>) => {
					ret['login']!['password'] = 'readded'
					ret['account']!['resetHash'] = 'readded'
					ret['account']!['email'] = { hash: 'readded' }
				}
			})

			const text = JSON.stringify(transform(undefined, full()))

			expect(text).to.not.include('readded')
			expect(text).to.not.match(/"password"|"hash"|"resetHash"/)
		})

		it('a result that is not an object does not throw: nothing to delete from, returned as it is', () => {
			for (const value of ['text', 5, null, false]) {
				withGlobal({ transform: () => value })

				expect(() => transform(undefined, full()), String(value)).to.not.throw()
				expect(transform(undefined, full()), String(value)).to.equal(value)
			}
		})

		it('a transform that throws is not swallowed', () => {
			withGlobal({
				transform: () => {
					throw new Error('consumer transform failed')
				}
			})

			expect(() => transform(undefined, full())).to.throw('consumer transform failed')
		})

		it('a value that is not a function (true, false, a string, an object) is ignored', () => {
			for (const value of [true, false, 'strip', {}, 5, null]) {
				withGlobal({ transform: value })
				const ret = full()

				const out = transform(undefined, ret)

				expect(out, String(value)).to.equal(ret)
				expect(JSON.stringify(out), String(value)).to.not.match(/bcrypt-hash|"hash"|reset-digest/)
			}
		})

		it('is read at call time: set after the transform was built, changed and removed again', () => {
			const built = createOmitSecretPaths(PATHS)
			withGlobal({ transform: (_d: unknown, ret: Record<string, unknown>) => ({ ...ret, tag: 1 }) })
			expect((built(undefined, full()) as Record<string, unknown>)['tag']).to.equal(1)

			withGlobal({ transform: (_d: unknown, ret: Record<string, unknown>) => ({ ...ret, tag: 2 }) })
			expect((built(undefined, full()) as Record<string, unknown>)['tag']).to.equal(2)

			withGlobal(undefined)
			expect(built(undefined, full())).to.not.have.property('tag')
		})
	})
})
