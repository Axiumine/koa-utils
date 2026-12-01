// readNameOrString: text of name or string, empty for any other value. `/S (URI)` read like `/S /URI` → rule reading 1 kind only is bypassed. Each name + string counted: 1 unit per 64 bytes. String over 64 bytes = no type, not decoded.
import { readNameOrString } from '@private/pdf/readNameOrString.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import sinon from 'sinon'

describe('readNameOrString', () => {
	const doc = new mupdf.PDFDocument()
	// weights `count` got, in call order
	const counted = () => {
		const weights: (number | undefined)[] = []
		return {
			weights,
			count: (weight?: number) => {
				weights.push(weight)
			}
		}
	}
	// `/S` of catalog, written as `text` in a file → name / string as MuPDF parse it, NUL + escapes included
	const entry = (text: string) =>
		new mupdf.PDFDocument(
			Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /S ${text} >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n`, 'latin1')
		)
			.getTrailer()
			.get('Root', 'S')
	// string of `length` bytes that read as `Widget`: hex, NUL after text → C string end there
	const padded = (length: number) => `<${Buffer.from('Widget').toString('hex')}${'00'.repeat(length - 6)}>`

	afterEach(() => {
		sinon.restore()
	})

	it('reads a name', () => {
		expect(readNameOrString(doc.newName('URI'), counted().count)).to.equal('URI')
	})

	it('reads a string', () => {
		expect(readNameOrString(doc.newString('URI'), counted().count)).to.equal('URI')
	})

	it('reads a name written with hex escapes as the name it stands for', () => {
		expect(readNameOrString(entry('/UR#49'), counted().count)).to.equal('URI')
	})

	it('reads a string written in UTF-16 with its byte order mark as the text it stands for', () => {
		expect(readNameOrString(entry('<FEFF005500520049>'), counted().count)).to.equal('URI')
	})

	it('reads an empty text for anything else: a number, null, a dictionary, an array, a missing entry', () => {
		for (const value of [doc.newInteger(5), doc.newNull(), doc.newDictionary(), doc.newArray(), doc.newDictionary().get('S')]) {
			expect(readNameOrString(value, counted().count)).to.equal('')
		}
	})

	it('reads an empty name and an empty string as empty', () => {
		expect(readNameOrString(doc.newName(''), counted().count)).to.equal('')
		expect(readNameOrString(doc.newString(''), counted().count)).to.equal('')
	})

	it('reads through a reference', () => {
		expect(readNameOrString(doc.addObject(doc.newName('URI')), counted().count)).to.equal('URI')
		expect(readNameOrString(doc.addObject(doc.newString('URI')), counted().count)).to.equal('URI')
	})

	describe('what a read costs', () => {
		it('does not count a type of an ordinary length, under 64 bytes: a name, a string, an empty string', () => {
			for (const value of [doc.newName('URI'), doc.newString('URI'), doc.newString('')]) {
				const { weights, count } = counted()

				readNameOrString(value, count)

				expect(weights).to.deep.equal([])
			}
		})

		it('counts nothing for a value that is neither a name nor a string, an empty name too: the walk counted its entry', () => {
			for (const value of [
				doc.newInteger(5),
				doc.newNull(),
				doc.newDictionary(),
				doc.newArray(),
				doc.newDictionary().get('S'),
				doc.newName('')
			]) {
				const { weights, count } = counted()

				readNameOrString(value, count)

				expect(weights).to.deep.equal([])
			}
		})

		it('counts 1 unit for each 64 bytes of a name, rounded down, and nothing under 64', () => {
			for (const [length, weight] of [
				[63, 0],
				[64, 1],
				[127, 1],
				[128, 2]
			] as const) {
				const { weights, count } = counted()

				readNameOrString(entry(`/${'a'.repeat(length)}`), count)

				expect(weights, `${length} bytes`).to.deep.equal(weight === 0 ? [] : [weight])
			}
		})

		// MuPDF cut a name at 4 095 bytes when it read the file (and warn): the longest name a rule can read → 63 units
		it('counts a name of 4 095 bytes, the longest MuPDF keeps, as 63 units', () => {
			const { weights, count } = counted()
			const name = entry(`/${'a'.repeat(20_000)}`)

			expect(readNameOrString(name, count)).to.have.lengthOf(4095)

			expect(weights).to.deep.equal([63])
		})

		it('counts 1 unit for each 64 bytes of a string, rounded down, once, and nothing under 64', () => {
			for (const [length, weight] of [
				[63, 0],
				[64, 1],
				[65, 1],
				[127, 1],
				[128, 2],
				[4096, 64]
			] as const) {
				const { weights, count } = counted()

				readNameOrString(entry(`(${'a'.repeat(length)})`), count)

				expect(weights, `${length} bytes`).to.deep.equal(weight === 0 ? [] : [weight])
			}
		})

		it('counts a string before it is decoded: a count that throws ends the read with nothing decoded', () => {
			const asString = sinon.spy(mupdf.PDFObject.prototype, 'asString')
			const value = entry(`(${'a'.repeat(10_000)})`)
			asString.resetHistory()

			expect(() => {
				readNameOrString(value, () => {
					throw new Error('too many')
				})
			}).to.throw(Error, 'too many')

			expect(asString.callCount).to.equal(0)
		})

		it('copies a string out of MuPDF once', () => {
			const asByteString = sinon.spy(mupdf.PDFObject.prototype, 'asByteString')
			const value = entry(`(${'a'.repeat(1000)})`)
			asByteString.resetHistory()

			readNameOrString(value, counted().count)

			expect(asByteString.callCount).to.equal(1)
		})
	})

	// longest type `RichMediaExecute` = 16 chars = 34 bytes in UTF-16 with the mark → no type near 64 bytes
	describe('a string of more than 64 bytes', () => {
		it('is read when it is 64 bytes: NUL ends its text, so it reads as the type it starts with', () => {
			expect(readNameOrString(entry(padded(64)), counted().count)).to.equal('Widget')
		})

		it('is no type at 65 bytes, whatever its first bytes say: it reads as empty', () => {
			expect(readNameOrString(entry(padded(65)), counted().count)).to.equal('')
		})

		it('is not decoded: asString is never called for it, and its length is counted', () => {
			const asString = sinon.spy(mupdf.PDFObject.prototype, 'asString')
			const value = entry(`(${'a'.repeat(5000)})`)
			asString.resetHistory()
			const { weights, count } = counted()

			expect(readNameOrString(value, count)).to.equal('')

			expect(asString.callCount).to.equal(0)
			expect(weights).to.deep.equal([78])
		})

		it('is decoded once when it is not longer than 64 bytes', () => {
			const asString = sinon.spy(mupdf.PDFObject.prototype, 'asString')
			const value = entry(padded(64))
			asString.resetHistory()

			readNameOrString(value, counted().count)

			expect(asString.callCount).to.equal(1)
		})
	})
})
