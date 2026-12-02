# Lib — Auth, Tokens, Crypto, Validation

Core, dependency-light building blocks used across the auth flow (`signUp` → `login*` → `refresh` → `logout`) and by any resolver that touches user input. This covers opaque token generation with jittered access-token TTL, the Koa cookie option presets and the `setLoginCookies` helper, bcrypt password hashing, the email-verification hash, length validators for email/password, shared numeric constants, the `escapeHtml` encoder for HTML text and quoted attribute values, the `tryCatchRethrow` error normalizer used at the edge of every mutation, an enum-membership guard, a `sleepMs` delay helper, and a small onboarding-data projector. Most of these are single-purpose functions meant to be composed inside resolvers rather than used standalone.

## `generateAccessToken`

**Import:** `import { generateAccessToken } from '@axiumine/koa-utils/lib/tokens'`

**Signature:**
```ts
export function generateAccessToken(): string
```

Generates a new access token. Internally calls a private `generateToken()` helper that wraps `randomUUID()` from `node:crypto` (the `uuid` package is no longer a peer dependency since 8.0.0; the output is the same lowercase v4 string) — the token is an opaque random UUID v4 string, not a JWT. Call this on successful login to mint the token that is returned to the client as `{ accessToken }` in the response body and stored server-side in Redis under `${REDIS_KEY}access:<uuid>`.

**Returns:** `string` — a UUID v4 string.

## `generateRefreshToken`

**Import:** `import { generateRefreshToken } from '@axiumine/koa-utils/lib/tokens'`

**Signature:**
```ts
export function generateRefreshToken(): string
```

Generates a new refresh token using the same UUID v4 generator as `generateAccessToken`. Call this on successful login; the resulting value is stored in Redis under `${REDIS_KEY}refresh:<uuid>` and set as the signed refresh cookie via `setLoginCookies` (`refresh_token`, or `__Host-refresh_token` under `REFRESH_COOKIE_HOST_PREFIX`).

**Returns:** `string` — a UUID v4 string.

## `accessTokenExpiry`

**Import:** `import { accessTokenExpiry } from '@axiumine/koa-utils/lib/tokens'`

**Signature:**
```ts
export function accessTokenExpiry(): number
```

Computes a jittered time-to-live for the access token, in **seconds**. `Math.random()` gives `[0,1)`, scaled by `61` and shifted by `30` minutes, then converted to seconds and floored — i.e. `Math.floor(((Math.random() * 61) + 30) * 60)`, which yields an integer number of seconds uniformly distributed from 1800 to 5459 (30 minutes to 90 minutes 59 seconds). The jitter is recomputed on every call (not memoized) and is intended to make token expiry timing non-uniform across sessions. **Do not replace this jitter with a constant value** — it is intentional.

**Returns:** `number` — access-token TTL in seconds, 1800 to 5459.

## `REFRESH_TOKEN_EXPIRY`

**Import:** `import { REFRESH_TOKEN_EXPIRY } from '@axiumine/koa-utils/lib/tokens'`

**Signature:**
```ts
export const REFRESH_TOKEN_EXPIRY: number // = 90 * 24 * 60 * 60
```

Fixed refresh-token lifetime in **seconds** — 90 days (`7776000`). Unlike the access token, the refresh token TTL has no jitter. Used by `setLoginCookies` to compute the cookie's `maxAge` (`REFRESH_TOKEN_EXPIRY * 1000`, converting to milliseconds) and should be used consistently wherever the refresh Redis entry's TTL is set.

**Returns:** `number` — `7776000` (90 days in seconds).

## `accessTokenOptions`

**Import:** `import { accessTokenOptions } from '@axiumine/koa-utils/lib/tokenOptions'`

**Signature:**
```ts
export const accessTokenOptions: {
	httpOnly: boolean
	sameSite: string
	secure: boolean
}
```

