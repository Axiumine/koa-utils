import { validateKhronos } from '@private/glb/validateKhronos.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { buildGlb, patchGlbJson, skinnedGlb } from '../../helpers/glbFixtures.mjs'

type IValidate = NonNullable<Parameters<typeof validateKhronos>[1]>
type IMessage = { code: string; message: string; severity: number; pointer?: string }

const fake =
	(numErrors: number, messages: IMessage[], truncated = false): IValidate =>
	() =>
		Promise.resolve({ issues: { numErrors, messages, truncated } })

const TRUNCATED_REASON = {
	code: 'VALIDATOR_ERROR',
	message: 'the glTF Validator stopped at 20000 issues and did not check the whole file'
}

// n extra top-level keys → n validator warnings (UNEXPECTED_PROPERTY), 1 line each
const padded = (glb: Uint8Array, keys: number, mutate: (json: Record<string, any>) => void = () => undefined): Uint8Array =>
	patchGlbJson(glb, (json) => {
		for (let index = 0; index < keys; index++) json[`x${index}`] = 0
		mutate(json)
	})

const WRONG_MIN = (json: Record<string, any>): void => {
	json['accessors'][0].min = [5, 5, 5]
}

describe('private/glb/validateKhronos', () => {
	it('a valid file has no reasons', async () => {
		expect(await validateKhronos(await buildGlb())).to.deep.equal([])
	})

	it('a real error of the validator becomes VALIDATOR_ERROR with code, text and pointer', async () => {
		const glb = patchGlbJson(await buildGlb(), (json) => {
			json['accessors'][0].count = 2_000_000_000
		})
		const reasons = await validateKhronos(glb)
		expect(reasons.length).to.be.greaterThan(0)
		const first = reasons[0]
		expect(first?.code).to.equal('VALIDATOR_ERROR')
		expect(first?.pointer).to.equal('/accessors/0')
		expect(first?.message).to.match(/^ACCESSOR_TOO_LONG: /)
	})

	it('warnings, infos and hints never reject', async () => {
		const messages = [1, 2, 3].map((severity) => ({ code: 'X', message: 'm', severity }))
		expect(await validateKhronos(new Uint8Array(), fake(0, messages))).to.deep.equal([])
	})

	it('only errors are kept from a mixed report', async () => {
		const messages: IMessage[] = [
			{ code: 'WARN', message: 'w', severity: 1, pointer: '/a' },
			{ code: 'ERR', message: 'e', severity: 0, pointer: '/b' }
		]
		expect(await validateKhronos(new Uint8Array(), fake(1, messages))).to.deep.equal([
			{ code: 'VALIDATOR_ERROR', message: 'ERR: e', pointer: '/b' }
		])
	})

	it('an error without a pointer has no pointer key', async () => {
		const reasons = await validateKhronos(new Uint8Array(), fake(1, [{ code: 'ERR', message: 'e', severity: 0 }]))
		expect(reasons).to.deep.equal([{ code: 'VALIDATOR_ERROR', message: 'ERR: e' }])
		expect(reasons[0]).to.not.have.property('pointer')
	})

	it('keeps at most 20 errors', async () => {
		const messages = Array.from({ length: 30 }, (_, index) => ({ code: `E${index}`, message: 'm', severity: 0 }))
		const reasons = await validateKhronos(new Uint8Array(), fake(30, messages))
		expect(reasons).to.have.length(20)
		expect(reasons[0]?.message).to.equal('E0: m')
		expect(reasons[19]?.message).to.equal('E19: m')
	})

	it('errors counted but cut off before they were listed still reject', async () => {
		expect(await validateKhronos(new Uint8Array(), fake(3, []))).to.deep.equal([
			{ code: 'VALIDATOR_ERROR', message: 'the glTF Validator reported 3 errors' }
		])
		const infos = [{ code: 'I', message: 'm', severity: 2 }]
		expect((await validateKhronos(new Uint8Array(), fake(2, infos)))[0]?.message).to.equal(
			'the glTF Validator reported 2 errors'
		)
	})

	it('a listed error is not repeated as a count', async () => {
		expect(await validateKhronos(new Uint8Array(), fake(5, [{ code: 'E', message: 'm', severity: 0 }]))).to.have.length(1)
	})

	it('asks the validator for at most 20000 messages', async () => {
		let seen: unknown
		const spy: IValidate = (_bytes, options) => {
			seen = options
			return Promise.resolve({ issues: { numErrors: 0, messages: [], truncated: false } })
		}
		await validateKhronos(new Uint8Array(), spy)
		expect(seen).to.deep.equal({ maxIssues: 20_000 })
	})

	describe('SECURITY: a report the validator cut short is never a pass', () => {
		const warning = (code: string): IMessage => ({ code, message: `${code} text`, severity: 1 })
		const report = (numErrors: number, messages: IMessage[], truncated = false) => ({
			issues: { numErrors, messages, truncated }
		})
		// stub: 1st call → 1st report, 2nd call → 2nd report. Options of each call → stub.firstCall / secondCall args
		const scripted = (first: ReturnType<typeof report>, second: ReturnType<typeof report> = first) => {
			const stub = sinon.stub<Parameters<IValidate>, ReturnType<IValidate>>()
			stub.onFirstCall().resolves(first)
			stub.onSecondCall().resolves(second)
			return stub
		}

		it('truncated without an error in it is refused as VALIDATOR_ERROR', async () => {
			expect(await validateKhronos(new Uint8Array(), fake(0, [warning('W')], true))).to.deep.equal([TRUNCATED_REASON])
			expect(await validateKhronos(new Uint8Array(), fake(0, [], true))).to.deep.equal([TRUNCATED_REASON])
		})

		it('a report that is not truncated and has no error passes, with one run only', async () => {
			const stub = scripted(report(0, [warning('W')], false))
			expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([])
			expect(stub.callCount).to.equal(1)
		})

		it('truncated with a listed error gives the error, not the truncation, with one run only', async () => {
			const error = { code: 'ERR', message: 'e', severity: 0, pointer: '/b' }
			const stub = scripted(report(1, [error], true))
			expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([
				{ code: 'VALIDATOR_ERROR', message: 'ERR: e', pointer: '/b' }
			])
			expect(stub.callCount).to.equal(1)
		})

		it('truncated with an error that was counted but not listed gives the count, not the truncation', async () => {
			const stub = scripted(report(4, [], true))
			expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([
				{ code: 'VALIDATOR_ERROR', message: 'the glTF Validator reported 4 errors' }
			])
			expect(stub.callCount).to.equal(1)
		})

		describe('a list that is full is a cut-short report, whatever the truncated flag says', () => {
			// fake w/o flag, like validator version lacking it. Cast: report type has `truncated` required
			const noFlag =
				(count: number): IValidate =>
				() =>
					Promise.resolve({ issues: { numErrors: 0, messages: Array.from({ length: count }, () => warning('W')) } } as never)

			it('20000 messages and no flag: refused', async () => {
				expect(await validateKhronos(new Uint8Array(), noFlag(20_000))).to.deep.equal([TRUNCATED_REASON])
			})

			it('19999 messages and no flag: passes', async () => {
				expect(await validateKhronos(new Uint8Array(), noFlag(19_999))).to.deep.equal([])
			})

			it('20000 messages with truncated false is looked at again too', async () => {
				const full = Array.from({ length: 20_000 }, () => warning('W'))
				const stub = scripted(report(0, full, false), report(0, [], false))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([])
				expect(stub.callCount).to.equal(2)
			})
		})

		describe('a cut-short report is looked at again with the codes that filled it ignored', () => {
			const flood = [warning('A'), warning('B'), warning('A'), warning('C'), warning('B')]

			it('the 2nd run asks for the same limit and each code of the 1st report once, in order', async () => {
				const stub = scripted(report(0, flood, true), report(0, [], false))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([])
				expect(stub.callCount).to.equal(2)
				expect(stub.firstCall.args[1]).to.deep.equal({ maxIssues: 20_000 })
				expect(stub.secondCall.args[1]).to.deep.equal({ maxIssues: 20_000, ignoredIssues: ['A', 'B', 'C'] })
			})

			it('the 2nd run gets the same bytes', async () => {
				const stub = scripted(report(0, flood, true), report(0, [], false))
				const glb = new Uint8Array([1, 2, 3])
				await validateKhronos(glb, stub)
				expect(stub.firstCall.args[0]).to.equal(glb)
				expect(stub.secondCall.args[0]).to.equal(glb)
			})

			it('complete 2nd report without an error: passes', async () => {
				const stub = scripted(report(0, flood, true), report(0, [warning('D')], false))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([])
			})

			it('an error that only the 2nd report lists is given as VALIDATOR_ERROR', async () => {
				const error = { code: 'ERR', message: 'e', severity: 0, pointer: '/late' }
				const stub = scripted(report(0, flood, true), report(1, [error], false))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([
					{ code: 'VALIDATOR_ERROR', message: 'ERR: e', pointer: '/late' }
				])
			})

			it('an error that the 2nd report only counts is given as the count', async () => {
				const stub = scripted(report(0, flood, true), report(2, [], false))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([
					{ code: 'VALIDATOR_ERROR', message: 'the glTF Validator reported 2 errors' }
				])
			})

			it('an error in a 2nd report that is cut short again is the error, not the truncation', async () => {
				const error = { code: 'ERR', message: 'e', severity: 0 }
				const stub = scripted(report(0, flood, true), report(1, [error], true))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([{ code: 'VALIDATOR_ERROR', message: 'ERR: e' }])
			})

			it('a 2nd report that is cut short as well is refused: kinds the 1st list did not hold fill it', async () => {
				const stub = scripted(report(0, flood, true), report(0, [warning('D')], true))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([TRUNCATED_REASON])
				expect(stub.callCount).to.equal(2)
			})

			it('a crash of the 2nd run is VALIDATOR_FAILED, not a throw', async () => {
				const stub = sinon.stub<Parameters<IValidate>, ReturnType<IValidate>>()
				stub.onFirstCall().resolves(report(0, flood, true))
				stub.onSecondCall().rejects(new Error('boom'))
				expect(await validateKhronos(new Uint8Array(), stub)).to.deep.equal([
					{ code: 'VALIDATOR_FAILED', message: 'the glTF Validator crashed on the file' }
				])
			})
		})

		describe('on real files, the real validator', () => {
			const emptyNodes = async (count: number): Promise<Uint8Array> =>
				patchGlbJson(await buildGlb(), (json) => {
					for (let index = 0; index < count; index++) json['nodes'].push({})
				})

			it('a real file with 150 harmless warnings and no error passes', async () => {
				expect(await validateKhronos(padded(await buildGlb(), 150))).to.deep.equal([])
			})

			it('a real file with an error and 99, 120 or 5000 warnings before it still gives the error', async () => {
				for (const keys of [0, 99, 120, 5000]) {
					const reasons = await validateKhronos(padded(await buildGlb(), keys, WRONG_MIN))
					expect(reasons.length, `${keys} keys`).to.be.greaterThan(0)
					expect(reasons[0]?.code).to.equal('VALIDATOR_ERROR')
					expect(reasons[0]?.message, `${keys} keys`).to.match(/^ACCESSOR_MIN_MISMATCH: /)
				}
			})

			it('a real file with an error behind 20100 warnings gives the error', async () => {
				const reasons = await validateKhronos(padded(await buildGlb(), 20_100, WRONG_MIN))
				expect(reasons.length).to.be.greaterThan(0)
				expect(reasons[0]?.message).to.match(/^ACCESSOR_MIN_MISMATCH: /)
			})

			it('a real file with 20100 harmless warnings of one kind and no error passes: read to its end', async () => {
				expect(await validateKhronos(padded(await buildGlb(), 20_100))).to.deep.equal([])
			})

			it('a skinned mesh with a joint index at zero weight (3 warnings per vertex) passes at 6600, 6801 and 30000 vertices', async () => {
				for (const vertices of [6600, 6801, 30_000]) {
					expect(await validateKhronos(skinnedGlb(vertices)), `${vertices} vertices`).to.deep.equal([])
				}
			})

			it('an error behind 90000 zero-weight warnings is found by the 2nd run, never lost', async () => {
				// 1st run stops at 20000 warnings before last vertex → lists no error
				const reasons = await validateKhronos(skinnedGlb(30_000, true))
				expect(reasons).to.have.length(1)
				expect(reasons[0]?.code).to.equal('VALIDATOR_ERROR')
				expect(reasons[0]?.message).to.match(/^ACCESSOR_WEIGHTS_NON_NORMALIZED: /)
			})

			it('9999 and 10000 empty unused nodes (2 infos each, 20000 messages at the default node limit) pass', async () => {
				for (const count of [9999, 10_000]) {
					expect(await validateKhronos(await emptyNodes(count)), `${count} nodes`).to.deep.equal([])
				}
			})

			it('a 2nd report that still reaches 20000 messages of kinds the 1st list did not hold, and no error: refused as truncated', async () => {
				// 20100 unknown keys fill 1st list → ignored in 2nd run. 10100 empty unused nodes = 20200 infos of 2 kinds,
				// each kind alone under 20000 (10100) → still fill list together. Mix of kinds counts, not one kind
				const glb = padded(await emptyNodes(10_100), 20_100)
				expect(await validateKhronos(glb)).to.deep.equal([TRUNCATED_REASON])
			})
		})
	})

	it('a crash of the validator is VALIDATOR_FAILED, not a throw', async () => {
		const crash: IValidate = () => Promise.reject(new Error('boom'))
		expect(await validateKhronos(new Uint8Array(), crash)).to.deep.equal([
			{ code: 'VALIDATOR_FAILED', message: 'the glTF Validator crashed on the file' }
		])
	})

	describe('a reason the caller edits never reaches another result', () => {
		// reason reaches caller via result.reasons. Edit (request id, translated text) must stay in that one result
		const crash: IValidate = () => Promise.reject(new Error('boom'))

		it('VALIDATOR_FAILED is a new object on every call', async () => {
			const [first] = await validateKhronos(new Uint8Array(), crash)
			expect(first).to.not.equal(undefined)
			if (first === undefined) return
			first.message = 'edited by the first caller'
			first.pointer = '/edited'
			const [second] = await validateKhronos(new Uint8Array(), crash)
			expect(second).to.not.equal(first)
			expect(second).to.deep.equal({ code: 'VALIDATOR_FAILED', message: 'the glTF Validator crashed on the file' })
		})

		it('the cut-short reason is a new object on every call', async () => {
			const cutShort = fake(0, [{ code: 'W', message: 'm', severity: 1 }], true)
			const [first] = await validateKhronos(new Uint8Array(), cutShort)
			expect(first).to.not.equal(undefined)
			if (first === undefined) return
			first.message = 'edited by the first caller'
			first.pointer = '/edited'
			const [second] = await validateKhronos(new Uint8Array(), cutShort)
			expect(second).to.not.equal(first)
			expect(second).to.deep.equal(TRUNCATED_REASON)
		})

		it('a crash of the 2nd run gives its own object too', async () => {
			// calls 0 and 2 = 1st run (cut short), calls 1 and 3 = 2nd run (crash)
			const stub = sinon.stub<Parameters<IValidate>, ReturnType<IValidate>>()
			const cut = { issues: { numErrors: 0, messages: [{ code: 'W', message: 'm', severity: 1 }], truncated: true } }
			stub.onCall(0).resolves(cut)
			stub.onCall(1).rejects(new Error('boom'))
			stub.onCall(2).resolves(cut)
			stub.onCall(3).rejects(new Error('boom'))
			const [first] = await validateKhronos(new Uint8Array(), stub)
			if (first !== undefined) first.message = 'edited'
			const [second] = await validateKhronos(new Uint8Array(), stub)
			expect(second?.message).to.equal('the glTF Validator crashed on the file')
		})
	})
})
