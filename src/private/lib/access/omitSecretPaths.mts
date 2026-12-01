import { readPath } from './pathTools.mjs'

/**
 * Build the `toJSON` transform of a user schema: it deletes each dotted path in `secretPaths` from the plain object
 * Mongoose is about to serialise.
 *
 * `JSON.stringify(doc)`, `ctx.body = doc` and `res.json(doc)` all go through `toJSON`, so a document handed to a client
 * no longer carries the password hash or a token. It does not cover a `.lean()` result (a plain object, no transform), a
 * transform passed at the call site, `util.inspect`, `doc.get(...)` or a spread of `doc._doc`: `select: false` on the
 * schema paths is what keeps them out of a query, and neither is a reason to hand a document to a client unprojected.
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

	return function omitSecretPaths(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
		for (const { parent, leaf } of targets) {
			const holder = readPath(ret, parent)

			if (holder !== null && typeof holder === 'object') {
				// `leaf` is the last segment of a path fixed by the schema file, never request data
				Reflect.deleteProperty(holder, leaf)
			}
		}

		return ret
	}
}
