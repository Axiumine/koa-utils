import { exceedsJsonDepth } from '@private/glb/exceedsJsonDepth.mjs'
import { expect } from 'chai'

// n levels of arrays, outermost = level 1
const arrays = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels)

describe('private/glb/exceedsJsonDepth', () => {
	it('boundary exact: max levels pass, max + 1 fail', () => {
		expect(exceedsJsonDepth(arrays(64), 64)).to.equal(false)
		expect(exceedsJsonDepth(arrays(65), 64)).to.equal(true)
		expect(exceedsJsonDepth(arrays(1), 1)).to.equal(false)
		expect(exceedsJsonDepth(arrays(2), 1)).to.equal(true)
	})

	it('objects count like arrays, both mixed in one chain', () => {
		const objects = '{"a":'.repeat(3) + '1' + '}'.repeat(3)
		expect(exceedsJsonDepth(objects, 3)).to.equal(false)
		expect(exceedsJsonDepth(objects, 2)).to.equal(true)
		expect(exceedsJsonDepth('{"a":[{"b":[1]}]}', 4)).to.equal(false)
		expect(exceedsJsonDepth('{"a":[{"b":[1]}]}', 3)).to.equal(true)
	})

	it('depth = nesting, not count: siblings and closed levels do not add up', () => {
		expect(exceedsJsonDepth('[[1],[2],[3],[4],[5]]', 2)).to.equal(false)
		expect(exceedsJsonDepth('{"a":{},"b":{},"c":[],"d":[]}', 2)).to.equal(false)
		expect(exceedsJsonDepth(`${arrays(3)},${arrays(3)}`, 3)).to.equal(false)
	})

	it('a closing bracket lowers the depth again, so a level reached twice in a row is not 2 levels', () => {
		expect(exceedsJsonDepth('[[],[]]', 2)).to.equal(false)
		expect(exceedsJsonDepth('[[]]', 1)).to.equal(true)
	})

	it('no brackets, an empty text and a bare value are depth 0', () => {
		for (const text of ['', '1', 'true', '"x"', '   ']) {
			expect(exceedsJsonDepth(text, 0), text).to.equal(false)
		}
		expect(exceedsJsonDepth('[]', 0)).to.equal(true)
	})

	it('brackets inside a string do not count', () => {
		expect(exceedsJsonDepth(`["${'['.repeat(100)}"]`, 1)).to.equal(false)
		expect(exceedsJsonDepth(`{"${'{'.repeat(100)}":"${'['.repeat(100)}"}`, 1)).to.equal(false)
		expect(exceedsJsonDepth('["]]]]", [', 2)).to.equal(false)
	})

	it('an escaped quote does not end the string, an escaped backslash does not escape the quote after it', () => {
		// string = a"[[[ ; escaped quote → still inside, brackets text
		expect(exceedsJsonDepth('["a\\"[[[[", 1]', 1)).to.equal(false)
		// string = a\ ; quote closes → [[[ after it real brackets
		expect(exceedsJsonDepth('["a\\\\", [[[1]]]]', 2)).to.equal(true)
		expect(exceedsJsonDepth('["a\\\\\\"[[[", 1]', 1)).to.equal(false)
	})

	it('the char after any backslash is skipped, not only a quote', () => {
		expect(exceedsJsonDepth('["\\n[[[", 1]', 1)).to.equal(false)
		expect(exceedsJsonDepth('["\\u005b[[[", 1]', 1)).to.equal(false)
	})

	it('a char that is not a backslash does not escape the next one', () => {
		// string = ab ; quote after b closes → real brackets after
		expect(exceedsJsonDepth('["ab", [[1]]]', 2)).to.equal(true)
		expect(exceedsJsonDepth('["a", [[1]]]', 2)).to.equal(true)
	})

	it('a string closes at its quote: brackets after it count again', () => {
		expect(exceedsJsonDepth('{"a":"b","c":[[[1]]]}', 3)).to.equal(true)
		expect(exceedsJsonDepth('{"a":"b","c":[[[1]]]}', 4)).to.equal(false)
	})

	it('a string that never closes hides what follows, and text that is no JSON is only a bound', () => {
		expect(exceedsJsonDepth('["abc[[[[', 1)).to.equal(false)
		expect(exceedsJsonDepth(']]]][[', 1)).to.equal(false)
	})

	it('a million levels: answers at once, no stack, no recursion', () => {
		expect(exceedsJsonDepth('['.repeat(1_000_000), 64)).to.equal(true)
		expect(exceedsJsonDepth('{"a":'.repeat(200_000), 64)).to.equal(true)
	})

	it('a long flat text is read to its end', () => {
		expect(exceedsJsonDepth(`[${'1,'.repeat(1_000_000)}[[1]]]`, 2)).to.equal(true)
		expect(exceedsJsonDepth(`[${'1,'.repeat(1_000_000)}[[1]]]`, 3)).to.equal(false)
	})
})
