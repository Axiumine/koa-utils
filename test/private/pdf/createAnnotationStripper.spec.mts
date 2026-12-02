// createAnnotationStripper: take removed annots off `/Annots` of a dict. Indirect list cleaned once per object number. `count` = 1 per entry read, + 1 per 4096 entries MuPDF moves for a removal.
import { createAnnotationStripper } from '@private/pdf/createAnnotationStripper.mjs'
import { createValueCounter } from '@private/pdf/createValueCounter.mjs'
import type { TPdfCategory } from '@private/pdf/resolvePdfOptions.mjs'
import { expect } from 'chai'
import * as mupdf from 'mupdf'
import type { PDFObject } from 'mupdf'
import sinon from 'sinon'

describe('createAnnotationStripper', () => {
	const doc = new mupdf.PDFDocument()
	const RECT = [0, 0, 1, 1]
	// 3 entries each: Type, Subtype, Rect
	const annotation = (subtype: string) => doc.addObject({ Type: 'Annot', Subtype: subtype, Rect: RECT })
	const strip = (...categories: TPdfCategory[]) => new Set<TPdfCategory>(categories)
	const holder = (annots: unknown) => {
		const dictionary = doc.newDictionary()
		dictionary.put('Annots', annots as PDFObject)
		return dictionary
	}

	afterEach(() => {
		sinon.restore()
	})

	// weight of each call, in order. Call without weight = 1
	const recorded = () => {
		const weights: number[] = []
		const count = (weight = 1) => {
			weights.push(weight)
		}
		return { weights, count }
	}

	it('counts each entry of the list, each entry of an annotation it empties, and each removal from it', () => {
		const { weights, count } = recorded()
		const list = doc.newArray()
		list.push(annotation('3D'))
		list.push(annotation('Link'))
		list.push(5)

		createAnnotationStripper(strip('multimedia'), count)(holder(list))

		// from the end. 5: read, unlist 0 moved. Link: read, kept. 3D: read, 3 reads + 3 removals of its keys, unlist 1 moved
		expect(weights).to.deep.equal([1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1])
		expect(list.length).to.equal(1)
	})

	it('empties a removed annotation, as well as unlisting it', () => {
		const media = annotation('3D')
		const list = doc.newArray()
		list.push(media)

		createAnnotationStripper(strip('multimedia'), () => undefined)(holder(list))

		expect(list.length).to.equal(0)
		let left = 0
		media.forEach(() => {
			left++
		})
		expect(left).to.equal(0)
	})

	it('keeps an annotation of a category that is not removed', () => {
		const list = doc.newArray()
		list.push(annotation('3D'))

		createAnnotationStripper(strip('annotations'), () => undefined)(holder(list))

		expect(list.length).to.equal(1)
	})

	// subtype read as name or as string (fail-closed hardening, no viewer shown to need it) → `/Subtype (Widget)` fall in 'forms', not in the default 'annotations'
	describe('an annotation whose subtype is a string', () => {
		const written = (subtype: string) => doc.addObject({ Type: 'Annot', Subtype: doc.newString(subtype), Rect: RECT })
		const listed = (subtype: string, ...categories: TPdfCategory[]) => {
			const list = doc.newArray()
			list.push(written(subtype))
			createAnnotationStripper(strip(...categories), () => undefined)(holder(list))
			return list.length
		}

		it('SECURITY: is removed with the category of its subtype, as when it is a name', () => {
			expect(listed('Widget', 'forms')).to.equal(0)
			expect(listed('3D', 'multimedia')).to.equal(0)
			expect(listed('FileAttachment', 'embeddedFiles')).to.equal(0)
			expect(listed('Text', 'annotations')).to.equal(0)
		})

		it('SECURITY: is not removed with the category of the others', () => {
			expect(listed('Widget', 'annotations')).to.equal(1)
			expect(listed('3D', 'forms')).to.equal(1)
			expect(listed('Text', 'forms')).to.equal(1)
		})

		it('keeps a link, as when its subtype is a name', () => {
			expect(listed('Link', 'forms', 'multimedia', 'embeddedFiles', 'annotations')).to.equal(1)
		})
	})

	it('reads nothing of a dictionary with no list, or with something that is not one', () => {
		const count = sinon.spy()
		const stripper = createAnnotationStripper(strip('multimedia', 'annotations'), count)

		stripper(doc.newDictionary())
		stripper(holder(5))
		stripper(holder(doc.newName('Annots')))

		expect(count.callCount).to.equal(0)
	})

	describe('a list that is an indirect object', () => {
		const links = () => doc.addObject([annotation('Link'), annotation('Link')])
		// obj whose body is only a reference → other number, same list
		const alias = (target: PDFObject) => {
			const object = doc.addObject(doc.newNull())
			object.writeObject(target)
			return object
		}

		it('is cleaned once for all the dictionaries that point at its number', () => {
			const count = sinon.spy()
			const stripper = createAnnotationStripper(strip('multimedia'), count)
			const list = links()

			stripper(holder(list))
			stripper(holder(list))
			stripper(holder(list))

			expect(count.callCount).to.equal(2)
		})

		it('is cleaned again for an object that holds only a reference to it: another number', () => {
			const count = sinon.spy()
			const stripper = createAnnotationStripper(strip('multimedia'), count)
			const list = links()

			stripper(holder(alias(list)))
			stripper(holder(alias(list)))

			expect(count.callCount).to.equal(4)
		})

		it('is cleaned for each number alone', () => {
			const count = sinon.spy()
			const stripper = createAnnotationStripper(strip('multimedia'), count)

			stripper(holder(links()))
			stripper(holder(links()))

			expect(count.callCount).to.equal(4)
		})

		it('is cleaned again by a new function: one for each walk', () => {
			const count = sinon.spy()
			const list = links()

			createAnnotationStripper(strip('multimedia'), count)(holder(list))
			createAnnotationStripper(strip('multimedia'), count)(holder(list))

			expect(count.callCount).to.equal(4)
		})

		it('has its removed annotations taken off whichever dictionary meets it first', () => {
			const list = doc.addObject([annotation('3D'), annotation('Link')])
			const stripper = createAnnotationStripper(strip('multimedia'), () => undefined)

			stripper(holder(list))
			stripper(holder(list))

			expect(list.length).to.equal(1)
		})
	})

	it('cleans a list written inside each dictionary every time: nothing shares it', () => {
		const count = sinon.spy()
		const stripper = createAnnotationStripper(strip('multimedia'), count)
		const direct = () => {
			const list = doc.newArray()
			list.push(annotation('Link'))
			return list
		}

		stripper(holder(direct()))
		stripper(holder(direct()))

		expect(count.callCount).to.equal(2)
	})

	// MuPDF moves every entry after the removed one → time of a list of N with N kept at its end = N² moves. Charge: ceil(moved / 4096)
	describe('the entries MuPDF moves when it takes an annotation off a list', () => {
		const link = annotation('Link')
		// removed 3D annotation at index `before`, `after` kept links behind it. Loop from the end → calls: `after` reads of links,
		// 1 read of the 3D, 3 reads + 3 removals of its keys, then its unlisting (index after + 7), then reads of the `before` links
		const unlistWeight = (before: number, after: number) => {
			const { weights, count } = recorded()
			const list = doc.newArray()
			for (let at = 0; at < before; at++) list.push(link)
			list.push(annotation('3D'))
			for (let at = 0; at < after; at++) list.push(link)

			createAnnotationStripper(strip('multimedia'), count)(holder(list))

			expect(list.length).to.equal(before + after)
			return weights[after + 7]
		}

		const moved: [number, number][] = [
			[0, 0],
			[1, 1],
			[4095, 1],
			[4096, 1],
			[4097, 2],
			[8192, 2],
			[8193, 3]
		]
		for (const [after, weight] of moved) {
			it(`charges ${weight} for ${after} entries behind the annotation`, () => {
				expect(unlistWeight(0, after)).to.equal(weight)
			})
		}

		// the entries before it are not moved: only the ones after count, wherever it sits
		it('counts the entries after the annotation, not the ones before it', () => {
			expect(unlistWeight(10, 4090)).to.equal(1)
			expect(unlistWeight(4090, 10)).to.equal(1)
			expect(unlistWeight(5000, 0)).to.equal(0)
			expect(unlistWeight(10, 4096)).to.equal(1)
			expect(unlistWeight(10, 4097)).to.equal(2)
		})

		it('charges an entry that is not a dictionary the same way', () => {
			const { weights, count } = recorded()
			const list = doc.newArray()
			list.push(5)
			for (let at = 0; at < 4097; at++) list.push(link)

			createAnnotationStripper(strip('multimedia'), count)(holder(list))

			// 4097 reads of kept links, 1 read of the 5, then its unlisting
			expect(weights).to.have.length(4097 + 1 + 1)
			expect(weights.at(-1)).to.equal(2)
			expect(list.length).to.equal(4097)
		})

		it('SECURITY: refuses a list of dead entries in front of kept ones after a few removals, not after all of them', () => {
			// 60 000 names, then 60 000 links: each removal moves the 60 000 links behind it, 15 units. Limit 500 000 values
			const limit = createValueCounter(0)
			const list = doc.newArray()
			for (let at = 0; at < 60_000; at++) list.push(doc.newName('N'))
			for (let at = 0; at < 60_000; at++) list.push(link)
			const remove = sinon.spy(mupdf.PDFObject.prototype, 'delete')

			expect(() => {
				createAnnotationStripper(strip('multimedia'), limit)(holder(list))
			}).to.throw('The PDF holds too many values')

			// 440 000 values left after the reads of the links, 16 for each removal → about 27 000 removals. Not 60 000
			expect(remove.callCount).to.be.within(1, 59_000)
		})
	})

	it('lets a count that throws stop the clean', () => {
		const list = doc.newArray()
		list.push(annotation('3D'))

		expect(() => {
			createAnnotationStripper(strip('multimedia'), () => {
				throw new Error('over')
			})(holder(list))
		}).to.throw('over')

		expect(list.length).to.equal(1)
	})
})
