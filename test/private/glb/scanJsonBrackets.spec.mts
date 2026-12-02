import { scanJsonBrackets } from '@private/glb/scanJsonBrackets.mjs'
import { expect } from 'chai'

// every bracket seen, in order; never stop
const brackets = (text: string): string => {
	const seen: string[] = []
	scanJsonBrackets(text, (bracket) => {
		seen.push(bracket)
		return false
	})
	return seen.join('')
}

describe('private/glb/scanJsonBrackets', () => {
	it('visits [ { ] } in written order', () => {
		expect(brackets('{"a":[1,{"b":[]}],"c":{}}')).to.equal('{[{[]}]{}}')
	})

	it('no bracket, empty text, bare value → no visit', () => {
		for (const text of ['', '1', 'true', '"x"', '   ', 'null']) {
			expect(brackets(text), text).to.equal('')
		}
	})

	it('brackets inside a string are text', () => {
		expect(brackets('["[[{{]]}}"]')).to.equal('[]')
		expect(brackets('{"[":"{","}":"]"}')).to.equal('{}')
	})

	it('escaped quote does not end the string, escaped backslash does not escape the quote after it', () => {
		// string = a"[[ ; still inside after the escaped quote
		expect(brackets('["a\\"[[", 1]')).to.equal('[]')
		// string = a\ ; quote closes → [ after it is real
		expect(brackets('["a\\\\", [1]]')).to.equal('[[]]')
		expect(brackets('["a\\\\\\"[[", 1]')).to.equal('[]')
	})

	it('char after any backslash is skipped, not only a quote', () => {
		expect(brackets('["\\n[[", 1]')).to.equal('[]')
		expect(brackets('["\\u005b[[", 1]')).to.equal('[]')
	})

	it('a char that is not a backslash does not escape the next one', () => {
		expect(brackets('["ab", [1]]')).to.equal('[[]]')
	})

	it('a string that never closes hides the rest', () => {
		expect(brackets('["abc[[[[')).to.equal('[')
	})

	it('stops at the first visit that answers true, and calls it no more', () => {
		const seen: string[] = []
		scanJsonBrackets('[[[[]]]]', (bracket) => {
			seen.push(bracket)
			return seen.length === 3
		})
		expect(seen).to.deep.equal(['[', '[', '['])
	})

	it('a visit that answers false never stops the walk, also on the last bracket', () => {
		let calls = 0
		scanJsonBrackets('[{}]', () => {
			calls++
			return false
		})
		expect(calls).to.equal(4)
	})

	it('a million brackets: no recursion, no stack growth', () => {
		let calls = 0
		scanJsonBrackets('['.repeat(1_000_000), () => {
			calls++
			return false
		})
		expect(calls).to.equal(1_000_000)
	})
})
