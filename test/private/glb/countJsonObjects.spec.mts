import { countJsonObjects } from '@private/glb/countJsonObjects.mjs'
import { expect } from 'chai'

describe('private/glb/countJsonObjects', () => {
	it('counts every [ and { , closing brackets never', () => {
		expect(countJsonObjects('{}')).to.equal(1)
		expect(countJsonObjects('[]')).to.equal(1)
		expect(countJsonObjects('{"a":[1,{"b":[]}],"c":{}}')).to.equal(5)
		expect(countJsonObjects('[[[[]]]]')).to.equal(4)
	})

	it('flat list of empty items = 1 for the list + 1 each', () => {
		expect(countJsonObjects(`{"samplers":[${'{},'.repeat(999)}{}]}`)).to.equal(1 + 1 + 1000)
	})

	it('no bracket, empty text, bare value → 0', () => {
		for (const text of ['', '1', 'true', '"x"', 'null', '   ']) {
			expect(countJsonObjects(text), text).to.equal(0)
		}
	})

	it('brackets inside a string are text, escaped quote does not end the string', () => {
		expect(countJsonObjects(`["${'['.repeat(100)}${'{'.repeat(100)}"]`)).to.equal(1)
		expect(countJsonObjects('["a\\"[[{{", 1]')).to.equal(1)
		// string = a\ ; quote closes → [ after it is real
		expect(countJsonObjects('["a\\\\", [1]]')).to.equal(2)
	})

	it('text that is not JSON is only a bound: a string that never closes hides the rest', () => {
		expect(countJsonObjects('["abc[[[[')).to.equal(1)
		expect(countJsonObjects(']]]][[')).to.equal(2)
	})

	it('1.39M empty objects (the 4 MiB shape): counted at once, nothing parsed', () => {
		const text = `{"samplers":[${'{},'.repeat(1_390_000)}{}]}`
		// root + list + 1 390 000 items + the last one
		expect(countJsonObjects(text)).to.equal(1_390_003)
	})
})
