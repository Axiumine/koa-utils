# File Upload Pipeline

This section covers the `src/files/*` modules that implement koa-utils' upload pipeline: an incoming multipart stream is first written to a temp file (`storeUploadAsTemp`), then run through extension and magic-number MIME validation, a ClamAV virus scan, an (currently disabled) NSFW check, a `sharp`-based re-encode that rebuilds the file from its decoded pixels and writes no metadata (no EXIF, XMP, IPTC or ICC profile), and finally a move out of the temp directory into its permanent home. A PDF can, on request, be written again without its active content ([`reEncodePdf`](#reencodepdf)). The two orchestrators — `uploadTempImage` (images) and `uploadTempPdf` (PDFs) — wire these building blocks together into a single call. 3D models (`.glb`) have their own building blocks: the GLB validators and the GLB sanitiser, which checks the file structure, applies a size and content policy and writes a clean copy; there is no GLB orchestrator, the caller chains them (see the example under [GLB sanitiser](#glb-sanitiser)). Pieces are grouped below as constants/interfaces, validators, scanners, re-encoders, the GLB sanitiser, movers, and uploaders (orchestrators).

## Constants & interfaces

### `UPLOAD_TEMP_DIRECTORY_URL`

**Import:** `import { UPLOAD_TEMP_DIRECTORY_URL } from '@axiumine/koa-utils/files/fileConst'`

**Signature:**
```ts
export const UPLOAD_TEMP_DIRECTORY_URL = '/tmp'
```

Default staging directory of `storeUploadAsTemp`, where every upload is written before it is validated. Pass `dir` to `storeUploadAsTemp`, or `tempDir` to `uploadTempImage`, to use another one; no env var changes it. `uploadTempPdf` always uses the default.

**Returns:** `string` — always `'/tmp'`.

### `UPLOAD_IMG_DIRECTORY_URL`

**Import:** `import { UPLOAD_IMG_DIRECTORY_URL } from '@axiumine/koa-utils/files/fileConst'`

**Signature:**
```ts
export const UPLOAD_IMG_DIRECTORY_URL = path.join(process.cwd(), 'upload/uimg')
```

Base directory for permanently stored images, resolved relative to the process's current working directory at import time (`<cwd>/upload/uimg`). Consumed by `moveImageFile` to build the final destination path.

**Returns:** `string` — absolute path.

### `IStoreFile`

**Import:** `import { IStoreFile } from '@axiumine/koa-utils/files/fileConst'`

**Signature:**
```ts
export interface IStoreFile {
	originalFilename: string
	fileName: string
	filePath: string
}
```

Shape returned by `storeUploadAsTemp`: the client-supplied original filename, the generated (UUID-based) stored filename, and the full temp-directory path the file was written to.

### `IUploadTemp`

**Import:** `import { IUploadTemp } from '@axiumine/koa-utils/files/IUploadTemp'`

**Signature:**
```ts
export interface IUploadTemp {
	tempFile: string
	ext: string
}
```

Shape returned by the two pipeline orchestrators (`uploadTempImage`, `uploadTempPdf`): the final temp-file path after all processing and the resulting extension (`'webp'` or `'pdf'`), ready to be handed to a mover (`moveImageFile` / `moveFileStaticDomain`).

## Validators

### `validateExtension`

**Import:** `import { validateExtension } from '@axiumine/koa-utils/files/validateExtension'`

**Signature:**
```ts
export const validateExtension = (filename: string, allowedExtensions: string[]) => {
	const ext = path.extname(filename).toLowerCase()
	return allowedExtensions.includes(ext)
}
```

Pure utility: lower-cases the extension of `filename` (via `path.extname`) and checks membership in `allowedExtensions`. Does not touch the filesystem and never throws — it is the primitive that `validateJpgPngExtension` and `validatePdfExtension` build on.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Filename (or path) whose extension is checked. |
| allowedExtensions | string[] | Extensions to allow, each including the leading dot and in lower case (e.g. `'.png'`). |

**Returns:** `boolean` — `true` if the lower-cased extension is in `allowedExtensions`.

### `validateJpgPngExtension`

**Import:** `import { validateJpgPngExtension } from '@axiumine/koa-utils/files/validateJpgPngExtension'`

**Signature:**
```ts
export async function validateJpgPngExtension(filename: string, filePath: string)
```

Restricts uploads to `.jpg`, `.jpeg`, `.png` using `validateExtension`. On a failed check it deletes the on-disk temp file (`fs.remove(filePath)`, from `fs-extra`) before throwing, so a rejected upload never lingers on disk.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Original/stored filename used only to read the extension. |
| filePath | string | Path of the temp file on disk, removed if validation fails. |

**Returns:** `Promise<void>`.

**Throws:** `Error('Invalid file extension')` — if the extension is not jpg/jpeg/png.

### `validatePdfExtension`

**Import:** `import { validatePdfExtension } from '@axiumine/koa-utils/files/validatePdfExtension'`

**Signature:**
```ts
export async function validatePdfExtension(filename: string, filePath: string)
```

Same pattern as `validateJpgPngExtension` but restricted to `.pdf`. Removes `filePath` via `fs-extra` before throwing on a mismatch. Used internally by `uploadTempPdf`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Original/stored filename used only to read the extension. |
| filePath | string | Path of the temp file on disk, removed if validation fails. |

**Returns:** `Promise<void>`.

**Throws:** `Error('Invalid file extension')` — if the extension is not `.pdf`.

### `validateMimeType`

**Import:** `import { validateMimeType } from '@axiumine/koa-utils/files/validateMimeType'`

**Signature:**
```ts
export async function validateMimeType(filePath: string, allowedMimeTypes: string[]): Promise<string>
```

Magic-number (content-based, not extension-based) MIME validation. Delegates detection to the internal `_validateMimeType` helper (`@private/files/_validateMimeType.mjs`, not part of the public API), which dynamically imports `file-type` and calls `fileTypeFromFile`. If the detected MIME type is not in `allowedMimeTypes` (or no type could be detected), the temp file is deleted via `fs-extra`'s `fs.remove` and an error is thrown.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path of the file to inspect on disk. |
| allowedMimeTypes | string[] | Full MIME strings to accept, e.g. `'image/jpeg'`. |

**Returns:** `Promise<string>` — the detected file extension (from `file-type`, not the allowed MIME string) when it passes.

**Throws:** `Error('Invalid file MIME type')` — when the detected MIME type is empty or not allowed; the file is removed from disk first.

