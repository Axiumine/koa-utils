import { isValidHost } from '@lib/PostgreSQL/url/isValidHost.mjs'
import { expect } from 'chai'

const label = (text: string): string => (text.length > 40 ? `${text.slice(0, 20)}... (${text.length} chars)` : JSON.stringify(text))

describe('isValidHost', () => {
	const valid = [
		'localhost',
		'db.internal',
		'a-b.example.com',
		'db1',
		'a',
		'127.0.0.1',
		'10.0.0.12',
		'::1',
		'2001:db8::1',
		`${'a'.repeat(63)}.example`,
		// longest allowed: 253 chars = 3 labels of 63 + dots + 1 label of 61
		`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`
	]
	for (const text of valid) {
		it(`accepts ${label(text)}`, () => {
			expect(isValidHost(text)).to.equal(true)
		})
	}

	const invalid = [
		'http://db.internal',
		'postgres://db.internal',
		'db.internal:5432',
		'db.internal/db',
		'user@db.internal',
		'[::1]',
		'fe80::1%eth0',
		'a_b.internal',
		'-a.internal',
		'a-.internal',
		'a..internal',
		'db.internal.',
		'.internal',
		'999.1.1.1',
		'127.1',
		'01.2.3.4',
		'8080',
		// hex last label: inet_aton read these as 127.0.0.1 and 222.173.190.239
		'0x7f000001',
		'0X7F000001',
		'0x7f.0.0.0x1',
		'0xdeadbeef',
		'0xDEADBEEF',
		'0xdEaDbEeF',
		'0xABCDEF',
		'host.0x7f',
		'a.b.0xA',
		// '0x' with no digit is a hex label too
		'0x',
		'host.0x',
		'a b',
		'',
		`${'a'.repeat(64)}.example`,
		Array.from({ length: 70 }, () => 'abc').join('.'),
		// 254 chars, every label valid → only the length cap refuses it
		`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`
	]
	for (const text of invalid) {
		it(`refuses ${label(text)}`, () => {
			expect(isValidHost(text)).to.equal(false)
		})
	}

	it('refuses a name whose last label is all digits, but not one with digits inside a label', () => {
		expect(isValidHost('host.123')).to.equal(false)
		expect(isValidHost('host.12a')).to.equal(true)
		expect(isValidHost('host.a12')).to.equal(true)
	})

	it('refuses a name whose last label is hex, but not one whose hex-looking label is not the last or not hex', () => {
		// first label hex-like, last label a name → name, not address
		expect(isValidHost('0x7f.example')).to.equal(true)
		expect(isValidHost('0x7f000001.example.com')).to.equal(true)
		// 0x inside a label, or a letter before it, or a non-hex digit after it → not the hex form
		expect(isValidHost('host.a0x1')).to.equal(true)
		expect(isValidHost('host.x0')).to.equal(true)
		expect(isValidHost('host.0xg')).to.equal(true)
		expect(isValidHost('host.0x1g')).to.equal(true)
		expect(isValidHost('0xhost')).to.equal(true)
	})
})
