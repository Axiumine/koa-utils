import { IVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import sinon from 'sinon'

/** 6 required methods as stubs → mailer from before the 3 optional notices. */
export interface IFakeLegacyVerifyEmailMailer extends IVerifyEmailMailer {
	emailAlreadyValid: sinon.SinonStub
	wrongHash: sinon.SinonStub
	tooMuchVerifyRequests: sinon.SinonStub
	hashReqTooOld: sinon.SinonStub
	accountDisabled: sinon.SinonStub
	sendWelcome: sinon.SinonStub
}

/** Every method of {@link IVerifyEmailMailer}, as sinon stubs. */
export interface IFakeVerifyEmailMailer extends IFakeLegacyVerifyEmailMailer {
	registrationPending: sinon.SinonStub
	wrongHashNotice: sinon.SinonStub
	emailChangeRequestTooOld: sinon.SinonStub
}

/**
 * 6 required methods only, stubs resolve `undefined`. No `registrationPending`, no `wrongHashNotice`, no `emailChangeRequestTooOld`.
 * Drive caller with it → proves fallback to older method.
 */
export const fakeLegacyVerifyEmailMailer = (): IFakeLegacyVerifyEmailMailer => ({
	emailAlreadyValid: sinon.stub().resolves(),
	wrongHash: sinon.stub().resolves(),
	tooMuchVerifyRequests: sinon.stub().resolves(),
	hashReqTooOld: sinon.stub().resolves(),
	accountDisabled: sinon.stub().resolves(),
	sendWelcome: sinon.stub().resolves()
})

/**
 * All 9 methods stubs, resolve `undefined`.
 *
 * Prefer this over stubbing `SocketLabsLib.prototype`. The prototype route reach whatever the guard's
 * module-level default binding is, and that binding is debounced per address + template for the whole
 * process → two specs asserting a send to the same address are order-dependent, and the second to run
 * see no send at all. An injected fake carry no window, no shared state.
 */
export const fakeVerifyEmailMailer = (): IFakeVerifyEmailMailer => ({
	...fakeLegacyVerifyEmailMailer(),
	registrationPending: sinon.stub().resolves(),
	wrongHashNotice: sinon.stub().resolves(),
	emailChangeRequestTooOld: sinon.stub().resolves()
})