### `validateJpgPngMimeType`

**Import:** `import { validateJpgPngMimeType } from '@axiumine/koa-utils/files/validateMimeTypeImages'` or `import { validateJpgPngMimeType } from '@axiumine/koa-utils/files/validateJpgPngMimeType'`

> Note: this symbol lives in `src/files/validateMimeTypeImages.mts` and exports the function `validateJpgPngMimeType` — filename and function name differ. `package.json` declares **two** export keys that both resolve to the same built file (`dist/files/validateMimeTypeImages.mjs`): `./files/validateMimeTypeImages` (matches the source filename) and `./files/validateJpgPngMimeType` (matches the exported function name). Either subpath works; pick whichever reads better at the call site.

**Signature:**
```ts
export async function validateJpgPngMimeType(filePath: string): Promise<string>
```

Thin wrapper over `validateMimeType` fixed to `['image/jpeg', 'image/png']`. Used by the image upload pipeline (`uploadTempImage`) right after the extension check.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path of the file to inspect on disk. |

**Returns:** `Promise<string>` — detected extension on success.

**Throws:** `Error('Invalid file MIME type')` — propagated from `validateMimeType` if content is not JPEG/PNG.

### `validateMimeTypePdf`

**Import:** _internal — not exported_ (no `./files/validateMimeTypePdf` entry in `package.json` `exports`).

**Signature:**
```ts
export async function validateMimeTypePdf(filePath: string): Promise<string>
```

Thin wrapper over `validateMimeType` fixed to `['application/pdf']`. Used by `uploadTempPdf` right after the PDF extension check.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path of the file to inspect on disk. |

**Returns:** `Promise<string>` — detected extension (`'pdf'`) on success.

**Throws:** `Error('Invalid file MIME type')` — propagated from `validateMimeType` if content is not a PDF.

### `validateGlbExtension`

**Import:** `import { validateGlbExtension } from '@axiumine/koa-utils/files/validateGlbExtension'`

**Signature:**
```ts
export async function validateGlbExtension(filename: string, filePath: string)
```

Same pattern as `validatePdfExtension` but restricted to `.glb`. Removes `filePath` via `fs-extra` before throwing on a mismatch. A `.gltf` file (JSON with external files) is refused on purpose: only the single-file binary form can be checked.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Original/stored filename used only to read the extension. |
| filePath | string | Path of the temp file on disk, removed if validation fails. |

**Returns:** `Promise<void>`.

**Throws:** `Error('Invalid file extension')` — if the extension is not `.glb`.

### `validateMimeTypeGlb`

**Import:** `import { validateMimeTypeGlb } from '@axiumine/koa-utils/files/validateMimeTypeGlb'`

**Signature:**
```ts
export async function validateMimeTypeGlb(filePath: string): Promise<string>
```

Thin wrapper over `validateMimeType` fixed to `['model/gltf-binary']` (the `file-type` magic-number check; it reads the `glTF` magic at the start of the file). Unlike `validateMimeTypePdf` it is exported.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path of the file to inspect on disk. |

**Returns:** `Promise<string>` — detected extension (`'glb'`) on success.

**Throws:** `Error('Invalid file MIME type')` — propagated from `validateMimeType` if content is not a GLB. The file is removed first.

## Scanners

### `initClamScan`

**Import:** `import { initClamScan } from '@axiumine/koa-utils/files/scanVirus'`

**Signature:**
```ts
export async function initClamScan(options?: Partial<NodeClam.Options>)
```

Initializes the module-level ClamAV (`clamscan`) singleton used by `scanVirus`. Must be called once during Koa app bootstrap before any upload is processed. Default options: `removeInfected: true`, `quarantineInfected: false`, `clamdscan: { socket: '/var/run/clamav/clamd.ctl', timeout: 60000, multiscan: true, localFallback: false }`, `debugMode: false`.

Caller options override the defaults key by key, and `clamdscan` is merged **field by field**: `{ clamdscan: { timeout: 5000 } }` changes the timeout and keeps the other three fields. For a daemon on TCP pass `host` and `port`; the default unix socket is then dropped (`socket: false`), because `clamscan` prefers a socket to `host` / `port`, and `timeout: 60000` and `localFallback: false` stay:

```ts
await initClamScan({ clamdscan: { host: 'clamav.internal', port: 3310 } })
```

A `socket` you name beside `host` / `port` is kept. To run without any daemon address, pass `socket: false` yourself.

`clamdscan.timeout` (60 000 ms by default, also used for `0`) is a deadline of this package too: this call and every later scan give up after that time. `clamscan` itself can stay pending for ever when the daemon stops answering or closes the connection without a reply. The connection of a call that was given up is left to `clamscan`. For large files, or a slow daemon, raise the value.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| options | `Partial<NodeClam.Options>` (optional) | Overrides for the default ClamAV/clamdscan config. The object is not modified. |

**Returns:** `Promise<NodeClam>` — the initialized ClamScan instance (also stored in the module-private `clamScanInstance`).

**Throws:** `Error('ClamAV did not answer in <timeout> ms')` past the deadline, and otherwise rethrows whatever `NodeClam.init` throws, after reporting it to Sentry via `Sentry.captureException(e)`. With a socket or `host` / `port`, `clamscan` pings the daemon during init, so an unreachable daemon rejects here.

**Notes:** Logs `[ClamScan] init...` / `[ClamScan] OK: ...` / `[ClamScan] Error` via `console.info`/`console.error`. `removeInfected` is a flag of the ClamAV command-line scanners: a scan through a socket or over TCP does **not** delete the infected file (checked against a running `clamd` with the default options). Delete a refused file yourself, or use `uploadTempImage`, which does.

### `scanVirus`

**Import:** `import { scanVirus, IScanVirusResult, IScanVirusOptions } from '@axiumine/koa-utils/files/scanVirus'`

**Signature:**
```ts
export async function scanVirus(filePath: string, options: IScanVirusOptions = {}): Promise<IScanVirusResult>
```
```ts
export interface IScanVirusResult {
	isInfected: boolean
	viruses: string[]
	alerted: boolean
	scanned: boolean
}

export interface IScanVirusOptions {
	failClosed?: boolean | undefined
}
```

