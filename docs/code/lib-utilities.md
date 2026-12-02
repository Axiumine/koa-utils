# Lib — Utility Classes

This section documents the small, dependency-free helper classes in `src/lib/`: `ArrayLib`, `DateLib`, `NumLib` and `StringLib`, plus the standalone functions in `src/lib/Redis/`: `buildPrefixedRedisKey`, and the three session-revocation helpers `revokeUserSessions`, `ensureUserStamp` and `readUserStamp`. They provide array diffing, legacy date parsing/formatting, strict decimal number parsing (`.` or `,`), tag-stripping/random-value/link helpers used throughout the resolvers and middleware, Redis key prefixing, and the per-user mark that ends every session of a user at once. **Import note:** despite the shared naming convention, only `DateLib` and `NumLib` expose `static` methods callable directly on the class; `ArrayLib` and `StringLib` declare plain instance methods, so consumers must `new` them first (e.g. `new StringLib().makeLink(...)`); `buildPrefixedRedisKey` is a plain function, not a class member. `RedisBoolean` and its `toRedisBooleanValue` / `fromRedisBooleanValue` codec are documented in [Lib — DB Error Mapping & Redis Booleans](./lib-datasource-errors.md), not here.

## `ArrayLib`

**Import:** `import { ArrayLib } from '@axiumine/koa-utils/lib/ArrayLib'`

**Signature:**
```ts
export class ArrayLib {
	arrDiff(arr1: string[], arr2: string[]): string[]
}
```

A tiny array-comparison helper. All members are **instance** methods (no `static`), so it must be instantiated: `new ArrayLib().arrDiff(a, b)`.

### `arrDiff(arr1, arr2)`

**Signature:**
```ts
arrDiff(arr1: string[], arr2: string[]): string[]
```

Sorts the two input arrays by length (ascending), builds a `Set` from the shorter one, then returns every element of the longer array that is **not** present in that set. This is a one-directional difference (elements unique to the longer array with respect to the shorter one) rather than a full symmetric difference — elements that exist only in the shorter array are never returned.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| arr1 | string[] | First array to compare. |
| arr2 | string[] | Second array to compare. |

**Returns:** `string[]` — elements of the longer of the two arrays that are absent from the shorter array's value set.

## `DateLib`

**Import:** `import { DateLib } from '@axiumine/koa-utils/lib/DateLib'`

**Signature:**
```ts
export const DateLib = class DateLib {
	static getDate(dateNum: Date): { year: number; date: Date }
	static minElapsed(dt: Date): number
	static timeDiffMin(lastReq: number, now: number): number
}
```

Legacy date-parsing and elapsed-time helpers. All members are `static` — call them directly on the class (`DateLib.timeDiffMin(...)`), no instantiation needed.

### `DateLib.getDate(dateNum)`

**Signature:**
```ts
static getDate(dateNum: Date): { year: number; date: Date }
```

Calls `.toString()` on the input and slices fixed-width substrings out of the result as if it were a compact 14-digit `YYYYMMDDHHmmss` numeric string (`year` = chars 0-4, `month` = 4-6, `day` = 6-8, `hours` = 8-10, `min` = 10-12, `sec` = 12-14), then rebuilds a UTC `Date` via `Date.UTC(year, month - 1, day, hours, min, sec)`. This only produces a correct result if the value's string form is actually such a numeric string — a real JS `Date` instance's own `.toString()` (e.g. `"Wed Jul 18 2026 ..."`) will **not** parse correctly despite the parameter being typed `Date`. Treat the type annotation as legacy/loose rather than literal.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| dateNum | Date | Value whose `.toString()` output is expected to be a 14-digit `YYYYMMDDHHmmss` numeric string. |

**Returns:** `{ year: number; date: Date }` — the parsed 4-digit year and a UTC `Date` built from the parsed components.

### `DateLib.minElapsed(dt)`

**Signature:**
```ts
static minElapsed(dt: Date): number
```

Computes how many whole minutes have elapsed between `dt` and the current time by delegating to `DateLib.timeDiffMin`. Side-effect free since 5.6.0: the three `console.debug` lines it used to emit (the comparison timestamp, the current time, and the resulting elapsed minutes) were removed.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| dt | Date | The reference timestamp to compare against "now". |

**Returns:** `number` — elapsed whole minutes between `dt` and now (order-independent, always non-negative).

**Notes:** Emits no output — safe to call on a hot path.

### `DateLib.timeDiffMin(lastReq, now)`

**Signature:**
```ts
static timeDiffMin(lastReq: number, now: number): number
```

