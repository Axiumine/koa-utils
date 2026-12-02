/**
 * Tests for private/lib/access/db/updatePasswordDb.mts
 *
 * Default export is a fn literally named `updatePassword` (file name ≠ export name).
 *
 * Chain: updatePassword(session, _id, password)
 * → hash(password, SALT_ROUNDS) (real @node-rs/bcrypt call — `hash` is a captured named binding, not
 * stubbable via sinon, same constraint documented in test/graphQL/schema/mutations/updatePassword.spec.mts)
 *   → UserBase.updateOne({ _id }, { $set: { 'login.password': hashVal, 'account.email.valid': true } }, { session, runValidators: true })
 *
 * 1 branch: `paths.valid` defined → same `$set` also verify address (reset link prove inbox as activation link). `undefined` → write nothing.
 * Only `paths.valid` ever added: never activation hash, `requestTimes`, `dateLastReq` (2-hash invariant).
 */
import updatePassword, { createUpdatePasswordDb } from '@private/lib/access/db/updatePasswordDb.mjs'
import { DEFAULT_RESET_PWD_PATHS, type TAccessModel } from '@lib/access/accessPaths.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { compareHashAsync } from '@lib/hash.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'

// ---------------------------------------------------------------------------

describe('updatePasswordDb (default export: updatePassword)', () => {
	let updateOneStub: sinon.SinonStub

	beforeEach(() => {
		updateOneStub = sinon.stub(UserBase, 'updateOne').resolves({ acknowledged: true, modifiedCount: 1 } as never)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('hashes the password with real bcrypt and updates login.password with session + runValidators', async function () {
		this.timeout(20000)

		const session = { id: 'fake-session' } as never
		const _id = new Types.ObjectId()

		await updatePassword(session, _id, 'newpassword1')

		expect(updateOneStub.calledOnce).to.equal(true)
		const [filter, update, options] = updateOneStub.firstCall.args

		expect(filter).to.deep.equal({ _id })
		expect(options).to.deep.equal({ session, runValidators: true })

		const hashVal = update.$set['login.password']
		expect(hashVal).to.be.a('string').and.not.equal('newpassword1')

		// Prove a genuine bcrypt hash of the supplied password, not a stub or passthrough.
		const matches = await compareHashAsync('newpassword1', hashVal)
		expect(matches).to.equal(true)

		// same atomic write verify address: exactly these 2 keys, nothing of activation slot
		expect(Object.keys(update)).to.deep.equal(['$set'])
		expect(Object.keys(update.$set)).to.deep.equal(['login.password', 'account.email.valid'])
		expect(update.$set['account.email.valid']).to.equal(true)
	})

	it('resolves with the result of UserBase.updateOne', async function () {
		this.timeout(20000)

		const session = {} as never
		const _id = new Types.ObjectId()

		const result = await updatePassword(session, _id, 'anotherpassword2')

		expect(result).to.deep.equal({ acknowledged: true, modifiedCount: 1 })
	})
})

describe('createUpdatePasswordDb: the valid path', () => {
	// fake model: only `updateOne` read back. Plain object stand in for Model → cast, deliberate.
	function fakeModel() {
		const updateOne = sinon.stub().resolves({ acknowledged: true, modifiedCount: 1 })
		return { model: { updateOne } as unknown as TAccessModel, updateOne }
	}

	const write = async (paths: Parameters<typeof createUpdatePasswordDb>[1]) => {
		const { model, updateOne } = fakeModel()
		await createUpdatePasswordDb(model, paths)({} as never, new Types.ObjectId(), 'whatever-password-1')
		return updateOne.firstCall.args[1] as { $set: Record<string, unknown> }
	}

	it('a custom valid path is set to true in the same $set as the password', async function () {
		this.timeout(20000)

		const update = await write({ ...DEFAULT_RESET_PWD_PATHS, password: 'pwd', valid: 'state.verified' })

		expect(Object.keys(update.$set)).to.deep.equal(['pwd', 'state.verified'])
		expect(update.$set['state.verified']).to.equal(true)
	})

	it('valid: undefined writes nothing but the password', async function () {
		this.timeout(20000)

		const update = await write({ ...DEFAULT_RESET_PWD_PATHS, password: 'pwd', valid: undefined })

		expect(Object.keys(update.$set)).to.deep.equal(['pwd'])
	})

	it('a paths map with no valid key at all writes nothing but the password', async function () {
		this.timeout(20000)

		const { valid: _omitted, ...withoutValid } = DEFAULT_RESET_PWD_PATHS
		const update = await write(withoutValid)

		expect(Object.keys(update.$set)).to.deep.equal(['login.password'])
	})

	it('SECURITY: never writes the activation slots, whatever the layout', async function () {
		this.timeout(20000)

		const update = await write({ ...DEFAULT_RESET_PWD_PATHS })

		for (const slot of ['account.email.hash', 'account.email.requestTimes', 'account.email.dateLastReq']) {
			expect(update.$set, slot).to.not.have.property(slot)
		}
		// no `$unset` / `$inc` either: this writer only `$set`s
		expect(Object.keys(update)).to.deep.equal(['$set'])
	})
})
