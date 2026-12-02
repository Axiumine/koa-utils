/**
 * Tests for private/lib/logIndexFailures.mts
 *
 * Mongoose swallow index build failure at start → only trace = model events. `index-single-done` once per index, own error.
 * Here: plain `EventEmitter` stand in for model, `console.error` stubbed.
 * - built index (err null) → silent
 * - failed index → one `console.error` line: label, key, declared options, code + codeName, fixed hint per code
 * - SECURITY: error message never logged (E11000 text name the duplicate login address)
 * - 2 failures → 2 lines (model `index` event carry first only)
 */
import { logIndexFailures } from '@private/lib/logIndexFailures.mjs'
import { expect } from 'chai'
import { EventEmitter } from 'node:events'
import sinon from 'sinon'

const KEY = { 'login.email': 1 }
const OPTIONS = { unique: true }
const TAIL = 'The application keeps running without this index until the cause is removed and it restarts.'

describe('private/lib/logIndexFailures', () => {
	let model: EventEmitter
	let consoleError: sinon.SinonStub

	beforeEach(() => {
		model = new EventEmitter()
		consoleError = sinon.stub(console, 'error')
		logIndexFailures(model as never, 'UserBase')
	})

	afterEach(() => sinon.restore())

	const failure = (code: unknown, codeName: unknown, message = 'refused') => Object.assign(new Error(message), { code, codeName })

	it('listens to index-single-done on the model, once', () => {
		expect(model.listenerCount('index-single-done')).to.equal(1)
		expect(model.eventNames()).to.deep.equal(['index-single-done'])
	})

	it('a built index (error null) is not reported', () => {
		model.emit('index-single-done', null, KEY, OPTIONS, 'login.email_1')

		expect(consoleError.called).to.equal(false)
	})

	it('duplicate values (11000 DuplicateKey): one line with the model, key, options, code and the way out', () => {
		model.emit('index-single-done', failure(11000, 'DuplicateKey'), KEY, OPTIONS)

		expect(consoleError.args).to.deep.equal([
			[
				'[koa-utils] UserBase: the index {"login.email":1} {"unique":true} was not built (DuplicateKey 11000): ' +
					'rows already hold the same value for this key: remove the duplicates, then restart. ' +
					TAIL
			]
		])
	})

	// 85 + 86 = 2 different causes → 2 different hints. Same text for both = reader drop wrong index
	for (const [code, codeName, hint] of [
		[85, 'IndexOptionsConflict', 'an index with this key and these options already exists under another name'],
		[86, 'IndexKeySpecsConflict', 'an index with this name already exists with another key or other options']
	] as const) {
		it(`an index already there (${code} ${codeName}): says what it is and to drop it`, () => {
			model.emit('index-single-done', failure(code, codeName), { 'account.email.newEmailTmp': 1 }, { sparse: true })

			expect(consoleError.args).to.deep.equal([
				[
					`[koa-utils] UserBase: the index {"account.email.newEmailTmp":1} {"sparse":true} was not built (${codeName} ${code}): ` +
						`${hint}: drop it, then restart. ` +
						TAIL
				]
			])
		})
	}

	it('any other code: the server refused the build, code and name still shown', () => {
		model.emit('index-single-done', failure(13, 'Unauthorized'), KEY, OPTIONS)

		expect(consoleError.args).to.deep.equal([
			[`[koa-utils] UserBase: the index {"login.email":1} {"unique":true} was not built (Unauthorized 13): the server refused the build. ${TAIL}`]
		])
	})

	it('a code with no name: "error" and the code', () => {
		model.emit('index-single-done', failure(13, undefined), KEY, OPTIONS)

		expect(String(consoleError.firstCall.args[0])).to.contain('was not built (error 13)')
	})

	it('an error with no numeric code: says so, still one line with the generic hint', () => {
		for (const err of [new Error('boom'), failure('11000', 'DuplicateKey'), 'boom']) {
			consoleError.resetHistory()
			model.emit('index-single-done', err, KEY, OPTIONS)

			expect(consoleError.args, String(err)).to.deep.equal([
				[`[koa-utils] UserBase: the index {"login.email":1} {"unique":true} was not built (no error code): the server refused the build. ${TAIL}`]
			])
		}
	})

	it('the label of the model is the one given', () => {
		const other = new EventEmitter()
		logIndexFailures(other as never, 'UserAdminKoaUtils')

		other.emit('index-single-done', failure(11000, 'DuplicateKey'), KEY, OPTIONS)

		expect(String(consoleError.firstCall.args[0])).to.contain('[koa-utils] UserAdminKoaUtils: the index')
	})

	// the server text of E11000 names the duplicate value: the login address of a user
	it('SECURITY: the error message never reaches the log', () => {
		const message = 'E11000 duplicate key error collection: db.user index: login.email_1 dup key: { login.email: "ann@secret.example" }'

		model.emit('index-single-done', failure(11000, 'DuplicateKey', message), KEY, OPTIONS)

		expect(String(consoleError.firstCall.args[0])).to.not.contain('ann@secret.example')
		expect(String(consoleError.firstCall.args[0])).to.not.contain('E11000')
	})

	it('every failed index gets its own line, not only the first (the model index event carries one error)', () => {
		model.emit('index-single-done', failure(11000, 'DuplicateKey'), KEY, OPTIONS)
		model.emit('index-single-done', null, { x: 1 }, {}, 'x_1')
		model.emit('index-single-done', failure(86, 'IndexKeySpecsConflict'), { 'account.email.newEmailTmp': 1 }, { sparse: true })

		expect(consoleError.callCount).to.equal(2)
		expect(String(consoleError.firstCall.args[0])).to.contain('{"login.email":1}')
		expect(String(consoleError.secondCall.args[0])).to.contain('{"account.email.newEmailTmp":1}')
	})
})