Returns the absolute difference between two epoch-millisecond timestamps, floored down to whole minutes.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| lastReq | number | First timestamp, in epoch milliseconds. |
| now | number | Second timestamp, in epoch milliseconds. |

**Returns:** `number` — `Math.floor(|lastReq - now| / 60000)`, i.e. whole minutes between the two timestamps regardless of which is larger.

## `NumLib`

**Import:** `import { NumLib } from '@axiumine/koa-utils/lib/NumLib'`

**Signature:**
```ts
export class NumLib {
	static parseFloatFixed(val: string): number
}
```

Single-purpose numeric helper for parsing a number typed with `.` or `,` as the decimal separator. It is strict since 12.0.0 (see below) and it is **not** a locale-aware parser: it does not read thousands separators. Its member is `static`.

### `NumLib.parseFloatFixed(val)`

**Signature:**
```ts
static parseFloatFixed(val: string): number
```

Returns the number if the **whole** input is one plain number, and `NaN` otherwise. A plain number is an optional sign (`+` or `-`), one or more ASCII digits, and optionally one `.` or `,` followed by one or more digits, with blanks allowed at either end. The pattern is `/^\s*[+-]?\d+(?:[.,]\d+)?\s*$/`. The comma is turned into a dot, then the text is read with `parseFloat`, so `"3,14"` and `"3.14"` are both `3.14`. A number beyond the range of a double (larger than about `1.8e308`, written out in digits) also gives `NaN`, so the result is either `NaN` or a finite number: `Number.isNaN(result)` is a complete validity check.

| Input | Result | Why |
|---|---|---|
| `'3,14'`, `'3.14'` | `3.14` | one decimal separator, digits on both sides |
| `'-42'`, `'+7'`, `' 12 '` | `-42`, `7`, `12` | a sign and blanks at either end are accepted |
| `'1.234'`, `'1,234'` | `1.234` | a lone separator is a decimal, even before three digits (see below) |
| `'1.234,56'` | `NaN` | thousands separator (11.x gave `1.234`, a 1000-fold error) |
| `'1,234.56'`, `'1 234,56'`, `'1’234,56'` | `NaN` | grouping in any other style |
| `'1,2,3'`, `'1.2.3'` | `NaN` | more than one separator |
| `'12abc'`, `'50%'`, `'3,5 kg'` | `NaN` | trailing text (11.x gave `12`, `50`, `3.5`) |
| `'1e3'`, `'1,5e2'`, `'1e400'` | `NaN` | no exponent |
| `'Infinity'`, `'-Infinity'`, `'0x10'` | `NaN` | no words, no hex |
| `'.5'`, `'1.'`, `''` | `NaN` | digits are needed on both sides of a separator, and at least one digit |

A lone separator before exactly three digits stays a decimal: `'1.234'` is `1.234`, not `1234`. A German `1.234` means 1234, and nothing in the text tells the two apart, so only a locale can decide. If your input can be grouped, parse it by the locale of the user (or refuse a grouped input) before you call this method.

**Breaking in 12.0.0.** Through 11.0.0 every comma became a dot and `parseFloat` read what it could, so `'1.234,56'` gave `1.234` and `'12abc'` gave `12`. Those inputs now give `NaN`. A caller that fed it text with a unit or a percent sign (`'12px'`, `'50%'`, `'3,5 kg'`) must cut the unit off first. A caller that stores the result in a Mongoose `Number` path sees a cast error where it used to store a wrong number. A value that is not a string still throws a `TypeError`, as before.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| val | string | The text of one number, with `.` or `,` as the decimal separator. No thousands separator, no exponent, no unit. |

**Returns:** `number` — the parsed value, or `NaN` when the whole input is not one plain number or the number is beyond the range of a double.

## `StringLib`

**Import:** `import { StringLib } from '@axiumine/koa-utils/lib/StringLib'`

**Signature:**
```ts
export class StringLib {
	cleanHtml(str: string): string
	cleanHtmlUndefined(str: string | undefined): string | undefined
	randomString(length: number): string
	getRandomOTP(): string
	getRandomArbitrary(min: number, max: number): number
	isoToTimestamp(isoStr: Date): number
	isoFormatDMY(data: string): string
	isoFormatDateTime(data: string): string
	makeLink(link: string, linkText?: string): string
}
```

Tag stripping, random-value generation, date formatting and link-building helpers. All members are **instance** methods (no `static`); instantiate with `new StringLib()` before calling.

