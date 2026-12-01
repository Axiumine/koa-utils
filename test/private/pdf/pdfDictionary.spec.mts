// pdfDictionary: clearDictionary empties, visitDictionaries walk dicts inside an object. Every entry read → `count` called once. Removal of a key → `count` with weight ceil(entries / 64).
import { clearDictionary, visitDictionaries } from '@private/pdf/pdfDictionary.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import type { PDFObject } from 'mupdf'
import sinon from 'sinon'

describe('pdfDictionary', () => {
	const doc = new mupdf.PDFDocument()

	afterEach(() => {
		sinon.restore()
	})

	describe('clearDictionary', () => {
		const full = (entries: number) => {
			const dictionary = doc.newDictionary()
			for (let at = 0; at < entries; at++) dictionary.put(`K${at}`, at)
			return dictionary
		}
		const sizeOf = (dictionary: PDFObject) => {
			let size = 0
			dictionary.forEach(() => {
				size++
			})
			return size
		}

		it('removes every entry, and calls count once for each read and once for each removal', () => {
			const dictionary = doc.newDictionary()
			dictionary.put('A', 1)
			dictionary.put('B', doc.newString('two'))
			dictionary.put('C', doc.newDictionary())
			const count = sinon.spy()

			clearDictionary(dictionary, count)

			expect(count.callCount).to.equal(6)
			expect(sizeOf(dictionary)).to.equal(0)
		})

		it('calls count for no entry of an empty dictionary', () => {
			const count = sinon.spy()

			clearDictionary(doc.newDictionary(), count)

			expect(count.callCount).to.equal(0)
		})

		// 1 key removed = MuPDF search + move of the entries left → steps ∝ entries. Weight = ceil(entries / 64), so n keys cost ~ n² / 64
		const weights: [number, number][] = [
			[1, 1],
			[3, 1],
			[64, 1],
			[65, 2],
			[128, 2],
			[129, 3],
			[640, 10]
		]
		for (const [entries, weight] of weights) {
			it(`weighs each removal ${weight} in a dictionary of ${entries} entries, and each read 1`, () => {
				const calls: (number | undefined)[] = []

				clearDictionary(full(entries), (given) => {
					calls.push(given)
				})

				expect(calls.slice(0, entries)).to.deep.equal(Array<undefined>(entries).fill(undefined))
				expect(calls.slice(entries)).to.deep.equal(Array<number>(entries).fill(weight))
			})
		}

		it('counts a removal before it is made: the entries are all there at the first one, one fewer at each next', () => {
			const dictionary = full(4)
			const left: number[] = []
			let calls = 0

			clearDictionary(dictionary, () => {
				calls++
				if (calls > 4) left.push(sizeOf(dictionary))
			})

			expect(left).to.deep.equal([4, 3, 2, 1])
		})

		it('lets a count that throws at a read stop it before any entry is removed', () => {
			const dictionary = doc.newDictionary()
			dictionary.put('A', 1)

			expect(() => {
				clearDictionary(dictionary, () => {
					throw new Error('over')
				})
			}).to.throw('over')

			expect(dictionary.get('A').asNumber()).to.equal(1)
		})

		it('SECURITY: lets a count that throws at a removal stop it there, with the entries that are left', () => {
			const dictionary = full(5)
			let removals = 0

			expect(() => {
				clearDictionary(dictionary, (weight) => {
					if (weight === undefined) return
					removals++
					if (removals === 3) throw new Error('over')
				})
			}).to.throw('over')

			expect(sizeOf(dictionary)).to.equal(3)
		})
	})

	describe('visitDictionaries', () => {
		// one root dict: scalar, nested dict, array of [scalar, dict], indirect → 8 entries read in all, 3 dicts visited
		const tree = () => {
			const root = doc.newDictionary()
			root.put('Name', doc.newName('X'))
			const inner = doc.newDictionary()
			inner.put('Deep', 1)
			root.put('Inner', inner)
			const array = doc.newArray()
			array.push(2)
			const second = doc.newDictionary()
			second.put('Third', 3)
			array.push(second)
			root.put('List', array)
			root.put('Ref', doc.addObject({ Never: 'visited' }))
			return root
		}

		const keysOf = (dictionary: PDFObject) => {
			const keys: string[] = []
			dictionary.forEach((_value, key) => keys.push(String(key)))
			return keys.sort().join(',')
		}

		it('calls visit on the root and on every dictionary written inside it, not on what a reference points at', () => {
			const visited: PDFObject[] = []

			visitDictionaries(
				tree(),
				(dictionary) => visited.push(dictionary),
				() => undefined
			)

			expect(visited.map(keysOf)).to.have.members(['Inner,List,Name,Ref', 'Deep', 'Third'])
		})

		it('calls visit on a root that is an array only for the dictionaries in it', () => {
			const array = doc.newArray()
			array.push(doc.newDictionary())
			array.push(1)
			const visit = sinon.spy()

			visitDictionaries(array, visit, () => undefined)

			expect(visit.callCount).to.equal(1)
		})

		it('calls count once for each entry of each dictionary and array it reads', () => {
			const count = sinon.spy()

			visitDictionaries(tree(), () => undefined, count)

			// root 4 + Inner 1 + List 2 + second dict 1
			expect(count.callCount).to.equal(8)
		})

		it('calls visit before it counts the entries of the dictionary', () => {
			const root = doc.newDictionary()
			root.put('A', 1)
			const order: string[] = []

			visitDictionaries(
				root,
				() => order.push('visit'),
				() => order.push('count')
			)

			expect(order).to.deep.equal(['visit', 'count'])
		})

		it('reads nothing of a scalar: forEach runs for the root and the containers only', () => {
			const array = doc.newArray()
			for (let at = 0; at < 50; at++) array.push(at)
			array.push(doc.newName('N'))
			array.push(doc.newString('S'))
			array.push(doc.newArray())
			const forEach = sinon.spy(mupdf.PDFObject.prototype, 'forEach')

			visitDictionaries(array, () => undefined, () => undefined)

			// root array + the empty array in it
			expect(forEach.callCount).to.equal(2)
		})

		it('stops at the first count that throws, with the rest unread', () => {
			const seen = sinon.spy()

			expect(() => {
				let counted = 0
				visitDictionaries(tree(), seen, () => {
					counted++
					if (counted === 2) throw new Error('over')
				})
			}).to.throw('over')

			expect(seen.callCount).to.equal(1)
		})
	})
})
