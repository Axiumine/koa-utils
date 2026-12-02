// createUriRemovalCheck: URI action goes when scheme not on list, or runs script (removesScripts). Strings built as bytes → control chars stay as written.
import { createUriRemovalCheck } from '@private/pdf/createUriRemovalCheck.mjs'
import type { TCount } from '@private/pdf/createValueCounter.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import sinon from 'sinon'

describe('createUriRemovalCheck', () => {
	const doc = new mupdf.PDFDocument()
	const text = (value: string) => doc.newByteString(Buffer.from(value, 'latin1'))
	const utf16 = (value: string) =>
		doc.newByteString(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(value, 'utf16le').swap16()]))
	const utf8 = (value: string) => doc.newByteString(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value)]))
	// absent `/Base` → null object, same as `get('Root', 'URI', 'Base')` on file w/o one
	const noBase = doc.newDictionary().get('Base')
	const free: TCount = () => undefined
	const WEB = ['http', 'https', 'mailto']

	afterEach(() => {
		sinon.restore()
	})

	// base + schemes + scripts flag → answer for 1 address
	const removed = (
		uri: mupdf.PDFObject | string,
		{ base = noBase, schemes = WEB, scripts = true }: { base?: mupdf.PDFObject; schemes?: string[]; scripts?: boolean } = {}
	) => createUriRemovalCheck(base, free, schemes, scripts)(typeof uri === 'string' ? text(uri) : uri)
	const withBase = (base: string) => ({ base: text(base) })

	describe('without a base', () => {
		const stay: [string, string][] = [
			['https address', 'https://example.example/'],
			['http address', 'http://example.example/'],
			['mail address', 'mailto:someone@example.example'],
			['scheme with nothing after it', 'https:'],
			['scheme in upper case', 'HTTPS://example.example/'],
			['scheme in mixed case', 'MailTo:someone@example.example'],
			['scheme after a space', '   https://example.example/'],
			['scheme with a tab inside', 'ht\ttps://example.example/'],
			['scheme with a control character in front', '\u0001https://example.example/'],
			['scheme with a space before the colon', 'https ://example.example/'],
			['web address with the word javascript in it', 'https://example.example/?u=javascript:alert(1)']
		]
		for (const [name, uri] of stay) {
			it(`keeps a ${name}`, () => {
				expect(removed(uri)).to.equal(false)
			})
		}

		const go: [string, string][] = [
			['empty string', ''],
			['relative address', 'page.pdf'],
			['relative address with a slash', '/page.pdf'],
			['telephone address', 'tel:+1234567'],
			['file address', 'file:///etc/passwd'],
			['file address on a host', 'file://attacker/share/file'],
			['file address in upper case', 'FILE://attacker/share/file'],
			['network share with backslashes', '\\\\attacker\\share\\file'],
			['network share with slashes', '//attacker/share/file'],
			['smb address', 'smb://attacker/share'],
			['script address', 'javascript:alert(1)'],
			['script address in upper case', 'JAVASCRIPT:alert(1)'],
			['scheme that only ends with an allowed one', 'xhttps://example.example/'],
			['scheme that only starts with an allowed one', 'httpsx://example.example/'],
			['allowed word with no colon', 'https'],
			['host that starts with an allowed word', 'https.example/page'],
			['colon with nothing in front of it', ':alert(1)'],
			['allowed scheme after a path', '/https://example.example/']
		]
		for (const [name, uri] of go) {
			it(`removes a ${name}`, () => {
				expect(removed(uri)).to.equal(true)
			})
		}

		it('removes an address that is neither a string nor a name, and a missing one', () => {
			expect(removed(doc.newInteger(1))).to.equal(true)
			expect(removed(doc.newNull())).to.equal(true)
			expect(removed(doc.newDictionary().get('URI'))).to.equal(true)
			expect(removed(doc.newName(''))).to.equal(true)
			expect(removed(doc.newDictionary())).to.equal(true)
		})

		it('reads a name as an address, as a string is read', () => {
			expect(removed(doc.newName('https://example.example/'))).to.equal(false)
			expect(removed(doc.newName('tel:1'))).to.equal(true)
			expect(removed(doc.newName('javascript:alert(1)'))).to.equal(true)
		})
	})

	// string w/ byte order mark (UTF-16 BE / LE, UTF-8) → bytes reading starts w/ mark → removed BEFORE any /Base join, whatever base.
	// Fail closed: bytes show no scheme, so web /Base would join it as relative address and keep it
	describe('a string with a byte order mark', () => {
		const utf16le = (value: string) => doc.newByteString(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, 'utf16le')]))
		const WEB_BASE = withBase('https://example.example/')
		const marked: [string, (value: string) => mupdf.PDFObject][] = [
			['UTF-16 big endian', utf16],
			['UTF-16 little endian', utf16le],
			['UTF-8 with a mark', utf8]
		]

		it('SECURITY: removes a web address written in UTF-16: its bytes do not read as one, with no base', () => {
			expect(removed(utf16('https://example.example/'))).to.equal(true)
		})

		it('SECURITY: removes a web address written in UTF-8 with a mark: its bytes do not read as one, with no base', () => {
			expect(removed(utf8('https://example.example/'))).to.equal(true)
		})

		for (const [name, write] of marked) {
			it(`SECURITY: removes a web address written in ${name} after a listed web base: the mark decides, not the join`, () => {
				expect(removed(write('https://other.example/'), WEB_BASE)).to.equal(true)
				expect(removed(write('mailto:someone@example.example'), WEB_BASE)).to.equal(true)
			})

			it(`SECURITY: removes a relative address written in ${name} after a listed web base`, () => {
				expect(removed(write('page.pdf'), WEB_BASE)).to.equal(true)
				expect(removed(write(''), WEB_BASE)).to.equal(true)
			})

			it(`SECURITY: removes an address written in ${name} after a base that is not on the list, and with an empty list`, () => {
				expect(removed(write('https://other.example/'), withBase('tel:'))).to.equal(true)
				expect(removed(write('https://other.example/'), withBase('javascript:'))).to.equal(true)
				expect(removed(write('https://other.example/'), { ...WEB_BASE, schemes: [] })).to.equal(true)
			})
		}

		it('SECURITY: a mark after white space or a control character still counts, as a viewer skips those', () => {
			expect(removed(text(' \u0001þÿpage.pdf'), WEB_BASE)).to.equal(true)
			expect(removed(text('\u0009ï»¿page.pdf'), WEB_BASE)).to.equal(true)
		})

		it('a mark is the whole of two or three bytes at the start: one byte of it, or the bytes later in the address, are no mark', () => {
			expect(removed(text('þpage.pdf'), WEB_BASE)).to.equal(false)
			expect(removed(text('ÿpage.pdf'), WEB_BASE)).to.equal(false)
			expect(removed(text('ï»page.pdf'), WEB_BASE)).to.equal(false)
			expect(removed(text('pageþÿ.pdf'), WEB_BASE)).to.equal(false)
			expect(removed(text('page.pdfþÿ'), WEB_BASE)).to.equal(false)
			expect(removed(text('page.pdfÿþ'), WEB_BASE)).to.equal(false)
			expect(removed(text('page.pdfï»¿'), WEB_BASE)).to.equal(false)
		})

		it('SECURITY: removes a script address written in UTF-16, even when javascript is listed and javaScript is kept', () => {
			expect(removed(utf16('javascript:alert(1)'), { schemes: ['javascript'], scripts: false })).to.equal(true)
		})

		it('removes any address written in UTF-16, listed or not', () => {
			expect(removed(utf16('tel:1'), { schemes: ['tel'] })).to.equal(true)
		})
	})

	describe('with a base', () => {
		it('keeps a relative address after a web base', () => {
			expect(removed('page.pdf', withBase('https://example.example/'))).to.equal(false)
			expect(removed('', withBase('https://example.example/'))).to.equal(false)
			expect(removed('/page.pdf', withBase('https://example.example/'))).to.equal(false)
		})

		// scheme shape tested at the START of the address only: colon later in a path / query is no scheme of its own
		it('keeps a relative address that holds a colon after the start, after a web base: the colon is no scheme', () => {
			expect(removed('page.pdf?next=a:b', withBase('https://example.example/'))).to.equal(false)
			expect(removed('/https://example.example/', withBase('https://example.example/'))).to.equal(false)
			expect(removed('dir/tel:1', withBase('https://example.example/'))).to.equal(false)
		})

		it('removes a relative address after a base that is not on the list', () => {
			expect(removed('page.pdf', withBase('tel:'))).to.equal(true)
			expect(removed('page.pdf', withBase('file:///etc/'))).to.equal(true)
			expect(removed('page.pdf', withBase('javascript:'))).to.equal(true)
			expect(removed('page.pdf', withBase('/relative/'))).to.equal(true)
			expect(removed('page.pdf', withBase(''))).to.equal(true)
		})

		it('SECURITY: removes an address that a base makes a script, a file or a share, however the pieces are cut', () => {
			expect(removed(':alert(1)', withBase('javascript'))).to.equal(true)
			expect(removed('alert(1)', withBase('javascript:'))).to.equal(true)
			expect(removed('le:///etc/passwd', withBase('fi'))).to.equal(true)
			expect(removed('e:///etc/passwd', withBase('fil'))).to.equal(true)
			expect(removed('//attacker/share', withBase('file:'))).to.equal(true)
		})

		it('reads a scheme the base and the address make together, so the pieces of an allowed one stay', () => {
			expect(removed('://example.example/', withBase('https'))).to.equal(false)
			expect(removed(':example.example', withBase('mailto'))).to.equal(false)
			expect(removed('ps://example.example/', withBase('htt'))).to.equal(true)
			expect(removed('//example.example/', withBase('https:'))).to.equal(true)
		})

		it('does not put the base in front of an address that has a scheme of its own', () => {
			expect(removed('https://example.example/', withBase('javascript:'))).to.equal(false)
			expect(removed('mailto:someone@example.example', withBase('file:///etc/'))).to.equal(false)
			expect(removed('tel:1', withBase('https://example.example/'))).to.equal(true)
			expect(removed('tps://example.example/', withBase('ht'))).to.equal(true)
		})

		it('SECURITY: reads an address with no scheme of its own, in upper case or after a space, as the base makes it', () => {
			expect(removed('HTTPS://example.example/', withBase('javascript:'))).to.equal(true)
			expect(removed(' https://example.example/', withBase('javascript:'))).to.equal(true)
			expect(removed('TEL:1', withBase('https://example.example/'))).to.equal(true)
			expect(removed('FILE://attacker/share', withBase('https://example.example/'))).to.equal(true)
			expect(removed('HTTPS://example.example/', withBase('https://example.example/'))).to.equal(false)
		})

		it('SECURITY: never lets a base turn an address that starts with two separators into a web address', () => {
			expect(removed('//attacker/share', withBase('https://example.example/'))).to.equal(true)
			expect(removed('\\\\attacker\\share', withBase('https://example.example/'))).to.equal(true)
			expect(removed('/\\attacker/share', withBase('https://example.example/'))).to.equal(true)
			expect(removed('\\/attacker/share', withBase('https://example.example/'))).to.equal(true)
			expect(removed('/attacker/share', withBase('https://example.example/'))).to.equal(false)
			expect(removed('\\attacker\\share', withBase('https://example.example/'))).to.equal(false)
		})

		it('reads a base that is a name', () => {
			expect(removed('page.pdf', { base: doc.newName('https://example.example/') })).to.equal(false)
			expect(removed(':alert(1)', { base: doc.newName('javascript') })).to.equal(true)
		})

		it('takes no base from a value that is not a string or a name', () => {
			expect(removed('page.pdf', { base: doc.newInteger(1) })).to.equal(true)
			expect(removed('https://example.example/', { base: doc.newInteger(1) })).to.equal(false)
		})

		it('reads a base in UTF-16 as no web base: the bytes of it do not make one', () => {
			expect(removed('page.pdf', { base: utf16('https://example.example/') })).to.equal(true)
		})
	})

	describe('with the list of the caller', () => {
		it('keeps an address of a scheme that is listed, and removes the ones that are not', () => {
			expect(removed('tel:+1234567', { schemes: ['tel'] })).to.equal(false)
			expect(removed('https://example.example/', { schemes: ['tel'] })).to.equal(true)
			expect(removed('mailto:someone@example.example', { schemes: ['tel', 'mailto'] })).to.equal(false)
		})

		it('removes every address with an empty list', () => {
			expect(removed('https://example.example/', { schemes: [] })).to.equal(true)
			expect(removed('page.pdf', { schemes: [], ...withBase('https://example.example/') })).to.equal(true)
		})

		it('reads a scheme that has digits, plus signs, dots or minus signs, which the base never joins', () => {
			const schemes = ['https', 'x-app+v2.1']
			const web = withBase('https://example.example/')

			expect(removed('x-app+v2.1:open', { schemes })).to.equal(false)
			expect(removed('X-APP+V2.1:open', { schemes })).to.equal(false)
			expect(removed('x-app+v2.1:open', { schemes, ...web })).to.equal(false)
			expect(removed('y-app+v2.1:open', { schemes, ...web })).to.equal(true)
			expect(removed('open', { schemes: ['x-app+v2.1'], ...withBase('x-app+v2.1:') })).to.equal(false)
			// base is web, list is not → joined address is not on it
			expect(removed('x-app+v2.1:open', { schemes: ['x-app+v2.1'], ...web })).to.equal(true)
		})

		it('keeps the schemes that are listed after a base that is one of them', () => {
			expect(removed('page.pdf', { schemes: ['tel'], ...withBase('tel:') })).to.equal(false)
			expect(removed('page.pdf', { schemes: ['file'], ...withBase('file:///srv/') })).to.equal(false)
			expect(removed('page.pdf', { schemes: ['file'], ...withBase('https://example.example/') })).to.equal(true)
		})

		it('keeps a script address that is listed, when javaScript is not removed', () => {
			const schemes = ['javascript']

			expect(removed('javascript:alert(1)', { schemes, scripts: false })).to.equal(false)
			expect(removed(' JAVASCRIPT:alert(1)', { schemes, scripts: false })).to.equal(false)
			expect(removed(':alert(1)', { schemes, scripts: false, ...withBase('javascript') })).to.equal(false)
			expect(removed('https://example.example/', { schemes, scripts: false })).to.equal(true)
		})

		it('SECURITY: removes a script address that is listed, when javaScript is removed', () => {
			const schemes = ['javascript', 'https']

			expect(removed('javascript:alert(1)', { schemes })).to.equal(true)
			expect(removed(' JAVA\tSCRIPT:alert(1)', { schemes })).to.equal(true)
			expect(removed(':alert(1)', { schemes, ...withBase('javascript') })).to.equal(true)
			expect(removed('https://example.example/', { schemes })).to.equal(false)
		})

		it('removes a script address that is not listed, whether javaScript is removed or not', () => {
			expect(removed('javascript:alert(1)', { scripts: true })).to.equal(true)
			expect(removed('javascript:alert(1)', { scripts: false })).to.equal(true)
		})

		it('does not take a script address for a web one that has the word in it', () => {
			expect(removed('https://example.example/?u=javascript:alert(1)', { schemes: ['https'] })).to.equal(false)
			expect(removed('xjavascript:alert(1)', { schemes: ['javascript'], scripts: false })).to.equal(true)
		})
	})

	describe('with a string too long to be read', () => {
		const LONG = 64 * 1024 + 1

		it('SECURITY: removes an address that is too long, even when javascript is listed and javaScript is kept', () => {
			expect(removed(`https://${'a'.repeat(LONG)}`)).to.equal(true)
			expect(removed(`https://${'a'.repeat(LONG)}`, { schemes: ['javascript', 'https'], scripts: false })).to.equal(true)
			expect(removed(doc.newName('a'.repeat(LONG)), { schemes: ['javascript'], scripts: false })).to.equal(true)
		})

		it('keeps an address of exactly 64 KiB that is a web address', () => {
			expect(removed(`https://${'a'.repeat(64 * 1024 - 'https://'.length)}`)).to.equal(false)
		})

		it('SECURITY: removes an address with no scheme of its own after a base that is too long, javascript listed or not', () => {
			const base = text(`https://${'a'.repeat(LONG)}`)

			expect(removed('page.pdf', { base })).to.equal(true)
			expect(removed('page.pdf', { base, schemes: ['javascript'], scripts: false })).to.equal(true)
			expect(removed('https://example.example/', { base })).to.equal(false)
		})
	})

	// 1 read of each string for both questions (script + scheme list) → not 2
	describe('with the reads counted', () => {
		const recorded = () => {
			const weights: number[] = []
			const count: TCount = (weight = 1) => {
				weights.push(weight)
			}
			return { weights, count }
		}

		it('reads the base once, and each address once, whatever the number of questions', () => {
			const { weights, count } = recorded()
			const base = text('x'.repeat(640))
			const uri = text(`https://${'a'.repeat(120)}`)
			const asByteString = sinon.spy(uri, 'asByteString')
			const asString = sinon.spy(uri, 'asString')
			const check = createUriRemovalCheck(base, count, WEB, true)
			expect(weights).to.deep.equal([10])

			check(uri)

			expect(weights).to.deep.equal([10, 2])
			expect(asByteString.callCount).to.equal(1)
			expect(asString.callCount).to.equal(1)
		})

		it('answers the same for an address that is an indirect object, and reads it once for each object number', () => {
			const { weights, count } = recorded()
			const shared = doc.addObject(text(`https://${'a'.repeat(120)}`))
			const check = createUriRemovalCheck(noBase, count, WEB, true)

			const answers = [check(shared), check(shared), check(shared)]

			expect(answers).to.deep.equal([false, false, false])
			expect(weights).to.deep.equal([0, 2])
		})

		it('reads an address that is written inside its action each time it is asked for', () => {
			const { weights, count } = recorded()
			const check = createUriRemovalCheck(noBase, count, WEB, true)

			check(text(`https://${'a'.repeat(120)}`))
			check(text(`https://${'a'.repeat(120)}`))

			expect(weights).to.deep.equal([0, 2, 2])
		})

		it('throws what the counter throws, at the read that takes the file over the limit, and builds nothing from the string', () => {
			const refuse: TCount = () => {
				throw new Error('The PDF holds too many values')
			}

			expect(() => createUriRemovalCheck(text('x'.repeat(64)), refuse, WEB, true)).to.throw('The PDF holds too many values')
		})
	})
})
