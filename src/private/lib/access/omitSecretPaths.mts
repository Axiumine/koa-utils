import mongoose from 'mongoose'

import { readPath } from './pathTools.mjs'

/** The shape of a Mongoose `transform` option once it is known to be a function. */
type TTransform = (doc: unknown, ret: Record<string, unknown>, options: unknown) => unknown

/**
 * Build the `toJSON` transform of a user schema: it deletes each dotted path in `secretPaths` from the plain object
 * Mongoose is about to serialise.
 *
 * `JSON.stringify(doc)`, `ctx.body = doc` and `res.json(doc)` all go through `toJSON`, so a document handed to a client
 * no longer carries the password hash or a token. Mongoose runs a schema-level transform once per serialised root
 * document, so it does not cover a sub-document serialised on its own (`doc.login`, `doc.account`, `doc.account.email`),
 * a `.lean()` result (a plain object, no transform), a transform passed at the call site, `util.inspect`, `doc.get(...)`
 * or a spread of `doc._doc`: `select: false` on the schema paths is what keeps them out of a query, and neither is a
 * reason to hand a document to a client unprojected.
 *
 * A schema-level `toJSON` option replaces the global one in Mongoose's option merge, so a transform a consumer set with
 * `mongoose.set('toJSON', { transform })` would stop running on these models. It is chained instead: read at call time,
 * when it is a function it runs first with `(doc, ret, options)`, and what it returns replaces `ret` (an `undefined`
 * result keeps `ret`, as Mongoose does). The secret paths are deleted last, from what will be returned, so a global
 * transform that mutates `ret` or returns a copy that holds no Mongoose document (`ret`, a copy of `ret`, `doc.toObject()`,
 * a JSON round trip) cannot bring a secret back. A transform that returns Mongoose internals defeats the delete: `doc._doc`,
 * a spread of it (`{ ...doc._doc }`), or any object that holds `doc.login`, `doc.account` or `doc.get('account')`. The
 * secrets sit on sub-documents whose getters
 * live on the prototype, so the delete does not reach them and they stay in the output. That is a documented limit, pinned by
 * a spec; the transform does not deep-copy, because that would change what `doc.toJSON()` returns. A global `transform`
 * that is not a function is ignored.
 *
 * A document loaded with a partial projection has no `login`, no `account` or no `account.email`. A missing parent is
 * skipped, never created and never thrown on, so the transform serialises any shape a query can return. `toObject` is
 * left alone: the package never calls it, and a copy of a document made through it keeps every field.
 *
 * @param secretPaths - dotted paths of the secrets, such as `login.password`; each has a parent object (`login`)
 */
export function createOmitSecretPaths(secretPaths: readonly string[]) {
	const targets = secretPaths.map((path) => {
		const at = path.lastIndexOf('.')

		return { parent: path.slice(0, at), leaf: path.slice(at + 1) }
	})

	return function omitSecretPaths(doc: unknown, ret: Record<string, unknown>, options?: unknown): Record<string, unknown> {
		const inherited: unknown = mongoose.get('toJSON')?.transform
		let out = ret

		if (typeof inherited === 'function') {
			const changed = (inherited as TTransform)(doc, ret, options)
			if (changed !== undefined) {
				out = changed as Record<string, unknown>
			}
		}

		for (const { parent, leaf } of targets) {
			const holder = readPath(out, parent)

			if (holder !== null && typeof holder === 'object') {
				// `leaf` is the last segment of a path fixed by the schema file, never request data
				Reflect.deleteProperty(holder, leaf)
			}
		}

		return out
	}
}
