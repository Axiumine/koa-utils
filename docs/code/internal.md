# Internal Helpers (private/)

Everything under `src/private/**` is **INTERNAL** — none of it appears in `package.json` `exports`, and per `CLAUDE.md` it must never be added there or imported by consumers. These modules exist purely to back the *public* surface (mutations like `signUp`, `loginRememberme`, `login4Ever`, `loginAdmin`, the `routerVerifyEmail` Koa router, and the image-upload wrappers `reEncodeToJpeg`/`reEncodeToPng`/`reEncodeToWebp`). This doc is for maintainers only: the Redis connection-scheme helpers, image re-encode/MIME sniffing internals, the `UserAdminKoaUtils` Mongo model, GraphQL context shapes used by internal resolvers, the login-check pipeline (Mongo + SQL variants, Redis session write), and the `handleIf*`/`db/*` chain that backs email verification. Every symbol below has **Import:** `_internal — not exported_` since none of it is reachable from outside the package.

## `dataSources/` — Redis connection scheme

Three helpers backing `dataSources/Redis.mts`. All three run at *module load* of that file — before any
socket is opened — and all three read `process.env` at call time rather than caching it in a module-level
constant, because an ESM module is evaluated once and a cached constant could never be re-read. The
consumer-facing description of the flag lives in [Data Sources → TLS](./data-sources.md#tls--the-redis_tls-flag).

### `isRedisTlsRequired`

**Import:** _internal — not exported_

**Signature:**
```ts
export const isRedisTlsRequired = (): boolean
```

Returns `true` only when `process.env.REDIS_TLS` is exactly the string `'true'`. Every other value — unset, empty, `'1'`, `'TRUE'`, `'yes'`, `'false'` — returns `false`, leaving the plaintext `redis://` scheme in place exactly as it was before the flag existed.

The match is exact on purpose and must stay exact. `Boolean(process.env.REDIS_TLS)` reads the literal string `'false'` as true, forcing TLS on an operator who explicitly turned it off; `process.env.REDIS_TLS !== 'false'` reads an unset variable as true, forcing TLS on every deployment that predates the flag. Both rewrites pass a test suite that only checks `'true'` and `'false'`, which is why the spec pins the unset / `''` / `'1'` / `'TRUE'` cases. The accepted trade-off is the other direction: a misspelled `REDIS_TLS=TRUE` silently stays on plaintext rather than failing, so the accepted spelling is documented in `README.md`.

**Returns:** `boolean` — `true` only for the exact string `'true'`.

### `redisNodeUrl`

**Import:** _internal — not exported_

**Signature:**
```ts
export const redisNodeUrl = (host: string | undefined, port: string | undefined): string
```

Builds one `createCluster` root-node URL: `redis://host:port`, or `rediss://host:port` when `isRedisTlsRequired()`.

It is a separate module purely so the scheme choice stays under coverage. Its only call site is the `createCluster` arm of `dataSources/Redis.mts`, which is `c8 ignore`d wholesale (it needs `REDIS_IS_CLUSTER=1` plus three live nodes), so interpolating the scheme inline there would park that arm's one security-relevant decision outside the 100% gate.

`host` and `port` are interpolated exactly as the previous inline template did, `undefined` included — an unset `REDIS_DB1_HOST` still yields the literal `'undefined'` in the URL, and cluster boot still surfaces it as a connect error. That is unchanged behaviour, pinned by a spec.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| host | string \| undefined | `REDIS_DB{1,2,3}_HOST`, forwarded verbatim |
| port | string \| undefined | `REDIS_DB{1,2,3}_PORT`, forwarded verbatim |

**Returns:** `string` — `` `${scheme}://${host}:${port}` ``.

### `resolveRedisUrl`

**Import:** _internal — not exported_

**Signature:**
```ts
export const resolveRedisUrl = (url: string | undefined): string | undefined => { ... }
```

Returns the standalone-client connection URL, refusing a plaintext one when TLS is required.

With `REDIS_TLS` off this is a pure pass-through — `REDIS_URL` reaches `createClient` untouched, `undefined` and unparsable values included — so it adds no failure mode to any deployment that does not opt in.

With `REDIS_TLS=true` the URL must carry the `rediss:` scheme. Anything else throws, at module load, before a socket exists. It fails closed rather than upgrading the scheme silently: rewriting `redis://` to `rediss://` would hide the misconfiguration until the TLS handshake failed, against a host that may not be the intended one. The scheme is read through `new URL().protocol`, not `startsWith`, so it is compared the way node-redis's own `RedisClient.parseURL` compares it — `URL` lower-cases the protocol, making `REDISS://cache:6379` valid here and there alike. A bare `cache.internal:6379` parses (`cache.internal` is a syntactically valid scheme) and is therefore reported as a wrong scheme, not as an unparsable URL.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| url | string \| undefined | `process.env.REDIS_URL`, as read by `dataSources/Redis.mts` |

**Returns:** `string | undefined` — `url` unchanged. The function never rewrites the value it is given.

**Throws:** `Error` — only when `REDIS_TLS === 'true'`:

| Condition | Message |
|---|---|
| `url` is not a string, or is empty | `[Redis] REDIS_TLS is enabled but REDIS_URL is not set — a rediss:// URL is required.` |
| `new URL(url)` throws | `[Redis] REDIS_TLS is enabled but REDIS_URL is not a valid URL — a rediss:// URL is required.` |
| protocol is not `rediss:` | `` [Redis] REDIS_TLS is enabled but REDIS_URL uses scheme "<protocol>" — rediss:// required. `` |

## `email/` — message builders and HTML escaping

`SocketLabsLib` (public, [email.md](./email.md)) is a thin dispatcher: the subject, text part and HTML part of each mail are built by pure functions in `src/private/email/`, which return an `IEmailContent` (`{ subject, textBody, htmlBody }`). Every value a builder places in `htmlBody` is escaped for its context with `escapeHtml`; `textBody` and `subject` carry the raw value. The fixed copy of each mail is unchanged from before the split.

**Import:** _internal — not exported_

### `escapeHtml`

```ts
export function escapeHtml(value: string | number): string
```

The only escaping helper of the mail templates. Converts the value with `String()` (a number is accepted, and a non-string a JS caller passes is stringified like the old concatenation did), then replaces `&` first, then `<`, `>`, `"` and `'` with `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. The result is safe in element content and in a single- or double-quoted attribute value. Other characters, non-ASCII included, are untouched. It is not a URL encoder.

### `messageParts`

- `fixName(name: string): string` — `` ` ${name}` `` or `''` for the empty name (raw; callers escape it for the HTML part).
- `htmlLink(link: string, linkText = ''): string` — `StringLib.makeLink(escapeHtml(link), escapeHtml(linkText))`: the URL is escaped as an attribute value and as visible text, so a quote, `<` or `&` in the address, hash or base cannot leave the `href`.
- `httpLinkBase(linkBase: string): string` — returns `linkBase` exactly as given when it is an absolute `http:` / `https:` URL, otherwise throws `throwInternalError()` (500 `Internal Server Error`, `Error reported to Dev Team.`). Judged on the URL the WHATWG parser returns (`URL.parse`), not on a prefix: the scheme must be `http:` or `https:`, the user name and password must be empty, and the string must hold no control character, whitespace or backslash (the parser would strip or rewrite them, and the base is emitted as written). Every builder that takes a `linkBase` calls it first, and `SocketLabsLib.sendEmailChangeVerify` calls it on `APP_DOMAIN`; see [Link base validation](./email.md#link-base-validation).
- `confirmationLink(linkBase, linkPath, emailTo, hash): string` — `<base><path>/<encodeURI(emailTo)>/<hash>`; every trailing slash of the base and every leading slash of the path are dropped, one leading slash is added to the path. `linkBase` goes through `httpLinkBase` first. The trailing-slash strip is a loop on `endsWith`, because `/\/+$/` backtracks quadratically on long slash runs.

### `htmlFrame`

`FALLBACK_HEADER_1`, `FALLBACK_HEADER_2` and `FALLBACK_FOOTER` are the default wrapper around every HTML part (doctype, head up to `<title>`, the rest through the opening paragraph, the closing tags). `orFallback(custom, fallback)` returns `custom` unless it is `''`. `standaloneHeader(title)` is the full-document opening used by `getHtmlHeader` and by the two legacy mails that build their own document; it escapes `title`.

### `accountMessages`, `resetMessages`, `noticeMessages`

Builders, one per mail: `verifyMessage`, `changeVerifyMessage`, `welcomeMessage`, `subscriptionMessage`, `otpMessage` (account); `resetMessage`, `resetConfirmationMessage`, `resetConfirmationHashMessage` (reset); `ACCOUNT_DISABLED`, `ACCOUNT_BANNED`, `EMAIL_ALREADY_VALID`, `HASH_REQ_TOO_OLD`, `TOO_MUCH_VERIFY_REQUESTS` (constants), `wrongHashMessage`, `alertDevMessage`, `postReportedMessage` (notice). Builders that take a link receive the finished URL and show it raw in `textBody` and escaped in `htmlBody`. The builders that take a `linkBase` (`welcomeMessage`, `subscriptionMessage`, `resetConfirmationMessage`, `resetConfirmationHashMessage`) run it through `httpLinkBase` before using it, and throw `throwInternalError()` for a base that is not an absolute `http(s)` URL. `wrongHashMessage(times)` throws `throwInternalError()` when `times > 5`, as `SocketLabsLib.wrongHash` always did. A new interpolated value in any builder must go through `escapeHtml` (or `htmlLink` for a URL) in the HTML part.

### `orFalse`

```ts
export async function orFalse(send: () => Promise<boolean>): Promise<boolean>
```

Runs the send; a rejection or a synchronous throw is reported with `Sentry.captureException(e)` and the result is `false`. Used by `sendOTP` and `sendResetPwdConfirmationHash`.

### `socketLabsClient` and its parts

The `fetch` client that `createSocketLabsSender` and `SocketLabsLib` send through, replacing the `@socketlabs/email` SDK. The wire format, the retries and the result mapping are described in [email.md](./email.md#createsocketlabssender); this is the file map. `createSocketLabsSender` and `SocketLabsLib` are the only importers, and the sender subpath still reaches no peer: none of these files imports a package.

```ts
export function createSocketLabsClient(options: ISocketLabsClientOptions): ISocketLabsClient
export function backoffMs(retry: number, random: () => number): number
```

- `socketLabsClient.mts` — `createSocketLabsClient({ serverId, apiKey, requestTimeout, numberOfRetries, endpointUrl?, sleep?, random? })`. The last three are for the specs (a loopback server, no waiting, a fixed back-off) and are never passed by the package; the endpoint defaults to the constant `https://inject.socketlabs.com/api/v1/email`. `send` checks the credentials and the message, posts with `fetch` and `AbortSignal.timeout`, retries a timeout and a `429`, `500`, `502`, `503` or `504` (the SDK never retried a `429`; no `Retry-After`), and rejects with a `SocketLabsSendError` unless the answer is `Success`. The error of `fetch` itself is dropped: its text holds the whole header value, the API key included.
- `socketLabsMessage.mts` — `buildBasicMessage(message: ISocketLabsMessage): ISocketLabsBasicMessage`. The `BasicMessage` data fields, a key absent when it has no value, a `TypeError` for a set field that is not a string.
- `socketLabsRequest.mts` — `credentialsOutcome`, `messageOutcome` (the SDK's validator, in its order) and `buildInjectionRequest` (headers and JSON body; the key goes in `Authorization: Bearer` when it is `<20>.<40>`, else in the body).
- `socketLabsResponse.mts` — `parseInjectionResponse(status, text): ISocketLabsOutcome`: only a `200` is read; `ErrorCode` against a closed list of the names the API sends; the `Warning` rule; the receipt and the address results.
- `SocketLabsSendError.mts` — the rejection: an `Error` with `result?.name`, `transactionReceipt` and `addressResults`.
- `withDefined.mts` — an object without its `undefined` values, so an absent field is an absent key.
- `ISocketLabsBasicMessage.mts`, `ISocketLabsOutcome.mts` — type-only, excluded from coverage and mutation like the other `I*.mts` files.

### `IEmailContent`

Type-only interface `{ subject: string; textBody: string; htmlBody: string }`, excluded from coverage and mutation like the other `I*.mts` files.

## `files/` — image re-encode & MIME sniffing

### `reEncode`

**Import:** _internal — not exported_

**Signature:**
```ts
type AvailableFormatInf = 'jpeg' | 'png' | 'webp' | 'avif'

export interface IReEncodeOptions {
	webpLossless?: boolean | undefined
	maxPixels?: number | undefined
}

export async function reEncode(
	filePath: string,
	ext: keyof FormatEnum | AvailableFormatInf,
	quality = 100,
	options: IReEncodeOptions = {}
)
```

Re-encodes an image file to `ext` via `sharp` and returns the new file path. It swaps the extension in `filePath` (`replaceExtension`) to compute `finalFilepath`, reads the source into a `Buffer`, and runs `sharp(input, { limitInputPixels: maxPixels }).rotate().jpeg/png/webp/avif(...).toFile(finalFilepath)` depending on `ext`. `rotate()` without an angle applies the EXIF orientation (it is `autoOrient()`, and also exists in `sharp` releases older than 0.34, which the open-ended `sharp` peer range allows). No call asks `sharp` to keep metadata, so the output has no EXIF, XMP, IPTC or ICC profile and is in sRGB. `jpeg`/`png` use `{ quality, progressive: true }`; `webp` uses `{ quality, lossless: webpLossless }` (default `true`); `avif` uses `{ quality, lossless: true }`. Any `sharp` failure, a pixel count over `maxPixels` included, is captured via `Sentry.captureException` and re-thrown as a plain `Error('Error processing the image')`. If the original file's extension differs from `ext`, the source file is `fs.unlink`ed afterward (failure there is captured and re-thrown as `throwInternalError()`).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path to the source image on disk |
| ext | keyof FormatEnum \| AvailableFormatInf | Target format; only `'jpeg' \| 'png' \| 'webp' \| 'avif'` are actually handled |
| quality | number | Encode quality, default `100` |
| options.webpLossless | boolean | WebP only, default `true` |
| options.maxPixels | number | `sharp` `limitInputPixels`; unset keeps the limit of `sharp` |

**Returns:** `Promise<string>` — the new file path (`finalFilepath`), with the original extension replaced by `ext`.

**Throws:** Plain `Error('Error processing the image')` if `sharp` fails; `throwInternalError()` if the post-conversion `unlink` of the original file fails.

**Notes:** The type signature admits any `keyof FormatEnum`, but the if/else chain only encodes `jpeg`/`png`/`webp`/`avif` — passing any other format key silently writes nothing, yet the function still proceeds to unlink the original file (if extensions differ) and returns a path to a file that was never written. Callers must restrict `ext` to the four handled values.

### `replaceExtension`

**Import:** _internal — not exported_

**Signature:**
```ts
export function replaceExtension(filePath: string, ext: string)
```

Swaps the last extension of the file name in a path (`ext` without the dot). A path whose file name has no dot comes back unchanged, whatever dots its folder names hold. Used by `reEncode`, and by `uploadTempImage` to find the output file it must delete after a failure.

### `assertWholeNumber`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertWholeNumber(value: number, name: string, max: number = Number.MAX_SAFE_INTEGER)
```

Throws `TypeError('Invalid <name>: expected a whole number from 1 to <max>')` unless `value` is an integer in that range. It guards the limits of `storeUploadAsTemp`, `uploadTempImage`, `createS3Client`, `getObjectToFile` and `presignPutUrl`: a `NaN` or a `0` would switch such a check off (`sharp` reads `limitInputPixels: 0` as no limit).

### `assertFolder`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertFolder(value: unknown, name: string)
```

Throws `TypeError('Invalid <name>: expected the path of a folder')` for anything but a non-empty string. `storeUploadAsTemp` (`dir`) and `uploadTempImage` (`tempDir`) use it: `path.join('', name)` is relative to the working folder of the process.

### `_validateMimeType`

**Import:** _internal — not exported_

**Signature:**
```ts
export const _validateMimeType = async (filePath: string, allowedMimeTypes: string[]): Promise<string> => { ... }
```

Validates a file's real MIME type via its magic number (not its extension or declared `Content-Type`), using a dynamic `import('file-type')`. Detects the type with `fileTypeFromFile(filePath)`; if detection fails, returns `''`. If the detected MIME type is in `allowedMimeTypes`, returns the detected file extension (`fileType.ext`); otherwise returns `''`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path to the file to sniff |
| allowedMimeTypes | string[] | Whitelist of acceptable MIME type strings |

**Returns:** `Promise<string>` — the detected extension if the MIME type is allowed, else `''` (used as a falsy "rejected" sentinel by callers such as the public `validateMimeType`).

### `assertNoTraversal`

**Import:** _internal — not exported_

**Signature:**
```ts
export function assertNoTraversal(value: string, name: string)
```

Rejects a path-traversal attempt in a value that gets interpolated into a filesystem path: throws `Error(`Invalid ${name}: path traversal`)` if `value` (split on `/` or `\`) contains a literal `..` segment. Deliberately narrow — it still allows separators, so a legitimate multi-segment value such as `2026/07` keeps working; a stricter `path.basename()` would close more but would silently rewrite `2026/07` to `07` and break published consumers. Used by `moveFileStaticDomain`, `moveTempFile`, and `moveImageFile`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| value | string | The caller-supplied value to check |
| name | string | Parameter name, used in the error message |

**Returns:** `void`.

**Throws:** `Error` — if `value` contains a `..` path segment.

## `glb/` — GLB sanitiser internals

Internal modules behind `files/sanitiseGlb`, `files/sanitiseGlbFile` and `files/checkGlbContainer` (public reference: `docs/code/files.md`). Never exported. Every function that reads the hostile JSON takes it as `IJsonObject` (`Record<string, unknown>`) and reads it through the helpers of `jsonAccess`, so a wrong type, a missing key or a prototype name (`constructor`, `__proto__`) is an empty list or `0`, never a throw. Every check returns `IGlbReason[]` and fills the shared `IGlbStats`.

| Module | Role |
|---|---|
| `jsonAccess` | `isObject`, `listOf`, `countOf` (a safe integer, floored at 0, else 0), `field` (own-property read only), `itemOf`, `childOf`. The one place that indexes by a key from the file. |
| `glbReason` | `limitReasons(limit, label, value, max)` (a value equal to `max` passes), `MAX_REASONS = 20`, `tooLargeReason`. |
| `glbStats` | `emptyStats(inputBytes)` (all zero) and `rejected(reasons, stats)`, which cuts the list to `MAX_REASONS`. |
| `glbExtensions` | `GLB_FORBIDDEN_EXTENSIONS` (`KHR_interactivity`) and `GLB_SUPPORTED_EXTENSIONS` (the defaults plus `KHR_lights_punctual` and `KHR_materials_variants`: the names glTF Transform can rewrite). |
| `resolveGlbPolicy` | Merges options over `GLB_POLICY_DEFAULTS` and validates: unknown key, a limit that is not a positive safe integer, `textureQuality` outside 1 to 100 and a non-array list are `TypeError`; a name outside the supported list is `RangeError`. |
| `parseGlbJson` | Strict UTF-8 decode, `JSON.parse`, the result must be an object (`JSON_INVALID` otherwise). |
| `checkGlbUris` | Any `uri` on a buffer or an image: `URI_DATA` for `data:` (any case), else `URI_EXTERNAL`; pointer `/<collection>/<i>/uri`. An empty `uri` counts. |
| `checkGlbExtensions` | The union of `extensionsUsed`, `extensionsRequired` and the keys of the root `extensions`: forbidden first, then not in the allowlist. |
| `checkGlbCounts` | Nodes, meshes, materials, textures (images count against `maxTextures`), animations, accessors; `checkGlbAccessors` (biggest `count`, the sum of `sparse.count` and the bytes of all accessors together against `maxAccessorBytes`; an unknown `type` counts as 16 components and an unknown `componentType` as 8 bytes); `checkGlbBuffers` (declared bytes plus `count * byteStride` of every `EXT_meshopt_compression` view, because the decoder allocates that up front). |
| `checkGlbGeometry` | Triangles and vertices per node instance, with a per-mesh memo, for modes 4, 5 and 6; an indexed primitive counts its index accessor. |
| `IImageSize`, `readImageHeader`, `readJpegSize`, `readKtx2Size` | `detectImageFormat` (magic number) and `readImageSize` (width and height from the header, `null` for a cut or malformed header or a side of 0 or 2^31 and over; the `DataView` reads that run past the end are caught). PNG needs an `IHDR` of 13 bytes first; JPEG walks segments to a start-of-frame marker; WebP reads `VP8 `, `VP8L` and `VP8X`; KTX2 needs 1 to 32 levels that all end inside the file. |
| `checkGlbImages` | Reads each embedded image from the BIN chunk and checks the format against the claimed `mimeType`, each side against `maxTextureSide`, the pixel total against `maxTexturePixels` and the byte total against `maxImageBytes` (each image counted, shared views included); fills `stats.maxTextureSide`. An image with a `uri` is left to `checkGlbUris`. |
| `inspectGlbJson` | Runs the checks above in a fixed order (uris, extensions, counts, accessors, buffers, geometry, images). |
| `validateKhronos` | `gltf-validator` through a replaceable `validate` argument (the tests pass fakes); `maxIssues: 100`, severity 0 becomes `VALIDATOR_ERROR` (up to 20), a crash `VALIDATOR_FAILED`, a counted error with no message a generic reason. The library has no types: `src/types/gltf-validator.d.ts`. |
| `glbIo` | A silent glTF Transform `WebIO` with only the allowed extensions registered and the meshopt decoder and encoder ready. |
| `stripExtras` | `setExtras({})` on the root and on every property reachable from the graph. |
| `reEncodeImage`, `reencodeTextures` | `sharp` decode and encode in the same format (PNG lossless, JPEG progressive, WebP lossy at `textureQuality`), `limitInputPixels` of `maxTextureSide` squared and `failOn: 'warning'` so a cut file is refused, not repaired. A texture that fails is `IMAGE_DECODE_FAILED`; KTX2 passes through. |
| `rewriteGlb` | Read (a meshopt failure is `MESHOPT_DECODE_FAILED`, any other read error `READ_FAILED`), `stripExtras`, `prune` (with `keepLeaves`, `keepAttributes` and `keepSolidTextures`, so empty nodes, unused attributes and solid-colour textures stay), `reencodeTextures`, mark meshopt required when it was used, write. |
| `verifyGlbOutput` | The written file through the validator (errors become `OUTPUT_INVALID`) and through `io.readBinary` again. |

Rules that the tests pin: the first stage that finds a problem ends the run; a hostile file never throws; `sanitiseGlb` works on a private copy of its input, because glTF Transform reads from offset 0 of the underlying buffer and a pooled `Buffer` or a view would fail; a texture no material uses is pruned and therefore never decoded; the `gltf-validator` peer range is `>=2.0.0-0 <3` because every release is a `2.0.0-dev.*` prerelease.

## `pdf/` — PDF re-encode internals

Internal modules behind `files/reEncodePdf` (public reference: `docs/code/files.md`). Never exported. `mupdf` is imported for its types, and loaded with `await import('mupdf')` by `rewritePdf` only.

| Module | What it does |
|---|---|
| `resolvePdfOptions` | `resolvePdfOptions(options)` checks the options and answers `{ strip, timeout, maxWaiting }`: the set of categories to remove (`TPdfStrip`), the time limit in milliseconds and the number of calls that may wait for a turn, defaults applied. |
| `pdfStripRules` | The tables: action type (`/S`) → category, annotation `/Subtype` → category (any other one but `Link` is `annotations`), keys removed from any dictionary, from the catalog, from its name trees and from the trailer. |
| `pdfDictionary` | `clearDictionary` removes every entry. `visitDictionaries(root, visit)` walks the dictionaries written inside an object, without following references and without recursion. |
| `stripPdf` | `stripPdf(document, strip)`: removed annotations are taken off the page and emptied (a structure tree can still reference them); removed actions are emptied wherever they are; keys go by the tables. Every entry of the cross-reference table is visited. |
| `rewritePdf` | Opens the bytes, refuses a password protected file and one without pages, strips, saves with `garbage=yes,compress,encrypt=none,objstms` (the last one packs the objects that are not streams into compressed object streams and renumbers nothing) and answers the new bytes. Unreferenced objects leave the file and the other objects keep their numbers. `garbage=compact` is left out because its renumbering copies an object that has more than one reference and whose dictionary holds a reference, and the copy loses its stream: with the extra reference `mupdf` 1.28.6 leaves on every object handed to JavaScript, images (one with a soft mask, for example) left the file whenever none of `javaScript`, `embeddedFiles` and `metadata` was stripped. `deduplicate` renumbers too, and it, `clean` and `sanitize` each changed how pages of real files render. |
| `runInWorker` | `runInWorker(script, workerData, timeout)` runs a script once in a worker thread and answers its one message, then ends the thread; rejects with the error it throws, when it ends without a message or when it takes longer than `timeout` ms. It settles only once the thread is gone (a failing `terminate()` aside). |
| `rewritePdfWorker` | The worker entry: `rewritePdf` on `workerData`, the result posted back. No logic of its own, so that every rule is tested in the test process. |

## `graphQL/Consts`

Shared user-facing error copy for internal error paths.

| Name | Value | Used for |
|---|---|---|
| `ERR_MISCONFIGURED` | `'We have misconfigured some services. Our technicians are already fixing the problem. Please try again later.'` | Generic "our fault" message for internal/config failures |
| `ERR_OOPS` | `'Oops'` | Short generic error title |

**Import:** _internal — not exported_ (both).

## `graphQL/models/MongoDB/private/UserAdminKoaUtils`

The Mongoose model backing admin-panel logins, parallel to the (public-schema-adjacent) `UserBase` model but stored in its own `userAdmin` collection.

### `IInfoUserAdminForLogin`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IInfoUserAdminForLogin {
	_id: Types.ObjectId
	login: {
		password: string
		lastLogin?: Date
	}
	account: {
		email: {
			valid: boolean
		}
		rememberMe?: boolean
		disabled?: boolean
		deleted?: boolean
	}
}
```

The narrow projection shape returned by `infoUserAdminForLogin` — just enough fields to run the login-authorization check.

### `IUserAdminKoaUtilsSchema`

**Import:** _internal — not exported_

**Signature:**
```ts
interface IUserAdminKoaUtilsSchema {
	_id: Types.ObjectId
	login: { _id?: boolean; email: string; password: string; firstLogin?: Date; lastLogin?: Date }
	account: {
		_id?: boolean
		email: { _id?: boolean; valid: boolean; dateLastReq?: Date; requestTimes?: number; hash?: string; newEmailTmp?: string }
		rememberMe?: boolean
		registrationDate: Date
		accountValidDate?: Date
		newsletter?: boolean
		resetDateReq?: Date
		disabled?: boolean
		deleted?: boolean
	}
	personalData: { _id: false; name: string; surname: string }
	__v?: number
}
```

Full document shape for the `userAdmin` collection.

**Notes:** `account.disabled` is `{ type: Boolean, required: false }`, matching the interface. It was `{ type: String }` through 5.0.3, which carried the same defect documented for `UserBase` in `docs/code/graphql-models.md`: Mongoose cast a stored boolean `false` to the truthy string `'false'` on the hydrated read `infoUserAdminForLogin` performs, so `_finalizeLoginCheck` locked out admins who were explicitly not disabled and mailed them an "account disabled" notice. Stored strings are not repaired by the schema change — run `scripts/migrate-account-disabled-to-boolean.mjs`, which covers the `userAdmin` collection as well as `user`. Do not confuse these document flags with the Redis session flags (`redData?.disabled`/`redData?.deleted`), which really are strings and are truthy for `'true'` and `'false'` alike.

### `UserAdminKoaUtils` (default export)

**Import:** _internal — not exported_

**Signature:**
```ts
export default model<IUserAdminKoaUtilsSchema>('UserAdminKoaUtils', UserAdminKoaUtilsSchema)
```

The compiled Mongoose model, collection name `userAdmin`. Used by `infoUserAdminForLogin` and `updateAdminLoginStats` to read/write admin login state.

## `graphQL/schema/context/`

Koa context shape interfaces used to type internal handlers.

### `IContextLog`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IContextLog {
	method: string
	url: string
	state: { user: { id: string } }
	request: { body?: { operationName: string } }
	status: number
}
```

Minimal shape of a Koa `ctx` needed to log a request (method, URL, authenticated user id, GraphQL operation name, response status).

### `IContextVerifyEmail`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IContextVerifyEmail {
	params: { email: string; hash: string }
	redirect(value: string): void
}
```

Shape of the Koa `ctx` for the email-verification route: route params (`email`, `hash`) plus the `redirect` method used to send the browser to `EMAIL_CHECK_LINK` (or a success page) once the `handleIf*` chain and `enableEmailAccess` have run.

## `graphQL/schema/mutations/` — login-check pipeline

Internal building blocks consumed by the public login mutations (`loginRememberme`, `login4Ever`, `loginAdmin`). All Mongo-writing functions here take a `mongoose.ClientSession` and are meant to run inside the caller's `session.withTransaction(...)`.

### `_buildLoginStatsUpdate`

**Import:** _internal — not exported_

**Signature:**
```ts
interface ISet { login?: { firstLogin?: Date; lastLogin?: Date }; account?: { rememberMe: boolean } }
interface IUnset { account?: { rememberMe: number } }

export function _buildLoginStatsUpdate(lastLogin: null | Date, rememberMe: boolean)
```

Pure helper that builds the `$set`/`$unset` payload shared by `updateAdminLoginStats` and `updateLoginStatsRememberme`. Always sets `login.lastLogin` to `new Date()`. Sets `login.firstLogin` to the same timestamp only when `lastLogin === null` (i.e. this is the user's first login). Sets `account.rememberMe = true` when `rememberMe` is truthy, otherwise adds `account.rememberMe` to `$unset` (value `1`) to remove the field entirely.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| lastLogin | null \| Date | The user's previously recorded last-login date, or `null` if this is their first login |
| rememberMe | boolean | Whether the "remember me" flag should be persisted |

**Returns:** `{ dbSet: ISet, dbUnset: IUnset }` — ready to spread into a Mongoose `updateOne`'s `$set`/`$unset`.

### `_finalizeLoginCheck`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface ILoginUserShape {
	_id: Types.ObjectId
	login: { password: string; lastLogin?: Date }
	account: { email: { valid: boolean }; disabled?: boolean; deleted?: boolean }
}

export async function _finalizeLoginCheck(user: ILoginUserShape, uEmail: string, password: string)
```

Shared authorization logic for both the regular and admin login mutations, called after the user row has been fetched. Checks, in order: (1) `user.account.email.valid` — must be `true`; (2) `compareHashAsync(password, user.login.password)` — must match; (3) `user.account.deleted` — must be falsy; (4) `user.account.disabled` — must be falsy (and if disabled, first sends an "account disabled" notice via `new SocketLabsLib().accountDisabled(uEmail)`). Every failure path throws the **same** `throwForbiddenError()` (403) regardless of which check failed, so a caller cannot distinguish "wrong password" from "unverified email" from "disabled account" by status alone — this is intentional (timing/enumeration protection, same spirit as the `signUp` 409-vs-privacy tradeoff documented in `CLAUDE.md`).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| user | ILoginUserShape | The fetched user projection (from `infoUserForLogin` or `infoUserAdminForLogin`) |
| uEmail | string | The email used to attempt login (used only for the disabled-account notification) |
| password | string | Plaintext password submitted by the caller |

**Returns:** `Promise<{ userId: Types.ObjectId, lastLogin: Date | null }>` — `userId` is `user._id`; `lastLogin` is `user.login.lastLogin ?? null`.

**Throws:** `throwForbiddenError()` (403) — if the email is unverified, the password doesn't match, the account is deleted, or the account is disabled.

### `infoUserForLogin`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function infoUserForLogin(email: string, session: ClientSession): Promise<IInfoUserForLogin>
```

Fetches the minimal login-check projection (`_id`, `login.password`, `login.lastLogin`, `account.email.valid`, `account.deleted`, `account.disabled`) from `UserBase` by `login.email`, inside `session`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Email to look up (`login.email`) |
| session | ClientSession | Mongoose session the read participates in |

**Returns:** `Promise<IInfoUserForLogin>` (type imported from `@models/MongoDB/UserBase.mjs`).

**Throws:** `throwUnauthorizedError()` (401) — if no user matches `email`.

### `infoUserAdminForLogin`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function infoUserAdminForLogin(email: string, session: ClientSession): Promise<IInfoUserAdminForLogin>
```

Same projection/behavior as `infoUserForLogin`, but reads from `UserAdminKoaUtils` (the `userAdmin` collection) for the admin login flow.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Email to look up (`login.email`) |
| session | ClientSession | Mongoose session the read participates in |

**Returns:** `Promise<IInfoUserAdminForLogin>`.

**Throws:** `throwUnauthorizedError()` (401) — if no admin user matches `email`.

### `infoUserForLoginSQL`

**Import:** _internal — not exported_

**Signature:**
```ts
export type InfoUserForLoginSQL = { id: number; password: string; valid: boolean; deleted: boolean; disabled: boolean }

export async function infoUserForLoginSQL(email: string): Promise<InfoUserForLoginSQL>
```

MariaDB/SQL equivalent of `infoUserForLogin`: runs `SELECT id, password, valid, deleted, disabled FROM user WHERE email=:email` via `sequelize.query` with a parameterized `:email` replacement (safe from SQL injection).

**Parameters:**

| Name | Type | Description |
|---|---|---|
| email | string | Email to look up |

**Returns:** `Promise<InfoUserForLoginSQL>` — the first matching row.

**Throws:** `throwErrorWrongUserInput("L'utente non esiste")` (Italian: "the user does not exist") — if the query returns zero rows.

### `checkUserLoginAuthorization`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function checkUserLoginAuthorization(uEmail: string, password: string, session: ClientSession)
```

Orchestrates the regular (non-admin) login check: `infoUserForLogin(uEmail, session)` then `_finalizeLoginCheck(user, uEmail, password)`. Delegates all validation/throw behavior to those two.

**Returns:** `Promise<{ userId: Types.ObjectId, lastLogin: Date | null }>` (see `_finalizeLoginCheck`).

**Throws:** `throwUnauthorizedError()` (via `infoUserForLogin`) or `throwForbiddenError()` (via `_finalizeLoginCheck`).

### `checkUserAdminLoginAuthorization`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function checkUserAdminLoginAuthorization(uEmail: string, password: string, session: ClientSession)
```

Admin equivalent of `checkUserLoginAuthorization`: `infoUserAdminForLogin(uEmail, session)` then `_finalizeLoginCheck(user, uEmail, password)`.

**Returns:** `Promise<{ userId: Types.ObjectId, lastLogin: Date | null }>`.

**Throws:** `throwUnauthorizedError()` or `throwForbiddenError()` (same as above, against the `userAdmin` collection).

### `setLastLoginSQL`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function setLastLoginSQL(id: number): Promise<boolean>
```

MariaDB equivalent of the Mongo `updateLoginStats*` helpers: runs `UPDATE user SET lastlogin = :timestamp WHERE id = :id` (timestamp formatted `YYYY-MM-DD HH:MM:SS`) via `sequelize.query` with `id`/`timestamp` passed as `replacements`. On success returns `true`; on any thrown error, captures it via `Sentry.captureException` and returns `false` — **the error is swallowed, not rethrown**, so callers must check the boolean return rather than relying on a catch.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| id | number | Numeric user id (SQL row) |

**Returns:** `Promise<boolean>` — `true` on success, `false` on any DB error (logged to Sentry, not thrown).

**Notes:** Same parameterized-`replacements` pattern as `infoUserForLoginSQL`: the query is built with named placeholders (`UPDATE user SET lastlogin = :timestamp WHERE id = :id`) and `id`/`timestamp` are passed via `sequelize.query`'s `replacements` object, never interpolated into the SQL string.

### `setRedisLoginSession`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function setRedisLoginSession(id: Types.ObjectId, accessToken: string, accTokenExp: number, refreshToken: string)
```

Writes both halves of a login session into Redis. Builds `keyAccess = ${process.env.REDIS_KEY}access:${accessToken}` and `keyRefresh = ${process.env.REDIS_KEY}refresh:${refreshToken}`, `hSet`s `{ id }` under `keyAccess` and `{ id, access: accessToken }` under `keyRefresh`, then sets `EXPIRE keyAccess accTokenExp` (seconds) and `EXPIRE keyRefresh REFRESH_TOKEN_EXPIRY` (imported from `@lib/tokens.mjs`). If any step throws, **both** keys are deleted (best-effort cleanup) before re-throwing `throwInternalError()`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| id | Types.ObjectId | The logged-in user's Mongo `_id` |
| accessToken | string | The newly generated access token (uuid) |
| accTokenExp | number | Access-token TTL in seconds (the 30–90 min jittered value from `accessTokenExpiry()`) |
| refreshToken | string | The newly generated refresh token (uuid) |

**Returns:** `Promise<void>`.

**Throws:** `throwInternalError()` — if either `hSet`/`expire` call fails; both Redis keys are deleted first.

**Notes:** Confirms the `${REDIS_KEY}access:<uuid>` / `${REDIS_KEY}refresh:<uuid>` key convention from `CLAUDE.md`; calls `loadEnv()` at module load (`dotenv.config()` when `dotenv` is installed) to ensure `process.env.REDIS_KEY` is populated.

### `updateAdminLoginStats`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function updateAdminLoginStats(id: Types.ObjectId, lastLogin: null | Date, rememberMe: boolean, session: ClientSession)
```

Applies `_buildLoginStatsUpdate(lastLogin, rememberMe)`'s `$set`/`$unset` to `UserAdminKoaUtils` via `updateOne({ _id: id }, ..., { session, runValidators: true })`.

**Returns:** `Promise<void>`.

### `updateLoginStats4ever`

**Import:** _internal — not exported_

**Signature:**
```ts
interface ISet { login?: { firstLogin?: Date; lastLogin?: Date } }

export async function updateLoginStats4ever(id: Types.ObjectId, lastLogin: null | Date, session: ClientSession)
```

Login-stats updater for the "log in forever" (`login4Ever`) flow against `UserBase`. Always sets `login.lastLogin`; sets `login.firstLogin` too when `lastLogin === null`. Unlike `updateLoginStatsRememberme`/`updateAdminLoginStats`, it has **no `rememberMe` handling** — it does not touch `account.rememberMe` at all, since the "4ever" flow has no remember-me toggle.

**Returns:** `Promise<void>`.

### `updateLoginStatsRememberme`

**Import:** _internal — not exported_

**Signature:**
```ts
export async function updateLoginStatsRememberme(id: Types.ObjectId, lastLogin: null | Date, rememberMe: boolean, session: ClientSession)
```

Applies `_buildLoginStatsUpdate(lastLogin, rememberMe)`'s `$set`/`$unset` to `UserBase` via `updateOne({ _id: id }, ..., { session, runValidators: true })`. Mirrors `updateAdminLoginStats` but against the regular user collection.

**Returns:** `Promise<void>`.

## `lib/access/Constants`

**Import:** _internal — not exported_ (both).

| Name | Value | Description |
|---|---|---|
| `SALT_ROUNDS` | `14` | Bcrypt cost factor used by the access flow. Matches the intentional `SALT_ROUNDS=14` referenced in `CLAUDE.md` — do not lower it. |
| `EMAIL_CHECK_LINK` | `'/x/email-check'` | Redirect path baked into the `.message` of every `Error` thrown by the guard chain below — `handleBadDB` included, which threw a hardcoded `/x/error` through 5.6.1 (consumed by the `routerVerifyEmail` Koa router as a redirect target, not surfaced as a GraphQL error). One target for every rejection is what keeps the route from answering differently for a known and an unknown address. |

## `lib/access/db/` — email-verification & reset-password DB writes

All internal. Since 5.3.0 every one of them is a **factory** — `createXxx(model, paths)` returns the bound helper — plus a `UserBase`-bound default built with `DEFAULT_RESET_PWD_PATHS` / `DEFAULT_VERIFY_EMAIL_PATHS` from `@lib/access/accessPaths.mjs`. The signatures below are those of the *bound* helpers, which is what every existing caller imports; the paths quoted are the defaults. Four bound helpers are **default exports** — `confirmNewEmail`, `deleteUserByEmail`, `removeResetReq`, and `updatePassword` (defined in `updatePasswordDb.mts`, where file name and export name differ); the rest are named exports. Each module also exports a `T*` alias (`TGetResetPwd`, `TSaveResetReq`, …) so the resolvers can take the helper as a typed dependency.

The public entry point for binding them to another model is [`createResetPwdFlow` / `createVerifyEmailFlow`](./lib-access.md); do not build a second set of bindings by hand.

Reads walk the configured dotted paths out of the `.lean()` documents with `readPath`, writes build their `$unset` payloads with `buildUnset`, and projections are assembled with `buildProjection` — all three in `lib/access/pathTools.mts`:

| Symbol | Signature | Description |
|---|---|---|
| `readPath` | `(source: unknown, path: string) => unknown` | Walks a dotted path. Any missing or non-object link yields `undefined` rather than throwing, so the callers' `typeof x === 'undefined'` guards read a wrong path exactly like a projection that left the field out. Falsy stored values (`false`, `0`) are preserved. |
| `buildUnset` | `(paths: readonly string[]) => Record<string, ''>` | Maps each path to `''`, the value Mongo's `$unset` expects. The list is always the caller's `*Clear` list, never derived from the fields that were written. |
| `buildProjection` | `(paths: readonly string[]) => string` | Joins the paths into a `.select()` string, always prefixed with `_id`. |


| Symbol | Signature | Description |
|---|---|---|
| `createAbandonUser` (`abandonUser.mts`) | `({ model, paths, mode, deletedValue }: ICreateAbandonUserArgs) => TDeleteUserByEmail` | Factory only — no bound default, since the default policy *is* `deleteUserByEmail`. Picks the writer the two disposal guards run: `mode: 'delete'` returns `createDeleteUserByEmail(model, paths)`; `'soft-delete'` returns a writer doing `updateOne({ [paths.email]: email }, { $set: { [paths.deleted]: value } }, { runValidators: true })`, where `value` is `deletedValue` — called if it is a function, so a timestamp column gets the time of its own write — defaulting to `true`; `'keep'` returns a no-op resolving `undefined`. Nothing is `$unset` alongside the tombstone: derived unset lists break a required-members subdocument, which is `verifyClear`'s whole reason for being caller-supplied. Reached from [`createVerifyEmailFlow`](./lib-access.md)'s `onAbandon`. |
| `confirmNewEmail` (default) | `(_id: ObjectId, email: string) => Promise<...>` | Finalizes an email-change: `$set`s `login.email` to the new address and `$unset`s every path in `emailChangeClear` — by default `account.email.hash`/`dateLastReq`/`requestTimes`/`newEmailTmp`. |
| `deleteUserByEmail` (default) | `(email: string) => Promise<void>` | Deletes the user document matching `login.email`. Reports `deletedCount === 0` to Sentry (`captureMessage('[deleteUserByEmail] no document matched …', 'warning')`) and resolves anyway — a guard's redirect must not depend on the delete having matched. The `@todo` and the commented-out check it replaced are gone. |
| `enableEmailAccess` | `(_id: ObjectId, email: string) => Promise<void>` | Sets `account.email.valid = true`, `$unset`s every path in `verifyClear` — by default `hash`/`dateLastReq`/`requestTimes` — with `runValidators: true`, then sends the welcome email through its mailer. The send happens after the update has committed, so a welcome that rejects or throws (for example `sendWelcome` rejecting with the 500 because `APP_DOMAIN` is not an absolute `http(s)` URL) is reported to Sentry (`captureException`) and swallowed: the function still resolves, `routerVerifyEmail` still redirects to `/x/registration-done`, and only the welcome mail is lost. An error from the `updateOne` itself still rejects. `createEnableEmailAccess(model, paths, mailer)` takes the mailer as a third parameter (`IVerifyEmailMailer`, [`verifyEmailMailer`](./lib-access.md#verifyemailmailer)); the bound default passes `defaultVerifyEmailMailer`, i.e. SocketLabs. This is the `enableEmailAccess` step in the `routerVerifyEmail` auth-flow cheat sheet. |
| `getResetPwd` | `(session: ClientSession, email: string) => Promise<{ _id, resetDateReq, resetHash, name } \| null>` | Looks up password-reset state (`account.resetDateReq`, `account.resetHash`, `personalData.name`, plus the `account.deleted` / `account.disabled` flags) via a `.lean()` read. Returns `null` for a deleted or disabled account — the same answer an unknown address gets, so `resetPwd` sends nothing and still returns `true`, and `updatePassword` answers the same `403`. The flags are read raw, as in `assertVerifyEmailAllowed`: `.lean()` bypasses Mongoose casting, so an un-migrated `'false'` is a truthy string and blocks the reset (the fix is `scripts/migrate-account-disabled-to-boolean.mjs`, not a coercion here). `resetHash` is populated only when `resetDateReq` is defined **and** the stored hash is a string; any other case yields `null`, never a coerced value and never a fallback to `account.email.hash`. The "reset pending, hash gone" orphan state must fail closed. Returns `null` if no user matches. Note that `resetHash === null` is the ordinary state for any account that has simply never requested a reset, not an error condition — `updatePassword` therefore answers it with the same `403` it gives an unknown address (a `500` there was an enumeration oracle, fixed after 5.1.1) and reports the genuinely malformed records to Sentry instead. |
| `incReqTimes` | `(_id: ObjectId) => Promise<UpdateWriteOpResult>` | `$inc`s `account.email.requestTimes` by 1 (`runValidators: true`). |
| `removeResetReq` (default) | `(session: ClientSession, email: string) => Promise<UpdateWriteOpResult>` | `$unset`s every path in the flow's `resetClear` list, by `email` — by default `account.resetDateReq`/`account.resetHash`, and nothing under `account.email.`. The list is **caller-supplied, not derived** from the pair `saveResetReq` writes: a layout holding the request in one required-members subdocument can only be cleared by unsetting the container, since unsetting a member leaves a document that fails validation and the write is rejected. Passes **no** options object: an email matching no document is a no-op. It used to pass `{ upsert: true }`, which inserted a row keyed by `login.email` instead, and since `updateOne` runs no validators that row satisfied none of the schema's required fields. |
| `saveResetReq` | `(session: ClientSession, _id: Types.ObjectId, now: Date, hash: string) => Promise<void>` | `$set`s `account.resetDateReq = now` and `account.resetHash = hash` (`runValidators: true`). Never writes `account.email.hash`: that slot belongs to the verification flows, and clobbering it here broke pending activation links. Catches errors and rethrows via `throwMongoDBErrors(e as IMongoDBError)`. |
| `setEmailHash` | `(session: ClientSession, userId: Types.ObjectId) => Promise<string>` | Generates a hash via `emailHash()`, `$set`s `account.email.hash`, resets `account.email.requestTimes = 1`, sets `account.email.dateLastReq = now` (`runValidators: true`); returns the generated hash. `updateOne` rejects on a driver or validator error, so a returned hash means the write was accepted; a `userId` that matches no document is not an error and the hash is still returned. |
| `updatePassword` (default, file `updatePasswordDb.mts`) | `(session: ClientSession, _id: mongoose.Types.ObjectId, password: string) => Promise<UpdateWriteOpResult>` | Hashes `password` via `hash(password, SALT_ROUNDS)` and `$set`s `login.password` (`runValidators: true`). Note the default export is named `updatePassword`, not `updatePasswordDb` — the file name and the export name differ. Imported by the public mutation `updatePassword` (`src/graphQL/schema/mutations/updatePassword.mts`). |
| `userData4VerifyEmail` | `(uEmail: string) => Promise<user projection>` | `.lean()` read of `_id`, `account.email.hash/valid/dateLastReq/requestTimes`, `account.deleted/disabled` by `login.email` — the projection is built from the same path map the guard chain reads through, so a field cannot go missing from one and not the other. If no user matches, calls `Sentry.captureMessage` then throws a plain `Error(EMAIL_CHECK_LINK)` (not a GraphQL error). |

## `lib/access/` — verification guard chain (`handleIf*`, `handleBadDB`)

`routerVerifyEmail` no longer calls these guards directly. It fetches the user via `userData4VerifyEmail`, then delegates the whole check to `assertVerifyEmailAllowed(user, email, hash)` (`src/private/lib/access/assertVerifyEmailAllowed.mts`), which is the function that actually calls the guards below in sequence — `handleIfEmailAlreadyValid`, `handleBadDB`, `handleIfTooMuchRequestsTimes`, `handleIfHashBad`, `handleIfMoreThan3DaysPassed`, `handleIfAccountDeleted`, `handleIfAccountDisabled` — and returns the user's `_id` once every guard has passed. The router then calls `enableEmailAccess` on that id. On failure the guards all throw a plain `Error` whose `.message` is a redirect path (`EMAIL_CHECK_LINK = '/x/email-check'`, now `handleBadDB` included) rather than a `GraphQLError`; the router is expected to catch it and redirect using `e.message`. Maintainers adding a new guard must preserve this convention — including the target: a guard with its own redirect path tells an unauthenticated caller which branch it hit.

Every guard that mails does so through an injected `IVerifyEmailMailer` ([`verifyEmailMailer`](./lib-access.md#verifyemailmailer)) rather than constructing `SocketLabsLib` inline, and the bound defaults pass `defaultVerifyEmailMailer` — SocketLabs behind a **15-minute per-address, per-template debounce**. Three of these guards (`handleIfEmailAlreadyValid`, `handleIfAccountDeleted`, `handleIfAccountDisabled`) have no counter of their own and are reachable from an unauthenticated GET, so through 5.6.1 they mailed the address once per request.

### `assertVerifyEmailAllowed`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IVerifyEmailUser {
	_id: Types.ObjectId
	account: {
		email: { hash?: string; valid: boolean; dateLastReq?: Date; requestTimes?: number }
		deleted?: boolean
		disabled?: boolean
	}
}

export interface IAssertVerifyEmailAllowedDeps {
	paths: IVerifyEmailPaths
	handleIfEmailAlreadyValid: THandleIfEmailAlreadyValid
	handleIfHashBad: THandleIfHashBad
	handleIfMoreThan3DaysPassed: THandleIfMoreThan3DaysPassed
	handleIfTooMuchRequestsTimes: THandleIfTooMuchRequestsTimes
	handleIfAccountDeleted: THandleIfAccountDeleted
	handleIfAccountDisabled: THandleIfAccountDisabled
}

export const createAssertVerifyEmailAllowed:
	(deps: IAssertVerifyEmailAllowedDeps) => (user: unknown, email: string, hash: string) => Promise<Types.ObjectId>

export const assertVerifyEmailAllowed: TAssertVerifyEmailAllowed   // UserBase-bound default
```

Runs every guard that must pass before an email-verification link is honored, in order, against the projection `userData4VerifyEmail` returns. `dbHash` passed to `handleIfHashBad` is always the value stored on the account (`paths.hash`, by default `account.email.hash`), never the one supplied in the URL. Enabling the account is deliberately not done here — the caller (`routerVerifyEmail`) does it on the returned id, so that irreversible side effect can't be reordered ahead of a guard.

Since 5.3.0 the document is read through `paths` with `readPath` rather than by fixed property access, and the guards that write to the database are injected — that is what lets the same chain serve any account layout. All six `handleIf*` guards are dependencies now: the three mail-only ones used to be hard imports, each constructing its own SocketLabs client, so no caller could reach those branches without mailing for real. `handleBadDB` stays a direct import — it writes nothing and mails nobody. The guard *order* and the values passed to each are unchanged. `IVerifyEmailUser` is still exported, now purely as documentation of the shape the default paths project; the parameter itself is typed `unknown`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| user | unknown | The projection returned by `userData4VerifyEmail`, read through `paths`. `IVerifyEmailUser` documents its shape under the default paths |
| email | string | The email from the verification URL |
| hash | string | The hash from the verification URL |

**Returns:** `Promise<Types.ObjectId>` — `user._id`, once every guard has passed.

**Throws:** Whatever the first failing guard throws (see the table below).

**Notes:** `user.account.deleted` and `user.account.disabled` are passed to the last two guards **raw**. `userData4VerifyEmail` reads with `.lean()`, so Mongoose casting never runs and these are exactly what the driver found on disk. They are real booleans only once `scripts/migrate-account-disabled-to-boolean.mjs` has been through the database; on un-migrated rows a stored `'false'` is a truthy string and blocks the account. That is deliberate — the flags are not coerced here, because the fix belongs in the data.

| Symbol | Signature | Description |
|---|---|---|
| `handleBadDB` | `(requestTimes?: number, dateLastReq?: Date) => void` | Invariant guard: if either argument is `undefined` (a hash present without `requestTimes`/`dateLastReq` should never happen), logs via `Sentry.captureMessage('[handleBadDB] DB ERROR', 'error')` and throws `Error(EMAIL_CHECK_LINK)`. Through 5.6.1 it threw a hardcoded `'/x/error'` instead, which made a corrupt record on a **real** account distinguishable from an unknown address: the same URL answered `/x/error` for one and `/x/email-check` for the other, an account-existence oracle out of an unauthenticated GET. The distinction is kept in Sentry, where it belongs. |
| `handleIfAccountDeleted` | `(email: string, deleted: boolean = false) => Promise<void>` | If `deleted`, sends `mailer.accountDisabled(email)`, then throws `Error(EMAIL_CHECK_LINK)`. `accountDisabled`, not a deleted-specific template — `SocketLabsLib` has none, and this is what it has always sent. |
| `handleIfAccountDisabled` | `(email: string, disabled: boolean = false) => Promise<void>` | Same pattern as `handleIfAccountDeleted`, gated on `disabled`. |
| `handleIfEmailAlreadyValid` | `(uEmail: string, valid: boolean) => Promise<void>` | If `valid`, sends `mailer.emailAlreadyValid(uEmail)`, then throws `Error(EMAIL_CHECK_LINK)`. Ties into the `signUp` "already valid" email + 409 dual-path behavior documented in `CLAUDE.md`. |
| `handleIfHashBad` | `({ uId, uEmail, hash, requestTimes = 0, dbHash }: IHandleIfHashBadArgs) => Promise<void>` | Single destructured object argument (`IHandleIfHashBadArgs = { uId: mongoose.Types.ObjectId; uEmail: string; hash: string; requestTimes?: number | undefined; dbHash?: string | undefined }`). If `hash` does not equal `dbHash` (compared in constant time through [`safeEqualSecret`](#libaccess--constant-time-compare-and-reset-core); an `undefined` `dbHash` never matches): increments the stored request counter via `incReqTimes(uId)`, sends `mailer.wrongHash(uEmail, requestTimes + 1)`, then throws `Error(EMAIL_CHECK_LINK)`. |
| `handleIfMoreThan3DaysPassed` | `(uEmail: string, dateLastReq: Date = new Date()) => Promise<void>` | Computes "3 days ago" and compares timestamps via `StringLib.isoToTimestamp`; if `dateLastReq` is older than 3 days, sends `mailer.hashReqTooOld(uEmail)`, **disposes of the account** through the writer it was built with, then throws `Error(EMAIL_CHECK_LINK)`. |
| `handleIfTooMuchRequestsTimes` | `(uEmail: string, requestTimes: number = 99) => Promise<void>` | If `requestTimes >= 5`, sends `mailer.tooMuchVerifyRequests(uEmail)`, **disposes of the account** through the writer it was built with, then throws `Error(EMAIL_CHECK_LINK)`. |

**Import (all rows above):** _internal — not exported_.

**Notes:** every `handleIf*` guard is a factory with a `UserBase`-bound default of the same name. What each takes:

| Factory | Dependencies |
|---|---|
| `createHandleIfHashBad` | `(incReqTimes, mailer)` |
| `createHandleIfMoreThan3DaysPassed` | `(deleteUserByEmail, mailer)` |
| `createHandleIfTooMuchRequestsTimes` | `(deleteUserByEmail, mailer)` |
| `createHandleIfEmailAlreadyValid` | `(mailer)` |
| `createHandleIfAccountDeleted` | `(mailer)` |
| `createHandleIfAccountDisabled` | `(mailer)` |

`handleBadDB` is the only one that is not a factory — it neither writes nor mails. The writer the two disposal guards are built with carries the collection *and* the field paths, so nothing a guard fires touches `user` unless that is the model it was bound to.

`handleIfMoreThan3DaysPassed` and `handleIfTooMuchRequestsTimes` dispose of the account as a side effect of the guard failing, and with the default `onAbandon: 'delete'` there is no recovery path once either fires. Since that writer is whatever [`createVerifyEmailFlow`](./lib-access.md#abandonment-policy--onabandon-deletedvalue-deleteuserbyemail) was given, the guards cannot tell a delete from a tombstone from a no-op — and must not: both still throw regardless, so disposal never decides whether the link is honoured. Do not add a branch here that inspects the policy.

`mailer` is a **required** parameter on all six factories, not optional with a default. These modules are internal, every call site is in this repository, and an optional mailer would let a new caller silently fall back to the process-wide throttle it did not ask for.

### `emailChangeHandlers`

**Import:** _internal — not exported_

**Signature:**
```ts
export interface IVerifyContext {
	deps: IEmailChangeHashVerifyDeps
	user: unknown
	uId: Types.ObjectId
	uEmail: string
	mailer: IVerifyEmailMailer
}

export async function loadVerifyContext(
	deps: IEmailChangeHashVerifyDeps,
	mailer: IVerifyEmailMailer,
	uEmail: string
): Promise<IVerifyContext | null>
export async function handleHashMismatch(ctx: IVerifyContext): Promise<boolean>
export async function handleValidHash(ctx: IVerifyContext): Promise<boolean>
```

The lookup and the two branch handlers of [`emailChangeHashVerify`](./graphql-mutations.md#emailchangehashverify), kept in their own module so that file stays under the FTA score target. Behaviour is exactly what the resolver did inline. `loadVerifyContext` is the `.lean()` read of the row whose `paths.newEmailTmp` equals the (already lowercased) email, with the projection built from the same path map the handlers read (`paths.hash`, `dateLastReq`, `requestTimes`, `deleted`, `disabled`); it resolves `null` when no row matches, otherwise the bundle of `deps`, the lean document, its `_id`, the email and the mailer. `handleHashMismatch` throws `throwInternalError()` when `requestTimes` is absent, otherwise calls `incReqTimes(uId)`, fires `mailer.wrongHash` without awaiting it and returns `false`. `handleValidHash` throws `throwInternalError()` when `dateLastReq` is absent, then applies the 3-day, deleted, disabled and email-taken checks in that order before calling `confirmNewEmail`. `deps` is imported from the mutation as a type only, so there is no runtime cycle.

## `lib/access/` — constant-time compare and reset core

Three internal helpers behind the hash checks. None is exported; `package.json` `exports` has no entry for them.

### `safeEqualSecret`

**Import:** _internal — not exported_ (`src/private/lib/access/safeEqualSecret.mts`)

**Signature:**
```ts
export const safeEqualSecret = (a: unknown, b: unknown): boolean => { ... }
```

Constant-time equality of two secret strings. `===` stops at the first differing character, so response time tells an attacker how long a guessed prefix is. Here both sides are hashed with SHA-256 first, which gives two 32-byte buffers whatever the input lengths (`timingSafeEqual` throws on unequal lengths, and a length check would leak the secret's length), and `node:crypto`'s `timingSafeEqual` compares the digests. The digest is taken over the UTF-16 code units (`utf16le`), not UTF-8: UTF-8 turns every lone surrogate into U+FFFD, so two different strings could otherwise share a digest and compare equal.

For two strings the result is exactly `a === b`. It fails closed: if either side is not a string (an unset stored hash, a field read off a `.lean()` document, `null`) the result is `false`, `undefined` against `undefined` included. Used by `handleIfHashBad` (activation link), `updatePassword` (through `assertResetAllowed`), `emailChangeHashVerify` and `verifyIntrospectionCode` (the `x-introspectioncode` header). Wrong guesses stay as they were: `handleIfHashBad` and `emailChangeHashVerify` bump the strike counter, `updatePassword` answers 403 without one — the reset hash carries 250 bits from `crypto.randomBytes`, so guessing it is not feasible.

### `assertResetAllowed`

**Import:** _internal — not exported_ (`src/private/lib/access/assertResetAllowed.mts`)

**Signature:**
```ts
export function assertResetAllowed(resetPwd: IResetPwdRecord | null, uEmail: string, hash: string): asserts resetPwd is IResetPwdRecord
```

The checks `updatePassword` ran inline, extracted unchanged and in the same order: no record → 403; `resetHash === null` → `Sentry.captureMessage('[updatePassword] no usable resetHash for <email>')` and 403; `resetDateReq === null` (an explicit `null` stored in the document, which `getResetPwd` passes through) → `Sentry.captureMessage('[updatePassword] resetHash set but resetDateReq missing for <email>')` and 403; hash not equal per `safeEqualSecret` → 403; link older than 60 minutes (`DateLib.minElapsed`) → 403. Every rejection is the same `throwForbiddenError()`, so the caller cannot tell the cases apart.

### `applyPasswordReset`

**Import:** _internal — not exported_ (`src/private/lib/access/applyPasswordReset.mts`)

**Signature:**
```ts
export async function applyPasswordReset(
	deps: IApplyPasswordResetDeps,
	session: ClientSession,
	input: IApplyPasswordResetInput
): Promise<string>
```

The transaction body of `updatePassword`, moved out of the resolver file only to keep it inside the complexity budget. Reads the record through `deps.getResetPwd(session, uEmail)`, runs `assertResetAllowed`, writes the new password through `deps.updatePasswordDb` (a falsy result throws `throwInternalError()`, 500, and skips the cleanup), clears the request through `deps.removeResetReq`, and returns the account holder's name for the post-commit confirmation mail. `IApplyPasswordResetDeps` has the same three members as the public `IUpdatePasswordDeps`.

## `lib/assertKnownKeys`

`assertKnownKeys(value, known, name)` throws `TypeError('Invalid <name>: expected an object')` for a non-object and `TypeError('Unknown key in <name>: <key>')` for a key outside `known`. Used by `scanVirus`, `storeUploadAsTemp`, `uploadTempImage`, `uploadTempPdf` and `resolvePdfOptions`, so a misspelt option never passes in silence.

## `lib/withDeadline`

`withDeadline(work, milliseconds, message)` answers what the promise `work` answers, or rejects with `Error(message)` when it has not settled in time; the longest delay is the one a Node.js timer takes (2147483647 ms). It does not stop the work. `files/scanVirus` wraps every call to `clamscan` in it.

## `lib/createLimiter`

`createLimiter(size, refusal)` answers `inTurn(task, maxWaiting)`, which starts `task` when fewer than `size` are running and otherwise queues it, first come first served. The place is freed whether the task resolves or rejects. With `maxWaiting`, a call that finds that many queued is rejected with `Error(refusal)` and its task never runs; without it the queue has no bound. `files/reEncodePdf` uses one per process to cap its worker threads and the line behind them.

## `lib/importOptional`

**Import:** _internal — not exported_ (`src/private/lib/importOptional.mts`)

**Signature:**
```ts
export async function importOptional<T>(specifier: string, load: () => Promise<T>): Promise<T | null>
```

Loads an optional peer dependency. `load` is the caller's own `() => import('pkg')`, so the specifier stays a literal at the call site; `specifier` repeats the name for the error match. Resolves `null` only when Node reports that `specifier` itself is not installed (`code` is `ERR_MODULE_NOT_FOUND` or `MODULE_NOT_FOUND` **and** the message names `'<specifier>'`). Every other failure is rethrown unchanged, including the same code raised for a *different* package: an installed peer that cannot load one of its own dependencies is a broken install, not an absent peer, and must not be hidden. Used by the `loadEnv` and `sentry` facades.

## `lib/loadEnv`

**Import:** _internal — not exported_ (`src/private/lib/loadEnv.mts`)

**Signature:**
```ts
export function loadEnv(loader: { config(): unknown } | null = dotenv): void
```

The one place the package touches `dotenv`, which is an optional peer. The module awaits `importOptional('dotenv', () => import('dotenv'))` at top level, once, and `loadEnv()` calls `config()` on the result (the argument-less `dotenv.config()` the package always ran), or does nothing when `dotenv` is not installed. The 13 modules that used to call `dotenv.config()` now call `loadEnv()` at module scope, after their imports, so the environment file is still read when the module is evaluated and still after its siblings have loaded. Without `dotenv` nothing is read and nothing fails: `process.env` must already hold the values. Top-level `await` is safe because every `exports` entry has only the `import` and `types` conditions, so a CommonJS `require()` cannot load the package (`ERR_PACKAGE_PATH_NOT_EXPORTED`). The `loader` parameter exists for tests (`null` stands for "not installed").

## `lib/sentry`, `lib/createSentryClient`, `lib/ISentryClient`

**Import:** _internal — not exported_ (`src/private/lib/sentry.mts`, `createSentryClient.mts`, `ISentryClient.mts`)

**Signatures:**
```ts
// sentry.mts
export const captureException: typeof import('@sentry/node').captureException
export const captureMessage: typeof import('@sentry/node').captureMessage
export const withScope: <T>(callback: (scope: Scope) => T) => T

// createSentryClient.mts
export function createSentryClient(sdk: ISentryClient | null): ISentryClient
```

The one place the package touches `@sentry/node`, which is an optional peer. `sentry.mts` awaits `importOptional('@sentry/node', () => import('@sentry/node'))` at top level and exports the three calls the package makes, under the SDK's own names and signatures. The 24 modules that reported to Sentry swapped only the import line (`import * as Sentry from '@private/lib/sentry.mjs'`); every `Sentry.captureException(...)` call kept its shape and stays synchronous, so its order against the `throw` or `return` after it, and against the `withScope` callback in `scanVirus`, is unchanged. With the SDK installed the exports **are** the SDK functions (the same references), so a consumer's `Sentry.init()` governs them exactly as before. Without it `createSentryClient(null)` returns a no-op client: both capture calls return the empty string (no event exists), and `withScope` runs its callback once, with a scope whose every method is a chainable no-op, and returns the callback's result. That scope answers `undefined` for `then`, so an `async` callback that returns it cannot hang. Nothing is reported and nothing fails when `@sentry/node` is absent.

## `lib/makeBodyJson`

**Import:** _internal — not exported_

**Signature:**
```ts
export function makeBodyJson(message: string, description: string)
```

Tiny helper for building a raw JSON response body outside the GraphQL layer (e.g. from a plain Koa router handler). Equivalent to `JSON.stringify({ message, description })`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| message | string | Short message field |
| description | string | Longer description field |

**Returns:** `string` — the JSON-stringified `{ message, description }` object.

## `lib/verifyIntrospectionCode`

**Import:** _internal — not exported_

**Signature:**
```ts
export const verifyIntrospectionCode = (headerValue: string | undefined): boolean => { ... }
```

Environment-gated, then a constant-time check of the `x-introspectioncode` header against `process.env.INTROSPECTION_CODE`.

The **first** statement calls [`isIntrospectionBypassAllowed()`](./lib-core.md#isintrospectionbypassallowed) and returns `false` when it refuses — before `INTROSPECTION_CODE` is read at all. Outside `NODE_ENV` `'development'` and `'test'` the header therefore does nothing, even with the secret correctly configured and the header byte-for-byte correct. The gate lives here rather than in the three calling middlewares deliberately: gating at the call sites would leave the primitive itself ungated for any future direct caller. It is an allowlist and must not be rewritten as `NODE_ENV !== 'production'` — see `isIntrospectionBypassAllowed` for why the negated form fails open.

Past the gate, the comparison runs through [`safeEqualSecret`](#libaccess--constant-time-compare-and-reset-core): both sides are hashed with SHA-256 and the 32-byte digests are compared with `node:crypto`'s `timingSafeEqual`. There is no length check before the compare, so the time taken does not depend on whether, or by how much, the header's length differs from the secret's (an early return on a length mismatch would tell a caller how long `INTROSPECTION_CODE` is). Fails closed: if `INTROSPECTION_CODE` is unset or empty it returns `false` before the compare, and `safeEqualSecret` answers `false` for a `headerValue` that is not a string. A header of any other length, multi-byte characters included, is simply a non-match and never throws. The result for every input is the one `headerValue === INTROSPECTION_CODE` would give. Guards against the previous call-site pattern of comparing against the *interpolated* `` `${process.env.INTROSPECTION_CODE}` ``, which coerced an unset variable to the literal string `'undefined'` and let a client satisfy the check by sending that exact header value with no real secret configured. Used by three middlewares to allow an introspection bypass: `authenticatedResourceHandler`, `authenticatedAuthorizationHandler`, and `authenticatedLogoutHandler`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| headerValue | string \| undefined | The `x-introspectioncode` header value from the incoming request |

**Returns:** `boolean` — `true` only if `NODE_ENV` is `'development'` or `'test'`, `INTROSPECTION_CODE` is set and non-empty, and `headerValue` equals it exactly; `false` otherwise.

## `lib/PostgreSQL/` — internals of the PostgreSQL kit

**Import:** _internal — not exported_

Helpers behind [`lib-postgres.md`](./lib-postgres.md). None is a public subpath; the public files import them through `@private/lib/PostgreSQL/*.mjs`.

| Module | Exports | Role |
|---|---|---|
| `readField` | `readField(value, key): unknown` | `Reflect.get` on an object, `undefined` for `null` and every primitive and function. Behind `sqlstateOf`, `constraintNameOf`, `errorNameOf` and `errorCodeOf`. |
| `errorCodeOf` | `errorCodeOf(error): string \| undefined` | The string `code` of an error (`ECONNREFUSED`, `28P01`), or `undefined`. Becomes the `code` of a `DbConnectError` and the `errorCode` field of the pool's log lines. |
| `civilCalendar` | `MIN_YEAR` (1), `MAX_YEAR` (9999), `daysFromCivil`, `civilFromDays`, `isCivilDate`, `pad` | Proleptic Gregorian calendar in whole days since 1970-01-01 (Howard Hinnant's algorithms, public domain); no `Date`. The parsers use it. |
| `ICivilDate` | type `ICivilDate` | `{ year, month, day }`, `year` astronomical. |
| `poolUrlSecrets` | `poolUrlSecrets(url): string[]` | Checks the pool URL (scheme, host, no fragment, `sslmode` / `sslrootcert` once each) and returns the strings to scrub from a driver message: the URL and the password, raw and percent-decoded, longest first. Throws `DbConnectError` `URL_INVALID`. |
| `scrubSecrets` | `scrubSecrets(text, secrets): string` | Replaces each secret with `[REDACTED]`, in the order given. |
| `assertPoolOptions` | `assertPoolOptions(options): void` | The `TypeError` range checks of `createPool`: `max`, `applicationName`, `connectTimeoutMs`, `keepAliveInitialDelayMs`, in that order. |
| `connectAndCheck` | `connectAndCheck(client, connect, settings): Promise<void>` | The driver's connect then `SHOW timezone` (must be `UTC`), inside one deadline. On failure counts, logs the closed reason, ends the client without awaiting it, rejects with a `DbConnectError`. |
| `checkedClient` | `checkedClient(Base, settings): IClientConstructor` | The subclass of the driver's `Client` whose `connect` calls `connectAndCheck`, in promise and callback form. |
| `IClientShape`, `IClientConstructor`, `IConnectCallback`, `IConnectSettings` | types | The members of the driver client the subclass uses, its constructor, the callback form, and the deadline / logger / counter bundle. |
| `txSettings` | `txSettings(options): ITxSettings` | The `TypeError` checks of `withTx` in the order isolation, lock timeout, retry count, then the defaults applied and the two opening statements built (`BEGIN ...`, `SET LOCAL lock_timeout = <digits>`). |
| `TX_BEGIN_STATEMENTS` | `ReadonlyMap<ITxIsolation, [readWrite, readOnly]>` | The closed table of `BEGIN` texts. A `Map`, so a key that is not an entry (`toString`) finds nothing. |
| `txHandle` | `txHandle(client, state): ITx` | The frozen handle of one attempt, with the one member `query`. Refuses with `DbTxError` `HANDLE_CLOSED` once `state.open` is false, and remembers the first failed statement. |
| `runTxBody` | `runTxBody(client, settings, fn, state): Promise<T>` | The body of one attempt: `BEGIN`, `SET LOCAL lock_timeout`, `fn` with its handle, then `COMMIT`. Closes the handle before the commit. Throws the first failed statement when the server turns `COMMIT` into `ROLLBACK` (or `DbTxError` `COMMIT_ROLLED_BACK`). Sends no `ROLLBACK` itself. |
| `runTxAttempt` | `runTxAttempt(pool, settings, fn): Promise<T>` | One attempt around `runTxBody`: checks out a connection, listens to its `error` event, sends `ROLLBACK` for any throw (a failed rollback does not hide the original error), releases the connection (destroyed after a client error or a failed rollback). |
| `runTxWithRetries` | `runTxWithRetries(pool, settings, fn, retries): Promise<T>` | The retry loop, as a recursion: 55P03 ends it, 40001 and 40P01 are retried after `settings.retryDelay` until `retryMax`, anything else is rethrown. |
| `txFailure` | `txFailure(settings, reason, sqlstate, attempts): Error` | Counts and logs the failure that ends the loop and returns what `settings.errors.internal(reason)` builds. |
| `ITxSettings`, `ITxHandleState` | types | The options after the checks, and what a handle shares with its attempt. |
| `internalFailure` | `internalFailure(sink, counterName, message, fields): TError` | Counts `counterName` (when the sink has a counter), logs `message` with `fields` at `error` level, and returns `sink.errors.internal(fields.reason)`, in that order. Shared by `mapDbError` and `guardVersion`. |
| `IInternalSink` | `IInternalSink<TError, TName>` | The factory's `internal`, a logger with `error`, and an optional counter over the names it emits. |
| `mapTypedError` | `mapTypedError(error, options): TError \| undefined` | Step 2 of `mapDbError`: `DbParseError`, `DbConnectError` and `DbTxError` to their internal reasons; `undefined` for any other value. |
| `mapViolation` | `mapViolation(error, sqlstate, options): TError` | Step 3 of `mapDbError`: the row of the table for the constraint name built with `errors.make`, or `CONSTRAINT_UNMAPPED`, `CONSTRAINT_INTERNAL` or `DETAILS_NOT_SUPPLIED`. |
| `constraintDetails` | `constraintDetails(entry, supplied): Record \| null \| undefined` | The details of a row: the fixed ones plus the listed keys that the caller supplied (own keys only; `undefined` value is missing). `undefined` for a row with no details, `null` when a listed key is missing. |
| `constraintField` | `constraintField(name): { constraint?: string }` | The log field for a constraint name, with no key when there is none. |
| `assertVersionGuardInput` | `assertVersionGuardInput(input): void` | The `TypeError` checks of `guardVersion` in the order field, expected, entity. |
| `versionText` | `versionText(value): string \| undefined` | A version column value as text: a safe integer, or a string of 1 to 19 digits; `undefined` for anything else. |
| `rolePlan` | `rolePlan(options: unknown): IRolePlan` | Reads the options of `assertRole` into a plan, or throws `RoleAssertionError` `INVALID_EXPECTATION`. Nothing here touches the pool. Every field is checked as it is read, because a caller from plain JavaScript may pass anything; the role is handed to the error as it came and printed as `?` unless it is a plain name. |
| `roleCheckOf` | `roleCheckOf(grant: unknown): IRoleCheck \| undefined` | One entry of `expectedGrants` into a check, or `undefined` for a wrong shape: a schema (a plain name with `USAGE` or `CREATE`), a function (`schema.name` with `EXECUTE`), a column grant (a column privilege with a non-empty list of plain names) or a relation (the table privileges). |
| `isRoleName`, `isQualifiedName`, `isOneOf`, `isNameList` | `(value: unknown) => boolean` guards | A plain identifier (letter or `_`, then letters, digits, `_`, `$`, at most 63), `schema.name` of two of them, a string in a list (case counts), and an array of plain identifiers. |
| `ROLE_PRIVILEGES`, `ROLE_ATTRIBUTES` | constants | The privileges accepted per kind of object, and the five attribute flags of the identity row with their reasons, in the order they are tested. |
| `ROLE_CATALOG_SQL` | `{ identity, ownsObjects, memberships, grant: { schema, function, relation, columns } }` | The fixed catalog statements of `assertRole`. Names and privileges are bound as `$1`, `$2`, `$3`, never in the text. A spec holds a golden copy of every text. |
| `checkRoleOnClient` | `checkRoleOnClient(pool, plan): Promise<IRoleAssertion>` | Checks out one connection, runs `runRoleChecks` on it and releases it: destroyed (`release(true)`) if it emitted `error` or failed in the middle of a query, returned if it only failed an assertion. The `error` listener is removed before the release. |
| `runRoleChecks` | `runRoleChecks(client, plan): Promise<number>` | The checks in order (role name, the five attributes, ownership, memberships, `session_user`, each grant); throws the first failure as a `RoleAssertionError`; answers the number of grants checked. |
| `membershipOutsider` | `membershipOutsider(client, allowed): Promise<string \| undefined>` | The first role, by code unit, that the role is a member of and `allowed` does not list. Sorted here so the reported name does not depend on the collation of the database. |
| `missingGrant`, `missingObject`, `missingColumn` | `(client, check) => Promise<IRoleAssertionSubject \| undefined>` | What a check finds missing, as a subject; `undefined` when held. An object check passes only on exactly one row whose `held` is the boolean `true`; a column check names the first listed column with no row or no `true`. |
| `catalogRows`, `catalogRow`, `catalogText`, `catalogFlag` | catalog readers | The rows of a statement (a `TypeError` without a list), exactly one row that is an object, a value that must be text, a value that must be a boolean. A malformed answer throws, which `assertRole` reports as `CHECK_FAILED`, never as a pass. |
| `roleFailureSubject` | `roleFailureSubject(error: unknown): IRoleAssertionSubject` | The `code` of a failure that is not an assertion: the closed reason of a `DbConnectError`, or the string `code` of any other object; an empty subject otherwise. |
| `IRolePlan`, `IRoleCheck`, `IRoleObjectCheck`, `IRoleColumnCheck`, `IRoleRow` | types | The validated options, one expected grant after its shape was checked, and one row of a catalog answer. |
| `postgresState` | `postgresState: IPostgresState` | The registry of the clock slots, read once when the module loads. It finds the frozen registry that an earlier copy of the package put on `globalThis` under `POSTGRES_STATE_KEY` and uses it, makes it (read-only, not enumerable, configurable) when this is the first copy, and throws `DbStateError` `LAYOUT_MISMATCH` for any other value: another layout, an object without one, `null`, a number, text, a function. The one thing that all copies of the package share. |
| `POSTGRES_STATE_KEY`, `POSTGRES_STATE_LAYOUT` | `Symbol.for('@axiumine/koa-utils/postgres-state')`, `1` | The key of the registry and its layout number. The layout changes only when the shape of the registry or of a slot changes in a way an older copy cannot read. A spec holds both as golden values. |
| `clockSlot` | `clockSlot(tx: object): IClockSlot` | The slot of a transaction handle, made empty on first use (`locked`, `instant`, `pending`, `read`), kept in `postgresState.slots`. Private on purpose: its fields bypass the write guard of the clock, so no consumer needs it; `lockTaken` and `createDbClock` are the doors. |
| `clockInstant` | `clockInstant(rows): number` | The instant from the rows of the clock statement: exactly one row with a text `ms` (else `BAD_RESULT`), through the `int8` parser, then a safe-integer check (else `UNSAFE_INSTANT`). |
| `clockStatement` | `clockStatement(seam: unknown): string` | The statement a clock runs: `CLOCK_SQL` without a seam; with one, the checks in order (an object, a non-empty `statement`, a boolean `allowed`, `allowed` true) and the statement. Not allowed is `DbClockError` `SEAM_REFUSED`. |
| `lockOrderPlan` | `lockOrderPlan(spec: unknown): ILockOrderPlan` | Checks a lock-order spec and copies it into maps: one order per mode, the rank of each helper in each mode it names (numbered from 1), the default order, the helper names. A `TypeError` for a spec that would leave the order silently off. Every lookup is a `Map` or `Set`, so a name such as `__proto__` is never a key by accident. |
| `admitLock` | `admitLock(plan, state, helper): ILockAdmission \| undefined` | The check of one request: unknown helper (`TypeError`), a helper with no rank in the mode (`MODE_REQUIRED` in the default mode, `NOT_IN_MODE_ORDER` in another, or `undefined` with the check off), a lower rank than the recorded one (`RANK_INVERSION`), else `{ rank }`. Records nothing. |
| `rankCheckOption` | `rankCheckOption(value: unknown): boolean \| undefined` | A `rankCheck` option as given, or a `TypeError` when it is neither a boolean nor missing. |
| `IPostgresState`, `IClockSlot`, `ILockOrderPlan`, `IModeOrder`, `IHelperRank`, `ITrackerState` | types | The registry, one slot, a checked spec, the order of one mode with the rank each helper takes in it, and what a tracker knows about one transaction. |
