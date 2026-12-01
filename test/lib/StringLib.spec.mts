import { StringLib } from '@lib/StringLib.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

describe('StringLib', () => {
	const s = new StringLib()

	describe('cleanHtml', () => {
		it('strips tags', () => {
			expect(s.cleanHtml('<p>hello <b>world</b></p>')).to.equal('hello world')
		})
		it('returns empty for tag-only input', () => {
			expect(s.cleanHtml('<br/>')).to.equal('')
		})
		it('leaves plain text untouched', () => {
			expect(s.cleanHtml('plain')).to.equal('plain')
		})
	})

	describe('cleanHtmlUndefined', () => {
		it('returns undefined when input undefined', () => {
			expect(s.cleanHtmlUndefined(undefined)).to.equal(undefined)
		})
		it('strips tags when defined', () => {
			expect(s.cleanHtmlUndefined('<i>x</i>')).to.equal('x')
		})
	})

	describe('randomString', () => {
		it('returns string of requested length', () => {
			expect(s.randomString(10)).to.have.lengthOf(10)
			expect(s.randomString(50)).to.have.lengthOf(50)
		})
		it('returns alphanumeric chars (base36)', () => {
			expect(s.randomString(40)).to.match(/^[0-9a-z]+$/)
		})

		it('does not draw from Math.random — reset and email hashes depend on this', () => {
			// randomString back every password-reset hash + email-confirmation hash in the
			// package. Math.random() is V8 xorshift128+: state recoverable from observed
			// outputs → next hash predictable. Attack: request a reset for your own account,
			// read your hash, predict the victim's. Length give no protection — entropy is
			// bounded by the generator.
			const spy = sinon.spy(Math, 'random')
			try {
				s.randomString(50)
				expect(spy.called, 'hashes must come from a CSPRNG, not Math.random').to.equal(false)
			} finally {
				spy.restore()
			}
		})

		it('returns an empty string for a non-positive length', () => {
			expect(s.randomString(0)).to.equal('')
			expect(s.randomString(-5)).to.equal('')
		})

		it('does not repeat across many draws', () => {
			const seen = new Set<string>()
			for (let i = 0; i < 200; i++) {
				seen.add(s.randomString(50))
			}
			expect(seen.size).to.equal(200)
		})
	})

	describe('getRandomArbitrary', () => {
		it('returns min when the range is empty or inverted', () => {
			expect(s.getRandomArbitrary(7, 7)).to.equal(7)
			expect(s.getRandomArbitrary(7, 3)).to.equal(7)
		})

		it('covers the whole range, not just the low end (no modulo bias)', () => {
			const seen = new Set<number>()
			for (let i = 0; i < 500; i++) {
				seen.add(s.getRandomArbitrary(0, 10))
			}
			// every bucket must appear — biased or constant generator would not fill them
			expect(seen.size).to.equal(10)
		})

		it('returns integer within [min, max)', () => {
			for (let i = 0; i < 100; i++) {
				const n = s.getRandomArbitrary(5, 10)
				expect(Number.isInteger(n)).to.equal(true)
				expect(n).to.be.at.least(5)
				expect(n).to.be.lessThan(10)
			}
		})
	})

	describe('getRandomOTP — must not be predictable', () => {
		it('does not draw from Math.random', () => {
			// Predictable one-time password defeat the point.
			const spy = sinon.spy(Math, 'random')
			try {
				s.getRandomOTP()
				expect(spy.called, 'OTPs must come from a CSPRNG').to.equal(false)
			} finally {
				spy.restore()
			}
		})
	})

	describe('getRandomOTP', () => {
		it('returns 6-digit string', () => {
			for (let i = 0; i < 50; i++) {
				const otp = s.getRandomOTP()
				expect(otp).to.match(/^\d{6}$/)
			}
		})

		// getRandomArbitrary excl max → max 999999 needs 1000000 as bound. Old 999999 → '999999' never drawn, 899999 values.
		it('asks getRandomArbitrary for [100000, 1000000), so 999999 is reachable', () => {
			const stub = sinon.stub(s, 'getRandomArbitrary').returns(123456)
			try {
				s.getRandomOTP()
				expect(stub.calledOnceWithExactly(100000, 1000000)).to.equal(true)
			} finally {
				stub.restore()
			}
		})

		it('gives 999999 when the draw is the largest value the range allows', () => {
			const stub = sinon.stub(s, 'getRandomArbitrary').callsFake((_min, max) => max - 1)
			try {
				expect(s.getRandomOTP()).to.equal('999999')
			} finally {
				stub.restore()
			}
		})

		it('gives 100000 when the draw is the smallest value the range allows', () => {
			const stub = sinon.stub(s, 'getRandomArbitrary').callsFake((min) => min)
			try {
				expect(s.getRandomOTP()).to.equal('100000')
			} finally {
				stub.restore()
			}
		})

		it('real draw of the last value of the range: [999999, 1000000) only yields 999999', () => {
			for (let i = 0; i < 20; i++) {
				expect(s.getRandomArbitrary(999999, 1000000)).to.equal(999999)
			}
		})
	})

	describe('isoToTimestamp', () => {
		it('returns numeric timestamp', () => {
			const d = new Date('2024-01-01T00:00:00Z')
			expect(s.isoToTimestamp(d)).to.equal(d.getTime())
		})
	})

	describe('isoFormatDMY', () => {
		it('formats date as D/M/Y in UTC', () => {
			expect(s.isoFormatDMY('2024-03-05T12:00:00Z')).to.equal('5/3/2024')
		})
	})

	describe('isoFormatDateTime', () => {
		it('zero-pads minutes and seconds < 10', () => {
			const d = new Date()
			d.setMinutes(5)
			d.setSeconds(7)
			const out = s.isoFormatDateTime(d.toISOString())
			expect(out).to.match(/:0\d:0\d$/)
		})
		it('formats every part with exact separators, month +1, no pad at 10', () => {
			// getHours/getMinutes/getSeconds = local tz. Pin UTC → deterministic.
			const savedTz = process.env['TZ']
			process.env['TZ'] = 'UTC'
			try {
				expect(s.isoFormatDateTime('2024-12-05T07:10:10.000Z')).to.equal('5/12/2024 7:10:10')
				expect(s.isoFormatDateTime('2024-01-15T14:09:09.000Z')).to.equal('15/1/2024 14:09:09')
				expect(s.isoFormatDateTime('2024-01-15T14:00:00.000Z')).to.equal('15/1/2024 14:00:00')
			} finally {
				if (savedTz === undefined) delete process.env['TZ']
				else process.env['TZ'] = savedTz
			}
		})
		it('does not zero-pad minutes and seconds >= 10 (covers "" branch)', () => {
			// fixed ISO string: 2024-01-15T14:25:45.000Z
			const out = s.isoFormatDateTime('2024-01-15T14:25:45.000Z')
			// minutes=25, seconds=45 → no leading zero
			expect(out).to.match(/:\d{2}:\d{2}$/)
			expect(out).not.to.match(/:0\d/)
		})
	})

	describe('makeLink', () => {
		it('uses link as text when text empty', () => {
			expect(s.makeLink('https://x')).to.equal(
				"<a target='_blank' href='https://x'>https://x</a>"
			)
		})
		it('uses provided text when given', () => {
			expect(s.makeLink('https://x', 'Y')).to.equal(
				"<a target='_blank' href='https://x'>Y</a>"
			)
		})

		// Doc pin (docs/code/lib-utilities.md, docs/security.md L19): makeLink = NOT XSS defence. Change → update docs same commit.
		it('does NOT escape link or text: a quote in link adds an attribute, markup in text stays markup', () => {
			expect(s.makeLink("x' onmouseover='alert(1)")).to.equal(
				"<a target='_blank' href='x' onmouseover='alert(1)'>x' onmouseover='alert(1)</a>"
			)
			expect(s.makeLink('https://x', '<script>alert(1)</script>')).to.equal(
				"<a target='_blank' href='https://x'><script>alert(1)</script></a>"
			)
		})

		it('does NOT check the URL scheme: a javascript: URL is kept', () => {
			expect(s.makeLink('javascript:alert(1)', 'click')).to.equal("<a target='_blank' href='javascript:alert(1)'>click</a>")
		})
	})

	// Doc pin (docs/code/lib-utilities.md, docs/security.md L19): cleanHtml = tag stripper, NOT XSS defence.
	describe('cleanHtml — not an XSS defence (documented)', () => {
		it('keeps a < with no > after it, so an attribute breakout survives unchanged', () => {
			const hostile = '"><img src=x onerror=alert(1) x='
			expect(s.cleanHtml(hostile)).to.equal(hostile)
			expect(`<input value="${s.cleanHtml(hostile)}">`).to.equal('<input value=""><img src=x onerror=alert(1) x=">')
		})

		it('keeps quotes, so an attribute injection survives unchanged', () => {
			expect(s.cleanHtml('" onmouseover="alert(1)')).to.equal('" onmouseover="alert(1)')
		})
	})
})
