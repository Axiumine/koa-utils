import { parseGlbJson } from '@private/glb/parseGlbJson.mjs'
import { expect } from 'chai'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

// count bound out of the way → every older case reads as before. Count cases pass their own
const MANY = 1_000_000_000
const parse = (text: string, maxObjects: number = MANY) => parseGlbJson(bytes(text), maxObjects)

describe('private/glb/parseGlbJson', () => {
	it('returns the parsed object', () => {
		expect(parse('{"asset":{"version":"2.0"}}')).to.deep.equal({
			json: { asset: { version: '2.0' } },
			reasons: []
		})
	})

	it('accepts the trailing space padding GLB uses', () => {
		expect(parse('{"a":1}   ').json).to.deep.equal({ a: 1 })
	})

	it('rejects bytes that are not UTF-8', () => {
		const result = parseGlbJson(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), MANY)
		expect(result.json).to.equal(null)
		expect(result.reasons).to.deep.equal([{ code: 'JSON_INVALID', message: 'the JSON chunk is not valid UTF-8 JSON' }])
	})

	it('rejects a byte that is not UTF-8 even when the JSON around it is fine (no silent U+FFFD)', () => {
		const result = parseGlbJson(new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]), MANY)
		expect(result.json).to.equal(null)
		expect(result.reasons.map((reason) => reason.code)).to.deep.equal(['JSON_INVALID'])
	})

	it('rejects a syntax error and an empty chunk', () => {
		for (const text of ['{"a":', '', 'not json', '{"a":1,}']) {
			const result = parse(text)
			expect(result.json, text).to.equal(null)
			expect(result.reasons[0]?.message, text).to.equal('the JSON chunk is not valid UTF-8 JSON')
		}
	})

	describe('SECURITY: nesting is bounded before the text is parsed', () => {
		// validator recurses on arrays → ~8000 levels = stack overflow outside any try. Bound 64, root = level 1
		const TOO_DEEP = { code: 'JSON_INVALID', message: 'the JSON chunk is nested deeper than 64 levels' }
		// `{"extras":[[...]]}` with `levels` levels in all
		const nested = (levels: number): string => `{"extras":${'['.repeat(levels - 1)}${']'.repeat(levels - 1)}}`

		it('64 levels pass, 65 are refused', () => {
			expect(parse(nested(64)).json).to.not.equal(null)
			const result = parse(nested(65))
			expect(result.json).to.equal(null)
			expect(result.reasons).to.deep.equal([TOO_DEEP])
		})

		it('20000 and 1000000 levels are refused, with the same reason', () => {
			for (const levels of [20_000, 1_000_000]) {
				expect(parse(nested(levels)).reasons, String(levels)).to.deep.equal([TOO_DEEP])
			}
		})

		it('nested objects count too', () => {
			const objects = (levels: number): string => '{"a":'.repeat(levels) + '1' + '}'.repeat(levels)
			expect(parse(objects(64)).json).to.not.equal(null)
			expect(parse(objects(65)).reasons).to.deep.equal([TOO_DEEP])
		})

		it('brackets in a string and escaped quotes are text, not levels', () => {
			const text = `{"extras":"${'['.repeat(500)}\\"${'{'.repeat(500)}"}`
			expect(parse(text).json).to.deep.equal({ extras: `${'['.repeat(500)}"${'{'.repeat(500)}` })
		})

		it('is measured on the text: deep text that is no JSON is refused as too deep, the check runs before the parser', () => {
			expect(parse('['.repeat(100)).reasons).to.deep.equal([TOO_DEEP])
		})

		it('bytes that are not UTF-8 stay the UTF-8 reason, before the depth is looked at', () => {
			const deep = new TextEncoder().encode('['.repeat(100))
			const result = parseGlbJson(new Uint8Array([...deep, 0xff]), MANY)
			expect(result.reasons).to.deep.equal([{ code: 'JSON_INVALID', message: 'the JSON chunk is not valid UTF-8 JSON' }])
		})
	})

	describe('SECURITY: the number of arrays and objects is bounded before the text is parsed', () => {
		// 1.39M empty items in 4 MiB JSON → Node 24 thread: V8 fatal OOM exit 134. Count on text, parse never runs
		const reasonFor = (value: number, max: number) => [
			{
				code: 'LIMIT_EXCEEDED',
				limit: 'maxJsonObjects',
				message: `objects and arrays in the JSON chunk: ${value} is over the limit maxJsonObjects = ${max}`
			}
		]
		// root + list + n items
		const flat = (items: number): string => `{"samplers":[${'{},'.repeat(items - 1)}{}]}`

		it('exactly the limit passes, one more is refused with the name of the limit', () => {
			expect(parse(flat(8), 10).json).to.not.equal(null)
			const result = parse(flat(9), 10)
			expect(result.json).to.equal(null)
			expect(result.reasons).to.deep.equal(reasonFor(11, 10))
		})

		it('every [ and { counts, at any depth: arrays of numbers too', () => {
			expect(parse('{"a":[[1],[2],[3]]}', 5).json).to.not.equal(null)
			expect(parse('{"a":[[1],[2],[3]]}', 4).reasons).to.deep.equal(reasonFor(5, 4))
		})

		it('brackets inside a string do not count', () => {
			expect(parse(`{"a":"${'{'.repeat(50)}"}`, 1).json).to.not.equal(null)
		})

		it('1 390 000 empty items: refused from the text, in about one pass', () => {
			const result = parse(flat(1_390_000), 100_000)
			expect(result.json).to.equal(null)
			expect(result.reasons).to.deep.equal(reasonFor(1_390_002, 100_000))
		})

		it('depth is judged before the count: a deep chain that is also over the count stays the depth reason', () => {
			expect(parse('['.repeat(100), 10).reasons).to.deep.equal([
				{ code: 'JSON_INVALID', message: 'the JSON chunk is nested deeper than 64 levels' }
			])
		})

		it('count is judged before the parse: text that is no JSON but over the count is the count reason', () => {
			expect(parse('{{{{{{', 3).reasons).to.deep.equal(reasonFor(6, 3))
		})

		it('under the count, text that is no JSON stays the syntax reason', () => {
			expect(parse('{{{{{{', 100).reasons).to.deep.equal([
				{ code: 'JSON_INVALID', message: 'the JSON chunk is not valid UTF-8 JSON' }
			])
		})
	})

	describe('SECURITY: a number outside the range of a double is refused', () => {
		// JSON.parse('1e400') = Infinity → validator throws `Infinity.toInt()` outside any try → host process ends
		const OUT_OF_RANGE = { code: 'JSON_INVALID', message: 'the JSON chunk holds a number outside the range of a double' }

		it('1e400, -1e400 and a 1 followed by 400 zeros, at any place in the object', () => {
			const texts = [
				'{"a":1e400}',
				'{"a":-1e400}',
				`{"a":1${'0'.repeat(400)}}`,
				'{"a":[0,-1e400]}',
				'{"a":{"b":[{"c":1e400}]}}',
				'{"a":1,"b":"x","c":null,"d":true,"e":[],"f":{},"g":2e999}'
			]
			for (const text of texts) {
				const result = parse(text)
				expect(result.json, text).to.equal(null)
				expect(result.reasons, text).to.deep.equal([OUT_OF_RANGE])
			}
		})

		it('the largest finite double, an underflow to 0 and -0 are numbers, not refusals', () => {
			expect(parse('{"a":1.7976931348623157e308,"b":-1.7976931348623157e308}').reasons).to.deep.equal([])
			expect(parse('{"a":1e-400}').json).to.deep.equal({ a: 0 })
			expect(parse('{"a":-0}').reasons).to.deep.equal([])
		})

		it('a root that is no object keeps the not-an-object reason: 1e400 alone', () => {
			expect(parse('1e400').reasons).to.deep.equal([
				{ code: 'JSON_INVALID', message: 'the JSON chunk does not hold one JSON object' }
			])
		})

		it('a wide array of finite numbers passes, one with a bad number at its end is refused', () => {
			const wide = (last: string): string => `{"a":[${'0,'.repeat(1_000_000)}${last}]}`
			expect(parse(wide('0')).json).to.not.equal(null)
			expect(parse(wide('1e400')).reasons).to.deep.equal([OUT_OF_RANGE])
		})
	})

	it('rejects JSON that is not one object', () => {
		for (const text of ['[]', '[{"a":1}]', 'null', '"text"', '5', 'true']) {
			const result = parse(text)
			expect(result.json, text).to.equal(null)
			expect(result.reasons, text).to.deep.equal([
				{ code: 'JSON_INVALID', message: 'the JSON chunk does not hold one JSON object' }
			])
		}
	})
})