Cookie-options preset for an access-token cookie, built by spreading a private `baseOptions` object (`{ httpOnly: true, sameSite: 'Strict', secure: false }`) with no additional overrides. Through 11.x the preset also carried `expirationDate: 0`; it was removed in 12.0.0 because `expirationDate` is not an HTTP cookie attribute (it belongs to the browser-extension cookie API), the cookies library ignored it and it never reached a `Set-Cookie` header. Code that read `accessTokenOptions.expirationDate` no longer compiles. Not currently consumed elsewhere in this package (the access token is returned in the response body, not set as a cookie, in the shipped mutations) but is exported for consumers that do want to cookie-store the access token. Importing this module has the side effect of calling the internal `loadEnv()` (`dotenv.config()` when `dotenv` is installed).

**Notes:** `secure: false` is intentional — TLS is terminated at Nginx, which is expected to rewrite/enforce `secure` at the reverse-proxy layer. Do not change this in source.

## `refreshTokenOptions`

**Import:** `import { refreshTokenOptions } from '@axiumine/koa-utils/lib/tokenOptions'`

**Signature:**
```ts
export const refreshTokenOptions: {
	httpOnly: boolean
	sameSite: string
	secure: boolean
}
```

Cookie-options preset for the `refresh_token` cookie, spread from the same private `baseOptions` as `accessTokenOptions` (`{ httpOnly: true, sameSite: 'Strict', secure: false }`, without `expirationDate` since 12.0.0, see `accessTokenOptions`). Used by `setLoginCookies` (merged with `maxAge`) and, to clear the cookie (`ctx.cookies.set(<name>, '', refreshTokenOptions)`), by the `logout` mutation and by `authenticatedLogoutHandler` on its `204` path (the session is already gone, so the request ends before the mutation runs). The cookie name is not part of the preset: it is `refresh_token`, or `__Host-refresh_token` under `REFRESH_COOKIE_HOST_PREFIX` (see `setLoginCookies`). Importing this module has the side effect of calling the internal `loadEnv()` (`dotenv.config()` when `dotenv` is installed).

**Notes:** `secure: false` is intentional — TLS is terminated at Nginx, not in this cookie config. Do not change this in source.

## `setLoginCookies`

**Import:** `import { setLoginCookies } from '@axiumine/koa-utils/lib/setLoginCookies'`

**Signature:**
```ts
export function setLoginCookies(ctx: IContextLogin, refreshToken: string): void
```

