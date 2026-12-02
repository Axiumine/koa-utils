// createUriCheck + scriptDecision: does address of URI action run a script. Strings built as bytes → control chars stay as written.
import { createUriCheck, scriptDecision } from '@private/pdf/createScriptUriCheck.mjs'
import { createValueCounter, type TCount } from '@private/pdf/createValueCounter.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import sinon from 'sinon'

// script half alone: prod joins it w/ scheme list in createUriRemovalCheck (1 read for both)
const createScriptUriCheck = (base: mupdf.PDFObject, count: TCount) => createUriCheck(base, count, scriptDecision)

describe('createScriptUriCheck', () => {
	const doc = new mupdf.PDFDocument()
	const text = (value: string) => doc.newByteString(Buffer.from(value, 'latin1'))
	const utf16 = (value: string) =>
		doc.newByteString(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(value, 'utf16le').swap16()]))
	const utf8 = (value: string) => doc.newByteString(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value)]))
	// absent `/Base` → null object, same as `get('Root', 'URI', 'Base')` on file w/o one
	const noBase = doc.newDictionary().get('Base')
	// counter that never refuses → each spec below judge the answer alone
	const free: TCount = () => undefined
	// weights of every read, in order
	const recorded = () => {
		const weights: number[] = []
		const count: TCount = (weight = 1) => {
			weights.push(weight)
		}
		return { weights, count }
	}
	const isScript = createScriptUriCheck(noBase, free)

	afterEach(() => {
		sinon.restore()
	})

	const scripts: [string, string][] = [
		['plain', 'javascript:alert(1)'],
		['upper case', 'JAVASCRIPT:alert(1)'],
		['mixed case', 'JaVaScRiPt:alert(1)'],
		['empty script', 'javascript:'],
		['leading space', '   javascript:alert(1)'],
		['leading no-break space', ' javascript:alert(1)'],
		['leading control character', '\u0001javascript:alert(1)'],
		['leading delete', '\u007fjavascript:alert(1)'],
		['leading C1 control character', '\u0085javascript:alert(1)'],
		// PDFDocEncoding map this byte to accent → only raw bytes show it
		['leading control character that PDFDocEncoding turns into an accent', '\u0018javascript:alert(1)'],
		['tab inside', 'java\tscript:alert(1)'],
		['line feed inside', 'java\nscript:alert(1)'],
		['carriage return inside', 'java\rscript:alert(1)'],
		['space inside', 'java script:alert(1)'],
		['no-break space inside', 'java script:alert(1)'],
		['control characters in two places', 'ja\u0001va\u0002script:alert(1)'],
		['white space between every letter', 'j a v a s c r i p t :alert(1)'],
		['white space before the colon', 'javascript :alert(1)']
	]
	for (const [name, uri] of scripts) {
		it(`reads a ${name} as a script address`, () => {
			expect(isScript(text(uri))).to.equal(true)
		})
	}

	// text string may be UTF-16 / UTF-8 → raw bytes show nothing, decoded text do
	it('reads a UTF-16 string with a byte order mark as a script address', () => {
		expect(isScript(utf16('javascript:alert(1)'))).to.equal(true)
	})

	it('reads a UTF-8 string with a byte order mark as a script address', () => {
		expect(isScript(utf8('javascript:alert(1)'))).to.equal(true)
	})

	const others: [string, string][] = [
		['https address', 'https://example.example/'],
		['mail address', 'mailto:someone@example.example'],
		['file address', 'file:///etc/passwd'],
		['network share', '\\\\attacker\\share\\file'],
		['scheme that only contains the word', 'xjavascript:alert(1)'],
		['word with no colon', 'javascript'],
		['word as the start of a host', 'javascript.example/page'],
		['word after the scheme', 'https://example.example/?u=javascript:alert(1)'],
		['word with a letter missing', 'javascrpt:alert(1)'],
		['empty string', '']
	]
	for (const [name, uri] of others) {
		it(`does not read a ${name} as a script address`, () => {
			expect(isScript(text(uri))).to.equal(false)
		})
	}

	// name read for an address as well as a string (fail closed): MuPDF answer `asName()` for name only, `asByteString()` for string only
	const names: [string, string][] = [
		['plain', 'javascript:alert(1)'],
		['upper case', 'JAVASCRIPT:alert(1)'],
		['leading space', ' javascript:alert(1)'],
		['leading control character', '\u0001javascript:alert(1)'],
		['tab inside', 'java\tscript:alert(1)'],
		['empty script', 'javascript:']
	]
	for (const [kind, uri] of names) {
		it(`SECURITY: reads a name, ${kind}, as a script address`, () => {
			expect(isScript(doc.newName(uri))).to.equal(true)
		})
	}

	it('does not read a name that is not a script address as one', () => {
		expect(isScript(doc.newName('https://example.example/'))).to.equal(false)
		expect(isScript(doc.newName('xjavascript:alert(1)'))).to.equal(false)
	})

	const notAddresses: [string, mupdf.PDFObject][] = [
		['number', doc.newInteger(1)],
		['null', doc.newNull()],
		['missing entry', doc.newDictionary().get('URI')],
		['empty name', doc.newName('')],
		['dictionary', doc.newDictionary()]
	]
	for (const [name, object] of notAddresses) {
		it(`does not read a ${name} as a script address`, () => {
			expect(isScript(object)).to.equal(false)
		})
	}

	// viewer build address = `/Base` + relative string → neither piece start like script, the sum do
	describe('with a base', () => {
		const check = (base: mupdf.PDFObject, uri: mupdf.PDFObject) => createScriptUriCheck(base, free)(uri)

		const joined: [string, string, string][] = [
			['scheme with its colon', 'javascript:', 'alert(1)'],
			['scheme and a colon at the start of the address', 'javascript', ':alert(1)'],
			['script as the base, nothing after it', 'javascript:alert(1)//', ''],
			['script as the base, a scheme in upper case after it', 'javascript:', 'HTTPS://example.example/'],
			['script as the base, a scheme after a space', 'javascript:', ' https://example.example/'],
			['script as the base, a scheme with a digit in it', 'javascript:', 'h1://example.example/'],
			['script as the base, no letter before the colon', 'javascript:', '://example.example/'],
			['script as the base, a colon after a slash', 'javascript:', '/page:one'],
			['script as the base, a digit before the letters', 'javascript:', '1http://example.example/'],
			['script as the base, an address that is a path', 'javascript:', '//example.example/page'],
			['empty base and the script', '', 'javascript:alert(1)'],
			['upper case and control characters in the base', 'JAVA\tSCRIPT:', 'x'],
			['space inside the base', ' java script', ':alert(1)'],
			['control characters in both', '\u0001java', 's\u0002cript:alert(1)'],
			// base start like script → long tail after it change nothing
			['script as the base, a long tail after it', `javascript:${'x'.repeat(60_000)}`, 'y']
		]
		for (const [name, base, uri] of joined) {
			it(`reads ${name} as a script address: base ${JSON.stringify(base.slice(0, 20))}`, () => {
				expect(check(text(base), text(uri))).to.equal(true)
			})
		}

		it('reads a UTF-16 base joined to a UTF-16 address as a script address', () => {
			expect(check(utf16('javascript'), utf16(':alert(1)'))).to.equal(true)
		})

		it('reads a UTF-8 base joined to a UTF-8 address as a script address', () => {
			expect(check(utf8('javascript'), utf8(':alert(1)'))).to.equal(true)
		})

		it('reads a control character that PDFDocEncoding turns into an accent, in the base, as skipped', () => {
			expect(check(text('\u0018javascript'), text(':alert(1)'))).to.equal(true)
		})

		it('reads an address as a script one whatever base it follows', () => {
			expect(check(text('https://example.example/'), text('javascript:alert(1)'))).to.equal(true)
		})

		// each reading alone: other reading hide the script → both must count even when base is no help
		it('reads the address alone as bytes, whatever base it follows', () => {
			expect(check(text('https://example.example/'), text('\u0018javascript:alert(1)'))).to.equal(true)
		})

		it('reads the address alone as text, whatever base it follows', () => {
			expect(check(text('https://example.example/'), utf16('javascript:alert(1)'))).to.equal(true)
		})

		const ordinary: [string, string, string][] = [
			['web base, relative address', 'https://example.example/', 'page.pdf'],
			['web base, empty address', 'https://example.example/', ''],
			['web base, address of another scheme', 'https://example.example/', 'mailto:someone@example.example'],
			['file base, relative address', 'file:///srv/', 'page.pdf'],
			['base that only holds the word, after other text', 'x/javascript:', 'alert(1)'],
			['base that starts with the word but no colon, a host after it', 'javascript', '.example/page'],
			['base that holds the word further in, after other text', 'aaaaaaaaaaajavascript:', 'x'],
			['base of 60 000 characters that holds the word nowhere', `java${'x'.repeat(60_000)}`, 'script:alert(1)'],
			['base and address that only look alike', 'javascrip', 'x:alert(1)'],
			['empty base, empty address', '', ''],
			// a scheme of its own: base not put in front of it, as MuPDF does (`fz_is_external_link`) → only the lower case letters
			['script as the base, a web address after it', 'javascript:', 'https://example.example/'],
			['script as the base, a mail address after it', 'javascript:', 'mailto:someone@example.example'],
			['script as the base, a file address after it', 'javascript:', 'file:///srv/page.pdf'],
			['script as the base, a scheme of one letter', 'javascript:', 'a:b'],
			['script as the base, a scheme that ends the address', 'javascript:', 'z:'],
			['script base with no colon, a web address after it', 'javascript', 'https://example.example/'],
			['scheme cut in two, the rest written as a scheme', 'java', 'script:alert(1)'],
			['one letter of the scheme at the end, written as a scheme', 'javascrip', 't:alert(1)']
		]
		for (const [name, base, uri] of ordinary) {
			it(`does not read ${name} as a script address`, () => {
				expect(check(text(base), text(uri))).to.equal(false)
			})
		}

		// base written as a name: `/Base /javascript#3A`, same join as for a string
		it('SECURITY: reads a base that is a name, joined to an address that is a string or a name', () => {
			expect(check(doc.newName('javascript:'), text('alert(1)'))).to.equal(true)
			expect(check(doc.newName('javascript'), text(':alert(1)'))).to.equal(true)
			expect(check(doc.newName('javascript:'), doc.newName('alert(1)'))).to.equal(true)
			expect(check(text('javascript:'), doc.newName('alert(1)'))).to.equal(true)
		})

		it('does not join a name base to an address that has a scheme of its own, or one that is not a script', () => {
			expect(check(doc.newName('javascript:'), text('https://example.example/'))).to.equal(false)
			expect(check(doc.newName('https://example.example/'), text('page.pdf'))).to.equal(false)
		})

		it('does not read a base that is neither a string nor a name as a base', () => {
			expect(check(doc.newInteger(1), text(':alert(1)'))).to.equal(false)
			expect(check(doc.newNull(), text(':alert(1)'))).to.equal(false)
			expect(check(doc.newDictionary(), text(':alert(1)'))).to.equal(false)
		})

		it('reads the base once: a base is not read again for each address', () => {
			const base = text('javascript:')
			const asByteString = base.asByteString.bind(base)
			let reads = 0
			base.asByteString = () => {
				reads++
				return asByteString()
			}
			const isScriptAddress = createScriptUriCheck(base, free)

			for (const uri of ['a', 'b', 'c']) isScriptAddress(text(uri))

			expect(reads).to.equal(1)
		})

		// copies inside the check are not visible from outside → pin what a caller sees: base read as bytes once, as text once,
		// charged once (64 KiB = 1 024 units), and each address charged for itself only. 200 addresses → base cost not paid 200 times
		it('reads and counts the base once, whatever the number of addresses', () => {
			const { weights, count } = recorded()
			const base = text(`javascript${'x'.repeat(64 * 1024 - 'javascript'.length)}`)
			const asByteString = sinon.spy(base, 'asByteString')
			const asString = sinon.spy(base, 'asString')
			const isScriptAddress = createScriptUriCheck(base, count)

			for (let at = 0; at < 200; at++) isScriptAddress(text(`${at}`))

			expect(asByteString.callCount).to.equal(1)
			expect(asString.callCount).to.equal(1)
			expect(weights).to.deep.equal([1024, ...Array<number>(200).fill(0)])
		})
	})

	// each read cost 1 unit per 64 bytes of the string → a string read again for each action cost its size each time
	describe('with the reads counted', () => {
		it('counts the base once, when the check is built, and each address at each read', () => {
			const { weights, count } = recorded()
			const isScriptAddress = createScriptUriCheck(text('x'.repeat(640)), count)
			expect(weights).to.deep.equal([10])

			isScriptAddress(text('a'.repeat(64)))
			isScriptAddress(text('b'.repeat(200)))

			expect(weights).to.deep.equal([10, 1, 3])
		})

		it('counts no bytes for a base that is not there, and for an address that is not a string', () => {
			const { weights, count } = recorded()
			const isScriptAddress = createScriptUriCheck(noBase, count)

			isScriptAddress(doc.newInteger(1))

			expect(weights).to.deep.equal([0, 0])
		})

		const sizes: [number, number][] = [
			[0, 0],
			[1, 0],
			[63, 0],
			[64, 1],
			[127, 1],
			[128, 2],
			[1000, 15]
		]
		for (const [length, units] of sizes) {
			it(`counts ${units} units for a string of ${length} bytes: whole units only`, () => {
				const { weights, count } = recorded()
				const isScriptAddress = createScriptUriCheck(noBase, count)

				isScriptAddress(text('a'.repeat(length)))

				expect(weights.at(-1)).to.equal(units)
			})
		}

		it('counts the bytes as written, not the text they decode to', () => {
			const { weights, count } = recorded()
			const isScriptAddress = createScriptUriCheck(noBase, count)

			// byte order mark 2 bytes + 63 characters of 2 bytes = 128 bytes → 2 units, 63 characters → 0 as text
			isScriptAddress(utf16('a'.repeat(63)))

			expect(weights.at(-1)).to.equal(2)
		})

		it('counts before it reads the text: a read over the limit decodes nothing', () => {
			const asString = sinon.spy(mupdf.PDFObject.prototype, 'asString')
			const refuse: TCount = () => {
				throw new Error('The PDF holds too many values')
			}
			const address = text('a')

			expect(() => createScriptUriCheck(address, refuse)).to.throw(Error, 'The PDF holds too many values')

			expect(asString.callCount).to.equal(0)
		})

		// 1 MiB = 16 384 units of a limit of 500 000 → 30 reads fit, 31st not. Time of the file = reads x size otherwise
		it('SECURITY: refuses the file at the read that takes it over the limit, when a string is read again for each action', () => {
			const isScriptAddress = createScriptUriCheck(noBase, createValueCounter(0))
			const big = text('a'.repeat(1024 * 1024))
			let reads = 0

			expect(() => {
				while (reads < 100) {
					reads++
					isScriptAddress(big)
				}
			}).to.throw(Error, 'The PDF holds too many values')

			expect(reads).to.equal(31)
		})

		it('does not refuse the addresses of a real file: 20 000 links of 100 bytes', () => {
			const isScriptAddress = createScriptUriCheck(noBase, createValueCounter(0))
			const address = text(`https://example.example/${'a'.repeat(76)}`)

			for (let at = 0; at < 20_000; at++) isScriptAddress(address)
		})

		// name = 1 read, 1 copy out of wasm → weight of its length, like a string of bytes. Not read as bytes, not read as text
		it('counts a name by its length: 1 unit for each 64 characters, one read', () => {
			const { weights, count } = recorded()
			const isScriptAddress = createScriptUriCheck(doc.newName('x'.repeat(640)), count)
			expect(weights).to.deep.equal([10])

			isScriptAddress(doc.newName('a'.repeat(200)))

			expect(weights).to.deep.equal([10, 3])
		})

		it('reads a name once, as a name: no bytes, no text', () => {
			const address = doc.newName('javascript:alert(1)')
			const asByteString = sinon.spy(address, 'asByteString')
			const asString = sinon.spy(address, 'asString')

			createScriptUriCheck(noBase, free)(address)

			expect(asByteString.callCount).to.equal(0)
			expect(asString.callCount).to.equal(0)
		})
	})

	// string over 64 KiB → copied out of wasm once as bytes, counted, never decoded / lower-cased / searched → read as script (fail closed)
	describe('with a string longer than 64 KiB', () => {
		const LIMIT = 64 * 1024
		const check = (base: mupdf.PDFObject, uri: mupdf.PDFObject) => createScriptUriCheck(base, free)(uri)

		it('reads an address of 64 KiB as any other: not a script address', () => {
			expect(isScript(text('a'.repeat(LIMIT)))).to.equal(false)
		})

		it('SECURITY: reads an address of one byte more than 64 KiB as a script address', () => {
			expect(isScript(text('a'.repeat(LIMIT + 1)))).to.equal(true)
		})

		it('SECURITY: reads an address of megabytes as a script address, whatever it holds', () => {
			for (const filler of ['a', ' ', '\t', '\u0001']) {
				expect(isScript(text(filler.repeat(5 * 1024 * 1024)))).to.equal(true)
			}
		})

		it('SECURITY: reads a name of more than 64 KiB as a script address too, and one of 64 KiB as any other', () => {
			expect(isScript(doc.newName('a'.repeat(LIMIT)))).to.equal(false)
			expect(isScript(doc.newName('a'.repeat(LIMIT + 1)))).to.equal(true)
		})

		it('SECURITY: reads a base that is a name of more than 64 KiB as one that makes an address with no scheme a script address', () => {
			expect(check(doc.newName('a'.repeat(LIMIT + 1)), text('page.pdf'))).to.equal(true)
			expect(check(doc.newName('a'.repeat(LIMIT)), text('page.pdf'))).to.equal(false)
		})

		// bytes measured, not characters: 40 000 characters of UTF-16 = 80 002 bytes
		it('measures the bytes as written, not the text they decode to', () => {
			expect(isScript(utf16('a'.repeat(40_000)))).to.equal(true)
			expect(isScript(utf16('a'.repeat(30_000)))).to.equal(false)
		})

		it('SECURITY: reads a base of 64 KiB and a byte as one that makes an address with no scheme of its own a script address', () => {
			expect(check(text('x'.repeat(LIMIT + 1)), text('alert(1)'))).to.equal(true)
			expect(check(text('x'.repeat(LIMIT + 1)), text(''))).to.equal(true)
		})

		it('reads a base of 64 KiB as any other: no script address after it', () => {
			expect(check(text('x'.repeat(LIMIT)), text('alert(1)'))).to.equal(false)
		})

		it('keeps an address that has a scheme of its own, whatever the length of the base', () => {
			expect(check(text('x'.repeat(5 * 1024 * 1024)), text('https://example.example/'))).to.equal(false)
		})

		it('does not make the other addresses script ones: a short address after a short base', () => {
			expect(check(text('x'.repeat(10)), text('alert(1)'))).to.equal(false)
		})

		// 1 copy out of wasm, 0 more: 2nd read as text = 2nd copy in wasm + 3rd in heap
		it('SECURITY: copies a string of megabytes once, and decodes none of it', () => {
			const address = text('a'.repeat(5 * 1024 * 1024))
			const asByteString = sinon.spy(address, 'asByteString')
			const asString = sinon.spy(address, 'asString')

			createScriptUriCheck(noBase, free)(address)

			expect(asByteString.callCount).to.equal(1)
			expect(asString.callCount).to.equal(0)
		})

		it('SECURITY: decodes none of a base of megabytes, and reads it once', () => {
			const base = text('a'.repeat(5 * 1024 * 1024))
			const asByteString = sinon.spy(base, 'asByteString')
			const asString = sinon.spy(base, 'asString')
			const isScriptAddress = createScriptUriCheck(base, free)

			for (const uri of ['a', 'b', 'c']) isScriptAddress(text(uri))

			expect(asByteString.callCount).to.equal(1)
			expect(asString.callCount).to.equal(0)
		})

		it('decodes a string of 64 KiB, as bytes and as text, once each', () => {
			const address = text('a'.repeat(LIMIT))
			const asByteString = sinon.spy(address, 'asByteString')
			const asString = sinon.spy(address, 'asString')

			createScriptUriCheck(noBase, free)(address)

			expect(asByteString.callCount).to.equal(1)
			expect(asString.callCount).to.equal(1)
		})

		// count before the bound → a long string costs its whole size, so it cannot be read again for each action for free
		it('counts the whole string: 1 unit for each 64 bytes, as for any other', () => {
			const { weights, count } = recorded()
			const isScriptAddress = createScriptUriCheck(noBase, count)

			isScriptAddress(text('a'.repeat(1024 * 1024)))

			expect(weights.at(-1)).to.equal(16_384)
		})

		it('counts a base of megabytes, once, when the check is built', () => {
			const { weights, count } = recorded()

			createScriptUriCheck(text('a'.repeat(2 * 1024 * 1024)), count)

			expect(weights).to.deep.equal([32_768])
		})

		it('SECURITY: refuses the file at the read that takes it over the limit, for a string that is read as a script address', () => {
			const isScriptAddress = createScriptUriCheck(noBase, createValueCounter(0))
			const big = text('a'.repeat(1024 * 1024))
			let reads = 0

			expect(() => {
				while (reads < 100) {
					reads++
					isScriptAddress(big)
				}
			}).to.throw(Error, 'The PDF holds too many values')

			expect(reads).to.equal(31)
		})
	})

	// 1 string shared by N actions → read once per object number, not once per action
	describe('with an address that is an indirect object', () => {
		const shared = (value: string) => doc.addObject(text(value))
		const entry = (target: mupdf.PDFObject) => {
			const action = doc.newDictionary()
			action.put('URI', target)
			return action.get('URI')
		}

		it('reads the string once for every action that shares it', () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')
			const object = shared('javascript:alert(1)')
			const check = createScriptUriCheck(noBase, free)
			asByteString.resetHistory()

			for (let at = 0; at < 5; at++) check(entry(object))

			expect(asByteString.callCount).to.equal(1)
		})

		it('counts the string once for every action that shares it', () => {
			const { weights, count } = recorded()
			const object = shared('a'.repeat(640))
			const check = createScriptUriCheck(noBase, count)

			for (let at = 0; at < 5; at++) check(entry(object))

			expect(weights).to.deep.equal([0, 10])
		})

		it('answers the same each time: a script address', () => {
			const object = shared('javascript:alert(1)')
			const check = createScriptUriCheck(noBase, free)

			expect([1, 2, 3].map(() => check(entry(object)))).to.deep.equal([true, true, true])
		})

		it('answers the same each time: an ordinary address', () => {
			const object = shared('https://example.example/')
			const check = createScriptUriCheck(noBase, free)

			expect([1, 2, 3].map(() => check(entry(object)))).to.deep.equal([false, false, false])
		})

		it('reads each object number alone: two strings, two answers', () => {
			const script = shared('javascript:alert(1)')
			const web = shared('https://example.example/')
			const check = createScriptUriCheck(noBase, free)

			expect([script, web, script, web].map((object) => check(entry(object)))).to.deep.equal([true, false, true, false])
		})

		it('reads an object number once whatever else was read before it', () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')
			const first = shared('a')
			const second = shared('b')
			const check = createScriptUriCheck(noBase, free)
			asByteString.resetHistory()

			check(entry(first))
			check(entry(second))
			check(entry(first))
			check(entry(second))

			expect(asByteString.callCount).to.equal(2)
		})

		it('reads a string written inside its action each time: it costs only its own bytes', () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')
			const check = createScriptUriCheck(noBase, free)
			asByteString.resetHistory()

			check(text('javascript:alert(1)'))
			check(text('https://example.example/'))
			check(text('javascript:alert(1)'))

			expect(asByteString.callCount).to.equal(3)
		})

		it('answers each string written inside its action on its own', () => {
			const check = createScriptUriCheck(noBase, free)

			expect([text('https://example.example/'), text('javascript:alert(1)'), text('x')].map((uri) => check(uri))).to.deep.equal([
				false,
				true,
				false
			])
		})

		it('answers for a new check from the start: one for each walk', () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')
			const object = shared('javascript:alert(1)')
			asByteString.resetHistory()

			createScriptUriCheck(noBase, free)(entry(object))
			createScriptUriCheck(noBase, free)(entry(object))

			// each check reads the base too: 1 base + 1 address, twice
			expect(asByteString.callCount).to.equal(4)
		})
	})
})