**Warning — `cleanHtml`, `cleanHtmlUndefined` and `makeLink` are not an XSS defence.** `cleanHtml` removes only complete `<...>` spans, and `makeLink` escapes nothing. Do not put the output of either in an HTML body or in an attribute, and do not build a link from a value a user controls. To put an untrusted value in HTML, encode it with [`escapeHtml`](./lib-core.md#escapehtml) (`@axiumine/koa-utils/lib/escapeHtml`), the encoder the package uses for its own mails: it is correct for HTML text and for a quoted attribute value, and not for a URL (a `javascript:` scheme survives it) or for the inside of a script. The package's own mails are not affected: they escape first, then build the link.

### `cleanHtml(str)`

**Signature:**
```ts
cleanHtml(str: string): string
```

Strips every HTML tag from the string. A tag starts at a `<`, holds at least one character that is not `>` (a newline counts), and ends at the first `>` after it. Tags are matched left to right without overlap, and any `<` inside a tag goes with it (`<<a>` becomes an empty string). `<>` is not a tag and stays, and so does a `<` with no `>` after it, together with the text that follows. Does not decode entities and does not touch quotes, so it is a tag stripper, not a sanitizer.

Runs in linear time (a single left-to-right scan with `indexOf`). Through 7.1.0 it was `str.replace(/(<([^>]+)>)/gi, '')`, which is quadratic on input with many `<` and no `>` (ReDoS, CWE-1333: 80,000 characters took about 1.9 s). The output is byte-identical to that regex for every string input; a differential spec in `test/lib/StringLib.cleanHtml.spec.mts` keeps the old regex as an oracle.

**Not safe in HTML.** Only a complete `<...>` span is removed. A `<` with no `>` after it, every `"` and `'`, and every entity stay. `cleanHtml('"><img src=x onerror=alert(1) x=')` returns its input unchanged, and `` `<input value="${cleanHtml(x)}">` `` with that input is `<input value=""><img src=x onerror=alert(1) x=">`. `cleanHtml('" onmouseover="alert(1)')` keeps the quotes and the attribute injection. The behaviour is deliberate (the output is pinned as byte-identical to the old regex): use it to drop markup from plain text, never to make text safe for HTML. For that, use [`escapeHtml`](./lib-core.md#escapehtml).

A value that is not a string throws a `TypeError` (`cleanHtml expects a string`), as the regex form did: an array or a Buffer has no `replace`, and letting it through the scanner would return it unstripped. A `String` object is accepted and gives a primitive string.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| str | string | Input string potentially containing HTML markup. |

**Returns:** `string` — the input with all complete `<tag>` spans removed. Not safe to embed in HTML.

### `cleanHtmlUndefined(str)`

**Signature:**
```ts
cleanHtmlUndefined(str: string | undefined): string | undefined
```

Same tag-stripping behavior (and the same linear running time) as `cleanHtml`, but passes `undefined` straight through unchanged instead of throwing, for optional string fields. Any other value that is not a string, `null` included, throws the same `TypeError`. The same warning holds: its output is not safe in an HTML body or in an attribute.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| str | string \| undefined | Input string, or `undefined`. |

**Returns:** `string \| undefined` — `undefined` if the input was `undefined`, otherwise the tag-stripped string (not safe to embed in HTML).

### `randomString(length)`

**Signature:**
```ts
randomString(length: number): string
```

Generates a cryptographically random string of exactly `length` characters: draws `length` bytes from `node:crypto`'s `randomBytes`, then maps each byte to one character of a 32-character alphabet (`0123456789abcdefghijklmnopqrstuv`, a subset of base36) via `byte % 32`. Since `256 % 32 === 0` the mapping is uniform with no modulo bias, so no rejection/retry branch is needed, and one byte always produces exactly one output character (no accumulate-then-truncate step). This is the generator behind every password-reset and email-confirmation hash in the package; it replaced a `Math.random()`-based implementation in v4.0.0 because `Math.random()` is not a CSPRNG — V8 implements it as xorshift128+, whose internal state is recoverable from a modest number of observed outputs, after which every future value is predictable, which made those hashes guessable regardless of their length. At 5 bits of entropy per character, a 50-character hash carries 250 bits.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| length | number | Desired output string length. |

**Returns:** `string` — a cryptographically random string of exactly `length` characters, drawn from the 32-character alphabet `0123456789abcdefghijklmnopqrstuv`.

### `getRandomOTP()`

**Signature:**
```ts
getRandomOTP(): string
```

Generates a 6-digit numeric one-time-password by calling `this.getRandomArbitrary(100000, 1000000)` and stringifying the result. `getRandomArbitrary` excludes its upper bound, so the call passes `1000000` to make `'999999'` possible. Through 11.0.0 it passed `999999`, so `'999999'` could never be produced and the space was 899,999 values instead of 900,000.

**Returns:** `string` — a 6-digit numeric OTP (as a string, no leading zeros possible since the range starts at `100000`), uniform over `'100000'` to `'999999'`.

### `getRandomArbitrary(min, max)`

**Signature:**
```ts
getRandomArbitrary(min: number, max: number): number
```

Returns a cryptographically random integer via `node:crypto`'s `randomInt`, not `Math.random()`. Truncates both bounds to integers (`lo = Math.trunc(min)`, `range = Math.max(0, Math.trunc(max) - lo)`); if `range` is `0` it returns `lo` directly, otherwise it delegates to `randomInt(lo, lo + range)`, which is uniform over `[lo, lo + range)` with no low-end bias. This backs `getRandomOTP()`, so one-time passwords are unpredictable rather than derived from the pre-v4.0.0 `Math.random()` implementation.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| min | number | Inclusive lower bound (truncated to an integer via `Math.trunc`). |
| max | number | Exclusive upper bound (truncated to an integer via `Math.trunc`). |

**Returns:** `number` — a cryptographically random integer in `[Math.trunc(min), Math.trunc(max))`, or `Math.trunc(min)` if that range is empty.

### `isoToTimestamp(isoStr)`

**Signature:**
```ts
isoToTimestamp(isoStr: Date): number
```

Returns `isoStr.getTime()`. Despite the parameter name, it expects an already-constructed `Date` instance (not an ISO string) — the commented-out code above it shows an older version that parsed a string via `new Date(isoStr)` first; that conversion has been removed.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| isoStr | Date | A `Date` instance (name is a holdover from a prior string-based signature). |

**Returns:** `number` — epoch milliseconds (`Date.prototype.getTime()`).

### `isoFormatDMY(data)`

**Signature:**
```ts
isoFormatDMY(data: string): string
```

Parses `data` with `new Date(data)` and formats it as `D/M/YYYY` using UTC getters (`getUTCDate`, `getUTCMonth`, `getUTCFullYear`); no zero-padding on day or month.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| data | string | A date string parseable by the `Date` constructor. |

**Returns:** `string` — the date formatted as `D/M/YYYY` (UTC, unpadded).

### `isoFormatDateTime(data)`

**Signature:**
```ts
isoFormatDateTime(data: string): string
```

Parses `data` with `new Date(data)` and formats it as `D/M/YYYY H:MM:SS`. The date portion (day/month/year) uses **UTC** getters, but the time portion (hours/minutes/seconds) uses **local** getters (`getHours`, `getMinutes`, `getSeconds`) — a mixed UTC/local quirk, preserved as-is. Minutes and seconds are zero-padded to two digits when `< 10`; hours and day/month are not padded.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| data | string | A date string parseable by the `Date` constructor. |

**Returns:** `string` — `D/M/YYYY H:MM:SS`, with the date in UTC and the time in the host's local timezone.

### `makeLink(link, linkText)`

**Signature:**
```ts
makeLink(link: string, linkText: string = ''): string
```

Builds an HTML anchor tag opening in a new tab: `<a target='_blank' href='${link}'>${linkText === '' ? link : linkText}</a>`. If `linkText` is omitted (or an empty string), the link URL itself is used as the visible text.

**Not safe for untrusted input.** Neither argument is escaped and the URL scheme is not checked. `makeLink("x' onmouseover='alert(1)")` gives `<a target='_blank' href='x' onmouseover='alert(1)'>…</a>`, `makeLink('javascript:alert(1)', 'click')` keeps the `javascript:` URL, and markup in `linkText` stays markup. Pass only values you built yourself, or encode them first: check that `link` is an `http:` or `https:` URL, then pass both arguments through [`escapeHtml`](./lib-core.md#escapehtml) (`new StringLib().makeLink(escapeHtml(url), escapeHtml(text))`; the encoder keeps a `javascript:` scheme, so the scheme check cannot be skipped). The mails of this package call it only through a helper that escapes both values first.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| link | string | URL to use as the `href`. |
| linkText | string | Visible link text; defaults to `''`, which falls back to displaying `link` itself. |

**Returns:** `string` — an `<a target='_blank' href='...'>...</a>` HTML string, with `link` and `linkText` inserted as they are.

## `buildPrefixedRedisKey`

**Import:** `import { buildPrefixedRedisKey } from '@axiumine/koa-utils/lib/Redis/buildPrefixedRedisKey'`

**Signature:**
```ts
export function buildPrefixedRedisKey(prefix: 'access:' | 'refresh:', token: string): string
```

A standalone function (not a class member). Builds a Redis session key by adding its namespace prefix (`'access:'` or `'refresh:'`) — unless `token` already carries it, in which case `token` is returned unchanged. `ctx.state.user.refreshToken` / `accessToken` arrive already prefixed from this package's own `authenticatedLogoutHandler` / `authenticatedAuthorizationHandler`, but a consumer wiring `ctx.state.user` by hand may pass a bare uuid; accepting both shapes means the caller never builds `'refresh:refresh:<uuid>'` and deletes a key that was never written.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| prefix | 'access:' \| 'refresh:' | The Redis key namespace to ensure is present. |
| token | string | A raw uuid, or a token that may already carry `prefix`. |

**Returns:** `string` — `token` unchanged if it already starts with `prefix`, otherwise `` `${prefix}${token}` ``.

## Session revocation: the per-user mark

Three functions in `src/lib/Redis/` end the sessions of one user, or let your own code take part in the check. They share one idea. Each user has one Redis string, the **mark**. Every session hash (`access:<uuid>` and `refresh:<uuid>`) carries a copy of the mark as its `stamp` field. A session is valid only while its stamp still matches the mark, and **a revoke** writes a new random mark in one command, so every session issued before it stops matching. No list of session keys is kept, no key is scanned and none is deleted: the dead hashes expire by their own TTL.

Terms used on this page and in the rest of the docs:

|Term|Meaning|
|---|---|
|mark|The value of `<REDIS_KEY>stamp:<id>`. One per user.|
|seed|A mark that starts with `s` plus 32 hex digits. `ensureUserStamp` writes it when the user has no mark (first login, or the mark expired).|
|revoke mark|A mark that starts with `r` plus 32 hex digits. `revokeUserSessions` writes it.|
|stamp|The `stamp` field of a session hash: the mark as it was when the session was issued.|
|legacy session|A session hash with no `stamp` field (written before revocation existed, or by your own code).|
|revoke|One call of `revokeUserSessions`.|

**Keys.** `<P>` is `process.env.REDIS_KEY`, read at call time. An unset variable is a plain `Error` that names it (the call rejects, no command is sent, and a bad `userId` still answers its `TypeError` first); an empty one is no prefix. `<id>` is the user `_id` as 24 lower-case hex digits.

|Key|Type|Value|TTL|
|---|---|---|---|
|`<P>stamp:<id>`|string|the mark|7862400 s (the refresh lifetime plus one day)|
|`<P>access:<uuid>`|hash|`id`, `stamp`, plus whatever you add|1800 to 5459 seconds (`accessTokenExpiry()`)|
|`<P>refresh:<uuid>`|hash|`id`, `access`, `stamp`|7776000 s (`REFRESH_TOKEN_EXPIRY`)|

The mark is renewed by every login and every refresh (`ensureUserStamp`) and rewritten by every revoke, so it outlives every session issued under it. Each new mark is `randomBytes(16)` in hex, never a counter: a counter that restarted after a key loss would make revoked sessions valid again. The field name `stamp` is reserved in the session hashes, like `id` and `access`. It shows up in `ctx.state.user.stamp`. Cost: about 100 bytes per user who logged in, refreshed or was revoked in the last 91 days, plus 33 bytes per session hash.

**The rule** is `isStampCurrent(sessionStamp, mark)` (see [`isStampCurrent`](./lib-access.md#isstampcurrent), pure, no peer):

- a stamped session is valid only while its stamp equals the mark. An absent mark never matches, so a lost mark fails closed;
- a legacy session is valid while the mark is absent or a seed, and the first revoke of that user ends it.

**Where the package applies it:**

- `authenticatedResourceHandler`: after the `HGETALL`, one `GET` of the mark. A stale session answers the 498 of an expired token. The `GET` is not cached, on purpose: a cache would reopen a window in which a revoked session still works.
- `authenticatedAuthorizationHandler`: after the `HGETALL`, `ensureUserStamp`, then the compare (498 when stale). It sets `ctx.state.user.stamp` to the mark it validated.
- `login4Ever`, `loginRememberme`, `loginAdmin`: `ensureUserStamp` inside the Mongo transaction, after the credentials and before the `lastLogin` write; both hashes are written with that stamp after the commit.
- `refresh`: copies the stamp of `ctx.state.user` into the successor session and **never reads the mark**. A revoke that lands after the guard validated the session leaves the successor with the older stamp, so it is dead at its first use. Reading the mark in the resolver would stamp it with the new one and keep a revoked lineage alive.
- `logout` never reads the mark: logging out a revoked session still deletes its keys.
- `updatePassword`: revokes twice, see [`revokeSessions`](./lib-access.md#ending-sessions-on-a-reset--revokesessions).

### `revokeUserSessions`

**Import:** `import { revokeUserSessions } from '@axiumine/koa-utils/lib/Redis/revokeUserSessions'`

**Signature:**
```ts
export async function revokeUserSessions(userId: string | { toHexString(): string }): Promise<void>
```

Ends every session of the user that was issued before the call: access and refresh, stamped or legacy. It is one command, `SETEX <P>stamp:<id> 7862400 r<32 hex digits>`, so it is atomic, O(1), unconditional (it works when the mark is absent, a seed or an earlier revoke mark), idempotent and touches one key. It deletes no session key. After it returns, every session of that user issued before it fails at its next check. A request whose check already passed its `GET` may finish: that request was in flight, it is not "again".

Call it after you write `disabled` or `deleted` on an account, and after any event that must log a user out everywhere. **Nothing in the package notices a disabled or deleted account by itself**: `refresh` never reads the user. Writing the flag and then calling this function is what closes the hole; see the recipe below and [security.md](../security.md) R3.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| userId | `string \| { toHexString(): string }` | The user `_id`: an `ObjectId`, or 24 hexadecimal digits in any case. It is lower-cased, so `'ABC...'` and the `ObjectId` of the same bytes give one key. |

**Returns:** `Promise<void>`.

**Throws:** `TypeError` for any other `userId`, before Redis is called (a typo never revokes nothing silently), and a plain `Error` that names `REDIS_KEY` when it is unset (also before Redis is called, so no `userStampKey` is built). It rejects with the node-redis error when Redis refuses, or when the command waits in the client queue longer than `REDIS_COMMAND_TIMEOUT` (the npm client package `redis` 5.6.0 and later; on earlier clients the option is not applied, see L27 of `docs/security.md`); the call is idempotent, so retry it. A `SETEX` already written to a server that then stops answering is not bounded by the package (the client timeout covers only the wait before the write): the promise stays pending, so wrap the call in a deadline of your own if that matters.

**Notes:** Needs `RedisConnect()` called in the process and the same `REDIS_KEY` and Redis instance as the process that serves the sessions; the package cannot check either. Imports no `mongoose`, and its `.d.mts` names no peer. Loading it loads `redis` (through `dataSources/Redis`). The Redis user needs `SETEX` on `<P>stamp:*`.

### `ensureUserStamp`

**Import:** `import { ensureUserStamp } from '@axiumine/koa-utils/lib/Redis/ensureUserStamp'`

**Signature:**
```ts
export async function ensureUserStamp(userId: string | { toHexString(): string }): Promise<string>
```

Creates the user's mark when it is absent (a seed), renews its TTL, and returns the current mark. One round trip on one key: `MULTI`, `SETNX <P>stamp:<id> s<32 hex digits>`, `EXPIRE <P>stamp:<id> 7862400`, `GET <P>stamp:<id>`, `EXEC`, routed by the key (`redisClient.multi(key)`), so it works on a Redis Cluster. The answer is the third reply, the `GET`.

For your own login code, which writes its own `access:` and `refresh:` hashes: write the result as the field `stamp` of both. Without it, after the first revoke of that user every new session of that user answers 498. Call it in one of the two orders of the recipes below. Any other order can leave a session made with an old password alive after a reset. Recipe A also depends on the second revoke of the reset succeeding; Recipe B does not.

**Parameters:** `userId`, as for `revokeUserSessions`.

**Returns:** `Promise<string>` — the current mark (a seed, or the revoke mark that is already there).

**Throws:** `TypeError` for an invalid `userId` (before Redis is called), or `TypeError('Redis did not answer the user stamp as a string')` when the third reply is not a string; a plain `Error` that names `REDIS_KEY` when it is unset (before Redis is called). A refused `MULTI` rejects. The `exec()` runs under the `REDIS_COMMAND_TIMEOUT` deadline (default 5000 ms, `0` for none), which covers the wait for the reply: when it runs out the call rejects with `Redis did not answer in <n> ms`. Inside a Mongo transaction the package logins add a shorter deadline of 3000 ms, so a hung Redis fails the login before `lastLogin` is written.

**Notes:** Needs `MULTI`, `EXEC`, `SETNX`, `EXPIRE` and `GET` on `<P>stamp:*`. The Redis documentation marks `SETNX` as deprecated (use `SET` with `NX`), but it still works in Redis 8, the server the maintainers test against. It is used because the options of `SET` differ between the versions of the npm package `redis` (node-redis) that the peer range `<7` allows, and `setNX` takes no options.

### `readUserStamp`

**Import:** `import { readUserStamp } from '@axiumine/koa-utils/lib/Redis/readUserStamp'`

**Signature:**
```ts
export async function readUserStamp(userId: string | { toHexString(): string }): Promise<string | null>
```

The current mark of a user, or `null` when none exists. One `GET`, read only. For your own guard: pass the answer and the `stamp` field of the session hash to `isStampCurrent`, and treat a `false` as an expired session.

**Parameters:** `userId`, as for `revokeUserSessions`.

**Returns:** `Promise<string | null>`.

**Throws:** `TypeError` for an invalid `userId`, and a plain `Error` that names `REDIS_KEY` when it is unset, both before Redis is called. It rejects with the node-redis error when Redis refuses, or when the `GET` waits in the client queue longer than `REDIS_COMMAND_TIMEOUT` (the npm client package `redis` 5.6.0 and later; on earlier clients the option is not applied, see L27 of `docs/security.md`). A `GET` already written to a server that then stops answering is not bounded by the package: the promise stays pending, so a guard of your own that must not hang wraps the call in a deadline of its own.

**Notes:** Read it from the primary: do not set `useReplicas` on a cluster client, or a lagging replica can answer the mark from before a revoke. Needs `GET` on `<P>stamp:*`.

### Redis commands and ACL

Key patterns: `~<P>access:* ~<P>refresh:* ~<P>stamp:*`. The mark key, `access:<uuid>` and `refresh:<uuid>` are never in one transaction (they sit in different slots of a Cluster), so no hash tags are needed.

|Role|Commands|
|---|---|
|Resource service (`authenticatedResourceHandler` only)|`+hgetall +get`|
|Login|`+multi +exec +hset +expire +del +setnx +get`|
|Refresh (guard and resolver)|the login set plus `+hgetall`|
|Logout (`+hget +del` as in 11.x; `+multi +exec` are new in 12.0.0)|`+hget +multi +exec +del`|
|Caller of `revokeUserSessions` (the reset flow, your own code)|`+setex` on `~<P>stamp:*`|

Without these commands login, refresh and the resource middleware answer `500`. The maintainers test this package against Redis 8 only; older servers are not tested. The client is the npm package `redis` (node-redis), not the server: 6.4.0 is the version in this repository's `devDependencies` (12.0.0 was built against 6.3.1), and the peer range `<7` also allows 4.x and 5.x; 4.7.1, 5.12.4 and 6.4.0 of the npm client package `redis` were run against the specs only, not against a real server (see L27 of `docs/security.md`); 6.3.1 was run against a real server. No Lua, no `WATCH`, no `SCAN`, no `EVAL`. A proxy that refuses `MULTI` already broke login and refresh; the ensure adds `MULTI` to the refresh guard. A resource-only service (the middleware without refresh) needs only `HGETALL` and `GET`. The wire specs, which use a real client against a fake server (no real Redis server was used), ran on the npm client package `redis` 4.7.1, 5.12.4, 6.3.1 and 6.4.0; see L27 of `docs/security.md`. The code uses `setNX`, `setEx`, `expire`, `get` and `multi(routing)` only, and `ensureUserStamp` throws when its `GET` reply is not a string, whatever shape a failed `exec()` takes.

Eviction: no `maxmemory-policy` except `noeviction` protects a mark, because a mark has a TTL and so every `allkeys-*` and every `volatile-*` policy (`volatile-ttl` too) can evict it. Under any of them a stamped session of that user whose mark was evicted fails closed: it answers `498` and the user logs in again. A legacy session (no `stamp` field), or a hash your own code wrote without a `stamp`, whose revoke mark was evicted is valid again until its own TTL (L23 of `docs/security.md`), and a refresh of it while the mark is absent seeds a new mark and renews the lineage. Use `noeviction` for the Redis that holds the marks, where a refused `SETEX`, `SETNX` or `HSET` fails closed (login, refresh and the reset answer `500`), and run step P of the upgrade so that no legacy hash exists.

### Recipe: your own guard

A guard of yours that reads the session hashes of this package must apply the same rule, or it keeps accepting revoked sessions. The test on `id` matters: `readUserStamp` throws a `TypeError` for anything but 24 hexadecimal digits (an ObjectId or its text), so a hash with a missing or malformed `id` would answer `500` instead of the answer of an expired token:

```ts
import { redisClient } from '@axiumine/koa-utils/dataSources/Redis'
import { isStampCurrent } from '@axiumine/koa-utils/lib/access/isStampCurrent'
import { readUserStamp } from '@axiumine/koa-utils/lib/Redis/readUserStamp'

const session = await redisClient.hGetAll(`${process.env['REDIS_KEY']}${key}`) // key: 'access:<uuid>'
const id = session['id']
if (id === undefined || !/^[0-9a-f]{24}$/i.test(id)) throw new Error('no session') // unknown or malformed session: answer as for an expired token
const mark = await readUserStamp(id)
if (!isStampCurrent(session['stamp'], mark)) throw new Error('revoked') // treat as expired
```

A custom refresh guard must also set `ctx.state.user.stamp` to the mark it validated the session against (`ensureUserStamp`, then `isStampCurrent`): `refresh` answers `499` unless it is a non-empty string.

### Recipe: your own login

If your code writes its own `access:` and `refresh:` hashes, it must put the mark in both as the field `stamp`. There are two orders that keep a reset from leaving a session made with the old password alive. Recipe A needs the second revoke of the reset to succeed, Recipe B does not.

**Recipe A, a login that does not write the user document.**

1. Read only the `_id` by email.
2. `const stamp = await ensureUserStamp(_id)`.
3. Read the credentials and verify them.
4. Write both session hashes with `stamp`.

Recipe A depends on the second revoke of the reset. A login that ensures after the first revoke and before the commit gets the first revoke's mark, and the old password still verifies for it because the reset has not committed, so its session is stamped with that mark. Only the second revoke, after the commit, replaces the mark and ends that session. If the second revoke fails (Sentry only, the reset still answers `true`) or the process dies, that session made with the old password stays live until the next revoke of the user. Recipe B does not depend on it, because the write conflict aborts the login.

**Recipe B, what the package logins do.** Inside one MongoDB transaction:

1. Read and verify the credentials (the transaction snapshot is taken here).
2. `const stamp = await ensureUserStamp(user._id)`, under a deadline.
3. Write the user document (for example `login.lastLogin`).
4. After the commit, write both session hashes with that stamp.

In Recipe B the write of step 3 conflicts with the write a concurrent password reset makes to the same document, so MongoDB aborts the login and the driver re-runs it against the new password. That conflict is what protects the order. It needs the reset flow and the login to write the same collection. A login that reads the mark after the credentials and writes nothing to the user document is the one case the package cannot protect: use Recipe A for it, and watch the Sentry events of the second revoke of the reset.

### Recipe: end the sessions of a disabled or deleted account

The package cannot see your database write. Write the flag, then revoke:

```ts
import { revokeUserSessions } from '@axiumine/koa-utils/lib/Redis/revokeUserSessions'

await Account.updateOne({ _id: user._id }, { $set: { 'account.disabled': true } })
await revokeUserSessions(user._id)
```

If the process dies between the two calls, the account is blocked in the database but its live sessions keep working. Each `refresh` writes the successor refresh hash with a fresh 90 days and reads no user, so a session that is used renews itself and does not expire while it is used at least once every 90 days. A periodic sweep makes that safe. Revoke is O(1) and needs no index, so the sweep can revoke every disabled and deleted account on each run:

```ts
for await (const account of Account.find({ $or: [{ 'account.disabled': true }, { 'account.deleted': true }] }).select('_id').cursor()) {
	await revokeUserSessions(account._id)
}
```

Run it from a process that called `RedisConnect()` and uses the same `REDIS_KEY`. Once you clear the flag the sweep no longer selects the account, and its next login gets a session stamped with the mark that is then current. The filter matches a stored boolean `true` only. A database that still holds the string `'true'` in `account.disabled` or `account.deleted` (the schema was `type: String` through 5.0.3) is skipped by the sweep, so run `scripts/migrate-account-disabled-to-boolean.mjs` once first. The script is not in the npm package: get the copy at tag `v12.0.0` or later (only that copy has the compare-and-set write) from `https://raw.githubusercontent.com/Axiumine/koa-utils/v12.0.0/scripts/migrate-account-disabled-to-boolean.mjs`, or with `git clone --depth 1 --branch v12.0.0 https://github.com/Axiumine/koa-utils.git`; details in [graphql-models.md](./graphql-models.md).