Sets the refresh cookie on the Koa context after a successful login or refresh. Merges `refreshTokenOptions` with a computed `maxAge` of `REFRESH_TOKEN_EXPIRY * 1000` (Koa's cookie `maxAge` is in milliseconds, while `REFRESH_TOKEN_EXPIRY` is in seconds). Call this once per login/relogin, immediately after generating and persisting the new refresh token to Redis.

**The name of the cookie** follows the environment variable `REFRESH_COOKIE_HOST_PREFIX`, read at each call (a private function, `refreshCookieMode()`, never at module evaluation). Unset, empty or `false`: the cookie is `refresh_token`, one `ctx.cookies.set` call, exactly as before the variable existed. `true`: `__Host-refresh_token` is set and the old `refresh_token` pair is expired (two calls). `migrate`: `__Host-refresh_token` is set, and the old pair as well. If the request carries a complete `__Host-` pair (`ctx.request.header.cookie` holds `__Host-refresh_token` and `__Host-refresh_token.sig`; only the host itself can have set it, so this browser and this proxy handle the new name) the old pair is expired instead; otherwise the old pair is set with the same value, so a browser or a proxy rule that drops the new cookie leaves the user where they are today. A context with no `request` or no `Cookie` header counts as not proven. Koa adds the `.sig` cookie of each name, signed over `<name>=<value>`, when the app has keys. Any other value of the variable throws a plain `Error` that names it, before any cookie is set. The `__Host-` name is accepted by a browser only from the host itself, over TLS, with `Path=/` and no `Domain`: your proxy must add `Secure` to it (the package never does: `secure: false` stays in source). What the name stops and does not stop, the proxy rules, the order of the switch and what a return to unset costs are in `docs/security.md` (L28 and section 8 of "Upgrading from 11.x"). The unit specs prove these headers on a real Koa app, not a browser.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| ctx | `IContextLogin` | Koa-like context exposing `cookies: ICookies`, and optionally `request.header.cookie` (read only under `migrate`, to see whether the browser holds a complete `__Host-` pair) |
| refreshToken | `string` | The newly generated refresh token to store in the cookie |

**Returns:** `void`.

**Throws:** a plain `Error` that names `REFRESH_COOKIE_HOST_PREFIX` when it holds a value other than unset, empty, `false`, `migrate` or `true`.

**Notes:** Does not implement "remember me" cookie variants (see inline comment `// if remember me, generate ?`) — currently a single fixed 90-day `maxAge` regardless of caller intent.

## `ICookies`

**Import:** `import { ICookies } from '@axiumine/koa-utils/lib/ICookies'`

**Signature:**
```ts
export type ICookies = {
	set(key: 'access_token' | TRefreshCookieName, value: string, options: Options): void
	get(key: 'access_token' | TRefreshCookieName): string | undefined
}
```
where `TRefreshCookieName` is `'refresh_token' | '__Host-refresh_token'`, a type of the private module `refreshCookieMode` (it is not exported for use; the `.d.mts` imports it by relative path).
where the (unexported) `Options` shape is:
```ts
type Options = {
	httpOnly?: boolean
	sameSite?: string
	secure?: boolean
	path?: string
	expirationDate?: number
	maxAge?: number
}
```

`expirationDate` stays in this options type, optional, so a consumer's own object literal or mock still compiles; the package presets no longer set it and nothing in the package reads it. Minimal structural type for a Koa-style `ctx.cookies` object, restricted to the cookie keys this library manages (`access_token`, `refresh_token` and `__Host-refresh_token`). Used as the shape backing `IContextLogin.cookies` and consumed by `setLoginCookies`; implement/mock this interface in tests instead of depending on the full Koa `Context` type.

## `encryptPassword`

**Import:** `import { encryptPassword } from '@axiumine/koa-utils/lib/encryptPassword'`

**Signature:**
```ts
export async function encryptPassword(pwd: string): Promise<string>
```

Hashes a clear-text password with bcrypt (`@node-rs/bcrypt`) using a fixed cost factor of `SALT_ROUNDS = 14` (imported from the internal, non-exported `@private/lib/access/Constants.mjs`). Always use this function to hash a password before persisting it — never call `@node-rs/bcrypt` directly.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| pwd | `string` | Clear-text password to hash |

**Returns:** `Promise<string>` — the bcrypt hash string.

**Notes:** `SALT_ROUNDS = 14` is intentional; do not lower it for performance. `SALT_ROUNDS` itself is an internal constant and is not part of this package's public `exports`.

## `compareHashAsync`

**Import:** `import { compareHashAsync } from '@axiumine/koa-utils/lib/hash'`

**Signature:**
```ts
export async function compareHashAsync(clear: string, hash: string): Promise<boolean>
```

Verifies a clear-text password against a bcrypt hash (`@node-rs/bcrypt.compare`). Always use this to verify a password during login — never call `@node-rs/bcrypt` directly. Any error thrown by the underlying `bcrypt.compare` call is not caught here: it propagates unchanged.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| clear | `string` | Clear-text password supplied by the user (`pwd in chiaro`) |
| hash | `string` | Previously stored bcrypt hash (`hash della pwd`) |

**Returns:** `Promise<boolean>` — `true` if `clear` matches `hash`.

**Throws:** whatever `bcrypt.compare` throws (e.g. malformed hash) — not normalized to a GraphQL error by this function itself.

## `emailHash`

**Import:** `import { emailHash } from '@axiumine/koa-utils/lib/emailHash'`

**Signature:**
```ts
export function emailHash(): string
```

Generates a random verification-hash string of length `EMAIL_HASH_LEN` (50) using `StringLib.randomString`. Used by `signUp` (and email-change flows) to produce the token embedded in the verify-email link, later matched by `routerVerifyEmail`. The token is mailed as it is, and the row stores only its `tokenDigest` in `account.email.hash` (see [`tokenDigest`](./lib-access.md#tokendigest)); the reset flow mints its token the same way and stores the digest in `account.resetHash`.

**Returns:** `string` — a random string of length 50.

## `checkEmailLen`

**Import:** `import { checkEmailLen } from '@axiumine/koa-utils/lib/checkEmailLen'`

**Signature:**
```ts
export function checkEmailLen(email: string): void
```

Validates an email's length and characters before further processing. Throws (via `throwErrorWrongUserInput`) if the email is the empty string, if it exceeds `EMAIL_MAX_LEN` (255) characters, or if it holds an unpaired UTF-16 surrogate (a lone `\ud800` to `\udfff`, which a JSON request can carry). The last check keeps `encodeURI` in the mail link builders from throwing `URIError`, which would have reached the client as a 500 and a Sentry event. The surrogate check is the private `assertNoLoneSurrogate`, which the link builders of `SocketLabsLib` run on the address too (see [An address with an unpaired surrogate](./email.md#an-address-with-an-unpaired-surrogate)). A well-formed pair (an emoji, say) passes. Call this at the start of every resolver that accepts an email, after normalizing with `email.toLowerCase().trim()`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | `string` | Email address to validate (length and well-formed UTF-16 only: no format check; `signUp` adds a syntax check of its own) |

**Returns:** `void`.

**Throws:** `throwErrorWrongUserInput(...)` (400 `Bad Request`) — when `email === ''` (`Email cannot be empty`), when `email.length > EMAIL_MAX_LEN` (`Email cannot exceed 255 characters`), or when it holds an unpaired surrogate (`Email contains invalid characters`). The checks run in that order.

## `checkPwdLen`

**Import:** `import { checkPwdLen } from '@axiumine/koa-utils/lib/checkPwdLen'`

**Signature:**
```ts
export function checkPwdLen(password: string): void
```

Validates a password's length before hashing/comparing. Throws if shorter than `MIN_PWD_LENGTH` (10) or longer than `MAX_PWD_LENGTH` (72 — the OWASP-documented bcrypt input limit). The length is `password.length`, that is UTF-16 code units, not characters and not bytes: a character outside the Basic Multilingual Plane, such as an emoji, counts as 2, and bcrypt reads at most 72 bytes (L12 of [security.md](../security.md)). Call this at the start of every resolver that accepts a password.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| password | `string` | Clear-text password to validate |

**Returns:** `void`.

**Throws:** `throwErrorWrongUserInput(...)` (400-class GraphQL error) — when `password.length < 10` ("La password è troppo corta") or `password.length > 72` ("La password è troppo lunga").

## `isIntrospectionBypassAllowed`

**Import:** `import { isIntrospectionBypassAllowed } from '@axiumine/koa-utils/lib/isIntrospectionBypassAllowed'`

**Signature:**
```ts
export function isIntrospectionBypassAllowed(): boolean
```

Answers whether the `x-introspectioncode` authentication bypass is permitted to run in this process at all. Returns `true` only when `process.env.NODE_ENV` is exactly `'development'` or `'test'`; every other value returns `false`, including unset, the empty string, `'Production'`, `'prod'` and `'staging'`.

This is the gate the three auth middlewares now sit behind — `verifyIntrospectionCode` calls it as its first statement, before `INTROSPECTION_CODE` is read, so a correctly configured secret and a correctly formed header still fail outside the two allowed environments. Exported because consuming apps were already maintaining a private copy of the same predicate; the bypass is only coherent while the library and the app agree on which environments may use it.

⚠️ **It is an allowlist, and it must stay one.** The equivalent-looking `process.env.NODE_ENV !== 'production'` differs from it exactly on the unrecognised values — and that is the point. The negated form fails *open* on precisely the inputs most likely to be wrong: an unset or empty `NODE_ENV` is the ordinary failure of a container runtime, and `'Production'` / `'prod'` / `'staging'` are the ordinary failures of a deploy script. Under the allowlist a mislabelled environment loses a development convenience; under the denylist it opens authentication in production, silently.

**Parameters:** none.

**Returns:** `boolean` — `true` under `NODE_ENV` `'development'` or `'test'`, `false` for every other value.

## `OBJECTID_0_STR`

**Import:** `import { OBJECTID_0_STR } from '@axiumine/koa-utils/lib/Constants'`

**Signature:**
```ts
export const OBJECTID_0_STR = '000000000000000000000000'
```

The canonical all-zero MongoDB ObjectId, as a 24-character hex string. Useful as a sentinel/placeholder id (e.g. "no owner", "system user") distinct from `null`/`undefined`.

**Returns:** `string` — `'000000000000000000000000'`.

## `OBJECTID_0_OBJ`

**Import:** `import { OBJECTID_0_OBJ } from '@axiumine/koa-utils/lib/OBJECTID_0_OBJ'`

**Signature:**
```ts
export const OBJECTID_0_OBJ = new Types.ObjectId(OBJECTID_0_STR)
```

The same all-zero sentinel id as `OBJECTID_0_STR`, pre-constructed as a Mongoose `Types.ObjectId` instance for direct use in queries/documents without re-parsing the string on every use.

**Breaking in 8.0.0:** through 7.2.0 this constant was exported by `lib/Constants`. It has its own subpath now because it is the only thing in `Constants` that needs `mongoose`: with it there, `lib/Constants`, `lib/emailHash`, `lib/checkEmailLen` and `lib/checkPwdLen` all loaded `mongoose` for nothing. Change the import path; the value is the same. Importing this subpath needs `mongoose` installed; `lib/Constants` does not.

**Returns:** `Types.ObjectId` — instance wrapping `OBJECTID_0_STR`.

## `EMAIL_MAX_LEN`

**Import:** `import { EMAIL_MAX_LEN } from '@axiumine/koa-utils/lib/Constants'`

**Signature:**
```ts
export const EMAIL_MAX_LEN = 255
```

Maximum accepted email length in characters, enforced by `checkEmailLen`.

**Returns:** `number` — `255`.

## `MIN_PWD_LENGTH`

**Import:** `import { MIN_PWD_LENGTH } from '@axiumine/koa-utils/lib/Constants'`

**Signature:**
```ts
export const MIN_PWD_LENGTH = 10
```

Minimum accepted password length in UTF-16 code units (`String.length`), enforced by `checkPwdLen`.

**Returns:** `number` — `10`.

## `MAX_PWD_LENGTH`

**Import:** `import { MAX_PWD_LENGTH } from '@axiumine/koa-utils/lib/Constants'`

**Signature:**
```ts
export const MAX_PWD_LENGTH = 72
```

Maximum accepted password length in UTF-16 code units (`String.length`, not bytes), enforced by `checkPwdLen`. Set to 72 per the [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#input-limits-of-bcrypt) input limit for bcrypt.

**Returns:** `number` — `72`.

## `EMAIL_HASH_LEN`

**Import:** `import { EMAIL_HASH_LEN } from '@axiumine/koa-utils/lib/Constants'`

**Signature:**
```ts
export const EMAIL_HASH_LEN = 50
```

Length, in characters, of the random verification hash generated by `emailHash`.

**Returns:** `number` — `50`.

## `tryCatchRethrow`

**Import:** `import { tryCatchRethrow } from '@axiumine/koa-utils/lib/tryCatchRethrow'`

**Signature:**
```ts
export function tryCatchRethrow(e: unknown): void
```

The standard error-normalizer called from the `catch` block of every mutation's transaction. First delegates to `throwIfMongoErr(e)`, which inspects `e` for Mongo-specific shapes and — if matched — throws the mapped GraphQL error itself (e.g. `DuplicateKeyError` → 409, messages prefixed `[Validator]` → 400) without returning. If `throwIfMongoErr` does not throw (i.e. `e` isn't a recognized Mongo error):
- if `e instanceof GraphQLError`, re-throws it via `throwGraphQLError(status, e.message, desc)`, reading `status` from `e.extensions?.http?.status` (default `500`) and `desc` from `e.extensions?.description` (default `''`);
- otherwise, reports `e` to Sentry via `Sentry.captureException(e)` and throws a generic `throwInternalError()` (500).

`e` is typed `unknown`, and callers pass the caught value as it is: `catch (e: unknown) { tryCatchRethrow(e) }`, with no cast and no `GraphQLError` import. A `catch` can receive any value, and a dependency can reject with `undefined`, `null` or a string. Every such value takes the last branch: it is reported and answered with the generic 500, never with a raw `TypeError` (`Cannot read properties of undefined`). Through 11.0.0 `throwIfMongoErr` read `e.errorResponse` and `e.message` without a check, so such a value raised that `TypeError` out of the `catch` block, skipping Sentry and putting the `TypeError` text in the response. Passing an `Error` or a `GraphQLError` is unchanged.

The type accepts any value, but not every value is answered with the 500. `undefined`, `null`, a string, a number, a bigint, a boolean, a function and an object whose properties can be read (an array, a class instance, a `Date`, an object with no prototype) get it, unless they are a recognized Mongo error or a `GraphQLError`. A value whose property read throws raises that error out of the call, and nothing is reported: a getter on `message`, `errorResponse` or `parent` that throws, a Proxy whose `get` trap throws, a revoked Proxy, a `GraphQLError` whose `extensions` getter throws, or a Proxy whose `getPrototypeOf` trap throws (the `instanceof` check reads it). With `@sentry/node` initialised, a `Symbol` is not answered with the 500 either: `Sentry.captureException` throws a `TypeError` (`Cannot convert a Symbol value to a string`, measured with `@sentry/node` 10.78.0), and that error leaves the call before the 500 is thrown. Without `Sentry.init()` a `Symbol` gets the 500. The package does not guard against these values.

Do not add manual Mongo-error branching around this call — let `tryCatchRethrow` → `throwIfMongoErr` handle that mapping.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| e | `unknown` | The value caught in the resolver's `catch` block: normally a Mongo error, a `GraphQLError` or an `Error`. The type accepts any value. One that is neither a recognized Mongo error nor a `GraphQLError` gets the generic 500, except a value whose property read throws, which raises its own error, and, with `@sentry/node` initialised, a `Symbol` (see above) |

**Returns:** never returns normally — always throws. The declared return type is `void`, not `never`: TypeScript infers `void` for this function declaration (see `dist/lib/tryCatchRethrow.d.mts`), so it does not narrow control flow, and code after the call is still type-checked as reachable.

**Throws:** always throws: a mapped Mongo error (via `throwIfMongoErr`), a re-thrown `GraphQLError` (via `throwGraphQLError`), or a generic `throwInternalError()` for any other value, apart from the values listed above that raise their own error.

**Notes:** Non-`GraphQLError`/non-Mongo errors are sent to Sentry (`Sentry.captureException`) before the generic 500 is thrown — so unexpected exceptions are still observable even though the client only sees a generic message.

## `throwIfNotValidEnumValue`

**Import:** `import { throwIfNotValidEnumValue } from '@axiumine/koa-utils/lib/throwIfNotValidEnumValue'`

**Signature:**
```ts
export function throwIfNotValidEnumValue<T extends Record<string, string | number>>(
	enumObj: T,
	value: string | number | boolean
): void
```

Guards a resolver input against an enum object, throwing a "wrong user input" GraphQL error if `value` is not one of `enumObj`'s member values. Checks membership against `Object.values(enumObj)` after leaving out the reverse-mapping entries that TypeScript adds to a numeric enum.

A numeric enum compiles to an object that also maps each number back to its member name: `enum Status { active, blocked }` is `{ active: 0, blocked: 1, 0: 'active', 1: 'blocked' }`. Those names are not values of the enum, so they are rejected: `throwIfNotValidEnumValue(Status, 'blocked')` throws, while `throwIfNotValidEnumValue(Status, 1)` passes. Through 11.0.0 the member names passed, so a string such as `'blocked'` reached the code that expected `0` or `1`. A string member of a string or heterogeneous enum is still a value (`enum Color { red = 'red' }` accepts `'red'`), and so is a negative number. Values are compared as they are, with the equality of `Array.prototype.includes` (SameValueZero): the string `'1'` does not match the number `1`, and a `NaN` member still matches `NaN`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| enumObj | `T extends Record<string, string \| number>` | The TypeScript enum (or enum-shaped object) to validate against |
| value | `string \| number \| boolean` | The candidate value supplied by the caller |

**Returns:** `void`.

**Throws:** `throwErrorWrongUserInput('Wrong enum value')` (400-class GraphQL error) — when `value` is not one of the enum's values (`Object.values(enumObj)` without the reverse-mapping entries of a numeric enum).

## `escapeHtml`

**Import:** `import { escapeHtml } from '@axiumine/koa-utils/lib/escapeHtml'`

**Signature:**
```ts
export function escapeHtml(value: string | number): string
```

Encodes a value so that it is inert in HTML text and inside a **quoted** attribute value. It is the encoder the package applies to every value it puts in the HTML part of its own mails (`SocketLabsLib`, see [Email](./email.md)); this export hands the same function to your code. Use it instead of `StringLib.cleanHtml` (which only strips complete `<...>` spans and is not an XSS defence, see [Lib — Utility Classes](./lib-utilities.md#stringlib)) and around the two arguments of `StringLib.makeLink`.

| Character | Becomes |
|---|---|
| `&` | `&amp;` |
| `<` | `&lt;` |
| `>` | `&gt;` |
| `"` | `&quot;` |
| `'` | `&#39;` |

Every other character, non-ASCII included, is left as it is, so the output is meant for a page or a mail sent as UTF-8. `&` is encoded first, so an entity that is already in the input is encoded too: `escapeHtml('&lt;')` is `&amp;lt;`, and shows as typed (the four characters `&lt;`). A number gives its `String()` text (`1e21` gives `1e+21`). Any other value is converted with `String(value)` first, as the string concatenation it replaced did (a JavaScript caller passing an `Error` gets its `Error: ...` text, encoded), so the TypeScript type is the contract and a value whose `toString` throws makes the call throw.

```ts
import { escapeHtml } from '@axiumine/koa-utils/lib/escapeHtml'

const html = `<p title="${escapeHtml(title)}">Hello ${escapeHtml(name)}</p>`
```

**What it is not for.** The contract is HTML text and a quoted attribute value, in both quote styles, and nothing more:

- **A URL.** A `javascript:` or `data:` scheme passes through unchanged. Allow only `http:` and `https:` (parse the value, do not test a string prefix), and only then encode the whole URL as an attribute value: `<a href="${escapeHtml(url)}">`.
- **An unquoted attribute value.** The encoder leaves spaces alone, so `<input value=${escapeHtml(x)}>` can still gain an attribute. Always quote.
- **The inside of `<script>`, `<style>` or an inline event handler (`onclick="..."`).** Those contexts need their own encoding (a JSON string for a script, for example); HTML entities are decoded before a handler runs.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| value | `string \| number` | The text (or number) to encode |

**Returns:** `string` — the encoded text.

## `sleepMs`

**Import:** `import { sleepMs } from '@axiumine/koa-utils/lib/sleepMs'`

**Signature:**
```ts
export const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
```

A promise-based delay helper — `await sleepMs(ms)` pauses execution for `ms` milliseconds. Useful for throttling, backoff, or deliberate delay in tests/handlers.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| ms | `number` | Milliseconds to wait |

**Returns:** `Promise<unknown>` — resolves (with `undefined`) after `ms` milliseconds.

## `makeOnboardingData`

**Import:** `import { makeOnboardingData } from '@axiumine/koa-utils/lib/makeOnboardingData'`

**Signature:**
```ts
export function makeOnboardingData(data: IOnboarding): string | null
```

Projects an `IOnboarding` document (`{ onboardingStep?: string; onboardingDone?: boolean }`) down to a single string for API responses: if `onboardingDone` is falsy, returns `null` (onboarding not finished / not applicable); if truthy, returns `onboardingStep ?? ''` (the last recorded step, or an empty string if none was recorded).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| data | `IOnboarding` | Object with optional `onboardingStep: string` and `onboardingDone: boolean` |

**Returns:** `string \| null` — `null` when `data.onboardingDone` is falsy; otherwise `data.onboardingStep ?? ''`.

## `IAuthorizationDisDel`

**Import:** `import { IAuthorizationDisDel } from '@axiumine/koa-utils/lib/IAuthorizationDisDel'`

**Signature:**
```ts
export interface IAuthorizationDisDel {
	disabled?: boolean
	deleted?: Date
}
```

Shared shape for the disable/delete flags found on user (and similar) documents. `disabled` marks an account as administratively blocked; `deleted` holds the soft-delete timestamp (presence of a `Date` implies deleted). Intended to be spread/extended into larger Mongoose-backed document interfaces rather than used standalone.

**Notes:** This is the document-level counterpart to the Redis string flags described elsewhere (`redData?.disabled` / `redData?.deleted` read from Redis are strings, `'true'`/`'false'`, both truthy — different representation from this interface's native `boolean`/`Date` types). Don't conflate the two when reasoning about "falsy" checks.
