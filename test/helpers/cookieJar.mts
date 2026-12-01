/**
 * Small cookie jar for the `__Host-` refresh cookie specs: cookies keyed by name + path, fed with `Set-Cookie` headers,
 * sends a `Cookie` header back. Models a browser behind a proxy that adds `Secure` to the `__Host-` cookies, plus 2 wrong proxy rules.
 *
 * Kinds:
 * - `compliant`: proxy add `Secure` to every `__Host-` header (clearing ones too). Browser then accept a `__Host-` cookie only with
 *   `Path=/` and no `Domain`; clearing a cookie it holds works.
 * - `dropsHost`: proxy rule drop every `__Host-` cookie, token + `.sig` (browser see no `Secure` → ignore header).
 * - `dropsHostSig`: proxy secure `__Host-refresh_token` only, not `__Host-refresh_token.sig` → browser drop the `.sig` only.
 *
 * Every other cookie (the old `refresh_token` pair): stored as sent, `Secure` not needed. Expiry in the past or empty value + epoch → delete.
 * NOT a browser: models the rules that matter here, no more. Unit spec on headers prove the headers, not the browser.
 */
export type TJarKind = 'compliant' | 'dropsHost' | 'dropsHostSig'

interface IStored {
	name: string
	value: string
	path: string
}

const HOST_PREFIX = '__Host-'
const HOST_SIG = '__Host-refresh_token.sig'

export interface ICookieJar {
	/** Feed with the `Set-Cookie` headers of 1 response. */
	absorb(setCookie: string[]): void
	/** The `Cookie` request header, `undefined` when the jar is empty (no header at all). */
	header(): string | undefined
	/** Names held, sorted. */
	names(): string[]
	/** Value of the cookie `name`, `undefined` when not held. */
	get(name: string): string | undefined
	/** Put a cookie in as a browser that held it already. */
	plant(name: string, value: string, path?: string): void
}

/** `name=value; attr; attr=v` → name, value, attrs (keys lower case, value of a flag = ''). */
export function parseSetCookie(header: string) {
	const [pair = '', ...attributes] = header.split(';').map((part) => part.trim())
	const eq = pair.indexOf('=')
	const attrs = new Map<string, string>()
	for (const attribute of attributes) {
		const at = attribute.indexOf('=')
		attrs.set((at === -1 ? attribute : attribute.slice(0, at)).toLowerCase(), at === -1 ? '' : attribute.slice(at + 1))
	}
	return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attrs }
}

export function createJar(kind: TJarKind): ICookieJar {
	const stored = new Map<string, IStored>()
	const keyOf = (name: string, path: string) => `${name}\u0000${path}`

	// proxy rule of the kind: does the `__Host-` header reach the browser as a secure cookie?
	const proxyKeeps = (name: string) => {
		if (!name.startsWith(HOST_PREFIX)) {
			return true
		}
		return kind === 'compliant' || (kind === 'dropsHostSig' && name !== HOST_SIG)
	}

	return {
		absorb(setCookie) {
			for (const raw of setCookie) {
				const { name, value, attrs } = parseSetCookie(raw)
				const path = attrs.get('path') ?? '/'
				if (!proxyKeeps(name)) {
					continue
				}
				// browser rule of `__Host-`: Path=/ and no Domain, else header ignored (a clearing header too)
				if (name.startsWith(HOST_PREFIX) && (path !== '/' || attrs.has('domain'))) {
					continue
				}
				const expires = attrs.get('expires')
				if (expires !== undefined && new Date(expires).getTime() <= Date.now()) {
					stored.delete(keyOf(name, path))
					continue
				}
				stored.set(keyOf(name, path), { name, value, path })
			}
		},
		header() {
			if (stored.size === 0) {
				return undefined
			}
			// RFC 6265 5.4: longer path first, then older first (Map keeps insertion order, an overwrite keeps the old slot)
			return [...stored.values()]
				.map((c, index) => ({ c, index }))
				.sort((a, b) => b.c.path.length - a.c.path.length || a.index - b.index)
				.map(({ c }) => `${c.name}=${c.value}`)
				.join('; ')
		},
		names() {
			return [...new Set([...stored.values()].map((c) => c.name))].sort()
		},
		get(name) {
			return [...stored.values()].find((c) => c.name === name)?.value
		},
		plant(name, value, path = '/') {
			stored.set(keyOf(name, path), { name, value, path })
		}
	}
}
