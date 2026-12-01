import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { isAbsolutePath } from '@lib/PostgreSQL/url/isAbsolutePath.mjs'

/** The only query parameters a pool URL may carry. */
const ALLOWED_QUERY: readonly string[] = ['sslmode', 'sslrootcert']

/**
 * True when the text holds a C0 control character (U+0000 to U+001F) or U+007F, or starts or ends with a space. The URL
 * parser deletes a TAB, a LF and a CR wherever they are and strips the control characters and spaces at both ends, and
 * the driver does not when it pre-encodes the URL (see `assertQuery`), so the two would read different values.
 */
function hasHiddenCharacter(text: string): boolean {
	if (text.startsWith(' ') || text.endsWith(' ')) return true
	for (const char of text) {
		const code = char.charCodeAt(0)
		if (code < 0x20 || code === 0x7f) return true
	}
	return false
}

/**
 * Refuses a value that is not a primitive string, and a string that holds a hidden character. A `String` object, a `URL`,
 * an array or an object with a `toString` would pass `typeof url === 'string'` checks written for the primitive only, and
 * `new URL` would read it through `toString` after the check had looked at something else.
 */
function assertPlainText(url: unknown): void {
	if (typeof url !== 'string' || hasHiddenCharacter(url)) throw new DbConnectError('URL_INVALID')
}

function assertQuery(parsed: URL, requireTls: boolean): void {
	// the URL parser writes a space of the query as %20, so a space is refused here too
	if (parsed.search.includes('%')) throw new DbConnectError('URL_INVALID')
	const seen = new Set<string>()
	for (const [key, value] of parsed.searchParams) {
		if (!ALLOWED_QUERY.includes(key) || seen.has(key)) throw new DbConnectError('URL_INVALID')
		if (key === 'sslrootcert' && !isAbsolutePath(value)) throw new DbConnectError('URL_INVALID')
		seen.add(key)
	}
	if (requireTls && parsed.searchParams.get('sslmode') !== 'verify-full') throw new DbConnectError('URL_INVALID')
}

function assertPoolUrl(parsed: URL, requireTls: boolean): void {
	if ((parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') || parsed.hostname === '' || parsed.hash !== '') {
		throw new DbConnectError('URL_INVALID')
	}
	assertQuery(parsed, requireTls)
}

/**
 * Checks the URL and answers the strings that must never be written out: the URL and its password, raw and
 * percent-decoded, longest first. The order needs no sort: the URL holds the password, and decoding never makes a
 * password longer. The set is those two forms of the password and the URL, and it relies on the driver never writing the
 * password into a message: when a URL holds a space or an invalid `%` escape, the driver derives the password after its own
 * pre-encode, and a password with a valid non-digit escape (`a%4Ab`) beside a valid digit escape (`%41`) comes out in a
 * third form that is not in the set. The URL itself is. The query may hold `sslmode` and `sslrootcert` and nothing else, because node-postgres
 * lets a parameter of the URL replace a setting of the pool (`application_name`, `host`, `user`). The query must not hold
 * a `%`: when a URL holds a space or an invalid `%` escape anywhere (a password `100%` is enough) pg-connection-string
 * runs `encodeURI` over the whole string first, so `%2F` in the query would stay the three characters `%2F` for the
 * driver while this check reads `/`. A literal `/` does the job, since the query is an allow-list. The same pre-encode
 * keeps a TAB, a LF and a CR, which the URL parser deletes, and a leading or trailing space, which it strips, so a URL
 * that holds a C0 control character (U+0000 to U+001F), U+007F, or a space at either end is refused as well: `ssl<TAB>mode`
 * would read as `sslmode` here and as an unknown key for the driver, which would then connect with no TLS. An interior space
 * is accepted; the parser and the driver read it the same way. A `sslrootcert` must be
 * an absolute path, as `isAbsolutePath` reads it (starts with `/`, no `..` segment, no control character; the rule is
 * POSIX, so `C:\...` is refused): the driver reads a relative value, and the libpq word `system`, as a file relative to the
 * working directory of the process, and ignores an empty value, so the CA file you meant is not used (with
 * `sslmode=require`, `verify-ca` or `verify-full` the driver verifies against the default roots of Node; with
 * `sslmode=no-verify` it does not verify; with `sslmode=disable` there is no TLS; with no `sslmode` it reads `PGSSLMODE`).
 * Whether the file exists is not checked here, because the secret may be mounted later. With
 * `requireTls` the URL must also carry `sslmode=verify-full`. A URL that fails is refused with a `DbConnectError` that
 * holds no part of it.
 */
export function poolUrlSecrets(url: string, requireTls: boolean): string[] {
	assertPlainText(url)
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		throw new DbConnectError('URL_INVALID')
	}
	assertPoolUrl(parsed, requireTls)
	const secrets = new Set<string>([url, parsed.password])
	try {
		secrets.add(decodeURIComponent(parsed.password))
	} catch {
		// A password that is not valid percent-encoding is still in the set in its raw form.
	}
	// nosemgrep: ajinabraham.njsscan.crypto.timing_attack_node.node_timing_attack -- drops empty strings; no secret is compared with another value
	return [...secrets].filter((secret) => secret !== '')
}
