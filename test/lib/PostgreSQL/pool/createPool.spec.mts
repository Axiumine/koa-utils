import { inspect } from 'node:util'

import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { createPool } from '@lib/PostgreSQL/pool/createPool.mjs'
import { DEFAULT_CONNECT_TIMEOUT_MS } from '@lib/PostgreSQL/pool/DEFAULT_CONNECT_TIMEOUT_MS.mjs'
import { DEFAULT_KEEPALIVE_INITIAL_DELAY_MS } from '@lib/PostgreSQL/pool/DEFAULT_KEEPALIVE_INITIAL_DELAY_MS.mjs'
import { REQUIRED_SESSION_TIME_ZONE } from '@lib/PostgreSQL/pool/REQUIRED_SESSION_TIME_ZONE.mjs'
import { expect } from 'chai'

import { fakeDriver, newWorld } from '../../../helpers/fakePgDriver.mjs'
import { baseOptions, ENCODED, everythingAbout, PASSWORD, setup, URL_WITH_PASSWORD } from '../../../helpers/poolHarness.mjs'

describe('createPool: parameters, URL, what the driver is given', () => {
	describe('constants', () => {
		it('hold the documented defaults', () => {
			expect(DEFAULT_CONNECT_TIMEOUT_MS).to.equal(5000)
			expect(DEFAULT_KEEPALIVE_INITIAL_DELAY_MS).to.equal(10_000)
			expect(REQUIRED_SESSION_TIME_ZONE).to.equal('UTC')
		})
	})

	describe('the parameters', () => {
		const messageOf = (override: Record<string, unknown>): string => {
			try {
				createPool({ ...baseOptions(), ...override })
			} catch (error) {
				expect(error).to.be.instanceOf(TypeError)
				return (error as TypeError).message
			}
			return 'no error'
		}

		for (const max of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
			it(`refuses max ${max}`, () => {
				expect(messageOf({ max })).to.equal('max must be a whole number from 1')
			})
		}

		for (const applicationName of ['', ' ', 'a b', '-lead', '.lead', 'has;semi', 'x'.repeat(64), 'ünï', 'a\n']) {
			it(`refuses applicationName ${JSON.stringify(applicationName)}`, () => {
				expect(messageOf({ applicationName })).to.match(/^applicationName must be 1 to 63 characters/)
			})
		}

		for (const applicationName of ['a', '0', 'app-uar', 'svc.v2:eu_1', 'x'.repeat(63)]) {
			it(`accepts applicationName ${JSON.stringify(applicationName)}`, () => {
				expect(messageOf({ applicationName })).to.equal('no error')
			})
		}

		// above 2147483647 Node turn the delay of setTimeout into 1 ms → every connect fail at once with CONNECT_TIMEOUT
		for (const connectTimeoutMs of [0, -5, 1.5, Number.NaN, 2_147_483_648, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY]) {
			it(`refuses connectTimeoutMs ${connectTimeoutMs}`, () => {
				expect(messageOf({ connectTimeoutMs })).to.equal(
					'connectTimeoutMs must be a whole number of milliseconds from 1 to 2147483647'
				)
			})
		}

		it('accepts the largest connectTimeoutMs a timer takes, 2147483647', () => {
			expect(messageOf({ connectTimeoutMs: 2_147_483_647 })).to.equal('no error')
		})

		// text names the value it compares with: the number given, or the default when none was given
		const checkoutMessage = (compared: string): string =>
			`checkoutTimeoutMs must be a whole number of milliseconds greater than connectTimeoutMs (${compared}), at most 2147483647`

		for (const checkoutTimeoutMs of [0, -5, 1.5, Number.NaN, 2_147_483_648, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY]) {
			it(`refuses checkoutTimeoutMs ${checkoutTimeoutMs}`, () => {
				// connectTimeoutMs 1 → only the range of checkoutTimeoutMs can refuse it
				expect(messageOf({ connectTimeoutMs: 1, checkoutTimeoutMs })).to.equal(checkoutMessage('1'))
			})
		}

		it('refuses a checkoutTimeoutMs that is not greater than connectTimeoutMs, and names the number it compares with', () => {
			expect(messageOf({ connectTimeoutMs: 300, checkoutTimeoutMs: 300 })).to.equal(checkoutMessage('300'))
			expect(messageOf({ connectTimeoutMs: 300, checkoutTimeoutMs: 299 })).to.equal(checkoutMessage('300'))
		})

		it('names the default when the caller gave no connectTimeoutMs, and not "by default" when the caller gave that same number', () => {
			expect(messageOf({ checkoutTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS })).to.equal(checkoutMessage('5000 by default'))
			expect(messageOf({ checkoutTimeoutMs: 100 })).to.equal(checkoutMessage('5000 by default'))
			expect(messageOf({ connectTimeoutMs: undefined, checkoutTimeoutMs: 100 })).to.equal(checkoutMessage('5000 by default'))
			expect(messageOf({ connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS, checkoutTimeoutMs: 100 })).to.equal(checkoutMessage('5000'))
			expect(DEFAULT_CONNECT_TIMEOUT_MS).to.equal(5000)
		})

		it('accepts a checkoutTimeoutMs one above connectTimeoutMs, and the largest a timer takes', () => {
			expect(messageOf({ connectTimeoutMs: 300, checkoutTimeoutMs: 301 })).to.equal('no error')
			expect(messageOf({ checkoutTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS + 1 })).to.equal('no error')
			expect(messageOf({ connectTimeoutMs: 2_147_483_646, checkoutTimeoutMs: 2_147_483_647 })).to.equal('no error')
		})

		it('accepts a missing checkoutTimeoutMs, and an explicit undefined', () => {
			expect(messageOf({})).to.equal('no error')
			expect(messageOf({ checkoutTimeoutMs: undefined })).to.equal('no error')
		})

		for (const keepAliveInitialDelayMs of [-1, 1.5, Number.NaN]) {
			it(`refuses keepAliveInitialDelayMs ${keepAliveInitialDelayMs}`, () => {
				expect(messageOf({ keepAliveInitialDelayMs })).to.equal('keepAliveInitialDelayMs must be a whole number of milliseconds from 0')
			})
		}

		it('accepts a max of 1, a keepalive delay of zero and a deadline of one millisecond', () => {
			expect(messageOf({ max: 1, keepAliveInitialDelayMs: 0, connectTimeoutMs: 1 })).to.equal('no error')
		})

		it('checks the parameters in order: max, applicationName, connectTimeoutMs, keepAliveInitialDelayMs, checkoutTimeoutMs, requireTls', () => {
			const all = { max: 0, applicationName: '', connectTimeoutMs: 0, keepAliveInitialDelayMs: -1, checkoutTimeoutMs: 0, requireTls: 'yes' }
			expect(messageOf(all)).to.match(/^max /)
			expect(messageOf({ ...all, max: 1 })).to.match(/^applicationName /)
			expect(messageOf({ ...all, max: 1, applicationName: 'a' })).to.match(/^connectTimeoutMs /)
			expect(messageOf({ ...all, max: 1, applicationName: 'a', connectTimeoutMs: 1 })).to.match(/^keepAliveInitialDelayMs /)
			expect(messageOf({ ...all, max: 1, applicationName: 'a', connectTimeoutMs: 1, keepAliveInitialDelayMs: 0 })).to.match(
				/^checkoutTimeoutMs /
			)
			expect(
				messageOf({ ...all, max: 1, applicationName: 'a', connectTimeoutMs: 1, keepAliveInitialDelayMs: 0, checkoutTimeoutMs: 2 })
			).to.match(/^requireTls /)
		})

		// a falsy value (0, '', null) must not switch the TLS requirement off by accident → anything but a boolean or nothing is refused
		for (const requireTls of ['yes', 'true', 1, 0, '', null, {}, []]) {
			it(`refuses requireTls ${JSON.stringify(requireTls)}`, () => {
				expect(messageOf({ requireTls })).to.equal('requireTls must be true or false')
			})
		}

		it('accepts requireTls true with a verify-full URL, requireTls false, and a missing or undefined requireTls', () => {
			const tls = 'postgres://u@h:5432/db?sslmode=verify-full'
			expect(messageOf({ url: tls, requireTls: true })).to.equal('no error')
			expect(messageOf({ requireTls: false })).to.equal('no error')
			expect(messageOf({ requireTls: undefined })).to.equal('no error')
			expect(messageOf({})).to.equal('no error')
		})

		describe('the options are a closed set', () => {
			// requireTls is a security option: plain JS requireTLS must not leave the default (false) in force without a word
			const refusal = (options: unknown): string => {
				const world = newWorld()
				try {
					createPool({ ...baseOptions(), driver: fakeDriver(world), ...(options as object) })
				} catch (error) {
					expect(error).to.be.instanceOf(TypeError)
					expect(world.poolOptions, 'no pool made').to.have.lengthOf(0)
					return (error as TypeError).message
				}
				return 'no error'
			}

			it('refuses a misspelt requireTls and the ssl setting of the driver, with the message of the shared helper', () => {
				expect(refusal({ requireTLS: true })).to.equal('Unknown key in options: requireTLS')
				expect(refusal({ ssl: true })).to.equal('Unknown key in options: ssl')
				expect(refusal({ connectionString: 'postgres://u@h/db' })).to.equal('Unknown key in options: connectionString')
				expect(refusal({ checkoutTimeout: 100 })).to.equal('Unknown key in options: checkoutTimeout')
			})

			it('refuses an unknown key whose value is undefined, and names the first unknown key', () => {
				expect(refusal({ requireTLS: undefined })).to.equal('Unknown key in options: requireTLS')
				expect(refusal({ first: 1, second: 2 })).to.equal('Unknown key in options: first')
			})

			it('refuses it before any other check: an unknown key wins over a bad number and a bad URL', () => {
				expect(refusal({ requireTLS: true, max: 0, url: 'not a url' })).to.equal('Unknown key in options: requireTLS')
			})

			it('accepts every option of ICreatePoolOptions together, and each alone', () => {
				const all = {
					url: 'postgres://u@h:5432/db?sslmode=verify-full',
					max: 2,
					applicationName: 'app-test',
					counter: () => undefined,
					connectTimeoutMs: 1000,
					keepAlive: false,
					keepAliveInitialDelayMs: 5,
					checkoutTimeoutMs: 6000,
					requireTls: true
				}
				expect(refusal(all)).to.equal('no error')
				for (const [key, value] of Object.entries(all)) {
					// url beside → requireTls true alone fail on base URL (no sslmode)
					expect(refusal({ url: all.url, [key]: value }), key).to.equal('no error')
				}
			})

			it('accepts a known key whose value is undefined, for every optional option', () => {
				for (const key of ['counter', 'connectTimeoutMs', 'keepAlive', 'keepAliveInitialDelayMs', 'checkoutTimeoutMs', 'requireTls']) {
					expect(refusal({ [key]: undefined }), key).to.equal('no error')
				}
			})

			it('refuses options that are not an object', () => {
				for (const options of [null, undefined, 'options', 42, true]) {
					expect(() => createPool(options as never), String(options)).to.throw(TypeError, 'Invalid options: expected an object')
				}
			})
		})

		it('checks the parameters before the URL, and creates no pool when one is refused', () => {
			const world = newWorld()
			expect(() => createPool({ ...baseOptions(), driver: fakeDriver(world), max: 0, url: 'not a url' })).to.throw(TypeError)
			expect(world.poolOptions).to.have.lengthOf(0)
		})
	})

	describe('the URL', () => {
		const refused = [
			'not a url',
			'',
			'postgres://',
			'postgres:///db',
			'mysql://u@h/db',
			'http://u@h/db',
			`postgres://u:${PASSWORD}@h:5432/db?application_name=other`,
			'postgres://u@h:5432/db?sslmode=verify-full&sslmode=disable',
			'postgres://u@h:5432/db?host=other',
			'postgres://u@h:5432/db?password=x',
			'postgres://u@h:5432/db#fragment',
			// sslrootcert must be an absolute path: driver read any other value from cwd, or as a file named 'system'
			'postgres://u@h:5432/db?sslrootcert=ca.crt',
			'postgres://u@h:5432/db?sslrootcert=system',
			'postgres://u@h:5432/db?sslrootcert=',
			'postgres://u@h:5432/db?sslmode=verify-full&sslrootcert=/etc/../ca.crt',
			// any % in the query: driver pre-encode a URL with a space or a bad % escape elsewhere, then %2F is no slash for it
			'postgres://u@h:5432/db?sslmode=verify-full&sslrootcert=%2Fetc%2F..%2Fca.crt',
			'postgres://u@h:5432/db?sslmode=verify-full&sslrootcert=%2Fetc%2Fca.crt',
			'postgres://u:100%@h:5432/db?sslmode=verify-full&sslrootcert=%2Fetc%2Fca.crt',
			'postgres://u:p w@h:5432/db?sslmode=verify-full&sslrootcert=%2Fetc%2Fca.crt',
			'postgres://u@h:5432/db?sslmode=verify-full&sslrootcert=/etc/ca%2Ecrt'
		]
		for (const url of refused) {
			it(`refuses ${JSON.stringify(url)} with URL_INVALID and an error that holds none of it`, () => {
				const world = newWorld()
				let caught: unknown
				try {
					createPool({ ...baseOptions(), driver: fakeDriver(world), url, max: 1 })
				} catch (error) {
					caught = error
				}
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('URL_INVALID')
				expect((caught as DbConnectError).code).to.equal(undefined)
				const text = everythingAbout(caught, [])
				for (const piece of [PASSWORD, 'other', 'fragment']) expect(text).to.not.contain(piece)
				expect(world.poolOptions).to.have.lengthOf(0)
			})
		}

		const accepted = [
			'postgres://u@127.0.0.1:5432/db',
			'postgresql://u:p@host.example:5432/db?sslmode=verify-full',
			'postgres://u@host.example:5432/db?sslmode=verify-full&sslrootcert=/etc/ca-bundle.crt',
			'postgres://u@[::1]:5432/db',
			// query with each allowed key once, either order
			'postgres://u@h:5432/db?sslrootcert=/ca&sslmode=verify-full',
			// % in the password, not in the query: the check reads the query only
			'postgres://u:100%@h:5432/db?sslmode=verify-full&sslrootcert=/etc/ca.crt'
		]
		for (const url of accepted) {
			it(`accepts ${JSON.stringify(url)}`, () => {
				expect(() => createPool({ ...baseOptions(), url, max: 1 })).to.not.throw()
			})
		}

		it('refuses a url that is not a primitive string, before anything is built: a String object with a TAB in a key, with requireTls', () => {
			// String object skip typeof check on primitive → TAB survive → driver (bad % in password → pre-encode) read no sslmode → clear text
			const world = newWorld()
			const tabUrl = 'postgres://u:100%@127.0.0.1:5432/app?ssl\tmode=verify-full'
			for (const url of [Object(tabUrl), Object('postgres://u@h:5432/db?sslmode=verify-full'), new URL('postgres://u@h:5432/db?sslmode=verify-full')]) {
				let caught: unknown
				try {
					createPool({ ...baseOptions(), driver: fakeDriver(world), url, requireTls: true, max: 1 })
				} catch (error) {
					caught = error
				}
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('URL_INVALID')
			}
			expect(world.poolOptions).to.have.lengthOf(0)
		})

		// documented: createPool forward sslmode as given, no TLS required, caller check URL with databaseUrlReason first
		for (const url of [
			'postgres://u:p@db.prod.example:5432/app',
			'postgres://u:p@db.prod.example:5432/app?sslmode=disable',
			'postgres://u:p@db.prod.example:5432/app?sslmode=no-verify',
			'postgres://u:p@db.prod.example:5432/app?sslmode=require'
		]) {
			it(`does not require TLS by default: accepts ${JSON.stringify(url)} and gives it to the driver as it is`, () => {
				const { world } = setup({}, { url })
				expect(world.poolOptions[0]?.['connectionString']).to.equal(url)
			})

			it(`accepts ${JSON.stringify(url)} with requireTls false, like the default`, () => {
				const { world } = setup({}, { url, requireTls: false })
				expect(world.poolOptions[0]?.['connectionString']).to.equal(url)
			})

			it(`refuses ${JSON.stringify(url)} with requireTls true: URL_INVALID, no part of the URL in the error, no pool made`, () => {
				const world = newWorld()
				let caught: unknown
				try {
					createPool({ ...baseOptions(), driver: fakeDriver(world), url, requireTls: true })
				} catch (error) {
					caught = error
				}
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('URL_INVALID')
				expect(everythingAbout(caught, [])).to.not.contain('db.prod.example')
				expect(world.poolOptions).to.have.lengthOf(0)
			})
		}

		it('with requireTls true accepts sslmode=verify-full, with a root certificate or not, and gives the URL to the driver as it is', () => {
			for (const url of [
				'postgres://u:p@db.prod.example:5432/app?sslmode=verify-full',
				'postgres://u:p@db.prod.example:5432/app?sslmode=verify-full&sslrootcert=/etc/ca-bundle.crt'
			]) {
				const { world } = setup({}, { url, requireTls: true })
				expect(world.poolOptions[0]?.['connectionString']).to.equal(url)
			}
		})
	})

	describe('what the driver is given', () => {
		it('gets the pool settings and no connection timeout of its own', () => {
			const { world, pool } = setup()
			expect(world.poolOptions).to.have.lengthOf(1)
			const options = world.poolOptions[0] ?? {}
			expect(options['connectionString']).to.equal(URL_WITH_PASSWORD)
			expect(options['max']).to.equal(4)
			expect(options['application_name']).to.equal('app-test')
			expect(options['keepAlive']).to.equal(true)
			expect(options['keepAliveInitialDelayMillis']).to.equal(DEFAULT_KEEPALIVE_INITIAL_DELAY_MS)
			expect(Object.keys(options)).to.not.include('connectionTimeoutMillis')
			expect((options['types'] as { getTypeParser: unknown }).getTypeParser).to.be.a('function')
			expect(options['Client']).to.be.a('function')
			expect(pool.options).to.equal(options)
		})

		it('SECURITY: makes connectionString non-enumerable on the pool, readable by name, and leaves the other settings enumerable', () => {
			const { world, pool } = setup()
			const options = world.poolOptions[0] ?? {}
			expect(pool.options).to.equal(options)
			expect(Object.keys(options)).to.not.include('connectionString')
			expect(Object.keys(options)).to.include.members(['max', 'application_name', 'keepAlive', 'types', 'Client'])
			expect(options['connectionString']).to.equal(URL_WITH_PASSWORD)
			for (const text of [inspect(pool, { depth: 6 }), JSON.stringify({ ...options, types: 0, Client: 0 })]) {
				expect(text).to.not.contain(PASSWORD)
				expect(text).to.not.contain(ENCODED)
			}
		})

		it('works with a driver whose pool has no options object', () => {
			const world = newWorld()
			const driver = fakeDriver(world)
			class NoOptionsPool extends driver.Pool {
				constructor(config: Record<string, unknown>) {
					// cast: fake Pool ctor typed w/ driver config, spec pass plain record
					super(config as never)
					Object.defineProperty(this, 'options', { value: undefined })
				}
			}
			const pool = createPool({ ...baseOptions(), driver: { ...driver, Pool: NoOptionsPool }, max: 1 })
			expect(pool.options).to.equal(undefined)
		})

		const lockers: [string, (options: Record<string, unknown>) => object][] = [
			['frozen', (options) => Object.freeze(options)],
			['sealed', (options) => Object.seal(options)]
		]
		for (const [name, lock] of lockers) {
			it(`returns the pool when the driver keeps ${name} options: the hiding is best effort and never throws`, () => {
				const world = newWorld()
				const driver = fakeDriver(world)
				// hand-written driver: pool freeze/seal own options copy. Real pg-pool never do, but IDbDriver allow it
				class LockedPool extends driver.Pool {
					constructor(config: Record<string, unknown>) {
						// cast: fake Pool ctor typed w/ driver config, spec pass plain record
						super({ ...config } as never)
						Object.defineProperty(this, 'options', { value: lock({ ...this.options }) })
					}
				}
				const pool = createPool({ ...baseOptions(), driver: { ...driver, Pool: LockedPool }, max: 1 })
				const options = pool.options as Record<string, unknown>
				expect(options['connectionString']).to.equal(URL_WITH_PASSWORD)
				expect(Object.keys(options)).to.include('connectionString')
			})
		}

		it('does not pass connectionTimeoutMillis unless checkoutTimeoutMs is given', () => {
			expect(Object.keys(setup({}, { checkoutTimeoutMs: undefined }).world.poolOptions[0] ?? {})).to.not.include(
				'connectionTimeoutMillis'
			)
		})

		it('reads checkoutTimeoutMs once, so the value that was checked is the value the driver gets', () => {
			// getter flip → 2nd read = 2**40 → Node turn it into 1 ms. 1st read pass check
			let reads = 0
			const world = newWorld()
			const options = {
				...baseOptions(),
				driver: fakeDriver(world),
				max: 1,
				get checkoutTimeoutMs(): number {
					reads += 1
					return reads === 1 ? 6000 : 2 ** 40
				}
			}
			createPool(options)
			expect(reads).to.equal(1)
			expect(world.poolOptions[0]?.['connectionTimeoutMillis']).to.equal(6000)
		})

		it('passes checkoutTimeoutMs as the connectionTimeoutMillis of the driver, which bounds the wait for a free client', () => {
			const { world } = setup({}, { checkoutTimeoutMs: 30_000 })
			expect(world.poolOptions[0]?.['connectionTimeoutMillis']).to.equal(30_000)
		})

		it('passes the keepalive settings it was given', () => {
			const { world } = setup({}, { keepAlive: false, keepAliveInitialDelayMs: 2500 })
			expect(world.poolOptions[0]?.['keepAlive']).to.equal(false)
			expect(world.poolOptions[0]?.['keepAliveInitialDelayMillis']).to.equal(2500)
		})

		it('passes a keepalive delay of zero as zero, not as the default', () => {
			const { world } = setup({}, { keepAliveInitialDelayMs: 0 })
			expect(world.poolOptions[0]?.['keepAliveInitialDelayMillis']).to.equal(0)
		})

		it('puts the string parsers in the types option and the other types to the driver', () => {
			const { world } = setup()
			const types = world.poolOptions[0]?.['types'] as { getTypeParser(oid: number, format?: string): (text: string) => unknown }
			expect(types.getTypeParser(1082)('2024-03-10')).to.equal('2024-03-10')
			expect(types.getTypeParser(1184)('2024-03-10 03:30:00-07')).to.equal('2024-03-10T10:30:00.000Z')
			expect(types.getTypeParser(25)('plain')).to.equal('plain')
		})

		it('makes a registry per pool', () => {
			const world = newWorld()
			const make = () => createPool({ ...baseOptions(), driver: fakeDriver(world), max: 1 })
			make()
			make()
			expect(world.poolOptions[0]?.['types']).to.not.equal(world.poolOptions[1]?.['types'])
		})

		it('makes the clients of the pool from the Client of the driver', async () => {
			const { world, pool } = setup()
			await pool.checkout()
			expect(world.clients).to.have.lengthOf(1)
			expect(world.clients[0]?.options).to.equal(world.poolOptions[0])
		})

		it('returns an instance of the Pool class of the driver: the checked subclass of it, which checks out clients as before', async () => {
			const world = newWorld()
			const driver = fakeDriver(world)
			const pool = createPool({ ...baseOptions(), driver })
			// subclass, not the class itself → name change is documented. instanceof is what the caller types rely on
			expect(pool).to.be.instanceOf(driver.Pool)
			expect(Object.getPrototypeOf(pool)).to.not.equal(driver.Pool.prototype)
			expect(Object.getPrototypeOf(Object.getPrototypeOf(pool))).to.equal(driver.Pool.prototype)
			expect(pool.constructor.name).to.equal('CheckedPool')
			await pool.checkout()
			expect(world.clients).to.have.lengthOf(1)
		})

		it('keeps the password out of every setting but connectionString', () => {
			const { world } = setup()
			const options = world.poolOptions[0] ?? {}
			const { connectionString: _kept, ...rest } = options
			expect(JSON.stringify(rest, (_key, value: unknown) => (typeof value === 'function' ? 'fn' : value))).to.not.contain(ENCODED)
		})
	})
})
