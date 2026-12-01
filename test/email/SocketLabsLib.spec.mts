import { SocketLabsLib } from '../../dist/email/SocketLabsLib.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import * as Sentry from '@sentry/node'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expectGraphQLErrorAsync } from '../helpers/assertGraphQLError.mjs'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Replace the private SocketLabsClient instance on a SocketLabsLib object */
function injectClient(lib: SocketLabsLib, sendStub: sinon.SinonStub) {
	;(lib as unknown as { client: { send: sinon.SinonStub } }).client = { send: sendStub }
}

function makeSendStub(resolveWith: unknown = true) {
	return sinon.stub().resolves(resolveWith)
}

function makeSendStubReject(err: Error) {
	return sinon.stub().rejects(err)
}

/** Read back the BasicMessage handed to client.send() — subject/textBody/htmlBody as built */
function sentMessage(sendStub: sinon.SinonStub) {
	const [msg] = sendStub.firstCall.args
	return msg as { subject: string; textBody: string; htmlBody: string }
}

// ---------------------------------------------------------------------------
// Env setup — minimal values → constructor not blow up
// ---------------------------------------------------------------------------

const ORIG_ENV: Record<string, string | undefined> = {}
const ENV_KEYS = [
	'SOCKETLABS_SERVER_ID',
	'SOCKETLABS_SERVER_APIKEY',
	'PLATFORM_NAME',
	'APP_DOMAIN',
	'EMAIL_FROM',
	'DEV_TEAM_EMAIL',
]

before(() => {
	for (const k of ENV_KEYS) {
		ORIG_ENV[k] = process.env[k]
	}
	process.env['SOCKETLABS_SERVER_ID'] = '1234'
	process.env['SOCKETLABS_SERVER_APIKEY'] = 'test-api-key'
	process.env['PLATFORM_NAME'] = 'TestPlatform'
	process.env['APP_DOMAIN'] = 'https://test.example.com'
	process.env['EMAIL_FROM'] = 'no-reply@test.example.com'
	process.env['DEV_TEAM_EMAIL'] = 'dev@test.example.com'
})

after(() => {
	for (const k of ENV_KEYS) {
		if (ORIG_ENV[k] === undefined) {
			delete process.env[k]
		} else {
			process.env[k] = ORIG_ENV[k]
		}
	}
})

// ---------------------------------------------------------------------------
// Constructor / header injection
// ---------------------------------------------------------------------------

describe('SocketLabsLib — constructor', () => {
	it('uses provided htmlHeader1, htmlHeader2, htmlFooter when non-empty', () => {
		const lib = new SocketLabsLib('<h1>', '</h1>', '<footer/>')
		// Construction succeed + methods callable
		expect(lib).to.be.instanceOf(SocketLabsLib)
	})

	it('falls back to built-in headers when all args are empty strings (default)', () => {
		const lib = new SocketLabsLib()
		expect(lib).to.be.instanceOf(SocketLabsLib)
	})
})

// ---------------------------------------------------------------------------
// sendEmailVerify
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendEmailVerify', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('calls client.send once and returns true on success', async () => {
		const result = await lib.sendEmailVerify('user@example.com', 'abc123')
		expect(sendStub.calledOnce).to.equal(true)
		expect(result).to.equal(true)
	})

	it('passes encoded email in the link body', async () => {
		await lib.sendEmailVerify('user+tag@example.com', 'hash1', 'Alice')
		const { textBody, htmlBody } = sentMessage(sendStub)
		expect(sendStub.calledOnce).to.equal(true)
		expect(textBody).to.contain('https://test.example.com/check/verify-email/user+tag@example.com/hash1')
		expect(htmlBody).to.contain('user+tag@example.com/hash1')
	})

	it('handles empty name (default parameter)', async () => {
		const result = await lib.sendEmailVerify('a@b.com', 'h')
		expect(result).to.equal(true)
	})

	it('includes name in body when name is provided', async () => {
		const result = await lib.sendEmailVerify('a@b.com', 'h', 'Giovanni')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects (Sentry path)', async () => {
		sendStub = makeSendStubReject(new Error('network error'))
		injectClient(lib, sendStub)
		const result = await lib.sendEmailVerify('a@b.com', 'h')
		expect(result).to.equal(false)
	})

	it('builds the link on the given linkBase and linkPath when both are supplied', async () => {
		await lib.sendEmailVerify('u@example.com', 'h9', '', 'https://customer.example.com', '/check/verify-email-user')
		const { textBody, htmlBody } = sentMessage(sendStub)
		// Whole point of the 2 params: 1 process, 2 audiences, 2 domains. APP_DOMAIN must not appear.
		expect(textBody).to.contain('https://customer.example.com/check/verify-email-user/u@example.com/h9')
		expect(htmlBody).to.contain('https://customer.example.com/check/verify-email-user/u@example.com/h9')
		expect(textBody).to.not.contain('https://test.example.com')
	})

	it('normalises a trailing slash on linkBase and a missing leading slash on linkPath', async () => {
		await lib.sendEmailVerify('u@example.com', 'h9', '', 'https://customer.example.com//', 'check/verify-email-user')
		const { textBody } = sentMessage(sendStub)
		// Caller give config, not pre-joined URL → `//check` + `example.comcheck` both normalised, no throw.
		expect(textBody).to.contain('https://customer.example.com/check/verify-email-user/u@example.com/h9')
	})

	it('keeps the APP_DOMAIN link when only linkBase is defaulted', async () => {
		await lib.sendEmailVerify('u@example.com', 'h9', '', undefined, '/check/verify-email-user')
		const { textBody } = sentMessage(sendStub)
		// `undefined` trigger default param → this.linkBase. Pin it: every pre-5.8.0 caller rely on it.
		expect(textBody).to.contain('https://test.example.com/check/verify-email-user/u@example.com/h9')
	})

	// signUp activation link. `#` cut link at fragment → route got `a` only, account never activate. Spec here pin send method use `confirmationLink`: signUp spec stub this method, messageParts spec not see it.
	for (const email of ['a#b@example.com', 'a?b@example.com', 'a/b@example.com']) {
		it(`keeps the address ${email} in one path segment of the verification link`, async () => {
			await lib.sendEmailVerify(email, 'hashXYZ')
			const { textBody, htmlBody } = sentMessage(sendStub)
			const link = /copying this link (\S+) into your browser/.exec(textBody)?.[1] ?? ''
			const url = new URL(link)
			const segments = url.pathname.split('/')

			expect(segments).to.have.length(5)
			expect(segments.slice(0, 3)).to.deep.equal(['', 'check', 'verify-email'])
			expect(decodeURIComponent(segments[3] ?? '')).to.equal(email)
			expect(segments[4]).to.equal('hashXYZ')
			expect(url.search).to.equal('')
			expect(url.hash).to.equal('')
			expect(htmlBody).to.contain(link)
		})
	}
})

// ---------------------------------------------------------------------------
// sendEmailChangeVerify
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendEmailChangeVerify', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.sendEmailChangeVerify('u@x.com', 'hashXYZ')
		expect(result).to.equal(true)
		expect(sendStub.calledOnce).to.equal(true)
	})

	it('handles name parameter', async () => {
		const result = await lib.sendEmailChangeVerify('u@x.com', 'hashXYZ', 'Bob')
		expect(result).to.equal(true)
	})

	it('builds an html body free of leftover concatenation syntax', async () => {
		await lib.sendEmailChangeVerify('u@x.com', 'hashXYZ', 'Bob')
		const { htmlBody } = sentMessage(sendStub)
		expect(htmlBody).to.not.contain(`" +`)
		expect(htmlBody).to.contain('You can confirm the registration by visiting this link')
		expect(htmlBody).to.contain('/check/verify-change-email/u@x.com/hashXYZ')
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendEmailChangeVerify('u@x.com', 'hashXYZ')
		expect(result).to.equal(false)
	})

	// `#` cut the link at the fragment, `?` moved the rest into the query, `/` added path segments → route never matched
	for (const email of ['a#b@example.com', 'a/b@example.com', 'a?b@example.com', 'a#b/c?d@example.com']) {
		it(`keeps the address ${email} in one path segment of the link`, async () => {
			await lib.sendEmailChangeVerify(email, 'hashXYZ')
			const { textBody, htmlBody } = sentMessage(sendStub)
			const link = /copying this link (\S+) into your browser/.exec(textBody)?.[1] ?? ''
			const url = new URL(link)

			expect(url.pathname.split('/')).to.have.length(5)
			expect(url.pathname.split('/').slice(0, 3)).to.deep.equal(['', 'check', 'verify-change-email'])
			expect(decodeURIComponent(url.pathname.split('/')[3] ?? '')).to.equal(email)
			expect(url.pathname.split('/')[4]).to.equal('hashXYZ')
			expect(url.search).to.equal('')
			expect(url.hash).to.equal('')
			expect(htmlBody).to.contain(link)
		})
	}

	it('writes # ? / of the address as %23 %3F %2F and leaves @ and + as they are', async () => {
		await lib.sendEmailChangeVerify('a#b?c/d+e@example.com', 'hashXYZ')
		expect(sentMessage(sendStub).textBody).to.contain(
			'https://test.example.com/check/verify-change-email/a%23b%3Fc%2Fd+e@example.com/hashXYZ into'
		)
	})
})