Scans `filePath` with the singleton initialized by `initClamScan`. If the file is infected, it reports a Sentry warning (tag `file`, context `viruses: { list, count }`, message `Infected file detected: ${filePath}`) and sets `alerted: true`. It does not delete the file. A scan can also fail to give an answer: it errors (daemon unreachable, file the daemon cannot read), ClamAV replies without a verdict (a timeout, an unreadable reply; reported to Sentry as `ClamAV returned no verdict`), or gives no reply at all within `clamdscan.timeout` (see [`initClamScan`](#initclamscan); `ClamAV did not answer in <timeout> ms`).

- Without `failClosed` (the default) `scanVirus` does not reject in either case. An infected file resolves with `isInfected: true`; a scan with no answer resolves with `{ isInfected: false, viruses: [], alerted: false, scanned: false }`. **The caller must check both fields**: `scanned: false` is unknown, not clean.
- With `failClosed: true` it resolves only for a file ClamAV called clean, and rejects with a [`VirusScanError`](#virusscanerror) otherwise.

```ts
await scanVirus(filePath, { failClosed: true }) // throws unless the file is clean
```

Through a unix socket `clamd` opens the file itself, so its user needs read access to the file and to every folder above it. A private folder (mode `0700`) of your service gives no verdict.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | Path of the file to scan. |
| options | `IScanVirusOptions` (optional) | `failClosed: true` rejects unless the file is clean. Any other key is refused. |

**Returns:** `Promise<IScanVirusResult>` — on a completed scan, `isInfected`/`viruses` come from ClamAV, `alerted` is `true` only when the infected-file Sentry warning fired, and `scanned` is `true`.

**Throws:**

- `Error('ClamScan has not been initialized. Call initClamScan first.')` if `initClamScan` was never called or has not succeeded yet, without `failClosed`.
- With `failClosed: true`, `VirusScanError` with `code: 'VIRUS_FOUND'` or `code: 'SCAN_FAILED'`. A scanner that is not initialised is `SCAN_FAILED`, with that `Error` as `cause`.
- `TypeError('Unknown key in options: <key>')` for a misspelt option, before any scan.

### `VirusScanError`

**Import:** `import { VirusScanError, TVirusScanErrorCode } from '@axiumine/koa-utils/files/VirusScanError'`

**Signature:**
```ts
export type TVirusScanErrorCode = 'VIRUS_FOUND' | 'SCAN_FAILED'

export class VirusScanError extends Error {
	readonly code: TVirusScanErrorCode
	readonly viruses: string[]
	constructor(code: TVirusScanErrorCode, viruses?: string[], options?: ErrorOptions)
}
```

The refusal of `scanVirus` with `failClosed: true`, of `uploadTempImage` and of `uploadTempPdf`. `name` is `'VirusScanError'`.

| `code` | `message` | `viruses` | `cause` |
|---|---|---|---|
| `VIRUS_FOUND` | `Infected file refused` | the names ClamAV reported | none |
| `SCAN_FAILED` | `Virus scan did not complete` | empty | the scan error |

The message names neither the file path nor the signature. It needs no peer.

### `checkForNSFW`

**Import:** _internal — not exported_ (the entire file is a block comment; there is currently no live code, only a `// const Sightengine = require(...)` line and a commented-out reference implementation).

**Signature (commented-out, not currently active):**
```ts
// export async function checkForNSFW(imageUrl: string) {
//   const result = await Sightengine.check(['nudity', 'wad']).set_url(imageUrl)
//   if (result.nudity.safe < 0.9) return false
//   return true
// }
```

Placeholder for a NSFW-content moderation step (intended to call sightengine.com or a similar service). It is disabled: `src/files/checkForNSFW.mts` contains no executable code, and both `uploadTempImage` and `uploadTempPdf` reference the call only inside a comment (`// await checkForNSFW(filePath)`). The upload pipeline currently performs no NSFW check at all.

## Re-encoders

### `reEncodeToJpeg`

**Import:** `import { reEncodeToJpeg } from '@axiumine/koa-utils/files/reEncodeToJpeg'`

**Signature:**
```ts
export async function reEncodeToJpeg(filename: string, quality = 100)
```

Re-encodes an image file to progressive JPEG. The file is rebuilt from the decoded pixels and **no metadata is written**: no EXIF, XMP, IPTC or ICC profile. The pixels are first turned the way the EXIF orientation says, so a phone photo stays upright, and converted to sRGB. Delegates to the private `reEncode` helper (`@private/files/reEncode.mjs`, not part of the public API), which first reads the source file into a `Buffer` (`fs.readFile(filePath)`) and then runs `sharp(input).rotate().jpeg({ quality, progressive: true }).toFile(finalFilepath)` (`rotate()` without an angle is `autoOrient()`) — the buffered read is deliberate: `sharp` refuses to use the same file path as both input and output, which happens whenever the source already carries the target extension (e.g. `reEncodeToJpeg('x.jpeg')`). If the source extension differed from `'jpeg'`, the original file is deleted afterward.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Path of the source file to re-encode. |
| quality | number (default `100`) | JPEG quality passed to `sharp`. |

**Returns:** `Promise<string>` — path of the newly written `.jpeg` file.

**Throws:** `Error('Error processing the image')` — if `sharp` fails (reported to Sentry first). Also rethrows `throwInternalError()` if the original file couldn't be unlinked after re-encoding to a different extension.

### `reEncodeToPng`

**Import:** `import { reEncodeToPng } from '@axiumine/koa-utils/files/reEncodeToPng'`

**Signature:**
```ts
export async function reEncodeToPng(filename: string, quality = 100)
```

Same as `reEncodeToJpeg` but targets PNG: `reEncode` reads the source into a `Buffer` first, then runs `sharp(input).rotate().png({ quality, progressive: true }).toFile(finalFilepath)`, writing no metadata, and deleting the original if its extension differed from `'png'`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Path of the source file to re-encode. |
| quality | number (default `100`) | PNG quality passed to `sharp`. |

**Returns:** `Promise<string>` — path of the newly written `.png` file.

**Throws:** `Error('Error processing the image')` — if `sharp` fails. Also can throw `throwInternalError()` if unlinking the original fails.

### `reEncodeToWebp`

**Import:** `import { reEncodeToWebp } from '@axiumine/koa-utils/files/reEncodeToWebp'`

**Signature:**
```ts
export async function reEncodeToWebp(filename: string, quality = 100)
```

Same pattern targeting WebP: `reEncode` reads the source into a `Buffer` first, then runs `sharp(input).rotate().webp({ quality, lossless: true }).toFile(finalFilepath)`, writing no metadata. The output is always lossless; `quality` then only steers how hard the encoder works. `uploadTempImage` produces WebP too and can write it lossy.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Path of the source file to re-encode. |
| quality | number (default `100`) | Quality option passed to `sharp`'s WebP encoder. |

**Returns:** `Promise<string>` — path of the newly written `.webp` file.

**Throws:** `Error('Error processing the image')` — if `sharp` fails. Also can throw `throwInternalError()` if unlinking the original fails.

### `reEncodePdf`

**Import:** `import { reEncodePdf, IReEncodePdfOptions, IPdfStripOptions } from '@axiumine/koa-utils/files/reEncodePdf'`

**Signature:**
```ts
export async function reEncodePdf(filePath: string, options: IReEncodePdfOptions = {}): Promise<string>
```

Writes a PDF again, in place, from the objects `mupdf` parsed out of it, after removing what `options.strip` asks for. The pages are not turned into images: text stays text. The new file holds no earlier version (the history of incremental updates is left behind), no object nothing refers to, no bytes outside the document and no encryption (a file that opens without a password comes out decrypted). Images, fonts and page content are copied as they are. The objects that are not streams are packed into compressed object streams, so the file is written as PDF 1.5 or later; it can still be larger than the old one.

Needs the optional peer `mupdf` (the WebAssembly build of MuPDF, AGPL-3.0-or-later).

```ts
import { reEncodePdf } from '@axiumine/koa-utils/files/reEncodePdf'

await reEncodePdf(filePath) // the defaults of the table below
await reEncodePdf(filePath, { strip: { links: true, annotations: true, metadata: false } })
await reEncodePdf(filePath, { timeout: 10_000 }) // refuse a file that takes longer than 10 s
```

| `strip` key | Default | Removes |
|---|---|---|
| `javaScript` | `true` | JavaScript actions, document scripts, the script of a rendition action, XFA forms. |
| `actions` | `true` | Every other action but a jump inside the document (`GoTo`) and a web link: `Launch`, `SubmitForm`, `ResetForm`, `ImportData`, `GoToR`, `GoToE`, `GoToDp`, `Named`, `Hide`, `Thread`, `Sound`, `Movie`, `Rendition`, `Trans`, `SetOCGState`, `SetState`, `NOP`, `GoTo3DView`, `RichMediaExecute`. |
| `embeddedFiles` | `true` | Attached and associated files, file attachment annotations, portfolio settings. |
| `multimedia` | `true` | `Screen`, `Movie`, `Sound`, `3D` and `RichMedia` annotations, the rendition name tree. |
| `metadata` | `true` | Document information (author, title, dates), XMP of the document and of its objects, private application data, modification dates, page thumbnails. |
| `links` | `false` | Actions that open a web address (`URI`). The clickable area stays and does nothing. |
| `forms` | `false` | The form and its fields, **with the values they show on the page**. XFA goes with this key too. |
| `annotations` | `false` | Comments, highlights, stamps and every other annotation not named above. Links stay. |

The keys are independent: switching one off keeps its content, whatever the others say. A key set to `undefined` keeps its default.

- `metadata` does not reach what is inside a picture (the EXIF data of an embedded JPEG), nor the author names stored in annotations (`annotations: true` removes those).
- A rewritten file loses the validity of its digital signatures.
- Each call runs in a worker thread of its own. The event loop is not blocked, and the memory MuPDF takes is released with the thread, which it would not be otherwise. A thread costs some tens of milliseconds and megabytes, so **at most four run at once** in a process (one per core on a smaller machine); further calls wait for their turn. At most `maxWaiting` of them wait (100 by default): a call that finds the line full is refused at once, and its file is left as it was. Rate limit your uploads. Under the Node permission model the process needs `--allow-worker`.
- A thread that takes longer than `timeout` is ended. Four files that each run into it hold every other re-encode back for that long.
- MuPDF repairs a damaged file when it can, and writes its warnings to standard error.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | PDF file, rewritten in place. |
| options.strip | `IPdfStripOptions` | What to remove, see the table. |
| options.timeout | number (default `30000`) | Milliseconds the work on one file may take, from the start of its thread. Whole number from 1 to 2147483647. |
| options.maxWaiting | number (default `100`) | Calls that may wait for a turn in this process: a call that finds this many waiting is refused. Whole number of at least 1. |

**Returns:** `Promise<string>` — `filePath`.

**Throws:**

- `TypeError` — an unknown key or a value that is not a boolean, before the file is read: `Unknown key in strip: <key>`, `Unknown key in reEncode: <key>`, `Invalid strip.<key>: expected a boolean`, `Invalid <strip or reEncode>: expected an object`, `Invalid reEncode.timeout: expected a whole number from 1 to 2147483647`, `Invalid reEncode.maxWaiting: expected a whole number from 1 to 9007199254740991`.
- `Error('Too many PDF files are waiting to be re-encoded')` when `maxWaiting` calls already wait.
- `Error('The PDF is password protected')`, `Error('The PDF has no pages')`, `Error('The worker gave no result in <timeout> ms')`, or the error of MuPDF for a file it cannot read, of `fs`, or of a missing `mupdf`. The file is left as it was when it is refused or the rewrite fails; only a write that fails part way (a full disk) can leave it partly written.

## GLB sanitiser

A GLB is a container for a glTF 3D model. An uploaded GLB is hostile input in several ways that an image re-encode never meets: the JSON can point at files on your server or at remote URLs, a few bytes of header can claim a texture of 100 000 by 100 000 pixels, a few kilobytes of accessors can claim a billion triangles, compressed geometry can claim a gigantic decoded size, and `extras` and unknown extensions carry data nobody checked. `sanitiseGlb` rejects those files and, for the rest, writes a **fresh** GLB built from what the model really contains.

The stages run in this order and the first stage that finds a problem ends the run (so a hostile file is refused cheaply, before anything is decoded):

1. **Container** (`checkGlbContainer`): size, `glTF` magic, version 2, declared length against the real length, one JSON chunk then at most one BIN chunk ending at the end of the file.
2. **JSON**: the JSON chunk is strict UTF-8 holding one JSON object.
3. **Policy** (the policy fields below): no `uri` on any buffer or image (`data:` URIs included), only allowed extensions (`KHR_interactivity` is refused whatever the list says), limits on triangles, vertices, accessors (sparse `count` included) and the bytes they take together, meshes, nodes, materials, textures, animations, buffer bytes and image bytes, and the size of every texture, read **from the image header** before anything decodes it. The image format is taken from the magic number, not from the claimed `mimeType`.
4. **Khronos glTF Validator** (`gltf-validator`): any error rejects. Warnings never do.
5. **Rewrite** through glTF Transform: `EXT_meshopt_compression` data is decoded (bad data rejects) and written compressed again; every `extras` is dropped, unknown extensions and unused data are dropped; PNG, JPEG and WebP textures are decoded and re-encoded with `sharp`, which drops EXIF, XMP, the ICC profile and any bytes hidden after the image data; the model is written as one embedded buffer. Names, the scene graph, solid-colour textures and empty nodes are kept.
6. **Output check**: the new file goes through the validator and the decoder once more.

KTX2 textures (`KHR_texture_basisu`) cannot be decoded here: their header and level index are checked against the limits and the bytes are passed through.

`KHR_draco_mesh_compression` is not allowed by default and cannot be added to the allowlist: there is no Draco decoder in the sanitiser, so the data could not be checked. Allowed extension names must be ones the sanitiser can rewrite (the defaults, `KHR_lights_punctual` and `KHR_materials_variants`); any other name in `allowedExtensions` throws a `RangeError`.

**Peers:** `@gltf-transform/core`, `@gltf-transform/extensions`, `@gltf-transform/functions`, `gltf-validator`, `meshoptimizer` and `sharp` are all optional peers, reached only through `sanitiseGlb` and `sanitiseGlbFile`. The `gltf-validator` peer range is `>=2.0.0-0 <3`: every release on npm is a `2.0.0-dev.*` prerelease, and semver does not let a plain `<3` match a prerelease.

**Not a virus scan.** The sanitiser looks at structure, not at signatures. Run `scanVirus` on the stored file as well.

### Usage

```ts
import { storeUploadAsTemp } from '@axiumine/koa-utils/files/storeUploadAsTemp'
import { scanVirus } from '@axiumine/koa-utils/files/scanVirus'
import { validateGlbExtension } from '@axiumine/koa-utils/files/validateGlbExtension'
import { validateMimeTypeGlb } from '@axiumine/koa-utils/files/validateMimeTypeGlb'
import { sanitiseGlbFile } from '@axiumine/koa-utils/files/sanitiseGlbFile'

// storeUploadAsTemp caps uploads at 5 MB unless told otherwise: pass the GLB limit
const { filePath, originalFilename } = await storeUploadAsTemp(upload, 32 * 1024 * 1024)
await validateGlbExtension(originalFilename, filePath)
await validateMimeTypeGlb(filePath)
await scanVirus(filePath, { failClosed: true }) // throws unless clean; the temp file is then yours to delete
const result = await sanitiseGlbFile(filePath) // accepted: the file now holds the clean copy; rejected: the file is gone
if (!result.accepted) {
	throw new Error(result.reasons.map((reason) => reason.code).join(', '))
}
```

### `sanitiseGlb`

**Import:** `import { sanitiseGlb } from '@axiumine/koa-utils/files/sanitiseGlb'`

**Signature:**
```ts
export async function sanitiseGlb(input: Uint8Array, options: Partial<IGlbPolicy> = {}): Promise<IGlbSanitiseResult>
```

Runs the stages above on the bytes of one GLB. The function works on a private copy of `input`, so a `Buffer`, a view into a bigger buffer, or an array the caller changes during the call are all safe.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| input | `Uint8Array` | The whole GLB file. A Node `Buffer` is a `Uint8Array`. |
| options | `Partial<IGlbPolicy>` | Limits, texture quality and extension list; see the table below. Every field has a safe default in `GLB_POLICY_DEFAULTS`. |

**Returns:** `Promise<IGlbSanitiseResult>`:

- `{ accepted: true, glb, reasons: [], stats }` — `glb` is the freshly written file.
- `{ accepted: false, reasons, stats }` — `reasons` is never empty and holds at most 20 entries.

Each reason is `{ code, message, pointer?, limit? }`. `code` is one of `GLB_REJECT_CODES` and is the part to match on; `message` is English text for a log and may change in a patch release. `pointer` is a JSON pointer such as `/images/0/uri`. `limit` is set for `LIMIT_EXCEEDED` and names the policy field that was hit. `stats` holds `inputBytes`, `outputBytes` (`0` when rejected), `nodes`, `meshes`, `materials`, `textures`, `animations`, `accessors`, `triangles`, `vertices`, `bufferBytes`, `maxTextureSide` and `texturesReencoded`; a count is `0` for a stage the file never reached.

**Throws:** only on misuse, never on a hostile file. `TypeError('sanitiseGlb: input must be a Uint8Array or a Buffer')` for any other input type; `TypeError` for an unknown option name or an invalid value (a limit must be a positive integer, `textureQuality` an integer from 1 to 100, `allowedExtensions` an array); `RangeError` for an extension name the sanitiser cannot rewrite. Options are checked before the input.

### `sanitiseGlbFile`

**Import:** `import { sanitiseGlbFile } from '@axiumine/koa-utils/files/sanitiseGlbFile'`

**Signature:**
```ts
export async function sanitiseGlbFile(filePath: string, options: Partial<IGlbPolicy> = {}): Promise<IGlbSanitiseResult>
```

`sanitiseGlb` on a stored upload. A file bigger than `maxBytes` is refused from its size, before one byte is read.

- accepted: the sanitised bytes replace the file at `filePath`, so the path stays valid for `moveTempFile`.
- rejected: the file is deleted, like the extension and MIME validators do.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | The temp file `storeUploadAsTemp` wrote. Must be a path the caller owns, not request data. |
| options | `Partial<IGlbPolicy>` | As for `sanitiseGlb`. |

**Returns:** `Promise<IGlbSanitiseResult>`, as for `sanitiseGlb`.

**Throws:** the same misuse errors as `sanitiseGlb` (before the file is touched), and the error of `fs` when the file cannot be stat-ed or read.

### `checkGlbContainer`

**Import:** `import { checkGlbContainer } from '@axiumine/koa-utils/files/checkGlbContainer'`

**Signature:**
```ts
export function checkGlbContainer(bytes: Uint8Array, limits: Partial<Pick<IGlbPolicy, 'maxBytes' | 'maxJsonBytes'>> = {}): IGlbContainerResult
```

Stage 1 on its own, with no peer: a plain `DataView` read of the header and chunk headers. Returns `{ ok: true, json, bin }` (two views into `bytes`, `bin` is `null` for a JSON-only file) or `{ ok: false, reason }` with a `GLB_*` reason. Never throws. The types are in `@axiumine/koa-utils/files/IGlbContainer`.

### `GLB_POLICY_DEFAULTS`

**Import:** `import { GLB_POLICY_DEFAULTS } from '@axiumine/koa-utils/files/GLB_POLICY_DEFAULTS'`

A `Readonly<IGlbPolicy>`. A caller that wants one more extension spreads the list: `{ allowedExtensions: [...GLB_POLICY_DEFAULTS.allowedExtensions, 'KHR_lights_punctual'] }`.

| Field | Default | Limits |
|---|---|---|
| maxBytes | 32 MiB | the whole file |
| maxJsonBytes | 4 MiB | the JSON chunk, judged from its declared length |
| maxBufferBytes | 128 MiB | declared buffer bytes plus the decoded size of every meshopt view |
| maxTriangles | 500 000 | counted once for every node that instances the mesh |
| maxVertices | 1 000 000 | counted once for every node that instances the mesh |
| maxAccessors | 5000 | number of accessors |
| maxAccessorElements | 2 000 000 | `count` of the biggest single accessor |
| maxSparseElements | 100 000 | sum of every `sparse.count` |
| maxAccessorBytes | the value of `maxBufferBytes` (128 MiB) | sum over all accessors of `count` times the bytes of one element, sparse accessors and accessors without a buffer view included |
| maxMeshes | 1000 | number of meshes |
| maxNodes | 10 000 | number of nodes |
| maxMaterials | 500 | number of materials |
| maxTextures | 100 | number of textures, and of images |
| maxAnimations | 100 | number of animations |
| maxTextureSide | 2048 | width or height of one image, from its header |
| maxTexturePixels | 64 Mi pixels | sum of width times height over all images |
| maxImageBytes | the value of `maxBytes` (32 MiB) | sum of the bytes of all images, a shared buffer view counted once for each image |
| textureQuality | 90 | JPEG and WebP quality on re-encode; PNG stays lossless |
| allowedExtensions | 16 names | the `KHR_materials_*` set (anisotropy, clearcoat, dispersion, emissive_strength, ior, iridescence, sheen, specular, transmission, unlit, volume), `KHR_texture_transform`, `KHR_mesh_quantization`, `EXT_meshopt_compression`, `KHR_texture_basisu`, `EXT_texture_webp` |

`maxAccessorBytes` and `maxImageBytes` limit what reading the file costs in memory. glTF allows many accessors, and many images, to point at the same bytes, or an accessor to have no bytes at all, and glTF Transform makes a separate array for each: without these two limits a file of a few hundred kilobytes can ask for gigabytes. When you do not pass them, `sanitiseGlb` takes `maxAccessorBytes` from `maxBufferBytes` and `maxImageBytes` from `maxBytes`, so raising the size of a file raises them too. A policy that spreads `GLB_POLICY_DEFAULTS` passes them explicitly, so raise them there as well.

The defaults are judgement calls for a web viewer, not a standard. A 4K texture is over the default `maxTextureSide`: raise it per call when the product needs it.

### `GLB_REJECT_CODES`

**Import:** `import { GLB_REJECT_CODES } from '@axiumine/koa-utils/files/GLB_REJECT_CODES'`

The closed `as const` list of reason codes: `GLB_TOO_LARGE`, `GLB_TRUNCATED`, `GLB_BAD_MAGIC`, `GLB_BAD_VERSION`, `GLB_LENGTH_MISMATCH`, `GLB_BAD_CHUNKS`, `GLB_JSON_TOO_LARGE`, `JSON_INVALID`, `URI_EXTERNAL`, `URI_DATA`, `EXTENSION_FORBIDDEN`, `EXTENSION_NOT_ALLOWED`, `LIMIT_EXCEEDED`, `IMAGE_UNREADABLE`, `IMAGE_UNSUPPORTED`, `IMAGE_FORMAT_MISMATCH`, `IMAGE_DECODE_FAILED`, `VALIDATOR_ERROR`, `VALIDATOR_FAILED`, `MESHOPT_DECODE_FAILED`, `READ_FAILED`, `OUTPUT_INVALID`. The meaning of each is in the doc comment in `src/files/GLB_REJECT_CODES.mts`. `OUTPUT_INVALID` is never expected: the file that was just written failed its own check.

### Interfaces: `IGlbPolicy`, `IGlbSanitiseResult`, `IGlbContainerResult`

`IGlbPolicy` is exported from `@axiumine/koa-utils/files/GLB_POLICY_DEFAULTS`; `IGlbSanitiseResult`, `IGlbAccepted`, `IGlbRejected`, `IGlbReason`, `IGlbStats` and `IGlbLimitName` from `@axiumine/koa-utils/files/IGlbSanitiseResult`; `IGlbContainerResult` from `@axiumine/koa-utils/files/IGlbContainer`. They are type-only.

### Known limits

- A glTF that uses `KHR_lights_punctual` with lights that no node references cannot be read by glTF Transform and gives `READ_FAILED`; the extension is not in the default allowlist anyway.
- Draco-compressed meshes, `.gltf` with external files and `KHR_interactivity` are refused, not converted.
- KTX2 image data is not decoded: a malformed Basis payload is not detected here. `KHR_texture_basisu` is in the default allowlist; drop it from `allowedExtensions` if the clients that render the model should never receive a payload that was not decoded here.
- Lossy textures (JPEG, WebP) lose a little quality on each pass; the same file sanitised twice is byte-identical only for lossless content.

## Movers

### `moveTempFile`

**Import:** `import { moveTempFile } from '@axiumine/koa-utils/files/moveTempFile'`

**Signature:**
```ts
export async function moveTempFile(sourceFilePath: string, destFilename: string, destinationDir: string)
```

Low-level mover used by both `moveImageFile` and `moveFileStaticDomain`. First validates `destFilename` with the private `assertNoTraversal` helper (`@private/files/assertNoTraversal.mjs`), then ensures `destinationDir` exists (`fs.ensureDir`, creating it recursively if needed), then moves `sourceFilePath` to `${destinationDir}/${destFilename}${ext}` where `ext` is `path.extname(sourceFilePath)` — **the extension is always taken from the source path, not from `destFilename`**, so any extension already present in `destFilename` is ignored/duplicated rather than reused. `sourceFilePath` and `destinationDir` are caller-owned paths and are intentionally not validated here.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| sourceFilePath | string | Current (temp) location of the file to move. |
| destFilename | string | Base name (without extension) for the destination file. |
| destinationDir | string | Directory the file is moved into; created if missing. |

**Returns:** `Promise<void>`.

**Throws:** `Error('Invalid destFilename: path traversal')` — if `destFilename`, split on `/` or `\`, contains a literal `..` segment.

### `moveImageFile`

**Import:** `import { moveImageFile } from '@axiumine/koa-utils/files/moveImageFile'`

**Signature:**
```ts
export async function moveImageFile(sourceFilePath: string, folder: string, secondFolder: string, destFilename: string)
```

Validates `folder` and `secondFolder` with `assertNoTraversal`, then moves a re-encoded image out of the temp directory into the package's image tree: `${UPLOAD_IMG_DIRECTORY_URL}/${folder}/${secondFolder}` (i.e. `<cwd>/upload/uimg/<folder>/<secondFolder>`), delegating the actual move to `moveTempFile`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| sourceFilePath | string | Temp file path (typically the `tempFile` from `uploadTempImage`). |
| folder | string | First-level subdirectory under `UPLOAD_IMG_DIRECTORY_URL`. |
| secondFolder | string | Second-level subdirectory. |
| destFilename | string | Base destination filename (extension is derived from `sourceFilePath`, see `moveTempFile`). |

**Returns:** `Promise<void>`.

**Throws:** `Error('Invalid folder: path traversal')` or `Error('Invalid secondFolder: path traversal')` — if `folder`/`secondFolder` contains a `..` segment. Also propagates `moveTempFile`'s `destFilename` traversal check.

### `moveFileStaticDomain`

**Import:** `import { moveFileStaticDomain } from '@axiumine/koa-utils/files/moveFileStaticDomain'`

**Signature:**
```ts
export async function moveFileStaticDomain(sourceFilePath: string, folder: string, secondFolder: string, destFilename: string)
```

Validates `folder` and `secondFolder` with `assertNoTraversal`, then moves a file into a consumer-configured static-serving root read from the `STATIC_FOLDER` env var: `${process.env.STATIC_FOLDER}/${folder}/${secondFolder}`, delegating to `moveTempFile`. Intended for non-image assets (e.g. re-encoded PDFs) served from a static domain outside the `upload/uimg` image tree.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| sourceFilePath | string | Temp file path to move. |
| folder | string | First-level subdirectory under `STATIC_FOLDER`. |
| secondFolder | string | Second-level subdirectory. |
| destFilename | string | Base destination filename (extension is derived from `sourceFilePath`, see `moveTempFile`). |

**Returns:** `Promise<void>`.

**Throws:** `Error('Invalid folder: path traversal')` or `Error('Invalid secondFolder: path traversal')` — if `folder`/`secondFolder` contains a `..` segment. Also propagates `moveTempFile`'s `destFilename` traversal check.

**Notes:** Reads `process.env.STATIC_FOLDER`; if unset, the destination path literally contains `undefined`.

## Uploaders

### `storeUploadAsTemp`

**Import:** `import { storeUploadAsTemp } from '@axiumine/koa-utils/files/storeUploadAsTemp'`

**Signature:**
```ts
export interface IStoreUploadOptions {
	dir?: string | undefined
	maxFileSize?: number | undefined
}

export async function storeUploadAsTemp(upload: Promise<IFileUpload>, options: number | IStoreUploadOptions = {}): Promise<IStoreFile>
```

Step 1 of the pipeline: awaits the incoming `IFileUpload` (from `../koa/IFileUpload.mjs`), generates a temp filename as `randomUUID()` (from `node:crypto`) `+ <lower-cased original extension>`, and streams it to `<dir>/<storedFileName>` (default `/tmp/<uuid><ext>`) while counting bytes as they arrive. The limit defaults to `5 * 1024 * 1024` (5 MiB). If the running total exceeds the limit mid-stream, the write stream is destroyed and the partial file unlinked before rejecting.

A number as the second argument is the byte limit, as in earlier releases: `storeUploadAsTemp(upload, 32 * 1024 * 1024)` is the same as `storeUploadAsTemp(upload, { maxFileSize: 32 * 1024 * 1024 })`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| upload | `Promise<IFileUpload>` | The GraphQL/Koa file-upload promise (`createReadStream`, `filename`, `mimetype`, `encoding`). |
| options | `number \| IStoreUploadOptions` | `dir`: folder to write into, default `/tmp`; it must exist, and an empty string is refused. `maxFileSize`: limit in bytes, default 5 MiB; a whole number of at least 1. A number alone is the limit and is used as given. |

**Returns:** `Promise<IStoreFile>` — `{ originalFilename, fileName, filePath }` for the stored temp file.

**Throws:** `Error('File size exceeds the limit of ${maxFileSize} bytes')` — when the stream exceeds the limit. On a write/read-stream error (a `dir` that does not exist included), rejects with the underlying `Error` itself (not a generic message) — the 'error' handler records it and the 'close' handler rejects with the recorded error after unlinking the partial file. `TypeError('Invalid maxFileSize: expected a whole number from 1 to 9007199254740991')` for a wrong `maxFileSize` in the options object, `TypeError('Invalid dir: expected the path of a folder')` for an empty or non-string `dir`, and `TypeError('Unknown key in options: <key>')` for a misspelt option, all before the upload is read. Covered by `test/files/storeUploadAsTemp.spec.mts`.

### `uploadTempImage`

**Import:** `import { uploadTempImage } from '@axiumine/koa-utils/files/uploadTempImage'`

> Breaking rename in 7.0.0: this function was exported as `uploadTemp` up to and including 6.0.0, and is now named after its own file. The file name and the `package.json` export key (`./files/uploadTempImage`) are unchanged, so only the imported binding needs updating.

**Signature:**
```ts
export interface IUploadTempImageOptions {
	tempDir?: string | undefined
	maxFileSize?: number | undefined
	maxPixels?: number | undefined
	webp?: { lossless?: boolean | undefined; quality?: number | undefined } | undefined
}

export async function uploadTempImage(img: Promise<IFileUpload>, options: IUploadTempImageOptions = {}): Promise<IUploadTemp>
```

Full image-upload orchestrator: `storeUploadAsTemp` → `validateJpgPngExtension` → `validateJpgPngMimeType` → `scanVirus(filePath, { failClosed: true })` → re-encode to WebP (turned by the EXIF orientation, no metadata). The NSFW step (`checkForNSFW`) is commented out and not executed.

The pipeline **fails closed**: the upload is accepted only when ClamAV called it clean. A refused upload, whatever the reason, leaves no file in the temp folder: the upload and any partial WebP are deleted (a clean-up that itself fails is reported to Sentry and does not replace the refusal). Every failure is logged with `console.error('Error storing image:', e)`.

```ts
import { uploadTempImage } from '@axiumine/koa-utils/files/uploadTempImage'
import { VirusScanError } from '@axiumine/koa-utils/files/VirusScanError'

try {
	const { tempFile } = await uploadTempImage(upload, {
		tempDir: '/srv/app/tmp', // readable by clamd
		maxFileSize: 2 * 1024 * 1024,
		maxPixels: 4096 * 4096,
		webp: { lossless: false, quality: 85 }
	})
} catch (e) {
	if (e instanceof VirusScanError) {
		// e.code: 'VIRUS_FOUND' or 'SCAN_FAILED'
	}
	throw e
}
```

**Parameters:**

| Name | Type | Description |
|---|---|---|
| img | `Promise<IFileUpload>` | Incoming file upload promise, same shape consumed by `storeUploadAsTemp`. |
| options.tempDir | string | Folder of the temp files, default `/tmp`. It must exist, and `clamd` must be able to read it. |
| options.maxFileSize | number | Limit of the upload in bytes, default 5 MiB. |
| options.maxPixels | number | Limit of width × height, passed to `sharp` as `limitInputPixels`. Default: the limit of `sharp` (268 402 689). |
| options.webp.lossless | boolean | Default `true`, and `false` when `quality` is given without it. |
| options.webp.quality | number | 1 to 100, default 100. Given alone it makes the output lossy. With `lossless: true` it only steers how hard the encoder works. |

**Returns:** `Promise<IUploadTemp>` — `{ ext: 'webp', tempFile: <path to re-encoded .webp file> }`.

**Throws:**

- `VirusScanError` — `code: 'VIRUS_FOUND'` for an infected file, `code: 'SCAN_FAILED'` when the scan gave no verdict.
- `Error('Error storing image')` — any other refusal (size, pixels, extension, MIME type, a broken image). The original error is not preserved on the thrown object, only logged. A ClamAV that is not initialised is a `VirusScanError` with `code: 'SCAN_FAILED'`.
- `TypeError` — a wrong option, before the upload is read and without the log line: `Invalid <option>: expected a whole number from 1 to <max>` (`maxFileSize`, `maxPixels`, `webp.quality`), `Invalid tempDir: expected the path of a folder` (an empty string included), `Unknown key in options: <key>` or `Unknown key in webp: <key>` (a misspelt option), `Invalid webp: expected an object`.

**Notes:** Does not call a mover — the caller is expected to pass `tempFile` to `moveImageFile` afterward, or to store it with [`putObject`](./s3.md#putobject). Rate limiting, upload logging (`logUpload`), and safe-filename steps are marked `@todo`/done-elsewhere in comments, not implemented in this function.

### `uploadTempPdf`

**Import:** `import { uploadTempPdf, IUploadTempPdfOptions } from '@axiumine/koa-utils/files/uploadTempPdf'`

**Signature:**
```ts
export async function uploadTempPdf(pdf: Promise<IFileUpload>, options: IUploadTempPdfOptions = {}): Promise<IUploadTemp>
```

Full PDF-upload orchestrator: `storeUploadAsTemp(pdf, { dir: tempDir, maxFileSize })` → `validatePdfExtension(fileName, filePath)` → `validateMimeTypePdf(filePath)` → `scanVirus(filePath, { failClosed: true })`. Unlike the image pipeline the file is **re-encoded only on request**: without `reEncode` the returned file holds the bytes that were uploaded. With it, [`reEncodePdf`](#reencodepdf) writes the file again without its active content, and `scanVirus` runs a second time on the result, so that what the rewrite opened up (a decrypted file) is scanned too ([security.md](../security.md) L13).

The pipeline **fails closed**: the upload is accepted only when ClamAV called it clean. A refused upload, whatever the reason, leaves no file in the temp folder (a clean-up that itself fails is reported to Sentry and does not replace the refusal). Every failure is logged with `console.error('Error storing pdf:', e)`. `initClamScan` must have been called. When the scan goes through a unix socket, `clamd` opens the file itself, so it must be able to read `tempDir`.

```ts
import { uploadTempPdf } from '@axiumine/koa-utils/files/uploadTempPdf'
import { VirusScanError } from '@axiumine/koa-utils/files/VirusScanError'

try {
	// reEncode: true for the defaults, or { strip: { … } }
	const { tempFile } = await uploadTempPdf(filePromise, { reEncode: { strip: { links: true } } })
} catch (e) {
	if (e instanceof VirusScanError) {
		// e.code: 'VIRUS_FOUND' | 'SCAN_FAILED'
	}
}
```

**Parameters:**

| Name | Type | Description |
|---|---|---|
| pdf | `Promise<IFileUpload>` | Incoming file upload promise, same shape consumed by `storeUploadAsTemp`. |
| options.tempDir | string | Folder of the temp file, default `/tmp`. It must exist, and `clamd` must be able to read it. |
| options.maxFileSize | number | Limit of the upload in bytes, default 5 MiB. |
| options.reEncode | `boolean \| IReEncodePdfOptions` | `true` or `{ strip, timeout, maxWaiting }` to write the file again (needs `mupdf`). Default `false`. |

**Returns:** `Promise<IUploadTemp>` — `{ ext: 'pdf', tempFile: <path to the validated temp file> }`, rewritten when `reEncode` asked for it.

**Throws:**

- `VirusScanError` — `code: 'VIRUS_FOUND'` for an infected file, `code: 'SCAN_FAILED'` when the scan gave no verdict, a ClamAV that is not initialised included.
- `Error('Error storing pdf')` — any other refusal (size, extension, MIME type, a PDF that cannot be re-encoded such as a password protected one, a missing `mupdf`). The original error is not preserved on the thrown object, only logged.
- `TypeError` — an invalid option, before the upload is read and without the log line: an unknown key (`Unknown key in options: <key>`), `Invalid tempDir: expected the path of a folder`, `Invalid maxFileSize: expected a whole number from 1 to 9007199254740991` or what `reEncodePdf` refuses.

**Notes:** The returned `tempFile` is the file `storeUploadAsTemp` wrote, rewritten in place when asked — the caller is expected to move it out of `/tmp` (e.g. via `moveFileStaticDomain`) promptly.
