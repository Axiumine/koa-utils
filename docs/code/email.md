# Email (SocketLabs)

This section documents the transactional email client used to send account-lifecycle emails (signup verification, password reset, OTP, account moderation notices, dev-team alerts) through [SocketLabs](https://www.socketlabs.com/). The package exposes two things: `SocketLabsLib`, a class tied to this package's own copy and environment variables, and `createSocketLabsSender`, a factory for a function that sends one mail you composed yourself (see [`createSocketLabsSender`](#createsocketlabssender)). `SocketLabsLib` sends through that same factory, builds a `fetch` client for the SocketLabs Injection API (no SocketLabs package; see [The built-in client](#createsocketlabssender)), builds each message's copy (a mix of hard-coded strings and `platformName`-templated text), wraps it in an HTML template, and reports delivery failures to Sentry. The copy itself is built by small internal modules under `src/private/email/` (see [Internal Helpers](./internal.md#email--message-builders-and-html-escaping)), so each public method only names the builder and the recipient. All public send methods funnel through the same private `sendTemplate` helper, so template wrapping and Sentry error capture are centralized; `sendTemplate` hands the finished message to `createSocketLabsSender`. Every value a method places in the HTML part is HTML-escaped (see [HTML escaping](#html-escaping)).

## `SocketLabsLib`

**Import:** `import { SocketLabsLib } from '@axiumine/koa-utils/email/SocketLabsLib'`

**Signature:**
```ts
export class SocketLabsLib {
	private readonly platformName: string
	private readonly linkBase: string
	private readonly emailFrom: string
	private client: ISocketLabsClient
	private readonly emailHtmlHeader1: string
	private readonly emailHtmlHeader2: string
	private readonly emailHtmlFooter: string

	constructor(htmlHeader1: string = '', htmlHeader2: string = '', htmlFooter: string = '')
}
```

Constructs a SocketLabs client and prepares the reusable HTML wrapper used by every send method. On instantiation it:

- Creates `new SocketLabsClient(parseInt(process.env.SOCKETLABS_SERVER_ID || '0'), \`${process.env.SOCKETLABS_SERVER_APIKEY}\`, { requestTimeout: 120, numberOfRetries: 3 })` — the API key is wrapped in a template literal, so when `SOCKETLABS_SERVER_APIKEY` is unset the client receives the string `"undefined"`, not JavaScript `undefined`.
- Reads `process.env.PLATFORM_NAME` into `platformName` (used in subjects/bodies and as the `emailFromName`).
- Reads `process.env.APP_DOMAIN` into `linkBase` (base URL used to build verification/reset links), a plain read that never throws (the private `readAppLinkBase()`; an unset variable reads as the text `undefined`). It is not checked here: `new SocketLabsLib()` succeeds whatever `APP_DOMAIN` holds, and the base is validated when a send method builds a link from it (see [Link base validation](#link-base-validation)).
- Reads `process.env.EMAIL_FROM` into `emailFrom` (the `From` address for every message).
- If `htmlHeader1` / `htmlHeader2` / `htmlFooter` are not supplied (or are `''`), falls back to the internal boilerplate `FALLBACK_HEADER_1` / `FALLBACK_HEADER_2` / `FALLBACK_FOOTER` (an XHTML 1.0 Transitional doctype + a 600px centered table body, defined in `src/private/email/htmlFrame.mts`). These three fragments become `emailHtmlHeader1`, `emailHtmlHeader2`, `emailHtmlFooter` and are concatenated around every outgoing message body as `emailHtmlHeader1 + escapeHtml(subject) + emailHtmlHeader2 + htmlBody + emailHtmlFooter` (see `sendTemplate` below). The three fragments you pass in are inserted as HTML unchanged.
- Calls `loadEnv()` at module load time (the internal `dotenv` facade: `dotenv.config()` when `dotenv` is installed, nothing otherwise).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| htmlHeader1 | string | First half of a custom HTML header (rendered before the subject). Defaults to the built-in fallback when `''`. Inserted as HTML, not escaped. |
| htmlHeader2 | string | Second half of a custom HTML header (rendered after the subject, before the body). Defaults to the built-in fallback when `''`. |
| htmlFooter | string | Custom HTML footer appended after the body. Defaults to the built-in fallback when `''`. |

**Notes:** Env vars read at construction: `SOCKETLABS_SERVER_ID`, `SOCKETLABS_SERVER_APIKEY`, `PLATFORM_NAME`, `APP_DOMAIN`, `EMAIL_FROM`. `alertDevTeam` additionally reads `DEV_TEAM_EMAIL` at send time. The private `client` field is an `ISocketLabsClient` built in the constructor with `requestTimeout: 120` and `numberOfRetries: 3`; the specs assign a double to it. All public send methods below are instance methods of this class, invoked as `new SocketLabsLib().sendXxx(...)`.

### HTML escaping

Every value a send method places in the HTML part is escaped for its context; the plain-text part and the subject line carry the raw value, because they are not HTML. One internal helper does the escaping, `escapeHtml` in `src/private/email/escapeHtml.mts`: it maps `&`, `<`, `>`, `"` and `'` to `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;` and leaves every other character, non-ASCII included, as it is. Text that is fixed in the library (the copy of the moderation notices, for example) is not escaped, so nothing is escaped twice.

| Value | Where it lands in the HTML part | Handling |
|---|---|---|
| `name` (every method that takes one) | greeting text | `escapeHtml` of the greeting (` ${name}`) |
| `err` of `alertDevTeam` | paragraph text | `escapeHtml` |
| `otp` of `sendSubscriptionEmail` and `sendOTP` | paragraph text | `escapeHtml` |
| `PLATFORM_NAME` (`platformName`) | paragraph text and link text | `escapeHtml` |
| the finished link (`linkBase` or `APP_DOMAIN`, `linkPath`, the address, the hash) | `href='...'` and the visible link text | `escapeHtml` of the whole URL, once as attribute value and once as text. The address inside the URL is `encodeURI`-encoded, and `#`, `?` and `/` are escaped on top (`%23`, `%3F`, `%2F`): `encodeURI` leaves those three, and a URL parser reads them as the start of a fragment, a query or another path segment, so `a#b@example.com` used to link to `/check/verify-email/a`. `encodeURIComponent` is not used for the whole address because it would rewrite `@` and `+` in that link; an address without `#`, `?` or `/` gives the same bytes as before. |
| the subject | the `<title>` between the two header halves | `escapeHtml` (the subject line itself is unchanged) |
| `title` of `getHtmlHeader` | `<title>` | `escapeHtml` |
| `idPost`, `name`, `surname` and `_id` of `sendEmailPostReported` | paragraph text | `escapeHtml` |
| `times` of `wrongHash` | paragraph text | not escaped: it is a number |

Observable change in the HTML part only: a name, message, code or link that contains `&`, `<`, `>`, `"` or `'` now appears escaped in the HTML source (it renders as typed in the mail client). For example `&` inside the query string of the legacy reset link of `sendResetPwdConfirmationHash` is `&amp;` in the `href` and in the link text. Pass plain text, not text you escaped yourself: a value that already holds entities (a name of `O&#39;Brien`, a `PLATFORM_NAME` of `Tom &amp; Jerry`) is escaped again and its entity shows literally (`O&amp;#39;Brien`). Versions through 7.1.0 told you to escape such values before passing them; that advice is withdrawn for `name`, `err`, `otp`, the ids, the subject, `PLATFORM_NAME` and the per-call `linkBase`. Not escaped, by design: the `htmlHeader1`, `htmlHeader2` and `htmlFooter` fragments you pass to the constructor, which are inserted as HTML unchanged. The `linkBase` you supply (and `APP_DOMAIN`) is escaped with the rest of the URL, so a quote or angle bracket in it cannot leave the attribute, and its scheme is checked before it is used (next section).

### Link base validation

Every link a send method builds starts from a base: the `linkBase` argument of `sendEmailVerify` and `sendEmailReset`, or `APP_DOMAIN` (read once in the constructor) for those two when `linkBase` is omitted and always for `sendEmailChangeVerify`, `sendWelcome`, `sendSubscriptionEmail`, `sendResetPwdConfirmation` and `sendResetPwdConfirmationHash`. Escaping does not make a base safe: a `javascript:` base survives `escapeHtml` and becomes the target of the link. So before a base is placed in a link or an `href`, `httpLinkBase` (`src/private/email/messageParts.mts`) checks it with the WHATWG URL parser (`URL.parse`), judging the parsed URL and not a string prefix. A base passes only if all three hold:

- its parsed scheme is `http:` or `https:` (the parser lower-cases it, so `HTTPS://...` passes);
- the parsed URL has no user name and no password, because `https://good@evil.example` goes to `evil.example` while reading as `good`;
- the string contains no control character, no whitespace and no backslash, because the parser strips or rewrites those (`" javascript:..."` and `"java\tscript:..."` parse to the `javascript:` scheme, `\` becomes `/`), and the base is emitted as written, so what is checked has to be what is sent.

Everything else is refused: any other scheme (`javascript:` in any case or spelling, `data:`, `vbscript:`, `file:`, `ftp:`, `mailto:`, `ws:`, `blob:`), a scheme-relative `//evil.example`, a path, a host with no scheme (`example.com`, `localhost:3000`), the empty string, and the string `undefined` that an unset `APP_DOMAIN` turns into. A refused base makes the send method reject with `throwInternalError()`: HTTP status 500, title `Internal Server Error`, description `Error reported to Dev Team.` (see [`throwInternalError`](./graphql-errors.md#throwinternalerror)). No message is built and nothing is sent. A passing base is not lower-cased and no slash is added to it. Where a path is joined to it (the verify, reset and email-change links, the subscription link, the legacy reset link) every trailing slash of the base is dropped first, so `https://app.example.com/` and `https://app.example.com` give the same link; through 11.0.0 the email-change, subscription and legacy reset links kept that slash and carried `//` in the path. Where the base itself is shown, as a link or as text (the home link of `sendWelcome` and `sendResetPwdConfirmation`, the platform-name link of `sendSubscriptionEmail`, the "log in at" text of `sendResetPwdConfirmationHash`), it is used as written. A base without a trailing slash is joined exactly as before.

Two consequences to know. `APP_DOMAIN` is checked when a link is built, not in the constructor, so a process with an unset or schemeless `APP_DOMAIN` still starts and still sends the mails that carry no link (`accountDisabled`, `wrongHash`, `sendOTP`, ...); a send that needs the base now rejects with the 500 above where it used to mail a broken link. A caller that wraps the send, such as the fire-and-forget reset mail, sees that rejection like any other send failure. Two post-commit callers catch it instead and report it to Sentry: `updatePassword` (the confirmation mail) and `enableEmailAccess` (the welcome mail of the email-verification link). In both the data change has already committed, so a rejection there must not turn a successful request into an error. `signUp` does not reach that case for a bad `APP_DOMAIN`: it checks the base (`isAppLinkBaseUsable()`) after the password check and before it opens a session, and answers `500 Internal Server Error` before any row is written (see [`signUp`](./graphql-mutations.md#signup)); a send that still fails after the commit (for example the provider) is reported to Sentry and `signUp` answers `true`. For the verification link this means a deployment with a bad `APP_DOMAIN` still activates the account and redirects to `/x/registration-done`; only the welcome mail is lost. And a good per-call `linkBase` does not depend on `APP_DOMAIN`: it is the only base those two methods read when it is given.

### An address with an unpaired surrogate

A link carries the recipient's address, and `encodeURI` / `encodeURIComponent` throw `URIError` on an unpaired UTF-16 surrogate (a lone `\ud800` to `\udfff`, which a JSON request can carry). The package's own resolvers stop such an address in `checkEmailLen`. A consumer who calls a link method with an address no resolver has checked (their own email-change mutation is the likely case, because `newEmailTmp` is written by consumer code) used to get a raw `URIError` rejection: no status, a 500 for the client and a Sentry event. Since 12.0.0 the four methods that put the address in a link, `sendEmailVerify`, `sendEmailChangeVerify`, `sendEmailReset` and `sendResetPwdConfirmationHash`, reject with the same typed 400 as `checkEmailLen` (`Bad Request`, `Email contains invalid characters`, through the private `assertNoLoneSurrogate`) and send nothing. A well-formed pair (an emoji) passes. The empty address and one over 255 characters are not checked here: that stays the job of `checkEmailLen`. A bad link base still answers first: the 500 of [Link base validation](#link-base-validation) comes before this 400. Only the address is checked: a hash with an unpaired surrogate, which the package never mints, would still make `sendResetPwdConfirmationHash` reject with `URIError`.

### `sendEmailVerify(emailTo, hash, name = '', linkBase = APP_DOMAIN, linkPath = '/check/verify-email')`

**Signature:**
```ts
async sendEmailVerify(
	emailTo: string,
	hash: string,
	name: string = '',
	linkBase: string = this.linkBase,
	linkPath: string = '/check/verify-email'
): Promise<boolean>
```

Sends the signup verification email. Builds `link = ${linkBase}${linkPath}/${email}/${hash}`, with the address `encodeURI`-encoded and `#`, `?` and `/` escaped as `%23`, `%3F`, `%2F` (see [HTML escaping](#html-escaping)), and an HTML anchor built from the escaped link (`htmlLink(link)`, which calls `StringLib.makeLink`). Subject is `Confirm your email for ${platformName}`; body text asks the recipient to confirm registration by opening the link.

`linkBase` and `linkPath` were added in 5.8.0 and are the only two link segments in this class that are not fixed at construction. They exist because one backend can register accounts for more than one front-end — a customer site alongside an operator panel, say — and each audience's confirmation link has to land on that audience's own domain, which a single constructor-time `APP_DOMAIN` read cannot express. Both default to the pre-5.8.0 behaviour exactly, so existing callers are unaffected.

A trailing slash on `linkBase` and a missing leading slash on `linkPath` are normalised away before the join: the caller supplies configuration, not a pre-joined URL, so `//check` and `example.comcheck` are corrected rather than surfaced to a user mid-registration. The same normalisation applies to every link this class joins a path to: `sendEmailChangeVerify`, `sendSubscriptionEmail` and `sendResetPwdConfirmationHash` strip trailing slashes from `APP_DOMAIN` too, so `APP_DOMAIN=https://app.example.com/` gives `https://app.example.com/check/verify-change-email/...` and not `https://app.example.com//check/...` (through 11.0.0 only the verify and reset links did). Where the base is itself the link (the home link of `sendWelcome` and `sendResetPwdConfirmation`) it is used as written.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| hash | string | Verification hash embedded in the confirmation link. |
| name | string | Optional recipient name; prefixed with a space (`fixName`) and interpolated as `Hi${nameFixed},`; escaped in the HTML part. |
| linkBase | string | Scheme + host the confirmation link points at. Defaults to the instance's `linkBase`, i.e. `APP_DOMAIN`. Must be an absolute `http:` / `https:` URL, otherwise the call rejects with the 500 `Internal Server Error` (see [Link base validation](#link-base-validation)). Trailing slashes are stripped. |
| linkPath | string | Route prefix the receiving service listens on. Defaults to `/check/verify-email`. A leading slash is added when absent. |

**Returns:** `Promise<boolean>` — `true` if SocketLabs accepted the send, `false` if the send call rejected (captured to Sentry inside `sendTemplate`).

### `sendEmailChangeVerify(emailTo, hash, name = '')`

**Signature:**
```ts
async sendEmailChangeVerify(emailTo: string, hash: string, name: string = ''): Promise<boolean>
```

Sends the email-change verification email, used when a user changes their login email. Link is `${APP_DOMAIN}/check/verify-change-email/${email}/${hash}`, built by the same helper as the `sendEmailVerify` link: the address `encodeURI`-encoded with `#`, `?` and `/` escaped, trailing slashes of `APP_DOMAIN` stripped. Subject reuses the same `Confirm your email for ${platformName}` copy as `sendEmailVerify`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address (the new email being confirmed). |
| hash | string | Verification hash embedded in the confirmation link. |
| name | string | Optional recipient name, same `fixName` treatment; escaped in the HTML part. |

**Returns:** `Promise<boolean>` — send success/failure.

### `sendWelcome(emailTo)`

**Signature:**
```ts
async sendWelcome(emailTo: string): Promise<boolean>
```

Sends a welcome email after successful signup/activation. Subject: `Welcome to ${platformName}`. Body links to the platform home (`htmlLink(linkBase, platformName)`, both escaped). Its link base is `APP_DOMAIN`, checked by [Link base validation](#link-base-validation): when `APP_DOMAIN` is unset or is not an absolute `http(s)` URL the call rejects with the 500 `Internal Server Error` instead of resolving `false`. The one library caller, `enableEmailAccess`, catches that rejection and reports it to Sentry, because the account is already activated when the mail is sent.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `accountDisabled(emailTo)`

**Signature:**
```ts
async accountDisabled(emailTo: string): Promise<boolean>
```

Notifies the user their account has been disabled. Fixed copy: subject `Your account has been disabled`; body `Hi, we are sorry but your account has been disabled. Contact us for more information.`

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `accountBanned(emailTo)`

**Signature:**
```ts
async accountBanned(emailTo: string): Promise<boolean>
```

Notifies the user their account has been banned. Fixed copy: subject `Your account has been banned`; body `Hi, we are sorry but your account has been banned. Contact us for more information.`

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `alertDevTeam(err)`

**Signature:**
```ts
async alertDevTeam(err: string): Promise<boolean>
```

Sends an internal alert to the dev team when a 500-level error occurs. Recipient is always `process.env.DEV_TEAM_EMAIL` (ignores any concept of `emailTo`). Subject: `${platformName} error 500`; body embeds `err` in the text part as is (`'error 500 ' + err`) and in the HTML part escaped (`'<p>error 500 <br><br>' + escapeHtml(err) + '</p>'`). A value that is not a string is converted with `String()`, as the old concatenation did.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| err | string | Error message/detail to report. Raw in the text part, HTML-escaped in the HTML part. |

**Returns:** `Promise<boolean>` — send success/failure.

**Notes:** Env var `DEV_TEAM_EMAIL` is read at call time.

### `wrongHash(emailTo, times)`

**Signature:**
```ts
async wrongHash(emailTo: string, times: number): Promise<boolean>
```

Notifies the user that they submitted an incorrect activation/verification hash, and how many attempts remain. If `times > 5`, calls `throwInternalError()` instead of sending. The activation route no longer uses it when the mailer has [`wrongHashNotice`](#wronghashnoticeemailto), which says the same without a count: no number of wrong hashes disposes of a registration, so "attempts remaining" would be false there. The email-change flow (`emailChangeHashVerify`) takes the same choice: it calls `wrongHashNotice` when the mailer has it, and this method only for a mailer without it. A mailer derived from the default one (a spread of `socketLabsVerifyEmailMailer`, an instance or a subclass of `SocketLabsLib`) has `wrongHashNotice`, so an overridden `wrongHash` is not called there either. Otherwise, `remainingTimes = 5 - times`; subject is `Wrong activation link` and the body reads `Hi, you or someone else is trying to verify your email with a wrong link. You have ${remainingTimes} attempts remaining.`

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| times | number | Number of failed hash attempts so far. |

**Returns:** `Promise<boolean>` — send success/failure (when `times <= 5`).

**Throws:** `500 Internal Server Error` (via `throwInternalError()` from `@throw/throwInternalError.mjs`, message `Error reported to Dev Team.`) — when `times > 5`.

### `tooMuchVerifyRequests(emailTo)`

**Signature:**
```ts
async tooMuchVerifyRequests(emailTo: string): Promise<boolean>
```

Notifies the user they've exceeded the allowed number of email-verification attempts and must repeat the registration request. Fixed copy, subject `Too many attempts to verify your email`. No guard of the package sends it any more (a wrong hash never disposes of a registration); it stays so that a consumer mailer and a direct call still work.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `hashReqTooOld(emailTo)`

**Signature:**
```ts
async hashReqTooOld(emailTo: string): Promise<boolean>
```

Notifies the user that the activation link they're using is more than 3 days old and expired, and that they must repeat the registration request. If the site then tells them that the address is already registered (under `onAbandon` `'keep'` or `'soft-delete'` the row stays, and a new sign-up answers 409), the mail tells them to try the password reset of the site, or to contact the site if that does not help. The mail promises no more than that, because the reset is a way back under `'keep'` only: there the pending row is still unflagged, and a reset sets the password and confirms the address. Under `'soft-delete'` the row is a tombstone (`account.deleted` is set), so `signUp` classes it as taken (409, the "already valid" notice), `getResetPwd` answers `null` for it (the reset is refused like an unknown address), and the activation guard refuses it: sign-up, activation and the password reset all stay blocked until the consumer clears the flag or handles the row. Subject: `Activation link expired`. Text: `Hi, the activation link you are trying to use is older than 3 days and has expired. Repeat the registration request. If the site tells you that the address is already registered, try the password reset of the site, or contact the site if that does not help.`

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `emailChangeRequestTooOld(emailTo)`

**Signature:**
```ts
async emailChangeRequestTooOld(emailTo: string): Promise<boolean>
```

Tells the owner of a new address that the link to confirm the change of email is older than 3 days and has expired, so the address on the account has not changed. Subject: `Email change link expired`. Text: `Hi, the link to confirm your new email address is older than 3 days and has expired, so your email address has not been changed. If you still want to change it, ask for the change again from your account.` It never mentions the activation link or registering again, which `hashReqTooOld` does and which would mislead a person who is changing the address of an account they already use. New in 12.0.0, the optional `emailChangeRequestTooOld` member of [`IVerifyEmailMailer`](./lib-access.md#iverifyemailmailer); `emailChangeHashVerify` sends it and falls back to `hashReqTooOld(email)` when the mailer lacks it. `throttleMailer` offers it only when the wrapped mailer has it, under the key `emailChangeRequestTooOld:<address>`.

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `wrongHashNotice(emailTo)`

**Signature:**
```ts
async wrongHashNotice(emailTo: string): Promise<boolean>
```

Notifies the user that someone submitted a wrong activation hash for their address, with no count of attempts and no word of a limit. Subject: `Wrong activation link`. Text: `Hi, you or someone else is trying to verify your email with a wrong link. If it was not you, you can ignore this mail: the correct link in your own mail still works until it expires.` New in 12.0.0, the optional `wrongHashNotice` member of [`IVerifyEmailMailer`](./lib-access.md#iverifyemailmailer); `handleIfHashBad` (the activation route) and `emailChangeHashVerify` send it while the strike is at most 5 and fall back to `wrongHash(email, strike)` when the mailer lacks it. The email-change flow has no lockout, so it sends no count of attempts remaining.

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure. Never throws for a count: it takes none.

### `registrationPending(emailTo)`

**Signature:**
```ts
async registrationPending(emailTo: string): Promise<boolean>
```

Tells an address that somebody tried to register it again while it is not confirmed yet, and that the way to finish is the password reset of the site, which also confirms the address. Subject: `Registration not completed`. Text: `Hi, somebody tried to register this address again, but the address is not confirmed yet. To finish, use the password reset of the site: it confirms your address and sets your password. If it was not you, you can ignore this mail.` It never mentions the activation link: a person sent back to a link may activate a password somebody else chose. New in 12.0.0, the optional `registrationPending` member of `IVerifyEmailMailer`; `signUp` sends it for an unconfirmed, unflagged row and falls back to `emailAlreadyValid` when the mailer lacks it.

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

### `emailAlreadyValid(emailTo)`

**Signature:**
```ts
async emailAlreadyValid(emailTo: string): Promise<boolean>
```

Notifies the user their account is already active/valid and they can log in directly. Subject: `Account already valid`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |

**Returns:** `Promise<boolean>` — send success/failure.

**Notes:** Sent from `signUp`'s duplicate-account path alongside a 409 throw (see `graphQL/schema/mutations/signUp.mts` — both the "already valid" email and the 409 error are intentional for privacy/timing reasons; do not remove either side). `signUp` sends it through `defaultVerifyEmailMailer`, so one address is mailed at most once per 15 minutes per process however often `signUp` is called for it, and the 409 is thrown every time; this class itself does not debounce (see [`lib-access.md`](./lib-access.md)).

### `sendSubscriptionEmail(emailTo, otp)`

**Signature:**
```ts
async sendSubscriptionEmail(emailTo: string, otp: string): Promise<boolean>
```

Sends an OTP-based subscription-activation email. Subject: `` Activate your ${platformName} account ``. Builds `url = ${APP_DOMAIN}/x/emailVerify` (trailing slashes of `APP_DOMAIN` stripped) and includes both a clickable link and the `otp` code in the body (`otp` is escaped in the HTML part).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| otp | string | One-time activation code shown in the email body; HTML-escaped in the HTML part. |

**Returns:** `Promise<boolean>` — send success/failure.

### `sendResetPwdConfirmation(emailTo, name = '')`

**Signature:**
```ts
async sendResetPwdConfirmation(emailTo: string, name: string = ''): Promise<boolean>
```

Confirms that a password reset has completed and the user can now log in. Subject: `Password reset for ${platformName}`. Links to `linkBase` (the platform home), not a hash-specific URL.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| name | string | Optional recipient name, `fixName`-prefixed. |

**Returns:** `Promise<boolean>` — send success/failure.

### `sendResetPwdConfirmationHash(email, name, hash)`

**Signature:**
```ts
async sendResetPwdConfirmationHash(email: string, name: string, hash: string): Promise<boolean>
```

Legacy password-reset confirmation email. Subject: `` Password change confirmation for ${platformName} ``, used both as the sent subject and inside the HTML body via `getHtmlHeader(subject)` (the title is escaped). Builds `linkReset = ${APP_DOMAIN}/index.php?q=reset&hash=${hash}&email=${email}` (trailing slashes of `APP_DOMAIN` stripped), with `hash` and `email` each through `encodeURIComponent` and `%40` written back as `@`: a query value needs `+`, `&`, `#`, `=` and `?` escaped, or a query parser reads `john+tag@gmail.com` as `john tag@gmail.com` and `o'brien&co@example.com` as `o'brien`. An ordinary address and hash give the same bytes as before; `john+tag@gmail.com` now ends the link in `email=john%2Btag@gmail.com`. The plain-text part does not carry it, and in the HTML part the whole URL is escaped, so its `&` separators read `&amp;`. Unlike the other send methods, the HTML body here is built with the public `getHtmlHeader(subject)` / `getHtmlFooter()` helpers (a full standalone `<html>...</html>` document) rather than relying only on the constructor's `emailHtmlHeader1/2`/`emailHtmlFooter` fallback — because `sendTemplate` unconditionally wraps whatever `htmlBody` it's given with `emailHtmlHeader1 + escapeHtml(subject) + emailHtmlHeader2 + htmlBody + emailHtmlFooter`, the final message ends up with the fallback template wrapped around a second, complete HTML document. This double-wrapping is a pre-existing behavior, not a bug introduced here. Send errors are caught locally: on failure, `Sentry.captureException(e)` is called and the method returns `false` instead of throwing.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Recipient address. |
| name | string | Recipient name (no default; always interpolated as `'Hi ' + name`, unlike the other methods' `fixName` treatment). HTML-escaped in the HTML part. |
| hash | string | Reset-confirmation hash embedded in `linkReset` (escaped as part of the URL in the HTML part). |

**Returns:** `Promise<boolean>` — the `sendTemplate` result on success, or `false` if the send throws (reported to Sentry).

### `sendEmailReset(emailTo, hash, name = '', linkBase = APP_DOMAIN, linkPath = '/x/reset')`

**Signature:**
```ts
async sendEmailReset(
	emailTo: string,
	hash: string,
	name: string = '',
	linkBase: string = this.linkBase,
	linkPath: string = '/x/reset'
): Promise<boolean>
```

Sends the "reset your password" email with a hash-bearing link. Builds `link = ${linkBase}${linkPath}/${email}/${hash}`, the address `encodeURI`-encoded with `#`, `?` and `/` escaped as `%23`, `%3F`, `%2F`. Subject: `Password reset for ${platformName}`.

`linkBase` and `linkPath` were added in 5.9.0, for the reason `sendEmailVerify` got them in 5.8.0: one backend serving two front-ends has two hosts and a single constructor-time `APP_DOMAIN` read cannot express both, so a customer asking for a reset was mailed the operator panel — a page that cannot complete the reset. The pair has to move together with the verification one, because an account that confirmed its address on one front-end and then resets its password on another has been sent to two different sites for two halves of the same login. Both default to the pre-5.9.0 behaviour exactly, and the same trailing-slash / missing-leading-slash normalisation applies.

⚠️ Unlike `sendEmailVerify`'s, this link is consumed by a **front-end route**, not by a backend router: the page reads the email and hash out of its own path and calls `updatePassword`. `linkPath` therefore names a route in whatever app `linkBase` serves and has to agree with that app's router, not with a service mount point. Nothing on the server fails when it does not — only a person following a dead link ever finds out. Most callers should reach this through [`createResetPwdMailer`](./lib-access.md#resetpwdmailer) rather than passing the two arguments here directly.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| hash | string | Reset hash embedded in the link. |
| name | string | Optional recipient name, `fixName`-prefixed; escaped in the HTML part. |
| linkBase | string | Scheme + host the reset link points at. Defaults to the instance's `linkBase`, i.e. `APP_DOMAIN`. Must be an absolute `http:` / `https:` URL, otherwise the call rejects with the 500 `Internal Server Error` (see [Link base validation](#link-base-validation)). Trailing slashes are stripped. |
| linkPath | string | Front-end route prefix that renders the new-password form. Defaults to `/x/reset`. A leading slash is added when absent. |

**Returns:** `Promise<boolean>` — send success/failure.

### `htmlFooter()`

**Signature:**
```ts
htmlFooter(): string
```

Public "fallback footer" fragment: `'</p></td>' + '  </tr>' + ' </table>' + '</body>'` (`FALLBACK_FOOTER` in `src/private/email/htmlFrame.mts`). Marked with a `/** fallback footer */` doc comment and callable externally. Its output is identical to `getHtmlFooter()`.

**Returns:** `string` — closing `</p></td></tr></table></body>` HTML fragment.

### `sendOTP(emailTo, otp)`

**Signature:**
```ts
async sendOTP(emailTo: string, otp: string): Promise<boolean>
```

Sends a one-time-password email. Subject: `` OTP code for ${platformName} ``; body text: `` To confirm your subscription on ${platformName}, enter the following OTP code: ${otp} `` (text and HTML; in the HTML part `platformName` and `otp` are escaped).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| otp | string | One-time password code shown in the email body; HTML-escaped in the HTML part. |

**Returns:** `Promise<boolean>` — the `sendTemplate` result on success, or `false` if the send throws. Errors thrown while sending are caught and reported to Sentry via `Sentry.captureException(e)` rather than propagated.

### `sendEmailPostReported(userInfo, idPost)`

**Signature:**
```ts
async sendEmailPostReported(userInfo: IUserInfo, idPost: number | string): Promise<boolean>
```

Sends an internal notification that a post has been reported/flagged to `process.env.DEV_TEAM_EMAIL`, the same recipient `alertDevTeam` uses. Subject: `'Post ' + idPost + ' reported'`. Body interpolates the reporting user's name/surname/id from `userInfo` and the post id; these come from user data, so they are escaped in the HTML part and raw in the text part. Uses `getHtmlHeader(subject)` / `getHtmlFooter()` to build the HTML body (same double-wrapping consideration as `sendResetPwdConfirmationHash`, since `sendTemplate` re-wraps it again).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| userInfo | `IUserInfo` | Info about the user who filed the report (module-internal interface — shape below). |
| idPost | number \| string | Identifier of the reported post, interpolated into subject/body (escaped in the HTML part and in the HTML `<title>`). |

`IUserInfo` shape: `{ _id: string; personalData: { name: string; surname: string } }`.

**Returns:** `Promise<boolean>` — send success/failure.

**Notes:** `IUserInfo` is declared in this file but not exported and has no `package.json` export entry — it is internal to `SocketLabsLib`. An earlier, near-identical implementation of this method is preserved as a commented-out block above `sendEmailChangeVerify` in the source, along with a note on timeouts: the client retries a timed-out send (`numberOfRetries: 3`, a wait of 1 to 10 s before each retry) and, when the last try times out too, the send is reported as failed; this class adds no retry of its own.

### `getHtmlHeader(title)`

**Signature:**
```ts
getHtmlHeader(title: string): string
```

Public helper that returns a complete standalone HTML document opening (doctype, `<html>`, `<head>` with the given `title` in a `<title>` tag, viewport meta, then `<body>` and an opening 600px-wide centered `<table>`/`<tr>`/`<td>`/`<p>`). Used by `sendResetPwdConfirmationHash` and `sendEmailPostReported` to build their HTML bodies. The `title` argument is HTML-escaped before it goes into `<title>title</title>`; pass plain text, not pre-escaped text.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| title | string | Plain text used as the document `<title>` (also typically the email subject); escaped by the method. |

**Returns:** `string` — opening HTML fragment ending mid-`<p>`, to be closed by `getHtmlFooter()`.

### `getHtmlFooter()`

**Signature:**
```ts
getHtmlFooter(): string
```

Public closing counterpart to `getHtmlHeader`: `'</p></td>' + '  </tr>' + ' </table>' + '</body>'`. Identical output to `htmlFooter()`.

**Returns:** `string` — closing `</p></td></tr></table></body>` HTML fragment.

### `sendTemplate(emailTo, content)` — private

**Import:** _internal — not exported_.

**Signature:**
```ts
private async sendTemplate(emailTo: string, content: IEmailContent): Promise<boolean>
```

Called by every public send method (`sendEmailVerify`, `sendEmailChangeVerify`, `sendWelcome`, `accountDisabled`, `accountBanned`, `alertDevTeam`, `wrongHash`, `wrongHashNotice`, `tooMuchVerifyRequests`, `hashReqTooOld`, `emailChangeRequestTooOld`, `registrationPending`, `emailAlreadyValid`, `sendSubscriptionEmail`, `sendResetPwdConfirmation`, `sendResetPwdConfirmationHash`, `sendEmailReset`, `sendOTP`, `sendEmailPostReported`). Builds one [`createSocketLabsSender`](#createsocketlabssender) per call with `client: this.client` (so a replaced `client` is honoured) and an `onError` that reports to Sentry, then calls it with the from-address/name (`emailFrom` / `platformName`), the subject, the text body, and an HTML body computed as `emailHtmlHeader1 + escapeHtml(subject) + emailHtmlHeader2 + htmlBody + emailHtmlFooter` (every message is wrapped in the constructor's header/footer template, with the HTML-escaped subject re-inserted between the two header halves). The sender builds the `BasicMessage` and calls `client.send(basicMessage)`. The subject line and the text body are set unescaped.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| emailTo | string | Recipient address. |
| content | `IEmailContent` | `{ subject, textBody, htmlBody }` as built by the internal message modules; every value inside `htmlBody` is already escaped. Module-internal interface, `src/private/email/IEmailContent.mts`. |

**Returns:** `Promise<boolean>` — `true` on successful SocketLabs API acknowledgement; `false` if the send promise rejects (the sender's `ok`).

**Notes:** On rejection, the sender calls the lib's `onError`, which runs `Sentry.captureException(rejection, { extra: { detail: 'Error in sending the email' } })` with the raw rejection, and the method resolves `false` rather than rethrowing — callers never see the underlying SocketLabs error object directly. `sendOTP` and `sendResetPwdConfirmationHash` additionally run the send through the internal `orFalse` helper, which turns any throw into a Sentry report and `false`.

## `createSocketLabsSender`

**Import:** `import { createSocketLabsSender } from '@axiumine/koa-utils/email/createSocketLabsSender'`. Types: `ISocketLabsSenderOptions`, `ISocketLabsMessage`, `ISocketLabsSendResult` and `ISocketLabsClient`, each from `@axiumine/koa-utils/email/<name>` (type-only files).

**Signature:**
```ts
export function createSocketLabsSender(
	options: ISocketLabsSenderOptions
): (message: ISocketLabsMessage) => Promise<ISocketLabsSendResult>
```

Builds a function that sends **one mail you composed** through SocketLabs and reports the outcome as a value. It is the part of `SocketLabsLib` that talks to SocketLabs, without the copy, the HTML template, the environment variables, Sentry or `dotenv`. Use it when a service has its own mail content and its own credentials (a worker that reads them from a file, say) and should not copy the SocketLabs code.

**Peers:** none. The subpath and its four type files reach no peer, at run time or in a `.d.mts`: the client is built on Node's `fetch`, so there is no SocketLabs package and no `axios` to install or to audit. Until this change the subpath needed the optional peer `@socketlabs/email`, whose latest release (1.4.4) depends on `axios` `^0.21.1`; that peer is gone and nothing in the package imports it. `test/package/peerReach.spec.mts` (`PEER_BUDGET`) pins `[]` for all five files.

**`ISocketLabsSenderOptions`:**

| Field | Type | Description |
|---|---|---|
| serverId | `number` | SocketLabs server id. Not validated when the sender is created: one that is not a positive integer is rejected at send time as `AuthenticationValidationFailed`, nothing is sent, and the code comes back as a value. Ignored when `client` is given. |
| apiKey | `string` | SocketLabs injection API key. Not validated when the sender is created and never put in an error text. An empty or non-string key is `AuthenticationValidationFailed` at send time. Ignored when `client` is given. |
| requestTimeout | `number` (optional) | Seconds for one HTTP request, counted from the start of the request to the last byte of the answer. Default `120` (what `SocketLabsLib` passes). Must be finite and above `0`, else `RangeError('requestTimeout must be a finite number of seconds above 0')` when the sender is created. A value above about 24.8 days is capped at the longest delay a Node timer holds. |
| numberOfRetries | `number` (optional) | Times the client retries a failed request: a timeout, or a `429`, `500`, `502`, `503` or `504` answer. Default `3` (what `SocketLabsLib` passes). Must be an integer from `0` to `5`, else `RangeError('numberOfRetries must be an integer from 0 to 5')` when the sender is created. |
| client | `ISocketLabsClient` (optional) | `{ send(message: unknown): Promise<unknown> }`. Used instead of the built-in client. For tests, or a client you configure yourself; the `SocketLabsClient` of the SocketLabs Node SDK still fits it if you keep using that. `requestTimeout` and `numberOfRetries` are still checked. |
| onError | `(rejection: unknown) => void` (optional) | Called with the raw rejection of a failed send, before the sender resolves. Default: nothing. Typed `unknown` because the built-in client rejects with a `SocketLabsSendError` but a client you pass in may reject with anything. |

There is **no `endpointUrl` and no proxy option**: the built-in client always talks to `https://inject.socketlabs.com/api/v1/email`, so a value from configuration cannot redirect the key and the mail elsewhere. The endpoint is a constant of the client. The client's internal options (a different URL, the wait between tries, the randomness of the back-off) exist for the tests only, are not reachable through this factory and are not exported.

**`ISocketLabsMessage`:**

| Field | Type | Description |
|---|---|---|
| from | `string` | Sender address. |
| fromName | `string` (optional) | Display name next to `from`. Omitted: the address alone. |
| to | `string` | One recipient. |
| subject | `string` | Subject line, raw text. |
| text | `string` (optional) | Plain-text body. |
| html | `string` (optional) | HTML body, sent as given: no header, footer or escaping is added. |
| messageId | `string` (optional) | Sent as the SocketLabs `MessageId`. Omitted: none is sent. |

A message with neither `text` nor `html` is not sent: the result is `{ ok: false, code: 'MessageValidationEmptyMessage' }`.

**What the returned function does:**

1. Builds the message from `ISocketLabsMessage` (`src/private/email/socketLabsMessage.mts`). Its fields are the data fields of the SocketLabs SDK's `BasicMessage`, so a client written against the SDK reads them unchanged: `messageType: 'basic'`, `from: { emailAddress, friendlyName }`, `to: [{ emailAddress }]`, `subject`, `textBody`, `htmlBody`, `messageId`. A field with no value (`undefined`, `null`, `''`, `0`, `false`) is absent as a key, not `undefined`. The fields are read in the order `from`, `fromName`, `subject`, `text`, `html`, `to`, `messageId`, and a field that is set but is not a string throws a `TypeError` that names the field and never the value (`Invalid subject, type of 'string' was expected.`).
2. Calls `client.send(message)`.
3. On success resolves `{ ok: true }`, whatever the client resolved with.
4. On a rejection calls `onError(rejection)` with the raw value (same object, not a copy), then resolves `{ ok: false, code }`.

**`ISocketLabsSendResult`** is `{ ok: true } | { ok: false; code: string }`. `code` is `rejection.result.name` when that is a string (a SocketLabs result name: `Timeout`, `InvalidAuthentication`, `AuthenticationValidationFailed`, `Warning`, `OverQuota`, ...), otherwise `'UnknownError'`, the name for a failure that cannot be classified. Nothing else leaves the function: not a response message, not `addressResults`, not the raw error.

| Rejection | `code` |
|---|---|
| object whose `result.name` is a string (the built-in client's `SocketLabsSendError`, or an SDK `SendResponse`) | that name |
| `Error`, `TypeError`, string, number, `null`, `undefined` | `'UnknownError'` |
| object with no `result`, a `null` `result`, or a `result.name` that is not a string | `'UnknownError'` |

There is **no `try`/`catch`**. A throw from the message builder (a field that is not a string, say) or from `client.send` itself, and a throw from `onError`, make the returned promise reject; when the builder throws, `client.send` is never called, and `onError` is called only for a rejection of `client.send`'s promise. `SocketLabsLib.sendOTP` and `sendResetPwdConfirmationHash` turn such a throw into a Sentry report and `false` through the internal `orFalse`; a caller of the factory decides for itself.

**The built-in client** (`createSocketLabsClient`, `src/private/email/socketLabsClient.mts`, not exported) replaces the SocketLabs SDK and sends what the SDK sent for a basic message:

- **Request.** `POST https://inject.socketlabs.com/api/v1/email` with `Content-Type: application/json;charset=utf-8`, `Accept: application/json` and `User-Agent: @axiumine/koa-utils (nodejs <process.version>)`. The body is `{ "serverId": <serverId>, "messages": [ { subject, htmlBody, textBody, messageId, from: { emailAddress, friendlyName }, to: [ { emailAddress } ] } ] }`; a key with no value is left out.
- **Authentication.** An API key of the form `<20 characters>.<40 characters>` (61 in all) is sent as `Authorization: Bearer <key>` and is not in the body. Any other key is sent as `"apiKey"` in the body, before `serverId`, with no `Authorization` header. The key goes nowhere else.
- **Checked before anything is sent**, in this order, each giving the result name the SDK gave: `AuthenticationValidationFailed` (`serverId` not a positive integer, `apiKey` not a non-empty string), `MessageValidationEmptySubject`, `EmailAddressValidationMissingFrom`, `EmailAddressValidationInvalidFrom`, `MessageValidationEmptyMessage`, `RecipientValidationNoneInMessage`, `RecipientValidationInvalidRecipients`. An address is valid when it has at most 320 characters, exactly one `@` with something other than whitespace on both sides, and none of `,`, `;` or a space.
- **Answer.** Only a `200` is read. Its JSON `ErrorCode` names the result: `Success` resolves, any other known name (`OverQuota`, `InvalidAuthentication`, `AccountDisabled`, `InvalidData`, ...) rejects with that name. `Warning` takes the `ErrorCode` of the first entry of `MessageResults` when that is a known name (which is how a rejected recipient shows up, and a `Success` there resolves, as in the SDK). A body that is not JSON, an unknown `ErrorCode` and every status other than `200` (`201`, `3xx`, `401`, `403`, `404`, `408`, `429`, `500`, ...) reject with no `result`, hence `UnknownError`; a `429` and a `5xx` that the retries below cannot get past end that way too. The `TransactionReceipt` and the address results of the first message result ride along on the rejection.
- **Timeout.** `AbortSignal.timeout(requestTimeout x 1000)`, rounded up to a whole millisecond: one deadline for the whole request, body included. A timeout rejects with `result.name === 'Timeout'`.
- **Retries.** After a timeout or a `429`, `500`, `502`, `503` or `504` answer the client waits and tries again, up to `numberOfRetries` times, so at most `1 + numberOfRetries` requests. The wait before retry `n` (counting from 0) is `min((1 + random) x 1000 x 2^n, 10000)` ms, with `random` from 0 up to 1: 1 to 2 s, 2 to 4 s, 4 to 8 s, 8 to 10 s, then 10 s (the `promise-retry` setting of the SDK). `Retry-After` is not read, not even on a `429`: the wait is the fixed back-off. Any other `4xx` (`400`, `401`, `403`, `404`, `408`, ...), any other `5xx` and a network error (refused, reset, DNS, an invalid header value) are not retried: a network error may have reached SocketLabs, so a retry could send the mail twice.
- **Redirects** are not followed (`redirect: 'error'`): a `3xx` is a failure with no `result`, and the key and the mail never go to a `Location`.
- **What it throws away.** The error of the HTTP stack is dropped on purpose: `fetch` puts the whole header value, the API key included, in the text of the `TypeError` it raises for an invalid header value. A rejection is a `SocketLabsSendError` (an `Error` whose text is `SocketLabs send failed: <name>`, with `result` (absent when unclassified), `transactionReceipt` and `addressResults`, `null` when there are none) and holds no key, no body and no recipient in its text.

**Differences from the SDK**, all deliberate:

- A `429` is retried, with the same back-off and the same `numberOfRetries` budget as a `5xx`. The SDK never retried it. A `429` means SocketLabs rejected the request, so a retry cannot deliver the mail twice. A `429` that outlasts the retries is `UnknownError` with no `result`, as before.
- The SDK's `axios` followed up to 5 redirects and honoured `HTTP_PROXY` / `HTTPS_PROXY` on its own. This client follows no redirect, and Node's `fetch` reads the proxy variables only when Node runs with `NODE_USE_ENV_PROXY=1` (or `--use-env-proxy`).
- The SDK's timeout was an idle-socket timeout (`ECONNABORTED`), so a slow answer that kept sending bytes never timed out. Here `requestTimeout` is a deadline for the whole request.
- The `User-Agent` names this package and no longer claims `SocketLabs-node/<version>`.
- An empty `apiKey` is `AuthenticationValidationFailed` and nothing is sent; the SDK's check for it never fired and the request went out with an empty key. An empty `from` is `EmailAddressValidationMissingFrom`; the SDK threw a `TypeError` for it.
- The SDK printed `statusCode: <code>` with `console.log` on every failed attempt. This client logs nothing.
- The raw rejection is a `SocketLabsSendError` with `result.name` only. The SDK's `SendResponse` also held `result.value`, `result.message` and `responseMessage`. The address results are the objects the server sent, as they came; the SDK ran them through a converter that read lower-case keys.
- A field that is set but not a string throws a `TypeError` (the SDK threw an `Error` for most of them); an array for `to`, which the SDK's setter took, throws too, since the type is `string`.

**What `code` loses.** A failed HTTP request is classified only by what the answer says: a `401`, a `503` and `ENOTFOUND` all arrive as a rejection with no `result`, hence `UnknownError`, exactly as with the SDK, and the status and the network cause are not kept. `Warning` is also a rejection, so a consumer must decide whether it is retryable or permanent (a resend after a `Warning` may deliver the mail twice). Retries add up: with `numberOfRetries` and `requestTimeout` one send can take about `requestTimeout x (1 + numberOfRetries)` seconds plus the back-off, and a retry after a timeout can duplicate the mail. A job queue with a lease should pick `numberOfRetries: 0` and a `requestTimeout` below the lease.

**Security.** The rejections of the built-in client carry no message body and no API key, but a `SocketLabsSendError` can carry recipients (in `addressResults`) and a transaction receipt. Never log or serialise the raw rejection that `onError` receives; the default is to do nothing with it, and the `code` is what a caller should store. The sender reads no environment variable (the credentials are yours to pass), has no endpoint or proxy option, does not follow redirects, and the `RangeError` texts name the constraint, never the value or the key.

**Example:**
```ts
import { createSocketLabsSender } from '@axiumine/koa-utils/email/createSocketLabsSender'

const send = createSocketLabsSender({
	serverId: 12345,
	apiKey: await readSecret('socketlabs-api-key'),
	numberOfRetries: 0,
	requestTimeout: 20
})

const result = await send({ from: 'no-reply@example.com', fromName: 'Example', to: 'user@example.com', subject: 'Hello', text: 'Hi there' })
if (!result.ok) {
	// result.code: 'Timeout', 'InvalidAuthentication', 'UnknownError', ...
}
```

**How `SocketLabsLib` uses it.** `SocketLabsLib` keeps building `this.client` in its constructor from `parseInt(process.env.SOCKETLABS_SERVER_ID || '0')` and `SOCKETLABS_SERVER_APIKEY`, and passes `client: this.client` to a sender on every send. Its own `onError` is `Sentry.captureException(rejection, { extra: { detail: 'Error in sending the email' } })` with the raw rejection, and `sendTemplate` returns the sender's `ok` as the boolean it always returned.