// ---------------------------------------------------------------------------
// sendWelcome
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendWelcome', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.sendWelcome('w@x.com')
		expect(result).to.equal(true)
		expect(sendStub.calledOnce).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendWelcome('w@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// accountDisabled
// ---------------------------------------------------------------------------

describe('SocketLabsLib — accountDisabled', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.accountDisabled('d@x.com')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.accountDisabled('d@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// accountBanned
// ---------------------------------------------------------------------------

describe('SocketLabsLib — accountBanned', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.accountBanned('b@x.com')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.accountBanned('b@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// alertDevTeam
// ---------------------------------------------------------------------------

describe('SocketLabsLib — alertDevTeam', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.alertDevTeam('something crashed')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.alertDevTeam('oh no')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// wrongHash
// ---------------------------------------------------------------------------

describe('SocketLabsLib — wrongHash', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('throws InternalError when times > 5', async () => {
		await expectGraphQLErrorAsync(
			() => lib.wrongHash('u@x.com', 6),
			500,
			'Internal Server Error'
		)
	})

	it('sends email and returns true when times <= 5', async () => {
		const result = await lib.wrongHash('u@x.com', 3)
		expect(result).to.equal(true)
		expect(sendStub.calledOnce).to.equal(true)
	})

	it('handles times = 0 (5 remaining)', async () => {
		const result = await lib.wrongHash('u@x.com', 0)
		expect(result).to.equal(true)
	})

	it('handles times = 5 (0 remaining, boundary)', async () => {
		const result = await lib.wrongHash('u@x.com', 5)
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.wrongHash('u@x.com', 2)
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// wrongHashNotice, registrationPending, emailChangeRequestTooOld
// ---------------------------------------------------------------------------

describe('SocketLabsLib — wrongHashNotice, registrationPending and emailChangeRequestTooOld', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('wrongHashNotice sends one mail and returns true, whatever the strike (no count to refuse)', async () => {
		expect(await lib.wrongHashNotice('u@x.com')).to.equal(true)
		expect(sendStub.calledOnce).to.equal(true)
	})

	it('registrationPending sends one mail and returns true', async () => {
		expect(await lib.registrationPending('p@x.com')).to.equal(true)
		expect(sendStub.calledOnce).to.equal(true)
	})

	it('emailChangeRequestTooOld sends one mail and returns true', async () => {
		expect(await lib.emailChangeRequestTooOld('c@x.com')).to.equal(true)
		expect(sendStub.calledOnce).to.equal(true)
	})

	it('all three return false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)

		expect(await lib.wrongHashNotice('u@x.com')).to.equal(false)
		expect(await lib.registrationPending('p@x.com')).to.equal(false)
		expect(await lib.emailChangeRequestTooOld('c@x.com')).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// tooMuchVerifyRequests
// ---------------------------------------------------------------------------

describe('SocketLabsLib — tooMuchVerifyRequests', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.tooMuchVerifyRequests('t@x.com')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.tooMuchVerifyRequests('t@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// hashReqTooOld
// ---------------------------------------------------------------------------

describe('SocketLabsLib — hashReqTooOld', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.hashReqTooOld('h@x.com')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.hashReqTooOld('h@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// emailAlreadyValid
// ---------------------------------------------------------------------------

describe('SocketLabsLib — emailAlreadyValid', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.emailAlreadyValid('e@x.com')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.emailAlreadyValid('e@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// sendSubscriptionEmail
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendSubscriptionEmail', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.sendSubscriptionEmail('s@x.com', '123456')
		expect(result).to.equal(true)
	})

	it('builds the subject and activation url without stray punctuation', async () => {
		await lib.sendSubscriptionEmail('s@x.com', '123456')
		const { subject, textBody } = sentMessage(sendStub)
		expect(subject).to.equal('Activate your TestPlatform account')
		expect(textBody).to.contain('https://test.example.com/x/emailVerify')
		expect(textBody).to.not.contain(`.com'/`)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendSubscriptionEmail('s@x.com', '123456')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// sendResetPwdConfirmation
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendResetPwdConfirmation', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success without name', async () => {
		const result = await lib.sendResetPwdConfirmation('r@x.com')
		expect(result).to.equal(true)
	})

	it('returns true on success with name', async () => {
		const result = await lib.sendResetPwdConfirmation('r@x.com', 'Carlo')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendResetPwdConfirmation('r@x.com')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// sendResetPwdConfirmationHash
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendResetPwdConfirmationHash', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.sendResetPwdConfirmationHash('r@x.com', 'Luca', 'hash999')
		expect(result).to.equal(true)
	})

	it('brands the subject with platformName and reuses it in the html header', async () => {
		await lib.sendResetPwdConfirmationHash('r@x.com', 'Luca', 'hash999')
		const { subject, htmlBody } = sentMessage(sendStub)
		expect(subject).to.equal('Password change confirmation for TestPlatform')
		expect(htmlBody).to.contain('<title>Password change confirmation for TestPlatform</title>')
		expect(htmlBody).to.not.contain('YourCompany')
	})

	it('returns false when sendEmail reports failure via the inner rejection handler', async () => {
		// sendEmail resolve false when send() reject — the inner error handler swallow it
		sendStub = makeSendStubReject(new Error('internal'))
		injectClient(lib, sendStub)
		const result = await lib.sendResetPwdConfirmationHash('r@x.com', 'Mario', 'hash1')
		expect(result).to.equal(false)
	})

	/** reset anchor href as browser sees it: HTML entities undone */
	function resetHref(htmlBody: string) {
		const raw = /href='([^']*index\.php[^']*)'/.exec(htmlBody)?.[1] ?? ''
		return raw.replaceAll('&#39;', "'").replaceAll('&amp;', '&')
	}

	// `+` read as space, `&` cut the value, `#` cut the link → reset page got another address
	for (const email of ['john+tag@gmail.com', "o'brien&co@example.com", 'a#b@example.com', 'a=b@example.com', 'a?b/c@example.com']) {
		it(`delivers the address ${email} unchanged to a query parser`, async () => {
			await lib.sendResetPwdConfirmationHash(email, 'Luca', 'hash999')
			const url = new URL(resetHref(sentMessage(sendStub).htmlBody))

			expect(url.searchParams.get('email')).to.equal(email)
			expect(url.searchParams.get('q')).to.equal('reset')
			expect(url.searchParams.get('hash')).to.equal('hash999')
			expect(url.hash).to.equal('')
		})
	}

	it('delivers a hash with reserved characters unchanged to a query parser', async () => {
		await lib.sendResetPwdConfirmationHash('r@x.com', 'Luca', 'a&b=c#d+e/f')
		const url = new URL(resetHref(sentMessage(sendStub).htmlBody))

		expect(url.searchParams.get('hash')).to.equal('a&b=c#d+e/f')
		expect(url.searchParams.get('email')).to.equal('r@x.com')
	})

	it('writes + as %2B and keeps @ literal in the query value', async () => {
		await lib.sendResetPwdConfirmationHash('john+tag@gmail.com', 'Luca', 'hash999')
		expect(resetHref(sentMessage(sendStub).htmlBody)).to.equal(
			'https://test.example.com/index.php?q=reset&hash=hash999&email=john%2Btag@gmail.com'
		)
	})

	it('keeps the link of an ordinary address and hash as it was', async () => {
		await lib.sendResetPwdConfirmationHash('first.last-1@sub.example.com', 'Luca', 'AbC123xyz')
		expect(resetHref(sentMessage(sendStub).htmlBody)).to.equal(
			'https://test.example.com/index.php?q=reset&hash=AbC123xyz&email=first.last-1@sub.example.com'
		)
	})

	it('returns false when sendEmail throws synchronously (catch branch, Sentry path)', async () => {
		// send() throw synchronously → sendEmail Promise reject → try/catch in sendResetPwdConfirmationHash catch it
		const throwingClient = {
			send: () => {
				throw new Error('sync throw')
			},
		}
		;(lib as unknown as { client: unknown }).client = throwingClient
		const result = await lib.sendResetPwdConfirmationHash('r@x.com', 'Luca', 'hashSync')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// sendEmailReset
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendEmailReset', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success without name', async () => {
		const result = await lib.sendEmailReset('reset@x.com', 'resetHash')
		expect(result).to.equal(true)
	})

	it('returns true on success with name', async () => {
		const result = await lib.sendEmailReset('reset@x.com', 'resetHash', 'Matteo')
		expect(result).to.equal(true)
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendEmailReset('reset@x.com', 'resetHash')
		expect(result).to.equal(false)
	})

	it('builds the link on the given linkBase and linkPath when both are supplied', async () => {
		await lib.sendEmailReset('u@example.com', 'r9', '', 'https://customer.example.com', '/account/new-password')
		const { textBody, htmlBody } = sentMessage(sendStub)
		// Same reason as sendEmailVerify: 1 process, 2 audiences, 2 domains. A customer reset link
		// landing on the operator panel cannot be completed at all. APP_DOMAIN must not appear.
		expect(textBody).to.contain('https://customer.example.com/account/new-password/u@example.com/r9')
		expect(htmlBody).to.contain('https://customer.example.com/account/new-password/u@example.com/r9')
		expect(textBody).to.not.contain('https://test.example.com')
	})

	it('normalises a trailing slash on linkBase and a missing leading slash on linkPath', async () => {
		await lib.sendEmailReset('u@example.com', 'r9', '', 'https://customer.example.com//', 'account/new-password')
		const { textBody } = sentMessage(sendStub)
		// Caller give config, not pre-joined URL → `//account` + `example.comaccount` both normalised, no throw.
		expect(textBody).to.contain('https://customer.example.com/account/new-password/u@example.com/r9')
	})

	it('keeps the APP_DOMAIN link on /x/reset when both are defaulted', async () => {
		await lib.sendEmailReset('u@example.com', 'r9')
		const { textBody } = sentMessage(sendStub)
		// Pin pre-5.9.0 link verbatim: every existing caller pass 2 or 3 args, front-end route already deployed.
		expect(textBody).to.contain('https://test.example.com/x/reset/u@example.com/r9')
	})

	// Same reason as sendEmailVerify: `#` `?` `/` in address broke reset route. Spec pin send method use `confirmationLink`.
	for (const email of ['a#b@example.com', 'a?b@example.com', 'a/b@example.com']) {
		it(`keeps the address ${email} in one path segment of the reset link`, async () => {
			await lib.sendEmailReset(email, 'resetXYZ')
			const { textBody, htmlBody } = sentMessage(sendStub)
			const link = /copying this link (\S+) into your browser/.exec(textBody)?.[1] ?? ''
			const url = new URL(link)
			const segments = url.pathname.split('/')

			expect(segments).to.have.length(5)
			expect(segments.slice(0, 3)).to.deep.equal(['', 'x', 'reset'])
			expect(decodeURIComponent(segments[3] ?? '')).to.equal(email)
			expect(segments[4]).to.equal('resetXYZ')
			expect(url.search).to.equal('')
			expect(url.hash).to.equal('')
			expect(htmlBody).to.contain(link)
		})
	}
})

// ---------------------------------------------------------------------------
// sendOTP
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendOTP', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success', async () => {
		const result = await lib.sendOTP('otp@x.com', '654321')
		expect(result).to.equal(true)
	})

	it('brands subject and bodies with platformName and carries the otp', async () => {
		await lib.sendOTP('otp@x.com', '654321')
		const { subject, textBody, htmlBody } = sentMessage(sendStub)
		expect(subject).to.equal('OTP code for TestPlatform')
		expect(textBody).to.equal('To confirm your subscription on TestPlatform, enter the following OTP code: 654321')
		expect(htmlBody).to.contain('TestPlatform')
		expect(htmlBody).to.contain('654321')
		expect(htmlBody).to.not.contain('YourCompany')
	})

	it('returns false when sendEmail reports failure via the inner rejection handler', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendOTP('otp@x.com', '654321')
		expect(result).to.equal(false)
	})

	it('returns false when sendEmail throws synchronously (catch branch, Sentry path)', async () => {
		const throwingClient = {
			send: () => {
				throw new Error('sync otp throw')
			},
		}
		;(lib as unknown as { client: unknown }).client = throwingClient
		const result = await lib.sendOTP('otp@x.com', '654321')
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// sendEmailPostReported
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendEmailPostReported', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	const userInfo = {
		_id: 'user123',
		personalData: { name: 'Giovanni', surname: 'Rossi' },
	}

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	it('returns true on success with numeric idPost', async () => {
		const result = await lib.sendEmailPostReported(userInfo, 42)
		expect(result).to.equal(true)
	})

	it('returns true on success with string idPost', async () => {
		const result = await lib.sendEmailPostReported(userInfo, 'post-slug')
		expect(result).to.equal(true)
	})

	it('addresses the dev team, not a hard-coded placeholder', async () => {
		await lib.sendEmailPostReported(userInfo, 42)
		const [msg] = sendStub.firstCall.args
		expect((msg as { to: { emailAddress: string }[] }).to).to.deep.equal([{ emailAddress: 'dev@test.example.com' }])
	})

	it('names the reporting user and the post in subject and body', async () => {
		await lib.sendEmailPostReported(userInfo, 42)
		const { subject, textBody, htmlBody } = sentMessage(sendStub)
		expect(subject).to.equal('Post 42 reported')
		expect(textBody).to.equal('Hi, post 42 has been reported by Giovanni Rossi (id: user123).')
		expect(htmlBody).to.contain('reported by Giovanni Rossi (id: user123).')
	})

	it('returns false when send rejects', async () => {
		sendStub = makeSendStubReject(new Error('fail'))
		injectClient(lib, sendStub)
		const result = await lib.sendEmailPostReported(userInfo, 99)
		expect(result).to.equal(false)
	})
})

// ---------------------------------------------------------------------------
// getHtmlHeader / getHtmlFooter / htmlFooter (public methods)
// ---------------------------------------------------------------------------

describe('SocketLabsLib — getHtmlHeader / getHtmlFooter / htmlFooter', () => {
	let lib: SocketLabsLib

	before(() => {
		lib = new SocketLabsLib()
	})

	it('getHtmlHeader returns a string containing the title', () => {
		const html = lib.getHtmlHeader('My Title')
		expect(html).to.be.a('string')
		expect(html).to.include('My Title')
	})

	it('getHtmlHeader contains DOCTYPE', () => {
		const html = lib.getHtmlHeader('Test')
		expect(html).to.include('DOCTYPE')
	})

	it('getHtmlFooter returns closing tags', () => {
		const html = lib.getHtmlFooter()
		expect(html).to.be.a('string')
		expect(html).to.include('</p></td>')
	})

	it('htmlFooter (public fallback) returns closing tags', () => {
		const html = lib.htmlFooter()
		expect(html).to.be.a('string')
		expect(html).to.include('</p></td>')
	})
})

// ---------------------------------------------------------------------------
// sendEmail error path — sendResetPwdConfirmationHash wrap via try/catch → the rejection handler returning
// false → null already tested above. sendOTP same. Here: sendEmail success resolve path return true
// (via any public method).
// ---------------------------------------------------------------------------

describe('SocketLabsLib — sendEmail success resolve path', () => {
	it('resolve callback returns true when send resolves', async () => {
		const lib = new SocketLabsLib()
		const sendStub = sinon.stub().resolves({ result: 'Success' })
		injectClient(lib, sendStub)
		const result = await lib.sendWelcome('ok@x.com')
		expect(result).to.equal(true)
	})
})

// ---------------------------------------------------------------------------
// Exact copy — mutation guard. Each mail: full from / to / subject / textBody / htmlBody pinned.
// Consumer see these strings in inbox → any drift = visible change, not noise.
// ---------------------------------------------------------------------------

const BASE = 'https://test.example.com'
const HEADER1 =
	'<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">' +
	'<html lang="en" xmlns="http://www.w3.org/1999/xhtml"> <head>  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />  <title>'
const HEADER2 =
	'</title>  <meta name="viewport" content="width=device-width, initial-scale=1.0"/></head></html>' +
	'<body style="margin: 0; padding: 0;"> <table align="center" border="0" cellpadding="0" cellspacing="0" width="600">  <tr>' +
	'   <td bgcolor="#ffffff" style="padding: 40px 30px 40px 30px;"><p style="color: #000000; font-family: Verdana, sans-serif; font-size: 12pt;">'
const FOOTER = '</p></td>  </tr> </table></body>'

function titleHeader(title: string) {
	return (
		'<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">' +
		'<html xmlns="http://www.w3.org/1999/xhtml"> <head>  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />  <title>' +
		title +
		'</title>  <meta name="viewport" content="width=device-width, initial-scale=1.0"/></head></html>' +
		'<body style="margin: 0; padding: 0;"> <table align="center" border="0" cellpadding="0" cellspacing="0" width="600">  <tr>' +
		'   <td bgcolor="#ffffff" style="padding: 40px 30px 40px 30px;"><p style="color: #000000; font-family: Verdana, sans-serif; font-size: 12pt;">'
	)
}

function anchor(href: string, text: string = href) {
	return `<a target='_blank' href='${href}'>${text}</a>`
}

type TSent = {
	from: { emailAddress: string; friendlyName: string }
	to: { emailAddress: string }[]
	subject: string
	textBody: string
	htmlBody: string
}

function fullMessage(sendStub: sinon.SinonStub) {
	return sendStub.firstCall.args[0] as TSent
}

describe('SocketLabsLib — exact copy of every mail', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	/** Assert envelope + subject + text + html (html wrapped by default fallback header / footer) */
	function expectMail(to: string, subject: string, textBody: string, htmlBody: string) {
		const msg = fullMessage(sendStub)
		expect(sendStub.calledOnce).to.equal(true)
		expect(msg.from.emailAddress).to.equal('no-reply@test.example.com')
		expect(msg.from.friendlyName).to.equal('TestPlatform')
		expect(msg.to).to.deep.equal([{ emailAddress: to }])
		expect(msg.subject).to.equal(subject)
		expect(msg.textBody).to.equal(textBody)
		expect(msg.htmlBody).to.equal(HEADER1 + subject + HEADER2 + htmlBody + FOOTER)
	}

	it('sendEmailVerify with name', async () => {
		await lib.sendEmailVerify('user@example.com', 'abc123', 'Alice')
		const link = `${BASE}/check/verify-email/user@example.com/abc123`
		expectMail(
			'user@example.com',
			'Confirm your email for TestPlatform',
			'Hi Alice, you or someone else is registering you on TestPlatform.\n' +
				`      You can confirm the registration by copying this link ${link} into your browser. The Team`,
			'Hi Alice,<br>you or someone else is registering you on TestPlatform.<br><br>\n' +
				`      You can confirm the registration by visiting this link ${anchor(link)}<br><br>\n` +
				'      <br><br>The Team'
		)
	})

	it('sendEmailVerify without name → no space, no comma gap', async () => {
		await lib.sendEmailVerify('user@example.com', 'abc123')
		const { textBody, htmlBody } = fullMessage(sendStub)
		expect(textBody.startsWith('Hi, you or someone else is registering you')).to.equal(true)
		expect(htmlBody).to.contain('Hi,<br>you or someone else is registering you')
	})

	it('sendEmailVerify collapses repeated leading slashes of linkPath and trailing slashes of linkBase', async () => {
		await lib.sendEmailVerify('u@example.com', 'h9', '', 'https://customer.example.com///', '///check//verify')
		// Only the edge slashes go → inner `//` stay, `+` quantifier in both regex pinned.
		expect(fullMessage(sendStub).textBody).to.contain('https://customer.example.com/check//verify/u@example.com/h9 into')
	})

	it('sendEmailChangeVerify with and without name', async () => {
		await lib.sendEmailChangeVerify('u@x.com', 'hashXYZ', 'Bob')
		const link = `${BASE}/check/verify-change-email/u@x.com/hashXYZ`
		expectMail(
			'u@x.com',
			'Confirm your email for TestPlatform',
			'Hi Bob, you or someone else has changed the email you sign in with.\n' +
				`      You can confirm by copying this link ${link} into your browser. The Team.`,
			'Hi Bob,<br>you or someone else has changed the email you sign in with.<br><br>\n' +
				`      You can confirm the registration by visiting this link ${anchor(link)}\n` +
				'      <br><br>The Team.'
		)
		sendStub.resetHistory()
		await lib.sendEmailChangeVerify('u@x.com', 'hashXYZ')
		expect(fullMessage(sendStub).textBody.startsWith('Hi, you or someone else has changed')).to.equal(true)
		expect(fullMessage(sendStub).htmlBody).to.contain('Hi,<br>you or someone else has changed')
	})

	it('sendWelcome', async () => {
		await lib.sendWelcome('w@x.com')
		expectMail('w@x.com', 'Welcome to TestPlatform', 'Welcome to TestPlatform', `Welcome to ${anchor(BASE, 'TestPlatform')}`)
	})

	it('accountDisabled', async () => {
		await lib.accountDisabled('d@x.com')
		const text = 'Hi, we are sorry but your account has been disabled. Contact us for more information.'
		expectMail('d@x.com', 'Your account has been disabled', text, `<p>${text}</p>`)
	})

	it('accountBanned', async () => {
		await lib.accountBanned('b@x.com')
		const text = 'Hi, we are sorry but your account has been banned. Contact us for more information.'
		expectMail('b@x.com', 'Your account has been banned', text, `<p>${text}</p>`)
	})

	it('alertDevTeam goes to DEV_TEAM_EMAIL with the error text', async () => {
		await lib.alertDevTeam('boom')
		expectMail('dev@test.example.com', 'TestPlatform error 500', 'error 500 boom', '<p>error 500 <br><br>boom</p>')
	})

	it('wrongHash counts down the remaining attempts (5 - times)', async () => {
		await lib.wrongHash('u@x.com', 3)
		const text = 'Hi, you or someone else is trying to verify your email with a wrong link. You have 2 attempts remaining.'
		expectMail('u@x.com', 'Wrong activation link', text, `<p>${text}</p>`)
		sendStub.resetHistory()
		await lib.wrongHash('u@x.com', 0)
		expect(fullMessage(sendStub).textBody).to.contain('You have 5 attempts remaining.')
	})

	it('tooMuchVerifyRequests', async () => {
		await lib.tooMuchVerifyRequests('t@x.com')
		expectMail(
			't@x.com',
			'Too many attempts to verify your email',
			'Hi, you have made more than 5 attempts to verify your email. You need to repeat the registration request.',
			'<p>Hi, you have made 5 or more attempts to verify your email. You need to repeat the registration request.</p>'
		)
	})

	it('hashReqTooOld repeats the registration and, for an address still registered, says to try the password reset or contact the site', async () => {
		await lib.hashReqTooOld('h@x.com')
		const text =
			'Hi, the activation link you are trying to use is older than 3 days and has expired. Repeat the registration request. If the site tells you that the address is already registered, try the password reset of the site, or contact the site if that does not help.'
		expectMail('h@x.com', 'Activation link expired', text, `<p>${text}</p>`)
	})

	it('wrongHashNotice says a wrong link was used, with no count of attempts and no word of a limit', async () => {
		await lib.wrongHashNotice('u@x.com')
		const text =
			'Hi, you or someone else is trying to verify your email with a wrong link. If it was not you, you can ignore this mail: the correct link in your own mail still works until it expires.'
		expectMail('u@x.com', 'Wrong activation link', text, `<p>${text}</p>`)
		const { textBody } = fullMessage(sendStub)
		expect(textBody).to.not.match(/attempt|remaining|\d/i)
	})

	it('registrationPending says the address is not confirmed, names the password reset, and never the activation link', async () => {
		await lib.registrationPending('p@x.com')
		const text =
			'Hi, somebody tried to register this address again, but the address is not confirmed yet. To finish, use the password reset of the site: it confirms your address and sets your password. If it was not you, you can ignore this mail.'
		expectMail('p@x.com', 'Registration not completed', text, `<p>${text}</p>`)
		// an owner sent back to the activation link may activate a password somebody else chose (B-40)
		// htmlBody = frame + <p>text</p>, pinned equal by expectMail above → subject + text enough
		const { subject, textBody } = fullMessage(sendStub)
		expect(`${subject} ${textBody}`).to.not.match(/activat|link|http/i)
	})

	it('emailChangeRequestTooOld says the change link expired and the address is unchanged, and never the activation link or a new registration', async () => {
		await lib.emailChangeRequestTooOld('c@x.com')
		const text =
			'Hi, the link to confirm your new email address is older than 3 days and has expired, so your email address has not been changed. If you still want to change it, ask for the change again from your account.'
		expectMail('c@x.com', 'Email change link expired', text, `<p>${text}</p>`)
		// htmlBody = frame + <p>text</p>, pinned equal by expectMail above → subject + text enough
		const { subject, textBody } = fullMessage(sendStub)
		expect(`${subject} ${textBody}`).to.not.match(/activation|registration|register|http/i)
	})

	it('emailAlreadyValid', async () => {
		await lib.emailAlreadyValid('e@x.com')
		const text = 'Hi, your account is already valid, you can log in.'
		expectMail('e@x.com', 'Account already valid', text, `<p>${text}</p>`)
	})

	it('sendSubscriptionEmail', async () => {
		await lib.sendSubscriptionEmail('s@x.com', '123456')
		const url = `${BASE}/x/emailVerify`
		expectMail(
			's@x.com',
			'Activate your TestPlatform account',
			'To confirm your subscription on TestPlatform, open the following link in your browser\n' +
				`     ${url} and enter the following activation code: 123456`,
			`<p>To confirm your subscription on ${anchor(BASE, 'TestPlatform')}, open the following link in your browser\n` +
				`    ${anchor(url)} and enter the following activation code: 123456</p>`
		)
	})

	it('sendResetPwdConfirmation with name', async () => {
		await lib.sendResetPwdConfirmation('r@x.com', 'Carlo')
		expectMail(
			'r@x.com',
			'Password reset for TestPlatform',
			`Hi Carlo, you have confirmed your new password. You can now log in at: ${BASE}. The Team.`,
			'Hi Carlo,<br>you have confirmed your new password.<br><br>You can now log in at:<br>' +
				`${anchor(BASE, 'TestPlatform')}<br><br>The Team.`
		)
	})

	it('sendResetPwdConfirmation without name', async () => {
		await lib.sendResetPwdConfirmation('r@x.com')
		const { textBody, htmlBody } = fullMessage(sendStub)
		expect(textBody.startsWith('Hi, you have confirmed your new password.')).to.equal(true)
		expect(htmlBody).to.contain('Hi,<br>you have confirmed your new password.')
	})

	it('sendResetPwdConfirmationHash', async () => {
		await lib.sendResetPwdConfirmationHash('r@x.com', 'Luca', 'hash999')
		const subject = 'Password change confirmation for TestPlatform'
		const linkReset = `${BASE}/index.php?q=reset&amp;hash=hash999&amp;email=r@x.com`
		// `&` in href + link text → `&amp;` (attribute-safe). Plain-text part carry no reset link.
		expectMail(
			'r@x.com',
			subject,
			`Hi Luca, you have confirmed your new password. You can now log in at: ${BASE} . `,
			titleHeader(subject) +
				'Hi Luca,<br>you have confirmed your new password.<br><br>You can now log in at:<br> ' +
				anchor(linkReset) +
				'<br><br>The Team' +
				FOOTER
		)
	})

	it('sendEmailReset with name', async () => {
		await lib.sendEmailReset('reset@x.com', 'resetHash', 'Matteo')
		const link = `${BASE}/x/reset/reset@x.com/resetHash`
		expectMail(
			'reset@x.com',
			'Password reset for TestPlatform',
			'Hi Matteo, you or someone else has requested a password reset. You can change your login password\n' +
				`      by copying this link ${link} into your browser. The Team.`,
			'Hi Matteo,<br>you or someone else has requested a password reset.<br><br>\n' +
				`      You can change your password by clicking the link:<br>${anchor(link)}\n` +
				'      <br><br>The Team.'
		)
	})

	it('sendEmailReset omitting name entirely → default name is empty', async () => {
		await lib.sendEmailReset('u@example.com', 'r9')
		const { textBody, htmlBody } = fullMessage(sendStub)
		expect(textBody.startsWith('Hi, you or someone else has requested')).to.equal(true)
		expect(htmlBody).to.contain('Hi,<br>you or someone else has requested')
	})

	it('sendEmailReset without name and with repeated edge slashes', async () => {
		await lib.sendEmailReset('u@example.com', 'r9', '', 'https://customer.example.com///', '///account//pwd')
		const { textBody, htmlBody } = fullMessage(sendStub)
		expect(textBody.startsWith('Hi, you or someone else has requested')).to.equal(true)
		expect(htmlBody).to.contain('Hi,<br>you or someone else has requested')
		expect(textBody).to.contain('https://customer.example.com/account//pwd/u@example.com/r9 into')
	})

	it('sendOTP', async () => {
		await lib.sendOTP('otp@x.com', '654321')
		const text = 'To confirm your subscription on TestPlatform, enter the following OTP code: 654321'
		expectMail('otp@x.com', 'OTP code for TestPlatform', text, `<p>${text}</p>`)
	})

	it('sendEmailPostReported', async () => {
		await lib.sendEmailPostReported({ _id: 'user123', personalData: { name: 'Giovanni', surname: 'Rossi' } }, 42)
		const subject = 'Post 42 reported'
		expectMail(
			'dev@test.example.com',
			subject,
			'Hi, post 42 has been reported by Giovanni Rossi (id: user123).',
			titleHeader(subject) + 'Hi, post 42 has been reported by Giovanni Rossi (id: user123).' + FOOTER
		)
	})

	it('getHtmlHeader, getHtmlFooter and htmlFooter return the exact markup', () => {
		expect(lib.getHtmlHeader('T')).to.equal(titleHeader('T'))
		expect(lib.getHtmlFooter()).to.equal(FOOTER)
		expect(lib.htmlFooter()).to.equal(FOOTER)
	})
})

describe('SocketLabsLib — constructor wiring', () => {
	afterEach(() => sinon.restore())

	// credentials = same serverId + apiKey the constructor hands to the built-in client
	function credentialsOf(lib: SocketLabsLib) {
		return (lib as unknown as { credentials: { serverId: number; apiKey: string } }).credentials
	}

	it('hands env serverId and api key to the built-in client, with a 120 s timeout and 3 retries', async () => {
		const timeout = sinon.spy(AbortSignal, 'timeout')
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		// 503 every time → 1 try + 3 retries, no network (fetch replaced)
		const fetchStub = sinon.stub(globalThis, 'fetch').callsFake(() => Promise.resolve(new Response('', { status: 503 })))
		const sending = new SocketLabsLib().accountDisabled('d@x.com')
		await clock.runAllAsync()
		expect(await sending).to.equal(false)
		expect(fetchStub.callCount).to.equal(4)
		const init = fetchStub.firstCall.args[1] as { body: string }
		expect(JSON.parse(init.body)).to.include({ serverId: 1234, apiKey: 'test-api-key' })
		expect(timeout.getCalls().map((call) => call.args[0])).to.deep.equal([120000, 120000, 120000, 120000])
	})

	it('keeps serverId and api key from the env', () => {
		expect(credentialsOf(new SocketLabsLib())).to.deep.equal({ serverId: 1234, apiKey: 'test-api-key' })
	})

	it('falls back to serverId 0 when SOCKETLABS_SERVER_ID is unset', () => {
		const saved = process.env['SOCKETLABS_SERVER_ID']
		delete process.env['SOCKETLABS_SERVER_ID']
		try {
			expect(credentialsOf(new SocketLabsLib()).serverId).to.equal(0)
		} finally {
			process.env['SOCKETLABS_SERVER_ID'] = saved
		}
	})

	it('wraps the body in custom header1, header2 and footer when all three are given', async () => {
		const lib = new SocketLabsLib('<h1>', '</h1>', '<footer/>')
		const stub = makeSendStub(true)
		injectClient(lib, stub)
		await lib.accountDisabled('d@x.com')
		const { subject, htmlBody } = fullMessage(stub)
		expect(htmlBody).to.equal(`<h1>${subject}</h1><p>Hi, we are sorry but your account has been disabled. Contact us for more information.</p><footer/>`)
	})

	it('each of header1, header2 and footer falls back on its own when only the others are given', async () => {
		const stub = makeSendStub(true)
		const onlyH1 = new SocketLabsLib('<h1>')
		injectClient(onlyH1, stub)
		await onlyH1.sendWelcome('w@x.com')
		expect(fullMessage(stub).htmlBody).to.equal('<h1>' + 'Welcome to TestPlatform' + HEADER2 + `Welcome to ${anchor(BASE, 'TestPlatform')}` + FOOTER)

		const stub2 = makeSendStub(true)
		const onlyH2 = new SocketLabsLib('', '</h2>')
		injectClient(onlyH2, stub2)
		await onlyH2.sendWelcome('w@x.com')
		expect(fullMessage(stub2).htmlBody).to.equal(HEADER1 + 'Welcome to TestPlatform' + '</h2>' + `Welcome to ${anchor(BASE, 'TestPlatform')}` + FOOTER)

		const stub3 = makeSendStub(true)
		const onlyFooter = new SocketLabsLib('', '', '<f/>')
		injectClient(onlyFooter, stub3)
		await onlyFooter.sendWelcome('w@x.com')
		expect(fullMessage(stub3).htmlBody).to.equal(HEADER1 + 'Welcome to TestPlatform' + HEADER2 + `Welcome to ${anchor(BASE, 'TestPlatform')}` + '<f/>')
	})

	it('loads .env from the working directory when the module is imported', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'socketlabs-dotenv-'))
		const prevCwd = process.cwd()
		const prevQuiet = process.env['DOTENV_CONFIG_QUIET']
		writeFileSync(join(dir, '.env'), 'SOCKETLABS_MUTATION_MARKER=loaded\n')
		process.env['DOTENV_CONFIG_QUIET'] = 'true'
		try {
			process.chdir(dir)
			// Fresh query string → ESM re-run the module top level → dotenv.config() fire again.
			const url = new URL('../../dist/email/SocketLabsLib.mjs', import.meta.url)
			url.search = '?dotenv=' + Date.now()
			await import(url.href)
			expect(process.env['SOCKETLABS_MUTATION_MARKER']).to.equal('loaded')
		} finally {
			process.chdir(prevCwd)
			rmSync(dir, { recursive: true, force: true })
			delete process.env['SOCKETLABS_MUTATION_MARKER']
			if (prevQuiet === undefined) delete process.env['DOTENV_CONFIG_QUIET']
			else process.env['DOTENV_CONFIG_QUIET'] = prevQuiet
		}
	})
})

describe('SocketLabsLib — Sentry reporting', () => {
	let lib: SocketLabsLib
	let captureStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		// Namespace sealed, scope object not → stub the scope Sentry.captureException delegate to.
		captureStub = sinon.stub(Sentry.getCurrentScope(), 'captureException')
	})

	afterEach(() => sinon.restore())

	it('sendEmail rejection reports the error with the failure detail', async () => {
		const err = new Error('network down')
		injectClient(lib, makeSendStubReject(err))
		expect(await lib.sendWelcome('w@x.com')).to.equal(false)
		expect(captureStub.calledOnce).to.equal(true)
		expect(captureStub.firstCall.args[0]).to.equal(err)
		expect(captureStub.firstCall.args[1]).to.deep.equal({ captureContext: { extra: { detail: 'Error in sending the email' } } })
	})

	it('sendEmail success reports nothing', async () => {
		injectClient(lib, makeSendStub(true))
		await lib.sendWelcome('w@x.com')
		expect(captureStub.called).to.equal(false)
	})

	it('sendOTP reports a synchronous send failure', async () => {
		const err = new Error('sync otp')
		;(lib as unknown as { client: unknown }).client = {
			send: () => {
				throw err
			}
		}
		expect(await lib.sendOTP('o@x.com', '1')).to.equal(false)
		expect(captureStub.calledOnce).to.equal(true)
		expect(captureStub.firstCall.args[0]).to.equal(err)
	})

	it('sendResetPwdConfirmationHash reports a synchronous send failure', async () => {
		const err = new Error('sync hash')
		;(lib as unknown as { client: unknown }).client = {
			send: () => {
				throw err
			}
		}
		expect(await lib.sendResetPwdConfirmationHash('r@x.com', 'L', 'h')).to.equal(false)
		expect(captureStub.calledOnce).to.equal(true)
		expect(captureStub.firstCall.args[0]).to.equal(err)
	})
})

// ---------------------------------------------------------------------------
// HTML escaping — every value interpolated into an HTML body
// Hostile value in each interpolation point → html part hold escaped form, never raw.
// Text part + subject line stay raw (not HTML context).
// ---------------------------------------------------------------------------

const HOSTILE = `<script>alert("x")</script> & 'q' Zoë 日本`
const HOSTILE_ESC = '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39; Zoë 日本'
const HOSTILE_PLATFORM = `Tom & <b>"Jerry"</b>'s`
const HOSTILE_PLATFORM_ESC = 'Tom &amp; &lt;b&gt;&quot;Jerry&quot;&lt;/b&gt;&#39;s'
const HOSTILE_DOMAIN = `https://t.example.com/?a=1&b='2'`
const HOSTILE_DOMAIN_ESC = 'https://t.example.com/?a=1&amp;b=&#39;2&#39;'

describe('SocketLabsLib — HTML escaping of untrusted values', () => {
	let sendStub: sinon.SinonStub
	const savedEnv: Record<string, string | undefined> = {}

	/** Lib built after env change → platformName + linkBase read hostile */
	function hostileEnvLib() {
		for (const k of ['PLATFORM_NAME', 'APP_DOMAIN']) savedEnv[k] = process.env[k]
		process.env['PLATFORM_NAME'] = HOSTILE_PLATFORM
		process.env['APP_DOMAIN'] = HOSTILE_DOMAIN
		return plainLib()
	}

	function plainLib() {
		const lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
		return lib
	}

	/** html part must hold the escaped form and no live markup from the hostile value */
	function expectInert(html: string) {
		expect(html).to.not.contain('<script>')
		expect(html).to.not.contain(HOSTILE)
		expect(html).to.not.contain('<b>')
	}

	afterEach(() => {
		for (const [k, v] of Object.entries(savedEnv)) {
			if (v === undefined) delete process.env[k]
			else process.env[k] = v
		}
		sinon.restore()
	})

	it('sendEmailVerify escapes the name; text part and subject keep it raw', async () => {
		await plainLib().sendEmailVerify('u@example.com', 'h', HOSTILE)
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`Hi ${HOSTILE_ESC},<br>you or someone else is registering you`)
		expectInert(htmlBody)
		expect(textBody).to.contain(`Hi ${HOSTILE}, you or someone else is registering you`)
		expect(subject).to.equal('Confirm your email for TestPlatform')
	})

	it('sendEmailVerify escapes the platform name; text part and subject keep it raw', async () => {
		// verifyMessage platformName escape survived removal → no spec pinned it via sendEmailVerify
		await hostileEnvLib().sendEmailVerify('u@example.com', 'h')
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`you or someone else is registering you on ${HOSTILE_PLATFORM_ESC}.<br>`)
		expect(htmlBody).to.not.contain('<b>')
		expect(textBody).to.contain(`you or someone else is registering you on ${HOSTILE_PLATFORM}.`)
		expect(subject).to.equal(`Confirm your email for ${HOSTILE_PLATFORM}`)
	})

	it('sendEmailVerify escapes address, hash, base and path inside href and link text', async () => {
		await plainLib().sendEmailVerify('o\'brien&co@example.com', 'h"><script>', '', 'https://c.example.com/?a=1&b=\'2\'', '/p<q>')
		const { textBody, htmlBody } = fullMessage(sendStub)
		const raw = `https://c.example.com/?a=1&b='2'/p<q>/o'brien&co@example.com/h"><script>`
		const esc = 'https://c.example.com/?a=1&amp;b=&#39;2&#39;/p&lt;q&gt;/o&#39;brien&amp;co@example.com/h&quot;&gt;&lt;script&gt;'
		expect(htmlBody).to.contain(`href='${esc}'>${esc}</a>`)
		expect(htmlBody).to.not.contain('<script>')
		expect(textBody).to.contain(`copying this link ${raw} into your browser`)
	})

	it('sendEmailChangeVerify escapes the name; text part and subject keep it raw', async () => {
		await plainLib().sendEmailChangeVerify('u@example.com', 'h', HOSTILE)
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`Hi ${HOSTILE_ESC},<br>you or someone else has changed`)
		expectInert(htmlBody)
		expect(textBody).to.contain(`Hi ${HOSTILE}, you or someone else has changed`)
		expect(subject).to.equal('Confirm your email for TestPlatform')
	})

	it('sendEmailChangeVerify escapes address and hash inside href and link text', async () => {
		await plainLib().sendEmailChangeVerify('o\'brien&co@example.com', 'h"><script>')
		const { textBody, htmlBody } = fullMessage(sendStub)
		const raw = `${BASE}/check/verify-change-email/o'brien&co@example.com/h"><script>`
		const esc = `${BASE}/check/verify-change-email/o&#39;brien&amp;co@example.com/h&quot;&gt;&lt;script&gt;`
		expect(htmlBody).to.contain(`href='${esc}'>${esc}</a>`)
		expect(htmlBody).to.not.contain('<script>')
		expect(textBody).to.contain(`copying this link ${raw} into your browser`)
	})

	it('sendWelcome escapes platform name and domain; subject and text keep them raw', async () => {
		await hostileEnvLib().sendWelcome('w@x.com')
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`Welcome to <a target='_blank' href='${HOSTILE_DOMAIN_ESC}'>${HOSTILE_PLATFORM_ESC}</a>`)
		expect(htmlBody).to.not.contain('<b>')
		expect(subject).to.equal(`Welcome to ${HOSTILE_PLATFORM}`)
		expect(textBody).to.equal(`Welcome to ${HOSTILE_PLATFORM}`)
	})

	it('puts the escaped subject in the title of the wrapper; the subject line stays raw', async () => {
		await hostileEnvLib().sendWelcome('w@x.com')
		const { subject, htmlBody } = fullMessage(sendStub)
		expect(subject).to.equal(`Welcome to ${HOSTILE_PLATFORM}`)
		expect(htmlBody.startsWith(HEADER1 + `Welcome to ${HOSTILE_PLATFORM_ESC}` + HEADER2)).to.equal(true)
	})

	it('escapes the subject in the title of a custom header too', async () => {
		const lib = new SocketLabsLib('<h1>', '</h1>', '<f/>')
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
		await lib.sendEmailPostReported({ _id: 'i', personalData: { name: 'n', surname: 's' } }, HOSTILE)
		const { subject, htmlBody } = fullMessage(sendStub)
		expect(subject).to.equal(`Post ${HOSTILE} reported`)
		expect(htmlBody.startsWith(`<h1>Post ${HOSTILE_ESC} reported</h1>`)).to.equal(true)
		expect(htmlBody.endsWith('<f/>')).to.equal(true)
	})

	it('alertDevTeam escapes err in the html part; text part and subject keep it raw', async () => {
		await plainLib().alertDevTeam(HOSTILE)
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`<p>error 500 <br><br>${HOSTILE_ESC}</p>`)
		expectInert(htmlBody)
		expect(textBody).to.equal(`error 500 ${HOSTILE}`)
		expect(subject).to.equal('TestPlatform error 500')
	})

	it('alertDevTeam escapes the platform name in the html title; subject keeps it raw', async () => {
		await hostileEnvLib().alertDevTeam('boom')
		const { subject, htmlBody } = fullMessage(sendStub)
		expect(subject).to.equal(`${HOSTILE_PLATFORM} error 500`)
		expect(htmlBody.startsWith(HEADER1 + `${HOSTILE_PLATFORM_ESC} error 500` + HEADER2)).to.equal(true)
	})

	it('sendSubscriptionEmail escapes otp, platform name and domain; text part keeps them raw', async () => {
		await hostileEnvLib().sendSubscriptionEmail('s@x.com', HOSTILE)
		const { textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`<a target='_blank' href='${HOSTILE_DOMAIN_ESC}'>${HOSTILE_PLATFORM_ESC}</a>, open the following link`)
		expect(htmlBody).to.contain(`href='${HOSTILE_DOMAIN_ESC}/x/emailVerify'>${HOSTILE_DOMAIN_ESC}/x/emailVerify</a>`)
		expect(htmlBody).to.contain(`activation code: ${HOSTILE_ESC}</p>`)
		expectInert(htmlBody)
		expect(textBody).to.contain(`${HOSTILE_DOMAIN}/x/emailVerify and enter the following activation code: ${HOSTILE}`)
		expect(textBody).to.contain(`subscription on ${HOSTILE_PLATFORM}, open`)
	})

	it('sendResetPwdConfirmation escapes name, platform name and domain; text part keeps them raw', async () => {
		await hostileEnvLib().sendResetPwdConfirmation('r@x.com', HOSTILE)
		const { textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`Hi ${HOSTILE_ESC},<br>you have confirmed your new password.`)
		expect(htmlBody).to.contain(`<br>${anchor(HOSTILE_DOMAIN_ESC, HOSTILE_PLATFORM_ESC)}<br><br>The Team.`)
		expectInert(htmlBody)
		expect(textBody).to.equal(
			`Hi ${HOSTILE}, you have confirmed your new password. You can now log in at: ${HOSTILE_DOMAIN}. The Team.`
		)
	})

	it('sendResetPwdConfirmationHash escapes name, address and hash; text part and subject keep them raw', async () => {
		await plainLib().sendResetPwdConfirmationHash('o\'brien&co@example.com', HOSTILE, 'h"><script>')
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		// query values via encodeURIComponent → `&` of address = %26, quote/angle of hash = %22 %3E %3C; `@` kept literal
		const esc = `${BASE}/index.php?q=reset&amp;hash=h%22%3E%3Cscript%3E&amp;email=o&#39;brien%26co@example.com`
		expect(htmlBody).to.contain(`Hi ${HOSTILE_ESC},<br>you have confirmed your new password.`)
		expect(htmlBody).to.contain(anchor(esc))
		expectInert(htmlBody)
		expect(textBody).to.equal(`Hi ${HOSTILE}, you have confirmed your new password. You can now log in at: ${BASE} . `)
		expect(subject).to.equal('Password change confirmation for TestPlatform')
	})

	it('sendResetPwdConfirmationHash escapes the platform name in both titles; subject keeps it raw', async () => {
		await hostileEnvLib().sendResetPwdConfirmationHash('r@x.com', 'L', 'h')
		const { subject, htmlBody } = fullMessage(sendStub)
		const escSubject = `Password change confirmation for ${HOSTILE_PLATFORM_ESC}`
		expect(subject).to.equal(`Password change confirmation for ${HOSTILE_PLATFORM}`)
		expect(htmlBody.startsWith(HEADER1 + escSubject + HEADER2)).to.equal(true)
		expect(htmlBody).to.contain(titleHeader(escSubject))
		expect(htmlBody).to.not.contain('<b>')
	})

	it('sendEmailReset escapes the name; text part and subject keep it raw', async () => {
		await plainLib().sendEmailReset('u@example.com', 'h', HOSTILE)
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`Hi ${HOSTILE_ESC},<br>you or someone else has requested a password reset.`)
		expectInert(htmlBody)
		expect(textBody).to.contain(`Hi ${HOSTILE}, you or someone else has requested a password reset.`)
		expect(subject).to.equal('Password reset for TestPlatform')
	})

	it('sendEmailReset escapes address, hash, base and path inside href and link text', async () => {
		await plainLib().sendEmailReset('o\'brien&co@example.com', 'h"><script>', '', 'https://c.example.com/?a=1&b=\'2\'', '/p<q>')
		const { textBody, htmlBody } = fullMessage(sendStub)
		const raw = `https://c.example.com/?a=1&b='2'/p<q>/o'brien&co@example.com/h"><script>`
		const esc = 'https://c.example.com/?a=1&amp;b=&#39;2&#39;/p&lt;q&gt;/o&#39;brien&amp;co@example.com/h&quot;&gt;&lt;script&gt;'
		expect(htmlBody).to.contain(`clicking the link:<br>${anchor(esc)}`)
		expect(htmlBody).to.not.contain('<script>')
		expect(textBody).to.contain(`by copying this link ${raw} into your browser`)
	})

	it('sendOTP escapes otp and platform name; text part and subject keep them raw', async () => {
		await hostileEnvLib().sendOTP('o@x.com', HOSTILE)
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(`<p>To confirm your subscription on ${HOSTILE_PLATFORM_ESC}, enter the following OTP code: ${HOSTILE_ESC}</p>`)
		expectInert(htmlBody)
		expect(textBody).to.equal(`To confirm your subscription on ${HOSTILE_PLATFORM}, enter the following OTP code: ${HOSTILE}`)
		expect(subject).to.equal(`OTP code for ${HOSTILE_PLATFORM}`)
	})

	it('sendEmailPostReported escapes post id, name, surname and user id; text part and subject keep them raw', async () => {
		await plainLib().sendEmailPostReported({ _id: HOSTILE, personalData: { name: HOSTILE, surname: HOSTILE } }, HOSTILE)
		const { subject, textBody, htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain(
			`Hi, post ${HOSTILE_ESC} has been reported by ${HOSTILE_ESC} ${HOSTILE_ESC} (id: ${HOSTILE_ESC}).`
		)
		expect(htmlBody).to.contain(titleHeader(`Post ${HOSTILE_ESC} reported`))
		expect(htmlBody.startsWith(HEADER1 + `Post ${HOSTILE_ESC} reported` + HEADER2)).to.equal(true)
		expectInert(htmlBody)
		expect(textBody).to.equal(`Hi, post ${HOSTILE} has been reported by ${HOSTILE} ${HOSTILE} (id: ${HOSTILE}).`)
		expect(subject).to.equal(`Post ${HOSTILE} reported`)
	})

	it('sendEmailPostReported escapes a numeric post id as its digits', async () => {
		await plainLib().sendEmailPostReported({ _id: 'i', personalData: { name: 'n', surname: 's' } }, 7)
		expect(fullMessage(sendStub).htmlBody).to.contain('Hi, post 7 has been reported by n s (id: i).')
	})

	it('getHtmlHeader escapes the title', () => {
		const html = plainLib().getHtmlHeader(HOSTILE)
		expect(html).to.equal(titleHeader(HOSTILE_ESC))
		expectInert(html)
	})

	it('values already built from fixed template text are not escaped twice', async () => {
		await plainLib().wrongHash('u@x.com', 3)
		const { htmlBody } = fullMessage(sendStub)
		expect(htmlBody).to.contain('<p>Hi, you or someone else is trying to verify your email with a wrong link. You have 2 attempts remaining.</p>')
		expect(htmlBody).to.not.contain('&amp;')
		expect(htmlBody).to.not.contain('&lt;')
	})
})

// ---------------------------------------------------------------------------
// APP_DOMAIN written with a trailing slash
// verify + reset links strip it; change-verify, subscription, legacy reset joined it raw → `//check`
// ---------------------------------------------------------------------------

describe('SocketLabsLib — APP_DOMAIN with a trailing slash', () => {
	let sendStub: sinon.SinonStub

	/** lib built after env change → ctor read APP_DOMAIN as given */
	function libWithDomain(domain: string) {
		process.env['APP_DOMAIN'] = domain
		const lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
		return lib
	}

	afterEach(() => {
		process.env['APP_DOMAIN'] = 'https://test.example.com'
		sinon.restore()
	})

	for (const domain of ['https://slash.example.com/', 'https://slash.example.com///']) {
		it(`sendEmailChangeVerify gives one slash before the path for ${domain}`, async () => {
			await libWithDomain(domain).sendEmailChangeVerify('u@x.com', 'h1')
			const { textBody, htmlBody } = fullMessage(sendStub)
			const link = 'https://slash.example.com/check/verify-change-email/u@x.com/h1'
			expect(textBody).to.contain(`copying this link ${link} into your browser`)
			expect(htmlBody).to.contain(anchor(link))
			expect(textBody).to.not.contain('//check')
			expect(htmlBody).to.not.contain('//check')
		})

		it(`sendSubscriptionEmail gives one slash before the path for ${domain}`, async () => {
			await libWithDomain(domain).sendSubscriptionEmail('s@x.com', '123456')
			const { textBody, htmlBody } = fullMessage(sendStub)
			const url = 'https://slash.example.com/x/emailVerify'
			expect(textBody).to.contain(`in your browser\n     ${url} and enter`)
			expect(htmlBody).to.contain(anchor(url))
			expect(textBody).to.not.contain('//x/')
			expect(htmlBody).to.not.contain('//x/')
		})

		it(`sendResetPwdConfirmationHash gives one slash before the path for ${domain}`, async () => {
			await libWithDomain(domain).sendResetPwdConfirmationHash('u@x.com', 'Ann', 'h1')
			const { htmlBody } = fullMessage(sendStub)
			expect(htmlBody).to.contain(anchor('https://slash.example.com/index.php?q=reset&amp;hash=h1&amp;email=u@x.com'))
			expect(htmlBody).to.not.contain('//index.php')
		})
	}

	it('keeps a path inside the base and still joins with a single slash', async () => {
		const lib = libWithDomain('https://slash.example.com/app/')
		await lib.sendEmailChangeVerify('u@x.com', 'h1')
		await lib.sendSubscriptionEmail('s@x.com', '123456')
		await lib.sendResetPwdConfirmationHash('u@x.com', 'Ann', 'h1')
		const [change, subscription, legacy] = sendStub.args.map((a) => a[0] as TSent)
		expect(change?.textBody).to.contain('https://slash.example.com/app/check/verify-change-email/u@x.com/h1 into')
		expect(subscription?.textBody).to.contain('https://slash.example.com/app/x/emailVerify and enter')
		expect(legacy?.htmlBody).to.contain('https://slash.example.com/app/index.php?q=reset&amp;hash=h1&amp;email=u@x.com')
	})

	it('sends the same change-verify mail with and without the slash', async () => {
		const sent: TSent[] = []
		for (const domain of ['https://same.example.com', 'https://same.example.com/']) {
			await libWithDomain(domain).sendEmailChangeVerify('u@x.com', 'h1', 'Bob')
			sent.push(fullMessage(sendStub))
		}
		expect(sent[1]).to.deep.equal(sent[0])
	})

	it('leaves the base as written where it is the whole link: welcome and password-reset confirmation', async () => {
		const lib = libWithDomain('https://slash.example.com/')
		await lib.sendWelcome('w@x.com')
		await lib.sendResetPwdConfirmation('r@x.com', 'Carlo')
		const [welcome, confirmation] = sendStub.args.map((a) => a[0] as TSent)
		expect(welcome?.htmlBody).to.contain(anchor('https://slash.example.com/', 'TestPlatform'))
		expect(confirmation?.textBody).to.contain('You can now log in at: https://slash.example.com/. The Team.')
	})

	it('leaves the base as written where it is shown beside a joined link: subscription platform-name link, legacy "log in at" text', async () => {
		// docs claim: base shown as link/text = as written. Base swapped for linkRoot(base) there → slash dropped → docs false. Pin both.
		const lib = libWithDomain('https://slash.example.com/')
		await lib.sendSubscriptionEmail('s@x.com', '123456')
		await lib.sendResetPwdConfirmationHash('u@x.com', 'Ann', 'h1')
		const [subscription, legacy] = sendStub.args.map((a) => a[0] as TSent)
		expect(subscription?.htmlBody).to.contain(anchor('https://slash.example.com/', 'TestPlatform'))
		expect(legacy?.textBody).to.contain('log in at: https://slash.example.com/ . ')
	})
})

// ---------------------------------------------------------------------------
// Link base scheme — per-call linkBase and configured APP_DOMAIN
// base not absolute http(s) URL → 500 before anything built or sent.
// pre-fix: `javascript:` base survive escapeHtml → href target.
// ---------------------------------------------------------------------------

/** each once reached an href (or host-less link) as written */
const BAD_BASES: [string, string][] = [
	['javascript: scheme', 'javascript:alert(1)//'],
	['javascript: scheme in mixed case', 'JaVaScRiPt:alert(1)//'],
	['javascript: scheme after a space', ' javascript:alert(1)//'],
	['javascript: scheme with a tab inside', 'java\tscript:alert(1)//'],
	['data: scheme', 'data:text/html,<script>alert(1)</script>'],
	['vbscript: scheme', 'vbscript:msgbox(1)'],
	['scheme-relative URL', '//evil.example'],
	['user name before the host', 'https://good@evil.example'],
	['host without a scheme', 'example.com'],
	['empty string', '']
]

describe('SocketLabsLib — link base must be an absolute http(s) URL', () => {
	let sendStub: sinon.SinonStub
	let savedDomain: string | undefined

	/** lib built after env change → ctor read APP_DOMAIN. `undefined` = var unset */
	function libWithDomain(domain: string | undefined) {
		if (domain === undefined) delete process.env['APP_DOMAIN']
		else process.env['APP_DOMAIN'] = domain
		const lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
		return lib
	}

	beforeEach(() => {
		savedDomain = process.env['APP_DOMAIN']
	})

	afterEach(() => {
		if (savedDomain === undefined) delete process.env['APP_DOMAIN']
		else process.env['APP_DOMAIN'] = savedDomain
		sinon.restore()
	})

	const reject = (fn: () => Promise<unknown>) =>
		expectGraphQLErrorAsync(fn, 500, 'Internal Server Error', 'Error reported to Dev Team.')

	describe('per-call linkBase', () => {
		for (const [label, base] of BAD_BASES) {
			it(`sendEmailVerify rejects a ${label} and sends nothing`, async () => {
				const lib = libWithDomain('https://test.example.com')

				await reject(() => lib.sendEmailVerify('u@example.com', 'h9', '', base))

				expect(sendStub.called).to.equal(false)
			})

			it(`sendEmailReset rejects a ${label} and sends nothing`, async () => {
				const lib = libWithDomain('https://test.example.com')

				await reject(() => lib.sendEmailReset('u@example.com', 'r9', '', base))

				expect(sendStub.called).to.equal(false)
			})
		}

		it('sendEmailVerify and sendEmailReset accept an http base, as written', async () => {
			const lib = libWithDomain('https://test.example.com')

			await lib.sendEmailVerify('u@example.com', 'h9', '', 'http://localhost:3000', '/check/verify-email-user')
			await lib.sendEmailReset('u@example.com', 'r9', '', 'http://localhost:3000', '/account/new-password')

			expect(sendStub.firstCall.args[0].textBody).to.contain('http://localhost:3000/check/verify-email-user/u@example.com/h9')
			expect(sendStub.secondCall.args[0].textBody).to.contain('http://localhost:3000/account/new-password/u@example.com/r9')
		})

		it('a good per-call base does not depend on the configured APP_DOMAIN being good', async () => {
			const lib = libWithDomain('javascript:alert(1)//')

			await lib.sendEmailVerify('u@example.com', 'h9', '', 'https://customer.example.com')
			await lib.sendEmailReset('u@example.com', 'r9', '', 'https://customer.example.com')

			expect(sendStub.calledTwice).to.equal(true)
			expect(sendStub.firstCall.args[0].textBody).to.contain('https://customer.example.com/check/verify-email/u@example.com/h9')
			expect(sendStub.secondCall.args[0].textBody).to.contain('https://customer.example.com/x/reset/u@example.com/r9')
		})
	})

	describe('configured APP_DOMAIN', () => {
		const BAD_DOMAINS: [string, string | undefined][] = [
			...BAD_BASES.filter(([, base]) => base !== ''),
			['unset variable (becomes the string "undefined")', undefined]
		]
		const SENDS: [string, (lib: SocketLabsLib) => Promise<unknown>][] = [
			['sendEmailVerify', (lib) => lib.sendEmailVerify('u@example.com', 'h9')],
			['sendEmailReset', (lib) => lib.sendEmailReset('u@example.com', 'r9')],
			['sendEmailChangeVerify', (lib) => lib.sendEmailChangeVerify('u@example.com', 'h9')],
			['sendWelcome', (lib) => lib.sendWelcome('u@example.com')],
			['sendSubscriptionEmail', (lib) => lib.sendSubscriptionEmail('u@example.com', '123456')],
			['sendResetPwdConfirmation', (lib) => lib.sendResetPwdConfirmation('u@example.com', 'Ada')],
			['sendResetPwdConfirmationHash', (lib) => lib.sendResetPwdConfirmationHash('u@example.com', 'Ada', 'h9')]
		]

		for (const [send, call] of SENDS) {
			for (const [label, domain] of BAD_DOMAINS) {
				it(`${send} rejects an APP_DOMAIN that is a ${label} and sends nothing`, async () => {
					const lib = libWithDomain(domain)

					await reject(() => call(lib))

					expect(sendStub.called).to.equal(false)
				})
			}

			it(`${send} still sends with an http(s) APP_DOMAIN`, async () => {
				const lib = libWithDomain('http://localhost:3000')

				expect(await call(lib)).to.equal(true)
				expect(sendStub.calledOnce).to.equal(true)
				// welcome carry the base in the html part only
				const { textBody, htmlBody } = sentMessage(sendStub)
				expect(textBody + htmlBody).to.contain('http://localhost:3000')
			})
		}
	})
})

// ---------------------------------------------------------------------------
// address with a lone surrogate: typed 400, not URIError
// ---------------------------------------------------------------------------

// encodeURI / encodeURIComponent throw URIError on lone surrogate. Own resolvers stop it in `checkEmailLen`; consumer who call the
// link methods with an address no resolver checked (own email-change mutation: `newEmailTmp` is consumer-written) got a raw
// rejection, no status. Now same 400 as `checkEmailLen`, nothing sent.
describe('SocketLabsLib — an address with a lone surrogate answers the typed 400', () => {
	let lib: SocketLabsLib
	let sendStub: sinon.SinonStub

	beforeEach(() => {
		lib = new SocketLabsLib()
		sendStub = makeSendStub(true)
		injectClient(lib, sendStub)
	})

	afterEach(() => sinon.restore())

	const reject = (fn: () => Promise<unknown>) =>
		expectGraphQLErrorAsync(fn, 400, 'Bad Request', 'Email contains invalid characters')

	const BAD_ADDRESSES = ['\ud800@x.com', 'a\udc00b@x.com', 'a@x.com\ud83d']

	const METHODS: [string, (address: string) => Promise<unknown>][] = [
		['sendEmailVerify', (address) => lib.sendEmailVerify(address, 'h9')],
		['sendEmailChangeVerify', (address) => lib.sendEmailChangeVerify(address, 'h9')],
		['sendEmailReset', (address) => lib.sendEmailReset(address, 'r9')],
		['sendResetPwdConfirmationHash', (address) => lib.sendResetPwdConfirmationHash(address, 'Ada', 'h9')]
	]

	for (const [method, call] of METHODS) {
		for (const address of BAD_ADDRESSES) {
			it(`${method} rejects ${JSON.stringify(address)} with the 400 and sends nothing`, async () => {
				await reject(() => call(address))

				expect(sendStub.called).to.equal(false)
			})
		}

		it(`${method} still sends for a well-formed pair (astral character)`, async () => {
			expect(await call('😀@x.com')).to.equal(true)

			expect(sendStub.calledOnce).to.equal(true)
		})
	}

	it('a bad link base answers 500 before the address answers 400', async () => {
		await expectGraphQLErrorAsync(
			() => lib.sendEmailVerify('\ud800@x.com', 'h9', '', 'javascript:alert(1)'),
			500,
			'Internal Server Error',
			'Error reported to Dev Team.'
		)
		await expectGraphQLErrorAsync(
			() => lib.sendEmailReset('\ud800@x.com', 'r9', '', 'javascript:alert(1)'),
			500,
			'Internal Server Error',
			'Error reported to Dev Team.'
		)
	})

	it('sendResetPwdConfirmationHash: a bad APP_DOMAIN answers 500 before the address answers 400', async () => {
		const saved = process.env['APP_DOMAIN']
		process.env['APP_DOMAIN'] = 'javascript:alert(1)'
		try {
			const badBase = new SocketLabsLib()
			injectClient(badBase, sendStub)

			await expectGraphQLErrorAsync(
				() => badBase.sendResetPwdConfirmationHash('\ud800@x.com', 'Ada', 'h9'),
				500,
				'Internal Server Error',
				'Error reported to Dev Team.'
			)
		} finally {
			if (saved === undefined) delete process.env['APP_DOMAIN']
			else process.env['APP_DOMAIN'] = saved
		}
	})
})
