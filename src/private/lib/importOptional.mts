// Node raises ERR_MODULE_NOT_FOUND for a missing ESM package; a CommonJS resolver (or a tool that wraps one) uses MODULE_NOT_FOUND.
// Yarn Plug'n'Play raises MODULE_NOT_FOUND too (its ESM loader turns it into ERR_MODULE_NOT_FOUND).
const MISSING_CODES = new Set<unknown>(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'])

// Yarn Plug'n'Play adds `pnpCode` and `data.dependencyName` to the error. It names the package without quotes, for example
// "my-app tried to access dotenv (a peer dependency) but it isn't provided by your application", so the quoted-name match of
// Node and webpack does not see it. MISSING_PEER_DEPENDENCY is an optional peer the application did not install,
// UNDECLARED_DEPENDENCY a package the issuer does not declare at all.
const PNP_MISSING_CODES = new Set<unknown>(['MISSING_PEER_DEPENDENCY', 'UNDECLARED_DEPENDENCY'])

/**
 * True only when `error` says that `specifier` itself is not installed. An installed package that fails to load one of
 * its own dependencies raises the same code for a different name; that one must surface, so the name is matched too:
 * as `data.dependencyName` for a Plug'n'Play error, as the quoted name in the message for every other resolver.
 */
function isMissingPackage(error: unknown, specifier: string): boolean {
	const { code, message, pnpCode, data } = (error ?? {}) as {
		code?: unknown
		message?: unknown
		pnpCode?: unknown
		data?: { dependencyName?: unknown } | null
	}
	if (!MISSING_CODES.has(code)) return false
	if (PNP_MISSING_CODES.has(pnpCode)) return data?.dependencyName === specifier

	return typeof message === 'string' && message.includes(`'${specifier}'`)
}

/**
 * Load an optional peer dependency. Resolves `null` when `specifier` is not installed, rethrows every other failure.
 *
 * The caller passes its own `() => import('pkg')`, so the specifier stays a string literal at the call site where
 * `tsc` types it and bundlers can see it. `specifier` repeats that name for the error match.
 */
export async function importOptional<T>(specifier: string, load: () => Promise<T>): Promise<T | null> {
	try {
		return await load()
	} catch (error) {
		if (isMissingPackage(error, specifier)) return null
		throw error
	}
}
