import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { poolUrlSecrets } from '@private/lib/PostgreSQL/poolUrlSecrets.mjs'
import { expect } from 'chai'

const TAIL = '@127.0.0.1:5432/app_test'

function reasonOf(url: string, requireTls = false): unknown {
	try {
		poolUrlSecrets(url, requireTls)
	} catch (error) {
		return error instanceof DbConnectError ? error.reason : error
	}
	return undefined
}

describe('poolUrlSecrets', () => {
	it('answers only the URL when there is no password: an empty secret would be scrubbed between every character', () => {
		const url = `postgres://app_role${TAIL}`
		expect(poolUrlSecrets(url, false)).to.deep.equal([url])
	})

	it('answers the URL and a plain password once: the decoded form equals the raw one', () => {
		const url = `postgres://app_role:secret1${TAIL}`
		expect(poolUrlSecrets(url, false)).to.deep.equal([url, 'secret1'])
	})

	it('answers the URL, the password as written and the percent-decoded password', () => {
		const url = `postgres://app_role:p%40ss${TAIL}`
		expect(poolUrlSecrets(url, false)).to.deep.equal([url, 'p%40ss', 'p@ss'])
	})

	it('keeps the raw password when it is not valid percent-encoding', () => {
		const url = `postgres://app_role:100%${TAIL}`
		expect(poolUrlSecrets(url, false)).to.deep.equal([url, '100%'])
	})

	it('answers longest first, so the URL is scrubbed before the password it holds', () => {
		// scrub replace in list order. shorter first → piece of longer left behind
		for (const password of ['a', 'p%40ss', 'x%E2%82%ACy', 'pl4nted-Pa55%21word']) {
			const secrets = poolUrlSecrets(`postgres://app_role:${password}${TAIL}`, false)
			for (let i = 1; i < secrets.length; i += 1) {
				expect(secrets[i]?.length, password).to.be.at.most(secrets[i - 1]?.length ?? 0)
			}
		}
	})

	const refused = [
		'',
		'not a url',
		'http://app_role@127.0.0.1:5432/app_test',
		'postgres://app_role@:5432/app_test',
		`postgres://app_role${TAIL}#fragment`,
		`postgres://app_role${TAIL}?host=elsewhere`,
		`postgres://app_role${TAIL}?sslmode=verify-full&sslmode=disable`
	]
	for (const url of refused) {
		it(`refuses ${JSON.stringify(url)} with URL_INVALID`, () => {
			expect(reasonOf(url)).to.equal('URL_INVALID')
		})
	}

	describe('a value that is not a primitive string', () => {
		// String object, URL, array, toString object: new URL read them through toString, typeof check on the primitive skip them → hidden chars pass
		const good = `postgres://app_role${TAIL}?sslmode=verify-full`
		const tab = `postgres://app_role:100%${TAIL}?ssl\tmode=verify-full`
		const values: [string, unknown][] = [
			['undefined', undefined],
			['null', null],
			['a number', 42],
			['an empty object', {}],
			['new String(good URL)', Object(good)],
			['new String(URL with a TAB in a key)', Object(tab)],
			['new URL(good URL)', new URL(good)],
			['an object whose toString answers a good URL', { toString: () => good }],
			['an array of a good URL', [good]]
		]
		for (const [label, value] of values) {
			it(`refuses ${label} with URL_INVALID, with and without requireTls, and no TypeError`, () => {
				expect(reasonOf(value as never, false)).to.equal('URL_INVALID')
				expect(reasonOf(value as never, true)).to.equal('URL_INVALID')
			})
		}

		it('does not call toString of the value', () => {
			let calls = 0
			const value = {
				toString: () => {
					calls += 1
					return good
				}
			}
			expect(reasonOf(value as never)).to.equal('URL_INVALID')
			expect(calls).to.equal(0)
		})

		it('still accepts the primitive string of the same URL', () => {
			expect(reasonOf(good, true)).to.equal(undefined)
		})
	})

	it('accepts the two query parameters, each once, and the postgresql scheme', () => {
		const url = `postgresql://app_role${TAIL}?sslmode=verify-full&sslrootcert=/etc/ca/internal.crt`
		expect(poolUrlSecrets(url, false)).to.deep.equal([url])
	})

	describe('sslrootcert must be an absolute path', () => {
		// driver read any other value from cwd of the process (relative), or as file named 'system' (libpq word)
		const bad = ['rel.crt', './ca.crt', 'ca/internal.crt', 'system', '', '/etc/../ca.crt', '/ca/..', '..', '%2Fa%00b', '%2Fa%0Ab', '%2F%7F']
		for (const value of bad) {
			it(`refuses sslrootcert=${JSON.stringify(value)} with URL_INVALID, alone and after sslmode`, () => {
				expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=${value}`)).to.equal('URL_INVALID')
				expect(reasonOf(`postgres://app_role${TAIL}?sslmode=verify-full&sslrootcert=${value}`)).to.equal('URL_INVALID')
			})
		}

		it('refuses a % anywhere in the query, an encoded slash and an encoded dot included', () => {
			// driver pre-encode a URL with a space or a bad % escape (see the pairing below) → %2F stay 3 chars for it, a slash for the kit
			for (const value of ['%2Fetc%2Fca%2Finternal.crt', '/etc/ca%2Einternal.crt', '/etc/ca%', '%2e%2e%2Fca.crt', '%2Fetc%2F%2e%2e%2Fca.crt']) {
				expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=${value}`), value).to.equal('URL_INVALID')
				expect(reasonOf(`postgres://app_role${TAIL}?sslmode=verify-full&sslrootcert=${value}`), value).to.equal('URL_INVALID')
			}
			expect(reasonOf(`postgres://app_role${TAIL}?sslmode=%76erify-full`)).to.equal('URL_INVALID')
		})

		it('refuses a space and a non-ASCII character in the query too: the URL parser writes both as % escapes', () => {
			expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=/etc/ca crt`)).to.equal('URL_INVALID')
			expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=/etc/cä.crt`)).to.equal('URL_INVALID')
		})

		it('does not mind a % in the part before the query: only the query is read for it', () => {
			expect(reasonOf(`postgres://app_role:100%${TAIL}?sslmode=verify-full&sslrootcert=/etc/ca.crt`)).to.equal(undefined)
			expect(reasonOf(`postgres://app_role:p%40ss${TAIL}?sslrootcert=/etc/ca.crt`)).to.equal(undefined)
			expect(reasonOf(`postgres://app_role${TAIL.replace('app_test', 'app%5Ftest')}?sslrootcert=/etc/ca.crt`)).to.equal(undefined)
		})

		it('accepts absolute paths, and does not open the file', () => {
			for (const value of ['/etc/ca/internal.crt', '/run/secrets/ca', '/does/not/exist.crt', '/a', '/a..b/c']) {
				expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=${value}`), value).to.equal(undefined)
			}
		})

		it('refuses a relative path whatever the other parameters are, and the error holds no part of the URL', () => {
			let caught: unknown
			try {
				poolUrlSecrets('postgres://app_role:Sup3rSecret@127.0.0.1:5432/app_test?sslrootcert=private/ca.crt', false)
			} catch (error) {
				caught = error
			}
			expect(caught).to.be.instanceOf(DbConnectError)
			expect(String((caught as DbConnectError).message) + String((caught as DbConnectError).stack)).to.not.match(/Sup3rSecret|private\/ca/)
		})
	})

	describe('the kit and pg-connection-string read the same URL', () => {
		// parse() of the driver = what the driver connects with. For every URL of the matrix the kit ACCEPTS, sslmode, sslrootcert and the
		// query keys must read the same for both. Host compared only for the 3 hosts of the matrix: plain name, IPv4, IPv6 literal.
		// createPool check no host beyond non-empty → host with % escape or non-ASCII not covered, driver connect + verify with own reading.
		// Passwords: none, bad % escape, space → driver pre-encode the whole URL with encodeURI, which keep a TAB, LF, CR and a space
		// at the edges that the URL parser delete or strip. A new accepted shape = a new row here
		const requireFromPg = createRequire(createRequire(import.meta.url).resolve('pg'))
		const { parse } = requireFromPg('pg-connection-string') as { parse: (url: string) => Record<string, unknown> }
		const FIXED = ['user', 'password', 'host', 'port', 'database', 'ssl']
		const PASSWORDS = ['', ':secret1', ':100%', ':p w', ':p%40ss', ':100%zz']
		const HOSTS = ['db.example', '127.0.0.1', '[::1]']
		// password that make the driver pre-encode the URL (a space, a bad % escape)
		const PRE_ENCODED = [':100%', ':p w', ':100%zz']
		// pre-encode write [ ] of an IPv6 host as %5B %5D → the driver cannot parse the URL at all (fail closed, see the spec below)
		const hostsFor = (password: string): string[] => (PRE_ENCODED.includes(password) ? HOSTS.slice(0, 2) : HOSTS)
		let dir: string
		let ca: string

		beforeEach(() => {
			dir = mkdtempSync(path.join(os.tmpdir(), 'pool-ca-'))
			ca = `${dir}/ca.crt`
			writeFileSync(ca, 'CA-PLAIN')
			writeFileSync(path.join(dir, 'ca x.crt'), 'CA-SPACE')
		})

		afterEach(() => {
			rmSync(dir, { recursive: true, force: true })
		})

		const urlOf = (password: string, host: string, query: string) =>
			`postgres://app_role${password}@${host}:5432/app_test${query === '' ? '' : `?${query}`}`

		// kit accept → driver read the same sslmode, the same file, the same query keys, the same host, and the file content is the one checked
		function expectSameReading(url: string, requireTls: boolean): void {
			expect(reasonOf(url, requireTls), url).to.equal(undefined)
			const kit = new URL(url)
			const driver = parse(url)
			expect(driver['sslmode'], url).to.equal(kit.searchParams.get('sslmode') ?? undefined)
			expect(driver['sslrootcert'], url).to.equal(kit.searchParams.get('sslrootcert') ?? undefined)
			expect(Object.keys(driver).filter((key) => !FIXED.includes(key)).sort(), url).to.deep.equal([...kit.searchParams.keys()].sort())
			expect(driver['host'], url).to.equal(kit.hostname.replace(/^\[(.+)\]$/u, '$1'))
			const file = kit.searchParams.get('sslrootcert')
			if (file !== null) expect((driver['ssl'] as { ca?: string }).ca, url).to.equal(readFileSync(file, 'utf8'))
		}

		it('for every URL of the matrix the kit accepts, the driver reads the same sslmode, sslrootcert and query keys, and the same host for a name, an IPv4 address and an IPv6 literal', () => {
			const queries = [
				'',
				'sslmode=verify-full',
				'sslmode=disable',
				`sslrootcert=${dir}/ca.crt`,
				`sslmode=verify-full&sslrootcert=${dir}/ca.crt`,
				`sslrootcert=${dir}/ca.crt&sslmode=verify-full`,
				// a + is a space for the URL parser and for the driver: the file with the space in its name
				`sslmode=verify-full&sslrootcert=${dir}/ca+x.crt`,
				'sslmode=no-verify'
			]
			for (const query of queries) {
				for (const password of PASSWORDS) {
					for (const host of hostsFor(password)) expectSameReading(urlOf(password, host, query), false)
				}
			}
		})

		it('an IPv6 host with a space or a bad % escape in the password, the user or the database name: the driver cannot parse it, so it reads nothing different', () => {
			// pre-encode trigger can sit anywhere in the URL → [ ] of the host become %5B %5D
			const urls = [
				...PRE_ENCODED.map((password) => urlOf(password, '[::1]', 'sslmode=verify-full')),
				'postgres://app role@[::1]:5432/app_test?sslmode=verify-full',
				'postgres://app%zz@[::1]:5432/app_test?sslmode=verify-full',
				'postgres://app_role@[::1]:5432/app test?sslmode=verify-full',
				'postgres://app_role@[::1]:5432/app%zz?sslmode=verify-full'
			]
			for (const url of urls) {
				expect(reasonOf(url, true), url).to.equal(undefined)
				expect(() => parse(url), url).to.throw()
			}
		})

		it('the same IPv6 URLs with the space or the bad escape percent-encoded are read the same by the kit and the driver', () => {
			for (const url of [
				'postgres://app_role:100%25@[::1]:5432/app_test?sslmode=verify-full',
				'postgres://app%20role@[::1]:5432/app_test?sslmode=verify-full',
				'postgres://app_role@[::1]:5432/app%20test?sslmode=verify-full'
			]) {
				expectSameReading(url, true)
			}
		})

		it('a + of the CA path is a space for the kit and for the driver, which reads the file with the space', () => {
			for (const password of PASSWORDS) {
				const url = urlOf(password, 'db.example', `sslrootcert=${dir}/ca+x.crt`)
				expect(new URL(url).searchParams.get('sslrootcert'), password).to.equal(`${dir}/ca x.crt`)
				expect((parse(url)['ssl'] as { ca: string }).ca, password).to.equal('CA-SPACE')
			}
		})

		it('requireTls true accepts only a URL that the driver reads as sslmode verify-full with TLS on', () => {
			const queries = ['sslmode=verify-full', `sslmode=verify-full&sslrootcert=${dir}/ca.crt`, `sslrootcert=${dir}/ca.crt&sslmode=verify-full`]
			for (const query of queries) {
				for (const password of PASSWORDS) {
					for (const host of hostsFor(password)) {
						const url = urlOf(password, host, query)
						expectSameReading(url, true)
						expect(parse(url)['sslmode'], url).to.equal('verify-full')
						expect(typeof parse(url)['ssl'], url).to.equal('object')
					}
				}
			}
		})

		it('an encoded slash is the bypass the % refusal closes: with a bad escape or a space elsewhere the driver reads it as a relative path', () => {
			const encoded = `${dir}/ca.crt`.replaceAll('/', '%2F')
			for (const password of [':100%', ':p w', ':100%zz']) {
				const url = urlOf(password, 'db.example', `sslmode=verify-full&sslrootcert=${encoded}`)
				// the kit read a slash → absolute. The driver pre-encode → %252F stay literal → a name that is no absolute path
				expect(new URL(url).searchParams.get('sslrootcert'), password).to.equal(`${dir}/ca.crt`)
				expect(() => parse(url), password).to.throw(/ENOENT/)
				expect(reasonOf(url), password).to.equal('URL_INVALID')
			}
		})

		it('without a bad escape or a space the driver does decode %2F, and the kit still refuses it: one rule, not two', () => {
			const url = urlOf(':secret1', 'db.example', `sslrootcert=${`${dir}/ca.crt`.replaceAll('/', '%2F')}`)
			expect((parse(url)['ssl'] as { ca: string }).ca).to.equal('CA-PLAIN')
			expect(reasonOf(url)).to.equal('URL_INVALID')
		})

		describe('a control character, or a space at either end, is refused', () => {
			// URL parser: delete TAB LF CR anywhere, strip C0 control + space at both ends. Driver pre-encode keep them → other reading
			const variants = (): [string, (password: string) => string][] => [
				['a TAB in the key sslmode', (p) => urlOf(p, 'db.example', 'ssl\tmode=verify-full')],
				['a LF in the key sslmode', (p) => urlOf(p, 'db.example', 'ssl\nmode=verify-full')],
				['a CR in the key sslmode', (p) => urlOf(p, 'db.example', 'ssl\rmode=verify-full')],
				['a TAB in the value of sslmode', (p) => urlOf(p, 'db.example', 'sslmode=verify-\tfull')],
				['a LF in the value of sslmode', (p) => urlOf(p, 'db.example', 'sslmode=verify-\nfull')],
				['a CR in the value of sslmode', (p) => urlOf(p, 'db.example', 'sslmode=verify-\rfull')],
				['a TAB before the sslrootcert path', (p) => urlOf(p, 'db.example', `sslmode=verify-full&sslrootcert=\t${ca}`)],
				['a LF before the sslrootcert path', (p) => urlOf(p, 'db.example', `sslmode=verify-full&sslrootcert=\n${ca}`)],
				['a CR after the sslrootcert path', (p) => urlOf(p, 'db.example', `sslmode=verify-full&sslrootcert=${ca}\r`)],
				['a TAB after the sslrootcert path', (p) => urlOf(p, 'db.example', `sslmode=verify-full&sslrootcert=${ca}\t`)],
				['a TAB in the key sslrootcert', (p) => urlOf(p, 'db.example', `sslmode=verify-full&sslroot\tcert=${ca}`)],
				['a leading space', (p) => ` ${urlOf(p, 'db.example', 'sslmode=verify-full')}`],
				['a trailing space', (p) => `${urlOf(p, 'db.example', 'sslmode=verify-full')} `],
				['a leading TAB', (p) => `\t${urlOf(p, 'db.example', 'sslmode=verify-full')}`],
				['a trailing LF', (p) => `${urlOf(p, 'db.example', 'sslmode=verify-full')}\n`],
				['a trailing CR LF', (p) => `${urlOf(p, 'db.example', 'sslmode=verify-full')}\r\n`],
				['U+007F in the value of sslmode', (p) => urlOf(p, 'db.example', 'sslmode=verify-full\u007f')],
				['U+007F in the sslrootcert path', (p) => urlOf(p, 'db.example', `sslmode=verify-full&sslrootcert=${ca}\u007f`)],
				['U+0000 after the query', (p) => urlOf(p, 'db.example', 'sslmode=verify-full\u0000')],
				['U+001F in the key sslmode', (p) => urlOf(p, 'db.example', 'ssl\u001fmode=verify-full')],
				// DEL outside the query: URL parser write it as %7F in userinfo and path, no % check catch it → only the control-char rule does
				['U+007F in the password', (p) => urlOf(`${p}\u007fx`, 'db.example', 'sslmode=verify-full')],
				['U+007F in the database name', (p) => `postgres://app_role${p}@db.example:5432/app\u007f_test?sslmode=verify-full`],
				['a TAB in the password', (p) => urlOf(`${p}\tx`, 'db.example', 'sslmode=verify-full')],
				['a LF in the host', (p) => urlOf(p, 'db.\nexample', 'sslmode=verify-full')],
				['a TAB in the database name', (p) => `postgres://app_role${p}@db.example:5432/app\t_test?sslmode=verify-full`]
			]

			it('is refused with URL_INVALID, with and without requireTls, for every password', () => {
				for (const [label, build] of variants()) {
					for (const password of ['', ':secret1', ':100%', ':p w']) {
						expect(reasonOf(build(password), false), `${label} ${password}`).to.equal('URL_INVALID')
						expect(reasonOf(build(password), true), `${label} ${password}`).to.equal('URL_INVALID')
					}
				}
			})

			it('is refused without any part of the URL in the error', () => {
				let caught: unknown
				try {
					poolUrlSecrets(urlOf(':Sup3rSecret%', 'db.example', 'ssl\tmode=verify-full'), true)
				} catch (error) {
					caught = error
				}
				expect(caught).to.be.instanceOf(DbConnectError)
				expect(String((caught as DbConnectError).message) + String((caught as DbConnectError).stack)).to.not.match(/Sup3rSecret|db\.example/)
			})

			it('an interior space is still accepted: the parser and the driver read it the same way', () => {
				// the matrix above proves the driver reads these URLs as the kit does
				expect(reasonOf(urlOf(':p w', 'db.example', 'sslmode=verify-full'), true)).to.equal(undefined)
				expect(reasonOf(urlOf(':a b c', 'db.example', 'sslmode=verify-full'), true)).to.equal(undefined)
			})

			// the exposure was real: with a bad % escape or a space in the URL, the driver reads what the kit would not have seen
			it('the driver reads a TAB in the key as another key: no sslmode, no TLS, where the kit read verify-full', () => {
				for (const password of [':100%', ':p w']) {
					const url = urlOf(password, 'db.example', 'ssl\tmode=verify-full')
					expect(new URL(url).searchParams.get('sslmode'), password).to.equal('verify-full')
					expect(parse(url)['sslmode'], password).to.equal(undefined)
					expect(parse(url)['ssl'], password).to.equal(undefined)
				}
			})

			it('the driver keeps a LF in the value, so sslmode is not verify-full for it', () => {
				const url = urlOf(':100%', 'db.example', 'sslmode=verify-\nfull')
				expect(new URL(url).searchParams.get('sslmode')).to.equal('verify-full')
				expect(parse(url)['sslmode']).to.equal('verify-\nfull')
			})

			it('the driver reads a TAB around the sslrootcert path as a relative file name, which it cannot find', () => {
				for (const query of [`sslmode=verify-full&sslrootcert=\t${ca}`, `sslmode=verify-full&sslrootcert=${ca}\t`]) {
					const url = urlOf(':100%', 'db.example', query)
					expect(new URL(url).searchParams.get('sslrootcert')).to.equal(ca)
					expect(() => parse(url)).to.throw(/ENOENT/)
				}
			})

			it('the driver reads a leading space, or TAB, as a relative URL: the host is its dummy host, not the one the kit read', () => {
				for (const edge of [' ', '\t']) {
					const url = `${edge}${urlOf(':100%', 'db.example', 'sslmode=verify-full')}`
					expect(new URL(url).hostname).to.equal('db.example')
					expect(parse(url)['host']).to.equal('base')
				}
			})

			it('the driver keeps a trailing space in the value, so sslmode is not verify-full for it', () => {
				const url = `${urlOf(':secret1', 'db.example', 'sslmode=verify-full')} `
				expect(new URL(url).searchParams.get('sslmode')).to.equal('verify-full')
				expect(parse(url)['sslmode']).to.equal('verify-full ')
			})

			it('with a plain password the driver deletes a TAB like the parser: the difference needs the pre-encode', () => {
				const url = urlOf(':secret1', 'db.example', 'ssl\tmode=verify-full')
				expect(parse(url)['sslmode']).to.equal('verify-full')
			})
		})
	})

	describe('requireTls', () => {
		const TLS = 'sslmode=verify-full'

		it('accepts sslmode=verify-full, with or without a root certificate, in either order', () => {
			expect(reasonOf(`postgres://app_role${TAIL}?${TLS}`, true)).to.equal(undefined)
			expect(reasonOf(`postgres://app_role${TAIL}?${TLS}&sslrootcert=/etc/ca.crt`, true)).to.equal(undefined)
			expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=/etc/ca.crt&${TLS}`, true)).to.equal(undefined)
		})

		// every other value → refused, the ones that read as verify-full in pg 8 aliases (require, prefer, verify-ca) included
		const weak = ['disable', 'no-verify', 'allow', 'prefer', 'require', 'verify-ca', 'VERIFY-FULL', 'bogus', '']
		for (const mode of weak) {
			it(`refuses sslmode=${JSON.stringify(mode)} with URL_INVALID`, () => {
				expect(reasonOf(`postgres://app_role${TAIL}?sslmode=${encodeURIComponent(mode)}`, true)).to.equal('URL_INVALID')
			})
		}

		it('refuses a URL with no sslmode, with no query at all and with only a root certificate', () => {
			expect(reasonOf(`postgres://app_role${TAIL}`, true)).to.equal('URL_INVALID')
			expect(reasonOf(`postgres://app_role${TAIL}?sslrootcert=/etc/ca.crt`, true)).to.equal('URL_INVALID')
		})

		it('has no exemption for a loopback host or a local name', () => {
			for (const host of ['127.0.0.1', '[::1]', 'localhost']) {
				expect(reasonOf(`postgres://app_role@${host}:5432/app_test`, true), host).to.equal('URL_INVALID')
			}
		})

		it('accepts every one of those URLs when it is not asked for', () => {
			for (const mode of weak) {
				expect(reasonOf(`postgres://app_role${TAIL}?sslmode=${encodeURIComponent(mode)}`, false), mode).to.equal(undefined)
			}
			expect(reasonOf(`postgres://app_role${TAIL}`, false)).to.equal(undefined)
		})

		it('still refuses the other bad URLs when it is asked for', () => {
			expect(reasonOf(`postgres://app_role${TAIL}?${TLS}&host=elsewhere`, true)).to.equal('URL_INVALID')
			expect(reasonOf(`postgres://app_role${TAIL}?${TLS}&${TLS}`, true)).to.equal('URL_INVALID')
		})
	})
})
