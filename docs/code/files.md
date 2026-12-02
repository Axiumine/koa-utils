# File Upload Pipeline

This section covers the `src/files/*` modules that implement koa-utils' upload pipeline: an incoming multipart stream is first written to a temp file (`storeUploadAsTemp`), then run through extension and magic-number MIME validation, a ClamAV virus scan, an (currently disabled) NSFW check, a `sharp`-based re-encode that rebuilds the file from its decoded pixels and writes no metadata (no EXIF, XMP, IPTC or ICC profile), and finally a move out of the temp directory into its permanent home. A PDF can, on request, be written again without its scripts, actions and the other content you name; addresses of the web and mail stay by default, every other address is removed (`linkSchemes`, [`reEncodePdf`](#reencodepdf)). The two orchestrators — `uploadTempImage` (images) and `uploadTempPdf` (PDFs) — wire these building blocks together into a single call. 3D models (`.glb`) have their own building blocks: the GLB validators and the GLB sanitiser, which checks the file structure, applies a size and content policy and writes a clean copy; there is no GLB orchestrator, the caller chains them (see the example under [GLB sanitiser](#glb-sanitiser)). Pieces are grouped below as constants/interfaces, validators, scanners, re-encoders, the GLB sanitiser, movers, and uploaders (orchestrators).

## Constants & interfaces

### `UPLOAD_TEMP_DIRECTORY_URL`

**Import:** `import { UPLOAD_TEMP_DIRECTORY_URL } from '@axiumine/koa-utils/files/fileConst'`

**Signature:**
```ts
export const UPLOAD_TEMP_DIRECTORY_URL = '/tmp'
```

Default staging directory of `storeUploadAsTemp`, where every upload is written before it is validated. Pass `dir` to `storeUploadAsTemp`, or `tempDir` to `uploadTempImage` and `uploadTempPdf`, to use another one; no env var changes it.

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

`clamdscan.timeout` (60 000 ms by default, also used for `0`) is a deadline of this package too: this call and every later scan give up after that time. `clamscan` itself can stay pending for ever when the daemon stops answering or closes the connection without a reply, and when its own timeout passes it only half-closes the connection (`end()`, with no `destroy()`), so a daemon that accepted the connection and never answers, and never closes its side, kept one socket and one file descriptor open per scan that was given up. `initClamScan` therefore wraps the private socket factory of the instance (`_initSocket`, a method of `clamscan` that is `private` in its types, see [`scanSockets`](./internal.md#scansockets)): every socket opened during one `scanVirus` call is remembered by that call and destroyed when the call ends, at the deadline included. The socket is taken when Node creates it (the `net.client.socket` channel, during the synchronous run of the `_initSocket` call), and not when `_initSocket` answers, which `clamscan` does only after the connection is made: a socket that is still connecting at the deadline (a daemon whose accept queue is full) is destroyed with the scan, with an error, so that `clamscan` settles its call and closes the read stream it opened for the file (TCP mode) with its file descriptor, and a socket that a call makes after the scan ended is destroyed as soon as Node has created it. The `ping` of `clamscan`'s own init is not part of any scan and is not touched, and neither is any other socket the process opens meanwhile. The factory is a private name of a peer with a range of `<3`: when the instance has no such method, nothing is wrapped, scans behave as in 11.0.0 (one descriptor stays open per scan that gives up, until the daemon closes it), and one `console.warn` per process says so. The same holds for a stub in your own spec that returns an object without `_initSocket`, and for an `init` that resolves with something that is not an object. The latest `clamscan` (2.4.0) has no option for this itself. For large files, or a slow daemon, raise the timeout.

**Set `AlertExceedsMax yes` in `clamd.conf`, and say so to whoever runs the daemon.** By default `clamd` answers `OK` for a file that goes over one of its scan limits (`MaxFileSize`, `MaxScanSize` or `MaxRecursion`): the scan stops at the limit, whatever lies beyond it is not looked at, and the reply is the same as for a clean file. This package cannot tell the two apart, and cannot read the configuration of the daemon, so a file that was only partly scanned is accepted as clean; a PDF with deeply nested streams is the example. With `AlertExceedsMax yes` `clamd` reports such a file as infected, with a name of the form `Heuristics.Limits.Exceeded.*` (for example `Heuristics.Limits.Exceeded.MaxRecursion`), and `scanVirus` reports it as infected (`isInfected: true`, that name in `viruses`), and refuses it with `VirusScanError` `code: 'VIRUS_FOUND'` when `failClosed` is set, as `uploadTempImage` and `uploadTempPdf` always do. The cost is that a legitimate file over a limit is refused as well: raise the limits of the daemon to what you accept. The setting is the owner of the daemon's; it is a recommendation here, not a requirement, and nothing in this package checks it.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| options | `Partial<NodeClam.Options>` (optional) | Overrides for the default ClamAV/clamdscan config. The object is not modified. |

**Returns:** `Promise<NodeClam>` — the initialized ClamScan instance (also stored in the module-private `clamScanInstance`).

**Throws:** `Error('ClamAV did not answer in <timeout> ms')` past the deadline, and otherwise rethrows whatever `NodeClam.init` throws, after reporting it to Sentry via `Sentry.captureException(e)`. With a socket or `host` / `port`, `clamscan` pings the daemon during init, so an unreachable daemon rejects here.

**Notes:** Logs `[ClamScan] init...` / `[ClamScan] OK: ...` / `[ClamScan] Error <cause>` via `console.info`/`console.error`. `<cause>` is the text of the failure: its `message`, or when that is empty its `code` (`ECONNREFUSED`), or its `name`, and the fixed text `not an Error` for a value that is not an `Error` (the helper `errorMessage`, which never prints the value itself). It can name the socket path, or the host and port, of the daemon, for example `connect ECONNREFUSED 127.0.0.1:3310`; those are in the log of whoever starts the process, and the error itself is rethrown as before. `removeInfected` is a flag of the ClamAV command-line scanners: a scan through a socket or over TCP does **not** delete the infected file (checked against a running `clamd` with the default options). Delete a refused file yourself, or use `uploadTempImage`, which does.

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

Whatever the outcome, the sockets that one `scanVirus` call opened are destroyed when it ends (an answer, an error, or the deadline of `clamdscan.timeout`), see [`initClamScan`](#initclamscan). Only the calls that `scanVirus` makes are covered: a `scanFile` that you call on the instance yourself is not.

Through a unix socket `clamd` opens the file itself, so its user needs read access to the file and to every folder above it. A private folder (mode `0700`) of your service gives no verdict.

**A scan limit of `clamd` is not a verdict.** "Called it clean" means that `clamd` answered `OK`, and `clamd` answers `OK` for a file that went over `MaxFileSize`, `MaxScanSize` or `MaxRecursion` unless `clamd.conf` has `AlertExceedsMax yes` (default `no`), see [`initClamScan`](#initclamscan). Without it a file that exhausts the limits before it reaches its payload (a nested or bomb-like PDF) resolves with `isInfected: false` and `scanned: true`, and `failClosed` accepts it. With it the reply is `Heuristics.Limits.Exceeded.<limit> FOUND`, and the result is `isInfected: true` with that name in `viruses`, or `VirusScanError` `VIRUS_FOUND` with `failClosed`. `reEncode: true` of `uploadTempPdf` also rewrites the file, but this has not been tested as a protection against such a file: do not rely on it.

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

### Limits of the image re-encoders

`reEncodeToJpeg`, `reEncodeToPng`, `reEncodeToWebp` and the re-encode inside [`uploadTempImage`](#uploadtempimage) share the limits below. They exist because a small file can ask for a large amount of memory and of time: the file size says nothing about the size of the decoded image, and the time depends on its content.

- **Pixel limit, `maxPixels`, default 50 331 648.** That is 8192 × 6144 (width × height), the full-resolution file of most 50 megapixel sensors; the 48 megapixel files (8064 × 6048) pass too. An image with more pixels is refused before it is decoded: a 51 megapixel medium-format file (8256 × 6192 = 51 121 152 pixels) is over the default and needs a `maxPixels` of at least its pixel count. Before this limit existed, `sharp` applied only its own limit of 268 402 689 pixels (16383 × 16383), and measured with `sharp` 0.35.5 a solid 16383 × 16383 PNG of 3.5 MB took 2.6 GB of memory to re-encode to lossless WebP in 1.2 s, a JPEG of 1.6 MB with an EXIF orientation 3.4 GB, and four of them at once in one process 10 GB. With the default the same files are refused in a few milliseconds at about 110 MB. A value you pass is used as it is, also one above the default.
- **The limit bounds the cost, it does not make it small.** An image just under the default still takes about 2 GB, and an upload under the 5 MiB cap of `uploadTempImage` can reach it. Peak memory of `reEncodeToWebp` (lossless WebP, as in `uploadTempImage`), measured on the built package for images of exactly 50 331 648 pixels:

  | Image | File | One image |
  |---|---|---|
  | JPEG, EXIF orientation 6 | 0.9 MB | 1.6 GB |
  | PNG, RGB 8 bit | 3.2 MB | 1.7 GB |
  | PNG, RGBA 8 bit, interlaced | 4.3 MB | 1.9 GB |
  | PNG, RGBA 16 bit, interlaced, EXIF orientation 6 | 4.1 MB | 2.1 GB (3.4 s) |

  That is 32 to 42 bytes per pixel. Plan with 42 bytes × `maxPixels` for one image, and four times that for a process: 2.1 GB and **about 8.5 GB** at the default (measured: four of the 16-bit PNGs at once 8.1 GB, twelve at once 8.2 GB, because only four run). A host that can spare 2 GB for image re-encodes passes about `maxPixels: 11 000 000`, one that can spare 500 MB about `3 000 000`. The other limit does not lower this figure: `maxWaiting` bounds how many calls wait, not how much memory the four running ones take.
- **At most four images at once, then a bounded line, `maxWaiting`, default 100.** The decode and the write of an image run through a limiter built with the package's `createLimiter`, the same helper as in `reEncodePdf`, but a line of its own: images and PDFs share neither places nor waiting calls, so a process can run four images and four PDF workers at once, and a full PDF line does not refuse an image. The limiter lets `min(4, availableParallelism())` images run in a process (one per core on a smaller machine); further calls wait for their turn. A call that finds `maxWaiting` others waiting is refused at once with `Error('Too many images are waiting to be re-encoded')`, before its file is read, and the source file is left as it was. The line is shared by the three functions and `uploadTempImage` in one process; each call applies its own `maxWaiting` to the line as it finds it. `uploadTempImage` reaches the limiter only after the upload was stored and scanned, so there the refusal is not at once, see [`uploadTempImage`](#uploadtempimage).
- **The image places fill the default thread pool.** The four places are as many as the threads of the default libuv pool (`UV_THREADPOOL_SIZE`, 4), and each running re-encode holds one of them: while all four are busy, everything else in the process that uses the pool waits behind them (file system calls, `bcrypt` in the login mutations, DNS lookups). Set `UV_THREADPOOL_SIZE` above four, with headroom, before the process first uses the pool, when logins must stay responsive during uploads.
- **Time limit per image, `timeout`, default 120 000 ms.** The time depends on the content. Measured with the built package, `reEncodeToWebp` with the defaults (lossless WebP), on a 32-core host that was busy with other work: a 9.2 megapixel photograph took 8.5 s; a natural-image mosaic of 8192 × 6144 pixels (the limit; photographs tiled and flipped, a 9.7 MB JPEG) took **27.1 s** (a 47 MB WebP, 1.5 GB at the peak); a JPEG of 4.3 MB (4.1 MiB, under the 5 MiB cap) with 8192 × 6144 pixels of random noise, the worst file found, took **30.0 s** (a 63 MB WebP, 2.0 GB at the peak), and **71.5 s** in an earlier run on a host with a load average of 63 to 70. CPU time is the same as wall time. The default sits above the slowest of these. Four such uploads at once took 40 s on a busy host, and before the limit existed a few of them could hold all four places for as long as the content took, and a full line of 100 waiting calls needed more than ten minutes to drain.
  - **How it works.** The limit is handed to `sharp`'s own `timeout` as whole seconds, `Math.ceil(timeout / 1000)`: `sharp` takes whole seconds from 1 to 3600, which is why the option is a whole number of milliseconds from 1 to 3 600 000, and why 1 to 1000 ms all mean one second and 1001 ms two. When the time has run out `sharp` stops the work itself and the call fails, so the place goes to the next call at once. A timer that only stopped waiting (`Promise.race`) would leave the work running in a thread of the libuv pool while the limiter gave its place away, and the memory bound of four images at once would be lost, so this package does not use one.
  - **What it measures.** `sharp` starts the clock when libvips opens the input and looks at it about once a second. The wait for a place is not counted, and neither is the read of the source file that precedes the decode. Measured: a limit of 5 s stopped the encode of the 8192 × 6144 noise file after 5.2 s and left no output file; a limit of 1 s stopped a lossless WebP encode of 12.6 megapixels of noise after 1.1 s.
  - **Which outputs it stops.** Measured with `timeout: 1000`, calling the re-encoders on an image of random noise (the worst content) made by `sharp`, on a 32-core host with a load average of about 12, at 12 megapixels, at 50.3 (the default `maxPixels`) and at 96 (a raised `maxPixels`). The WebP encode was stopped after about a second every time, lossless (1.03, 1.10 and 1.58 s) and lossy (1.03, 1.09 and 1.07 s), with `Error('Error processing the image')`. A JPEG output was not stopped: 0.4, 1.7 and 4.0 s. A PNG output was not stopped: 7.8, 18.4 and 33.7 s. At 50 megapixels an EXIF orientation of 6 changed none of this (JPEG 2.3 s, PNG 18.8 s, lossless WebP stopped after 1.7 s), and neither did a PNG source (JPEG 1.8 s, PNG 14.3 s, lossless WebP stopped after 1.2 s).
  - **A JPEG or a PNG output is not covered.** Measured (the bullet above): `reEncodeToJpeg` and `reEncodeToPng` with `timeout: 1000` ran to their end and produced the file, in 1.7 s and 18.4 s for 50 megapixels of noise (the default `maxPixels`) and in 4.0 s and 33.7 s for 96 megapixels. So `timeout` does not bound `reEncodeToJpeg` or `reEncodeToPng`, and a hostile input that is slow to decode was not measured either. The limit is aimed at the WebP encode, the one `uploadTempImage` runs, and the rest of the line still needs the other limits and rate limiting.
  - **The error.** A refusal for time is the same error as for a damaged image, `Error('Error processing the image')` (`Error('Error storing image')` from `uploadTempImage`); the cause reaches Sentry (the message of `sharp` starts with `timeout: 100% complete`). The default bounds one call, not the drain of a full line: 100 waiting calls at four places and 120 s each can still take about 50 minutes. A host that wants less lowers `timeout` to a little above its slowest legitimate image, which only its own measurements can say, and rate limits the uploads.
  - **A `sharp` without `timeout`.** The method exists from `sharp` 0.29.2 and the peer range has no floor. When it is missing the image is re-encoded without a limit and one `console.warn` per process says so; the call does not fail.
- **Output cap, `maxOutputBytes`, no default.** The result can be many times the size of the input: the 4.3 MB noise JPEG above became a 63 MB lossless WebP (14.6 times), because the lossless encoder cannot shrink noise. With `maxOutputBytes` a result over the cap is removed and the call is refused with the same `Error('Error processing the image')`, the source left as it was (`uploadTempImage` then removes the upload as well). That holds when the output is the source file too, which happens whenever the extension of the file already is the target one (`reEncodeToJpeg('photo.jpeg')`): `sharp` has written over the caller's file by then, so the file is written back with the bytes it held before the call, in the same file, with its mode and owner, and nothing is removed. The check runs after the file is written, so the cap bounds what is kept, not the disk used while the file is written (up to four results at once). It is not a default, because a legitimate lossless WebP of a natural 50 megapixel photograph can itself be tens of megabytes (the mosaic above gave 47 MB). The recipe that bounds the size and the time together is the lossy one: `uploadTempImage(upload, { webp: { lossless: false, quality: 85 } })`; on the noise file lossy quality 80 gave 18 MB in about a third of the CPU time of lossless (measured earlier).

> **Breaking change.** Three defaults differ from before, and a call shape stopped working. (1) The pixel limit was the one of `sharp`: an image of more than 50 331 648 and at most 268 402 689 pixels, accepted then, is refused now with `Error('Error processing the image')` (`Error('Error storing image')` from `uploadTempImage`). Pass `maxPixels` to keep accepting it. (2) The number of images re-encoded at once had no bound and no call was refused for the number of others running: now `min(4, availableParallelism())` run at once per process and a call that finds `maxWaiting` (default 100) others waiting is refused with `Error('Too many images are waiting to be re-encoded')` (`Error('Error storing image')` from `uploadTempImage`). Pass a larger `maxWaiting` to keep queueing. (3) The WebP encode of an image had no time limit: now `timeout` applies to it (`uploadTempImage` and `reEncodeToWebp`), default 120 000 ms, and a WebP encode that needs longer is refused with `Error('Error processing the image')` (`Error('Error storing image')` from `uploadTempImage`). Pass a larger `timeout` (up to 3 600 000) to keep accepting a slower WebP encode. `reEncodeToJpeg` and `reEncodeToPng` take the option too, but `sharp` does not interrupt a JPEG or a PNG output, so a slow image is not refused there: see [Limits of the image re-encoders](#limits-of-the-image-re-encoders). (4) `reEncodeToJpeg`, `reEncodeToPng` and `reEncodeToWebp` have a third argument now, `options`, and it is validated. A call with one or two arguments is unchanged apart from the three defaults above, but a function that is handed over as a callback is not: `paths.map(reEncodeToPng)` passes the array as `options`, so it fails to compile (`TS2345`) and, if the type check is skipped, rejects at run time with `TypeError('Unknown key in options: 0')`, where before the index became `quality` and the array was ignored. Write `paths.map((file) => reEncodeToPng(file))` instead, and the same for `reEncodeToJpeg` and `reEncodeToWebp`.

**Import:** `import type { IReEncodeLimits } from '@axiumine/koa-utils/files/IReEncodeLimits'` (a type-only subpath, like `IUploadTemp`)

```ts
export interface IReEncodeLimits {
	/** Limit of width × height. Default 50 331 648 (8192 × 6144) */
	maxPixels?: number | undefined
	/** Calls that may wait for a turn. Default 100 */
	maxWaiting?: number | undefined
	/** Milliseconds the work on one image may take, waiting for a turn not counted. Default 120 000. 1 to 3 600 000 */
	timeout?: number | undefined
	/** Largest result in bytes. No default: a result over it is removed and refused */
	maxOutputBytes?: number | undefined
}
```

### `reEncodeToJpeg`

**Import:** `import { reEncodeToJpeg } from '@axiumine/koa-utils/files/reEncodeToJpeg'`

**Signature:**
```ts
export async function reEncodeToJpeg(filename: string, quality = 100, options: IReEncodeLimits = {}): Promise<string>
```

Re-encodes an image file to progressive JPEG. The image is refused above `options.maxPixels` (default 50 331 648) and the work goes through the limiter described under [Limits of the image re-encoders](#limits-of-the-image-re-encoders). The file is rebuilt from the decoded pixels and **no metadata is written**: no EXIF, XMP, IPTC or ICC profile. The pixels are first turned the way the EXIF orientation says, so a phone photo stays upright, and converted to sRGB. Delegates to the private `reEncode` helper (`@private/files/reEncode.mjs`, not part of the public API), which first reads the source file into a `Buffer` (`fs.readFile(filePath)`) and then runs `sharp(input).rotate().jpeg({ quality, progressive: true }).toFile(finalFilepath)` (`rotate()` without an angle is `autoOrient()`) — the buffered read is deliberate: `sharp` refuses to use the same file path as both input and output, which happens whenever the source already carries the target extension (e.g. `reEncodeToJpeg('x.jpeg')`). If the source extension differed from `'jpeg'`, the original file is deleted afterward. **`timeout` does not stop a JPEG encode** (measured, see [Limits of the image re-encoders](#limits-of-the-image-re-encoders)): the time of one call is bounded by the content only, so rate limit the callers and lower `maxPixels`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Path of the source file to re-encode. |
| quality | number (default `100`) | JPEG quality passed to `sharp`. |
| options.maxPixels | number (default `50331648`) | Limit of width × height, passed to `sharp` as `limitInputPixels`. A whole number of at least 1. |
| options.maxWaiting | number (default `100`) | Calls that may wait for a turn in this process: a call that finds this many waiting is refused. A whole number of at least 1. |
| options.timeout | number (default `120000`) | Milliseconds the work on one image may take, waiting for a turn not counted. A whole number from 1 to 3 600 000, handed to `sharp` in whole seconds, rounded up. **A JPEG or a PNG output is not interrupted**, see [Limits of the image re-encoders](#limits-of-the-image-re-encoders). |
| options.maxOutputBytes | number (no default) | Largest result in bytes. A result over it is removed and the call is refused, after the file was written; when the output is the source file (same extension), the source is written back as it was and nothing is removed. A whole number of at least 1. |

**Returns:** `Promise<string>` — path of the newly written `.jpeg` file.

**Throws:** `Error('Error processing the image')` — if `sharp` fails, the image has more than `maxPixels` pixels, or the result is over `maxOutputBytes` (a new output file is removed; when the output is the source file it is written back as it was; the cause is reported to Sentry first). `Error('Too many images are waiting to be re-encoded')` — when `maxWaiting` calls already wait; the file is left as it was. Also rethrows `throwInternalError()` if the original file couldn't be unlinked after re-encoding to a different extension. `TypeError` for a wrong option, before the file is read: `Unknown key in options: <key>`, `Invalid options: expected an object`, `Invalid maxPixels: expected a whole number from 1 to 9007199254740991`, `Invalid maxWaiting: expected a whole number from 1 to 9007199254740991`, `Invalid timeout: expected a whole number from 1 to 3600000`, `Invalid maxOutputBytes: expected a whole number from 1 to 9007199254740991`.

### `reEncodeToPng`

**Import:** `import { reEncodeToPng } from '@axiumine/koa-utils/files/reEncodeToPng'`

**Signature:**
```ts
export async function reEncodeToPng(filename: string, quality = 100, options: IReEncodeLimits = {}): Promise<string>
```

Same as `reEncodeToJpeg` (same `options`, same limits) but targets PNG: `reEncode` reads the source into a `Buffer` first, then runs `sharp(input).rotate().png({ quality, progressive: true }).toFile(finalFilepath)`, writing no metadata, and deleting the original if its extension differed from `'png'`. **`timeout` does not stop a PNG encode** (measured, see [Limits of the image re-encoders](#limits-of-the-image-re-encoders)): for this function the time of one call is bounded by the content only, so rate limit the callers and lower `maxPixels`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Path of the source file to re-encode. |
| quality | number (default `100`) | PNG quality passed to `sharp`. |
| options | `IReEncodeLimits` | `maxPixels` (default `50331648`), `maxWaiting` (default `100`), `timeout` (default `120000`) and `maxOutputBytes` (no default), as for `reEncodeToJpeg`. |

**Returns:** `Promise<string>` — path of the newly written `.png` file.

**Throws:** As `reEncodeToJpeg`: `Error('Error processing the image')` — if `sharp` fails, the image has more than `maxPixels` pixels or the result is over `maxOutputBytes` (a new output file is removed; when the output is the source file it is written back as it was; the cause is reported to Sentry first); `Error('Too many images are waiting to be re-encoded')`; `TypeError` for a wrong option. Also can throw `throwInternalError()` if unlinking the original fails.

### `reEncodeToWebp`

**Import:** `import { reEncodeToWebp } from '@axiumine/koa-utils/files/reEncodeToWebp'`

**Signature:**
```ts
export async function reEncodeToWebp(filename: string, quality = 100, options: IReEncodeLimits = {}): Promise<string>
```

Same pattern (same `options`, same limits as `reEncodeToJpeg`) targeting WebP: `reEncode` reads the source into a `Buffer` first, then runs `sharp(input).rotate().webp({ quality, lossless: true }).toFile(finalFilepath)`, writing no metadata. The output is always lossless; `quality` then only steers how hard the encoder works. `uploadTempImage` produces WebP too and can write it lossy.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filename | string | Path of the source file to re-encode. |
| quality | number (default `100`) | Quality option passed to `sharp`'s WebP encoder. |
| options | `IReEncodeLimits` | `maxPixels` (default `50331648`), `maxWaiting` (default `100`), `timeout` (default `120000`) and `maxOutputBytes` (no default), as for `reEncodeToJpeg`. |

**Returns:** `Promise<string>` — path of the newly written `.webp` file.

**Throws:** As `reEncodeToJpeg`: `Error('Error processing the image')` — if `sharp` fails, the image has more than `maxPixels` pixels, the work takes longer than `timeout` or the result is over `maxOutputBytes` (a new output file is removed; when the output is the source file it is written back as it was; the cause is reported to Sentry first); `Error('Too many images are waiting to be re-encoded')`; `TypeError` for a wrong option. Also can throw `throwInternalError()` if unlinking the original fails.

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
await reEncodePdf(filePath, { linkSchemes: ['https'] }) // keep only https links
```

| `strip` key | Default | Removes |
|---|---|---|
| `javaScript` | `true` | JavaScript actions, document scripts, the script of a rendition action, XFA forms, and a `URI` action whose address is `javascript:` (the case of the scheme, and any control character or white space in front of it or inside it, are ignored; an address with no scheme of its own is read with the `/Base` of the catalog `/URI` dictionary in front of it, as MuPDF builds it, so `/Base (javascript)` with `/URI (:alert(1))` goes too; an address that starts with a lower case scheme and a colon, such as `https://`, is not joined to the base, so an `https:` action of a file whose `/Base` starts like a script address stays; an address, or a base, of more than 64 KiB is not looked at and counts as a script address, which no link comes near; the address and the base are read whether they are written as a string or as a name, so `/URI /javascript#3Aalert#281#29` goes too). It is removed even when `linkSchemes` names `javascript`; with `javaScript: false` it stays only if `linkSchemes` names `javascript`. |
| `actions` | `true` | Every other action but a jump inside the document (`GoTo`) and a link (`URI`): `Launch`, `SubmitForm`, `ResetForm`, `ImportData`, `GoToR`, `GoToE`, `GoToDp`, `Named`, `Hide`, `Thread`, `Sound`, `Movie`, `Rendition`, `Trans`, `SetOCGState`, `SetState`, `NOP`, `GoTo3DView`, `RichMediaExecute`. |
| `embeddedFiles` | `true` | Attached and associated files, file attachment annotations, portfolio settings. |
| `multimedia` | `true` | `Screen`, `Movie`, `Sound`, `3D` and `RichMedia` annotations, the rendition name tree. |
| `metadata` | `true` | Document information (author, title, dates), XMP of the document and of its objects, private application data, modification dates, page thumbnails. |
| `links` | `false` | Actions that open an address (`URI`), **whatever its scheme**: `https:` and `mailto:`, but also `file:`, `smb:` and a network path such as `\\host\share`. The clickable area stays and does nothing. Which addresses stay when this key is off is `linkSchemes` (below), and a `javascript:` address is left to `javaScript` and `linkSchemes`, not to this key. |
| `forms` | `false` | The form and its fields, **with the values they show on the page**. XFA goes with this key too. |
| `annotations` | `false` | Comments, highlights, stamps and every other annotation not named above. Link annotations stay, and their addresses follow `linkSchemes`. |

The keys are independent: switching one off keeps its content, whatever the others say. A key set to `undefined` keeps its default.

- **`linkSchemes` is an allow-list: a URI action stays only when its address starts with a scheme on the list** (default `['http', 'https', 'mailto']`, in lower case and without the colon; an entry that is not a lower case scheme name, such as `'HTTPS'` or `'https:'`, throws a `TypeError`). The address is compared without its case and after control characters and white space are taken out, as a viewer skips them. Everything else loses its action (the clickable area stays and does nothing), whatever `strip.links` says: `file:`, `smb:`, `tel:`, `ftp:`, `javascript:`, a network path (`\\host\share` or `//host/share`: an address that starts with two separators is removed whatever the base is), a relative address in a file with no `/Base`, an action with no address (an empty one, or a value that is neither a string nor a name: it reads as the `/Base` alone, so it stays only when the `/Base` is a listed web address), and an address of more than 64 KiB (it reads as a script address, which is on no list of links). The check **fails closed** and reads each address twice, as bytes and as text, because both must pass: a string written in UTF-16 (either order) or UTF-8 with a byte order mark is removed whatever the `/Base` is (the specification asks for an ASCII string for a URI, and its bytes show no scheme, so a `/Base` that is a listed web address would otherwise join it as a relative address and let it stay). An address with no scheme of its own (letters and a colon, as written, so `HTTPS://example.example/` and `ht tps://example.example/` have none) is read the way a viewer builds it, with the `/Base` of the catalog `/URI` dictionary in front of it, and the result must start with a listed scheme, and so must the address as it stands once what a viewer skips is taken out: a base that is not a web address (`/Base (javascript)`, `tel:`, a path) removes the addresses that have no scheme of their own, and so does a base of more than 64 KiB; an address that has a scheme of its own is judged as written, whatever the base is. `javascript` is removed even when listed while `strip.javaScript` is on, and is kept only when listed with `javaScript: false`. The address is read once for both questions (script and list), and an address that is an indirect object once for each object number. **This is a change from 11.0.0, which kept every address that was not a script one: pass `linkSchemes` to keep more, and `strip: { links: true }` to remove every address.** Naming `file` or `smb` lets a viewer that follows such a link on a click reach a local file or a network share, and may send credentials to it. Ten addresses are pinned in `test/private/pdf/rewritePdf.linkSchemes.spec.mts`: `tel:`, `file:///`, `file://host/share`, `\\host\share`, `//host/share`, `smb://`, `javascript.example/x`, `xjavascript:`, `javascript:` and `ftp://` are removed by default, and the ones with a scheme stay when it is listed.
- **The type of an action (`/S`), the subtype of an annotation (`/Subtype`) and the address of a URI action are read whether they are written as a name or as a string.** The specification asks for a name in the first two, and nothing shows that a viewer reads a string there: this is hardening that fails closed, so that a rule is not bypassed by writing the other kind. `/S (URI)` is a URI action and `/Subtype (Widget)` a form field, and they are removed with the rest of their kind. MuPDF itself answers a name only for a name and a text only for a string. **This is a change from 11.0.0, which read a name only: an action or an annotation whose type is a string is now removed or classified like the one whose type is a name.** A string is read as a type only up to 64 bytes: no type is longer (`RichMediaExecute`, the longest, takes 34 bytes written in UTF-16), so a longer string is no known type, is not decoded, and reads as empty, whatever its first bytes say; an action whose `/S` is such a string is kept, as it was. Every such read is counted (the bullet on the values below): a type of an ordinary length costs nothing, and a string of megabytes behind thousands of references is refused instead of decoded again for each of them.
- The annotation rules (`multimedia`, `embeddedFiles`, `forms`, `annotations`) take the `/Annots` list of every dictionary of the file, not only of the pages the page count of the file reaches. A page listed under `/Kids` that the root `/Count` leaves out is cleaned like any other.
- `metadata` does not reach what is inside a picture (the EXIF data of an embedded JPEG), nor the author names stored in annotations (`annotations: true` removes those).
- A rewritten file loses the validity of its digital signatures.
- Each call runs in a worker thread of its own. The event loop is not blocked, and the memory MuPDF takes is released with the thread, which it would not be otherwise. A thread costs some tens of milliseconds and megabytes for an ordinary file (the bullets below say what a hostile one can cost), so **at most four run at once** in a process (one per core on a smaller machine); further calls wait for their turn. At most `maxWaiting` of them wait (100 by default): a call that finds the line full is refused at once, and its file is left as it was. Rate limit your uploads. Under the Node permission model the process needs `--allow-worker`.
- A thread that takes longer than `timeout` is ended. Four files that each run into it hold every other re-encode back for that long.
- A file may declare only as many objects in its cross-reference table as its size allows: **10 000, plus one for each 4 bytes of the file, and 500 000 at most**. A file over that is refused (`The PDF declares too many objects`). The limit is checked on the table as MuPDF holds it, before any object is walked or saved, and again at every object that is walked: MuPDF rebuilds the table by scanning the file when it meets an object whose offset is wrong, and the rebuilt table declares as many objects as the highest number written anywhere in the file, so a file of a few hundred bytes can start with a small table and end with millions. A table of free entries compresses about 1000:1, so without a bound 31 KB declared 8 million objects, which took one thread 2.6 to 2.8 GB and 10 s. The densest real files measured hold one object per 70 bytes or less, so a file written by a program stays far below the limit: 5 MiB allows 500 000 objects, a real one of that size has some tens of thousands. The limit also sizes the memory budget of the next bullet.
- **The memory MuPDF may take is bounded: 128 MiB, plus 32 bytes for each byte of the file, plus 1 KiB for each object and 256 bytes for each value the file may hold, and 512 MiB at the most** (about 300 MiB for a file of 31 KB, 385 MiB for 100 KB, and the 512 MiB of the ceiling for a file of 200 KB or more). The WebAssembly memory of the thread may not grow by more than that while a file is re-encoded. A file that needs more is refused (`The PDF needs too much memory`), also when MuPDF answers the refused growth by reading a cross-reference table it cannot hold as a damaged one and rebuilding it, and goes on: the call asks, when the file is written, whether a growth was refused. This is what stops a file that is small and asks for gigabytes before anything counts it: a table of 8 million entries (256 MB), a chain of cross-reference sections that each declare millions (6 sections of 8 KB took 1.8 GB, 9 reached the 2 GB a module may have at most), one object that holds millions of dictionaries (12 KB took 1.7 GB, 31 KB 3.3 GB and 12 s). **The ceiling is absolute: padding the file does not raise it.** The sum above grows with the size of the file, and a hostile file chooses its size: without the ceiling, 5 MB of random bytes after a file of compressed object streams raised the budget to 1.7 GiB, and one thread took up to 1.8 GB of the process, four of them up to 6.9 GB. The size of the file alone is no measure of what an ordinary file needs: compressed object streams hold annotations and structure elements at 14 to 60 bytes for each object, and such files took 400 to 4 000 bytes of memory for each object, so a flat 128 MiB plus 32 bytes for each byte refused them (100 000 annotations in a 2.4 MB file took 215 MiB against 201 MiB). Measured on files of that kind (up to 251 000 objects in one file, and 3.4 million values, in 211 000 objects, in another), a re-encode took at most 840 bytes for each object and 250 for each value, so below the ceiling the sum leaves room for them: a file of 6 MB with 497 483 objects, the most the object limit lets in, took 377 MiB and passes, where a flat budget (313 MiB) refuses it. **Above the ceiling a file is refused for its memory even when the limits of objects and of values let it in**: a file that holds both some 500 000 objects and millions of values can need more than 512 MiB (the limit on the heap, below, refuses a file with that many values first). **A large file is refused too, whatever it holds**: the file itself is held several times (the bytes read, the copy of the module that opens it, and the two files that are written) and every object costs memory on top, so the ceiling is reached at a size that falls as the number of objects grows. Measured through `reEncodePdf` on files with one image stream of random bytes and three objects for each page (sizes are those of the file, in MB of 10^6 bytes; Node 26.13.1): with one page 105.5 MB re-encodes and 106.0 MB is refused; with 10 000 pages (30 002 objects) 72.4 MB passes and 78.4 MB is refused; with 20 000 pages (60 002 objects) 74.8 MB passes and 84.8 MB is refused; with 60 000 pages (180 002 objects) 54.6 MB passes and 64.6 MB is refused (`The PDF needs too much memory`). A scan of some thousands of pages is therefore refused from some 60 to 80 MB, not only from 106 MB. **These sizes are not exact limits, because the ceiling is applied at the first growth that would take the total over it, not at the total.** The module asks for the room it needs and up to a fifth more of what it holds, and when that is refused it asks again for less. One refusal refuses the file, even when the smaller request that follows is granted, so a file can be refused with some memory of the 512 MiB left (the plain file of 106.0 MB was granted 496 MiB in all and was refused for one request over the ceiling that a smaller one followed), and another history of growths, such as other contents of the same size, moves the sizes by some megabytes. `reEncodePdf` has no size limit of its own, and `uploadTempPdf` stops at `maxFileSize` (5 MiB by default), so this reaches only a caller that re-encodes files of some tens of megabytes or more, with `reEncodePdf` or with a raised `maxFileSize` (a limit of 50 MB or more can let in files that are refused): **for those, the re-encode now refuses the file, where it used to run with no limit on its memory** (the ceiling is not an option). The limit is set inside the worker, by replacing `WebAssembly.Memory.prototype.grow` there, and taken off when the call ends. **A process started with the experimental `--frozen-intrinsics` flag cannot have the method replaced: every re-encode there is refused with `The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only`, instead of running with no bound on a hostile file. That is a change for such a process: a re-encode used to run there, with no memory bound at all; `uploadTempPdf` shows the refusal as `Error storing pdf`.**
- **The heap of JavaScript has a limit of its own: 256 MB for each thread** (`resourceLimits.maxOldGenerationSizeMb`). It does not see the WebAssembly memory above, which is why that one is bounded separately, but the wrappers of the values MuPDF hands over live in it. A file that needs more is refused (`The worker needs more memory than it may take`), the thread is gone and its memory with it. **An extremely dense file, millions of values under 5 MiB, is refused for the heap, and the limit of values does not change that**: on Node 26.13.1, 120 000 link annotations in a file of 3.7 MB (about 2.0 million values) are refused, 110 000 in 3.4 MB (1.9 million values) pass, and 210 000 in 6.5 MB are refused; **on Node 24 the line lies lower, and it is not sharp**. Measured with this release, ten runs each on a busy host (load average of 80), on 24.14.0, the floor of the package, and on 24.22.1: 85 000 link annotations (2.6 MB) passed in 10 of 10 runs on both; 90 000 (2.7 MB) passed in 8 of 10 on 24.14.0 and in 9 of 10 on 24.22.1; 95 000 (2.9 MB) in 1 of 10 and in 0 of 10; 100 000 (3.0 MB) and 110 000 (3.4 MB) in none of 10 on either. An earlier series of five runs each gave 3 of 5 and 5 of 5 at 90 000 and 0 of 5 on both at 95 000, and 26.13.1 passed 95 000 in 5 of 5, so a file between 85 000 and 100 000 of these links can go either way, and the value of the line depends on the host. **The refusal was always `The worker needs more memory than it may take`, and no run on any of the three versions ended the process with a fatal out-of-memory error**, which is what the GLB sanitiser met on Node 24 (see Mind the load under `sanitiseGlb`). Ten other kinds of content were run through `reEncodePdf` as well, in 23 files of 3 KB to 8.4 MB, on 24.14.0, 24.22.1 and 26.13.1 (flat arrays of 0.5 to 3.9 million numbers, names, dictionaries, arrays and strings, nested dictionaries, and arrays of random numbers, names, dictionaries and arrays): each was accepted or refused by the limit on values, on memory or on the heap, none ended the process. That is no proof: the heap limit is not a guarantee on any Node version (a worker that parses a text of 6 million `{}` ended the process on 22.22.1, 24.14.0, 24.22.1 and 26.13.1), and the shapes that ended the process in the GLB sanitiser were not in the first set tried there either. A real file holds 0.07 values for each byte, which is some 0.37 million in 5 MiB. Where the line lies depends on what the values are (the numbers of one array cost the heap less than the entries of dictionaries: 2.4 million of them in a file of 4 MB pass, 3.9 million are refused) and on how the collector of the Node version in use behaves close to the limit, so a file near it can go either way.
- **The values a file holds are bounded too: 500 000, plus 4 for each byte of the file, and 4 000 000 at most**, counted in each walk of the objects (`The PDF holds too many values`). A string the walk reads whole (the address of a URI action, the type of an action and the subtype of an annotation) counts 1 for each 64 bytes as well, so a string of megabytes behind thousands of references cannot be read over and over: 60 MiB behind 1 000 `/S` entries, in a file of 67 KB, took a worker the whole `timeout` when those two reads were not counted, and is now refused at its first read (`The PDF holds too many values`, about 0.4 s). **A string of more than 64 KiB is copied out of MuPDF once, as bytes, and nothing more is made of it**: it is not decoded, lower-cased or searched, and it is read as a script address (as a `/Base` it makes every address with no scheme of its own one). Each further copy of a string of 230 MiB (as text, in lower case, without its white space, and again inside the WebAssembly module) is memory that neither limit above sees, and took one thread 1.5 GB for a file of 5 MB; one copy takes about 0.8 GB with the module at its ceiling. No address of a link is that long, so only a file that hides something behind a string of that length loses its action. MuPDF hands each value it is asked for to JavaScript as a wrapper of about 130 bytes of the heap, whatever it holds, and an array of millions of names or numbers is a few kilobytes of a compressed file (29 KB held 10 million, which took 1.1 GB). The densest real files hold 0.07 values for each byte. **Removing the entries of a dictionary is counted too**: MuPDF deletes a key by searching the dictionary, so clearing one of many keys costs more than the keys read (an action of 200 000 keys took 32 s to clear). Each removal counts 1 for each 64 entries the dictionary had, 1 at least, so a dictionary of tens of keys counts as before and one of 200 000 keys is refused after a thousand or so removals, in less than a second (`The PDF holds too many values`). **Taking an annotation off a list is counted the same way**: MuPDF moves every entry after the one it removes, so a list of 300 000 entries to remove followed by 300 000 to keep moved 300 000 entries for each removal (3 s for 300 000 and 40 s for 1 000 000 in a file of 1 MB, with the reads counted as 1 each). Each removal counts 1 for each 4 096 entries after it (0 when none follows: only the read of the entry counts) besides the read (a move costs about 0.025 ns and the read of a value 0.4 us): a page of 30 000 comments, all removed, counts 7 for each (210 000 in all), with a link that stays after each of them the removals add about 125 000 and it passes, and 300 000 dead entries in front of 300 000 kept ones are refused after some 49 000 removals, in about 1 s for the whole file.
- **What the rules decode, and what bounds each decoding.** A decoding is bounded when the size it works on is, or when each read of it is counted. Every read the rules make of a name, a string or a key, through a reference or not, is one of these: the type of an action (`/S`) and the subtype of an annotation (`/Subtype`): a name is at most 4 095 bytes, because MuPDF cuts a longer one when it reads the file and warns (`name is too long`), and a string is copied once as bytes, counted 1 for each 64 bytes, and not decoded over 64 bytes; the address of a URI action and the `/Base` of the catalog: counted the same way, read once for each object number, and not decoded over 64 KiB; the keys of a dictionary, which the walk reads when it lists the entries (and when it clears them): names of at most 4 095 bytes, one value counted for each entry, and the dictionary exists once in the memory of the WebAssembly module, which its ceiling bounds (10 000 keys of 4 KB in a file of 80 KB took 0.3 s); the mark of the rebuild probe: a random string made for each walk, which no file can hold. No rule reads a stream: MuPDF decodes the object streams and the cross-reference streams it loads, inside its own memory (the ceiling above) and in time that only `timeout` bounds (the bullet on time).
- **What a file takes of the process is measured, and the code checks only parts of it.** The code checks, for each thread, 512 MiB of WebAssembly memory at the most and sets a 256 MB heap limit (`resourceLimits`); Node applies the heap limit and does not guarantee it (see the heap bullet above). Measured with 1 and with 4 threads (Node 26.13.1, a machine shared with other work, so run to run the figures moved by about 10%), on the worst files built for this (a file of 6 MB with 497 483 objects, hostile object streams with 0 to 5 MB of random bytes added to raise the size, a string of 150 to 250 MiB as the address of a URI action or as the `/Base` of the catalog, refused files included) and on large files that pass (a plain file of 105 MB, a scan of 2 000 pages in 106 MB, scans of 60 000 pages in 41 to 49 MB, 110 000 annotations): **one thread peaked at 1.03 GiB of the memory of the process (1 056 MiB, for the plain file of 105.5 MB, the largest that passes) and four at once at 3.6 GiB (3 671 MiB, for four refused files of 79 MB with 180 002 objects)**; another series, with other files and a busier machine, found 4.05 GB for four at once. Each figure includes the 50 MB of the process before the first call. The refused files are not cheap: the memory is taken before the refusal. **Put the budget of the process at 4.5 GiB when four re-encodes can run at once**, put a memory limit (a container or cgroup limit) around the process that re-encodes, and rate limit your uploads. Those figures are measurements, not bounds the code can promise.
- **Time is bounded by `timeout` and `maxWaiting` only, and a small file can use all of `timeout`.** Most files tried finished or were refused within a few seconds, but MuPDF reads a whole object stream again for each table entry that names it and is not in its list, so the time is the number of such entries times the number of objects in the stream, and the file passes every counter above. **This change makes each such entry cost about 1.8 times what it cost**: the walk reads an entry that answers null three times (twice in the load pass described below, once in the walk), where it read it once before. Measured with one object stream of 20 000 empty dictionaries (a file of 100 KB that declares about 20 000 objects), on a machine shared with other work (load average near 19, so every figure is inflated), with a `timeout` of 120 s: 250 such entries took 4.6 to 5.3 s before this change and 8.3 to 9.3 s now, 500 took 9.1 s and 17.0 s, and 1 000 took 29 s and 33.5 s, which is over the default `timeout` of 30 s, so four such files at once hold all four threads until it fires. The reading of the stream again is in MuPDF, and a file that does it could use the whole `timeout` before this change too. For files from a source you do not trust, pass a lower `timeout` (10 000, for example) as well as rate limiting the uploads.
- A damaged file is rebuilt by MuPDF as far as it can, and its warnings go to standard error. **MuPDF rebuilds the table when it reads an object whose offset is wrong, and the rebuild reads every object from the file again, so whatever a walk had removed before it would be back.** The walk reads every object once before any rule runs (the load pass, below), so that rebuild comes inside the load pass, where nothing has been removed yet: 34 shapes of damaged files were tried (a wrong offset for each object of a classic table and of a table in a stream, for the object stream, an object stream cut short, an object that only the rebuild finds, a second definition of an object after the end of the file), and every one was rebuilt inside the load pass and came out clean after one walk. **As a safeguard the walk plants a mark in the catalog before it starts** (a random key with a random string, which is in memory only and which a rebuild loses) and looks for it when it ends: a mark that is gone means a rebuild, and the walk runs again, **once**, over the document as MuPDF holds it then. So every file that is rebuilt in the load pass pays a second walk, and no file is known to need it: no content spec can tell one walk from two (none of the 34 files gives another result with one), and only call counts and a simulated second rebuild pin the safeguard. A file that is rebuilt again during the second walk is refused (`The PDF was rebuilt again while it was cleaned`). MuPDF 1.28.6 repairs a document once at most (ten shapes of damage were tried), so no file measured reaches that refusal; a spec reaches it by simulating the second rebuild. An object stream that MuPDF cannot load to its end answers null to the first read of an object it kept before the broken one, and the object to the second, and so does every read made through a reference to such an object (the type of an action, the subtype of an annotation, a list of annotations, an address, the names of the catalog): a rule that reads null does nothing, and an annotation read as null was taken for no dictionary and taken off its list. **The walk therefore reads every object of the table once, before any rule runs (the load pass), and reads once more each entry that answered null**, so that the rules are answered from what the document holds. A file that is rebuilt costs a second walk, and the load pass adds a read of each object to each walk: a damaged file of 954 KB (36 pages, 2 667 objects, one wrong offset) took 68 ms against 34 to 36 ms intact (62 to 63 ms before the load pass was added); on 68 real files (5.3 MB in all) the load pass added about 5% (336 ms became 354 ms); a file that is not rebuilt is walked once. The limits above are checked in each walk. The file is read as MuPDF reads it, so for a file you do not trust do not rely on `strip` alone: convert it in a sandbox.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | PDF file, rewritten in place. |
| options.strip | `IPdfStripOptions` | What to remove, see the table. |
| options.timeout | number (default `30000`) | Milliseconds the work on one file may take, from the start of its thread. Whole number from 1 to 2147483647. |
| options.maxWaiting | number (default `100`) | Calls that may wait for a turn in this process: a call that finds this many waiting is refused. Whole number of at least 1. |
| options.linkSchemes | `string[]` (default `['http', 'https', 'mailto']`) | The schemes an address of a URI action may have to stay, lower case, without the colon (letters first, then letters, digits, `+`, `.` or `-`). An empty list removes every address. |

**Returns:** `Promise<string>` — `filePath`.

**Throws:**

- `TypeError` — an unknown key or a value that is not a boolean, before the file is read: `Unknown key in strip: <key>`, `Unknown key in reEncode: <key>`, `Invalid strip.<key>: expected a boolean`, `Invalid <strip or reEncode>: expected an object`, `Invalid reEncode.timeout: expected a whole number from 1 to 2147483647`, `Invalid reEncode.maxWaiting: expected a whole number from 1 to 9007199254740991`, `Invalid reEncode.linkSchemes: expected a list of schemes in lower case, such as "https"` (a list with a hole, such as `new Array(3)` or `['https', , 'http']`, is refused as well).
- `Error('Too many PDF files are waiting to be re-encoded')` when `maxWaiting` calls already wait.
- `Error('The PDF is password protected')`, `Error('The PDF has no pages')`, `Error('The PDF declares too many objects')`, `Error('The PDF needs too much memory')` (also for a plain file of about 106 MB or more, and from some 60 to 80 MB for one with tens of thousands of objects), `Error('The PDF holds too many values')`, `Error('The PDF was rebuilt again while it was cleaned')`, `Error('The worker needs more memory than it may take')`, `Error('The memory limit of the PDF re-encode cannot be set: WebAssembly.Memory.prototype.grow is read only')`, `Error('The worker gave no result in <timeout> ms')`, or the error of MuPDF for a file it cannot read, of `fs`, or of a missing `mupdf`. The file is left as it was when it is refused or the rewrite fails; only a write that fails part way (a full disk) can leave it partly written.

## GLB sanitiser

A GLB is a container for a glTF 3D model. An uploaded GLB is hostile input in several ways that an image re-encode never meets: the JSON can point at files on your server or at remote URLs, a few bytes of header can claim a texture of 100 000 by 100 000 pixels, a few kilobytes of accessors can claim a billion triangles, compressed geometry can claim a gigantic decoded size, and `extras` and unknown extensions carry data nobody checked. `sanitiseGlb` rejects those files and, for the rest, writes a **fresh** GLB built from what the model really contains.

The stages run in this order and the first stage that finds a problem ends the run (so a hostile file is refused cheaply, before anything is decoded):

1. **Container** (`checkGlbContainer`): size, `glTF` magic, version 2, declared length against the real length, one JSON chunk then at most one BIN chunk ending at the end of the file.
2. **JSON**: the JSON chunk is strict UTF-8 holding one JSON object, with arrays and objects nested no deeper than 64 levels (the root object is level 1, so 64 levels pass and 65 are refused as `JSON_INVALID`). The depth is measured on the text, with no recursion, before the text is parsed: the Khronos validator recurses on nested arrays, and a chunk 40 kilobytes long nested 20 000 deep overflows its stack outside any `try`, which ends the host process. Real glTF stays under 10 levels; `extras` and extension data are the deepest parts. No number in the JSON may be outside the range of a double: `1e400` (or a `1` followed by 400 zeros) parses as `Infinity`, which the validator cannot read (it throws `Infinity.toInt()` outside any `try`, which also ends the host process), so such a chunk is refused as `JSON_INVALID` before any later stage sees it. The check covers the whole JSON, `extras` included, because the validator reads many fields as indices and the check does not list them: a file with `1e400` inside an `extras` object was accepted before this check and is refused now (a number that is finite, however big, is not). The text is also scanned, the same way and before it is parsed, for the number of arrays and objects in it (every `[` and `{` outside a string): a chunk with more than `maxJsonObjects` (100 000 by default) is refused as `LIMIT_EXCEEDED` with `limit: 'maxJsonObjects'`. The validator and glTF Transform build an object of their own for every item of the JSON, so the heap grows with that count and not with the size of the chunk (a flat list of 1 390 000 empty items fits in 4 MiB). The widest file measured for this (10 000 nodes, 1000 meshes, 5000 accessors and 500 materials, 1.1 MB) holds 37 512 (24 004 objects and 13 508 arrays), so the default is about 2.7 times that.
3. **Policy** (the policy fields below): every size, offset and index that the limits and the reader depend on is a non-negative integer when it is present (`count`, `byteOffset`, `byteLength` and `byteStride` of accessors, sparse accessors, buffers, buffer views and `EXT_meshopt_compression`; `mesh` of a node; `bufferView` of an image; `buffer` of a buffer view; `mode`, `indices` and `POSITION` of a primitive), so a string such as `"100000"`, a fraction, `null` or an array is refused as `JSON_INVALID` before anything allocates for it; no `uri` on any buffer or image (`data:` URIs included), only allowed extensions (`KHR_interactivity` is refused whatever the list says; an entry of `extensionsUsed` or `extensionsRequired` that is not a string is refused as `EXTENSION_NOT_ALLOWED`, it never throws), limits on triangles, vertices, accessors (sparse `count` included) and the bytes they take together, meshes, nodes, the depth of the node hierarchy (`maxNodeDepth`: the nodes on the longest chain from a node down through `children`, 256 by default; a hierarchy with a loop has no depth and is refused as `VALIDATOR_ERROR`, the code of the validator's own `NODE_LOOP`, whatever the limit: message "nodes[3] is part of a node loop (NODE_LOOP)", pointer `/nodes/3`), materials, textures, animations, scenes (`maxScenes`, 32 by default), buffer bytes and image bytes, and the size of every texture, read **from the image header** before anything decodes it. The depth is computed with an explicit stack, in time linear in nodes plus edges (and not at all for a file that is already over `maxNodes`), before the validator and the reader see the file, because the validator recurses once per level and its time grows with the depth: in the worker thread a chain of 5000 nodes, well inside `maxNodes`, took about 3 s and one of 9000 about 10 s (on the main thread, before the sanitiser ran in a thread, a chain of about 7000 overflowed the stack outside any `try` and ended the process). A loop is refused here as well, and not left to the validator, because no depth measured on a file with a loop bounds the validator's walk: it follows `children` from a scene root with a visited set, so its recursion is as deep as the longest path it finds through the loops, and a measure that skips the edges that close a loop under-counts that path (90 nodes in a row, each with a side chain of 100 nodes that ends at the node above it, are 9090 nodes and a depth of 190 with the loop edges skipped, and overflow the validator's stack when the scene lists the last of the 90). A scene whose `nodes` list names the same node twice is refused as `VALIDATOR_ERROR` with a pointer such as `/scenes/0/nodes/1` ("scenes[0].nodes[1] repeats an earlier entry (DUPLICATE_ELEMENTS)"): the validator reports it too, but it walks everything below the node again for every entry, so a root of 10 000 nodes listed 20 000 times (119 KB of JSON, inside every default limit) kept the event loop busy for about 9 seconds. That is with the limit of 20 000 messages that stage 4 asks for; the validator stopped after 22 ms when its limit was 100 messages, because every repeat is one message. This check is what keeps the larger limit affordable, and it is not optional. The file is refused from the JSON alone, before the validator, and the answer for a caller is the same one it had. The same node as the root of several scenes, and a node that several scene roots have as a child, are not repeats of this kind and are not checked here (see Mind the load under `sanitiseGlb`). The image format is taken from the magic number, not from the claimed `mimeType`.
4. **Khronos glTF Validator** (`gltf-validator`): any error rejects. Warnings never do. The validator is asked for at most 20 000 messages of any severity, and errors share that list with warnings, so a report that reaches the limit proves nothing: an error may sit in the part the validator skipped. Such a file is validated a second time with the kinds of message that filled the first list ignored, and an error behind them still shows. Real files can reach the limit with one kind of message and nothing wrong: a skinned mesh with a joint index at zero weight gives a warning for each vertex component (`ACCESSOR_JOINTS_USED_ZERO_WEIGHT`), and 10 000 empty unused nodes give 20 000 infos; both are read to their end and pass. A file whose second report still reaches 20 000 messages, counting only the kinds the first list did not hold (in whatever mix of kinds), is refused as `VALIDATOR_ERROR` ("the glTF Validator stopped at 20000 issues and did not check the whole file"). The second run needs a `gltf-validator` that supports the `ignoredIssues` option; one that does not ignores it and only refuses more files, never fewer. The messages of a hostile file cost at most two validator runs of about 0.3 s each; what its walk of a file with many scenes or skins costs is another matter (see Mind the load under `sanitiseGlb`).
5. **Rewrite** through glTF Transform: `EXT_meshopt_compression` data is decoded (bad data rejects) and written compressed again; every `extras` is dropped, `asset.extras` included (`asset.copyright` is kept, it is the attribution of the model), and so is every JSON value that could come back through `extras.targetNames` of a mesh: the reader names a morph target from that list and the writer writes the list again from the names, so a target name that is not a string (an object, an array, a number) is replaced by the index of the target, while a string name is kept like every other name; unknown extensions and unused data are dropped; PNG, JPEG and WebP textures are decoded and re-encoded with `sharp`, which drops EXIF, XMP, the ICC profile and any bytes hidden after the image data; the model is written as one embedded buffer. Names, the scene graph, solid-colour textures and empty nodes are kept. A step of the write that fails (the glTF writer, or the meshopt encoder, which asserts on a `TRIANGLES` primitive whose index count is not a multiple of 3 and which the validator only warns about) refuses the file as `REWRITE_FAILED`: a hostile file never throws out of this stage either.
6. **Output size**: the new file is no bigger than `maxOutputBytes` (twice `maxBytes` when not given), else the file is refused as `LIMIT_EXCEEDED` with `limit: 'maxOutputBytes'`, before the next stage reads it once more.
7. **Output check**: the new file goes through the validator (the same function: the same message limit, the same second run, the same refusal of a report that is still cut short) and the decoder once more.

**Where the stages run.** All seven run in a worker thread that each call starts and ends, the way `reEncodePdf` runs MuPDF: the event loop stays free, a file that needs more than 256 MB of the heap of JavaScript or more than `timeout` (30 000 ms by default) is refused as `OUT_OF_MEMORY` or `TIMEOUT` instead of taking the process with it (see Mind the load for what the heap limit does and does not guarantee), and what the thread allocated goes with the thread. At most four threads run at once in a process (one per core on a smaller machine), further calls wait, and a call that finds `maxWaiting` (100) calls already waiting throws the busy error. The policy and the type of the input are checked before any thread starts, in the caller's thread. See [Mind the load](#sanitiseglb) under `sanitiseGlb` for the figures. Under the Node permission model the thread needs `--allow-worker`. **Bundlers:** `sanitiseGlb`, `sanitiseGlbFile` and `reEncodePdf` start worker files (`private/glb/sanitiseGlbWorker.mjs`, `private/pdf/rewritePdfWorker.mjs`) that are resolved from the location of their own module at call time. Keep `@axiumine/koa-utils` in `node_modules` (mark it external in esbuild, rollup or ncc): a single-file bundle has no such file, and the call throws an `Error` with the code `MODULE_NOT_FOUND` (`sanitiseGlbFile` then deletes the upload, `reEncodePdf` leaves the file as it was, and `uploadTempPdf` deletes it and throws `Error('Error storing pdf')`).

KTX2 textures (`KHR_texture_basisu`) cannot be decoded here: their header and level index are checked against the limits and the bytes are passed through. The header must describe a plain 2D image, which is all `KHR_texture_basisu` allows: `pixelDepth` 0, `layerCount` 0 or 1 and `faceCount` 1. Anything else (depth, array layers, cube faces) is `IMAGE_UNREADABLE`, because `maxTextureSide` and `maxTexturePixels` read the width and the height only and a header that adds depth, layers or faces would claim a texture far over them. `levelCount` must be 1 to 32 (the KTX 2.0 specification allows 0 only for formats that are not block-compressed, and Basis Universal is block-compressed). The byte ranges the header names (data format descriptor, key/value data, supercompression global data) and every level must end inside the image. A level must not declare more `uncompressedByteLength`, the size a viewer inflates it to and sizes its buffer from, than its texels can hold; the bound follows what the specification says the field holds: with no supercompression it must equal `byteLength`, so `byteLength` is the bound; with BasisLZ it must be 0; with Zstandard, ZLIB or any other scheme the specification fixes only the layout of the texels, so the bound is 32 bytes (the largest texel of any `vkFormat`) for every texel of the level, a side of a level being the width or height of the header halved once per level, rounded down, never under 1. A header that declares more is `IMAGE_UNREADABLE`, and a well-formed file keeps passing. The bound for Zstandard and ZLIB is loose on purpose (a UASTC texel takes 1 byte, an ETC1S texel half a byte): it refuses an absurd declaration such as 2^63, not a generous one.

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

// storeUploadAsTemp caps uploads at 5 MiB unless told otherwise: pass the GLB limit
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
export async function sanitiseGlb(input: Uint8Array, options: ISanitiseGlbOptions = {}): Promise<IGlbSanitiseResult>
```

Runs the stages above on the bytes of one GLB, in a worker thread. The function works on a private copy of `input`, made when it is called and before the call waits for a turn, so a `Buffer`, a view into a bigger buffer, or an array the caller changes during the call are all safe, and the array stays usable. A call that waits holds that copy. `ISanitiseGlbOptions` is `Partial<IGlbPolicy> & IGlbCallOptions` and both types are exported from `@axiumine/koa-utils/files/sanitiseGlb`.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| input | `Uint8Array` | The whole GLB file. A Node `Buffer` is a `Uint8Array`. |
| options | `ISanitiseGlbOptions` | Limits, texture quality and extension list (see the table below; every field has a safe default in `GLB_POLICY_DEFAULTS`), and the two options of the call, `timeout` and `maxWaiting`. |

The options of the call are not members of the policy (the policy goes to the thread, and the names of its limits are what a refused file reports):

| Option | Default | Meaning |
|---|---|---|
| timeout | 30 000 | Milliseconds the work on one file may take, counted from the start of its thread: the time spent waiting for a turn is not counted. A whole number from 1 to 2 147 483 647. A thread still busy then is ended and the file is refused as `TIMEOUT`. It is the only bound on time: a small file can use all of it, so pass a lower `timeout` for a source you do not trust. |
| maxWaiting | 100 | Calls that may wait for a turn. A call that finds this many waiting throws the busy error at once and its file is not looked at. A whole number from 1. |

**Returns:** `Promise<IGlbSanitiseResult>`:

- `{ accepted: true, glb, reasons: [], stats }` — `glb` is the freshly written file.
- `{ accepted: false, reasons, stats }` — `reasons` is never empty and holds at most 20 entries.

Each reason is `{ code, message, pointer?, limit? }`. `code` is one of `GLB_REJECT_CODES` and is the part to match on; `message` is English text for a log and may change in a patch release. `pointer` is a JSON pointer such as `/images/0/uri`. `limit` is set for `LIMIT_EXCEEDED` and names the policy field that was hit. `stats` holds `inputBytes`, `outputBytes` (`0` when rejected), `nodes`, `meshes`, `materials`, `textures`, `animations`, `accessors`, `triangles`, `vertices`, `bufferBytes`, `maxTextureSide` and `texturesReencoded`; a count is `0` for a stage the file never reached.

**Throws:** on misuse, on a full line and on a fault of the thread, never on a hostile file. `TypeError('sanitiseGlb: input must be a Uint8Array or a Buffer')` for any other input type; `TypeError` for an unknown option name or an invalid value (a limit must be a positive integer, `textureQuality` an integer from 1 to 100, `allowedExtensions` an array, `timeout` and `maxWaiting` whole numbers); `RangeError` for an extension name the sanitiser cannot rewrite. Options are checked before the input, and before any thread starts. `Error('Too many GLB files are waiting to be sanitised')` when `maxWaiting` calls already wait: the file was not looked at, the error is about the load on this process and not about the file, and a caller answers it with a busy answer (the line is its own, not the one of `reEncodePdf` or of the images). The error of the thread when it is neither of the two limits above (a bug, not a property of the file), and `Error` when the thread ends without a result. With `maxNodeDepth` and `maxNodes` raised far past the defaults, a node chain that overflows the stack of the validator (40 000 levels did) is refused as `VALIDATOR_FAILED` ("the glTF Validator ran out of stack on the file"), not thrown: the error is recognised by its message, `Stack Overflow`, and by the Dart exception it carries, and any other error of the thread still throws.

**Output size.** The file that comes in is bounded by `maxBytes` and the sanitised one by `maxOutputBytes`, twice `maxBytes` when it is not given (64 MiB by default). The writer copies every accessor by itself, also when several accessors share the same bytes, so a small file can give a sanitised one many times its size: a test file of 27 KB, with one POSITION accessor and 30 morph targets whose accessors share one buffer view, came out at 750 KB, and a 1.3 MiB file with one 87 000 vertex accessor and 120 morph targets on the same buffer view gave a 120 MiB result before the limit existed. A result over `maxOutputBytes` is refused as `LIMIT_EXCEEDED` with `limit: 'maxOutputBytes'` (the check runs right after the write, before the output is read once more), and `sanitiseGlbFile` then deletes the stored file as it does for every refusal, so the stored file is never replaced by a result that was refused. The check runs after the write, so it bounds what is stored or served and not the memory the write took: that is bounded by `maxAccessorBytes`, the image limits and the heap limit of the thread. Lower `maxAccessorBytes` for your own files if you need to, not far below the decoded size of the geometry you accept: decoded meshopt data is bigger than the file.

How much a file that is not hostile grows (measured with the sanitiser of this release, input to output): geometry alone, also meshopt-compressed, 1.00; a 9.2 MB file with 499 900 triangles, 999 900 vertices and sixteen 2048 by 2048 JPEG textures 1.10; one JPEG texture saved at quality 30, 50, 75 and 90, written again at 90, 1.79, 1.69, 1.36 and 0.91; WebP at quality 30, 50, 75 and 90, 2.06, 1.56, 1.22 and 0.97 (lossless WebP 0.33); the PNG of a photograph 1.01; a palette PNG of a photograph, 1.19; a flat four-colour palette PNG of 1024 by 1024, 5.4 (5 KB to 28 KB, because the output is not a palette). Twice `maxBytes` therefore holds for a model that is mostly geometry, and for textures saved at a lower quality than 90. A file that is almost all palette PNG or lossy textures of a quality under 50, and near the 32 MiB input limit, can pass the input limit and fail the output one: raise `maxOutputBytes` for such files. A file that is refused for it says so by name.

**Mind the load.** The sanitiser runs in a worker thread (see Where the stages run), so the work is limited by the thread and by the line, and the thread limits the memory of the heap of JavaScript, not the memory of the accessor data and of the images, which the policy limits. What is measured (Node 26.13.1 on a busy 32-core host, load average 7 to 12, one run each, so an order of magnitude and not a promise):

- Cost of a thread: a call on a 1.4 KB file took about 70 to 80 ms (median 73 ms over 15 calls), and four calls at once added about 21 MB of resident memory per thread. The same file took about 1 ms (median of 15, warm) in the main thread before: the thread is a fixed price of tens of milliseconds for every file, small ones included, and a route that sanitises many tiny files pays it each time.
- The heap limit is 256 MB. A heavy file under the default limits does not need it: the 9.2 MB file named under Output size (499 900 triangles, 999 900 vertices, 16 textures of 2048 by 2048 that use the whole pixel limit) was accepted in 0.7 s, and still accepted with the heap lowered to 32 MB, because the accessor data and the images are not on the heap of JavaScript. A file that is wide instead of heavy needs more: 10 000 nodes, 1000 meshes, 5000 accessors and 500 materials (1.1 MB) was accepted at 64 MB and refused at 48 MB. 256 MB is four times that, and was kept.
- **The heap limit of the thread is not a guarantee, and on Node 24 it missed two shapes that a 4 MiB file can hold.** Before the two counts below existed, a JSON chunk that is one flat list of 1 390 000 empty texture `samplers` (4.17 MB) and 500 scenes that name the same root of 10 000 nodes (86 KB) were run in the thread with the limit at 256 MB, one run for each Node version:

  | Node | 1 390 000 samplers | 500 scenes over one root | 3000 scenes over one root |
  |---|---|---|---|
  | 22.22.1 | `OUT_OF_MEMORY` (0.9 s) | `OUT_OF_MEMORY` (1.1 s) | `OUT_OF_MEMORY` (1.1 s) |
  | 24.11.1 | process ended | process ended | `OUT_OF_MEMORY` (1.3 s) |
  | 24.12.0 | process ended | `OUT_OF_MEMORY` (1.2 s) | `OUT_OF_MEMORY` (1.0 s) |
  | 24.14.0 | process ended | process ended | `OUT_OF_MEMORY` (1.2 s) |
  | 24.18.0 | process ended | `OUT_OF_MEMORY` (1.3 s) | `OUT_OF_MEMORY` (1.0 s) |
  | 24.21.0 | process ended | `OUT_OF_MEMORY` (1.3 s) | process ended |
  | 24.22.1 | process ended | process ended | `OUT_OF_MEMORY` (0.9 s) |
  | 26.13.0 | `OUT_OF_MEMORY` (0.9 s) | `OUT_OF_MEMORY` (1.3 s) | `OUT_OF_MEMORY` (1.2 s) |
  | 26.13.1 | `OUT_OF_MEMORY` (0.8 s) | `OUT_OF_MEMORY` (1.3 s) | `OUT_OF_MEMORY` (1.3 s) |

  "Process ended" is V8's `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`, exit code 134, with nothing in the process able to catch it. The same list of samplers was also run as a list of scenes, skins, cameras, buffer views, buffers, animation channels and animation samplers (and of primitives): all of them ended the process on 24.14.0 and 24.22.1 except the primitives on 24.22.1, and Node 26.13.1 refused each. **Version 11.0.0 accepted the samplers and the 500 scenes on the main thread without an abort (about 2.7 s and 1.7 GiB, and 2.4 s and 1.9 GiB), so for a host on Node 24 moving the work into the thread was a regression for those two shapes**, and this release closes it with the counts, not with the thread. The cause: when the heap of a thread reaches its limit, Node's callback runs (`NODE_DEBUG_NATIVE=DIAGNOSTICS` prints that it did) and ends the thread, and on the V8 of Node 24 (13.6) the thread is not stopped before V8 fails the allocation and ends the process; on Node 22 (V8 12.4) and Node 26 (V8 14.6) the ending wins for these shapes. **No value of the limit was a guarantee**, and the result did not follow the value in any order. Measured with the two counts raised, five runs for each value (64, 128, 192, 256 and 384 MB): the samplers ended the process in 5, 0, 3, 5 and 5 runs on Node 24.14.0 and in 4, 0, 3, 5 and 5 runs on 24.22.1 (refused as `OUT_OF_MEMORY` in the others), the 500 scenes in 0, 0, 0, 4 and 0 runs on 24.14.0 and in 0, 0, 0, 5 and 0 runs on 24.22.1 (so 256 MB, the value in use, was the one that failed), and Node 26.13.1 refused both in every run at every value. **No Node version is safe from a single allocation that is large enough**: a worker with the same 256 MB limit that parses a text of 6 million `{}` with `JSON.parse` ended the process on Node 22.22.1, 24.14.0, 24.22.1 and 26.13.1 alike, so the thread bounds what its callback can catch and nothing more.
- **Two counts stop the shapes found, before the heap is used.** `maxJsonObjects` (100 000: every `[` and `{` outside a string in the JSON chunk, counted on the text before it is parsed) and `maxScenes` (32: the length of `scenes`, counted with the other collections). Measured on Node 24.14.0, 24.22.1 and 26.13.1, with the file in the thread: a flat list of 1 390 000 empty items of each of `samplers`, `scenes`, `skins`, `cameras`, `bufferViews`, `buffers`, animation `channels`, animation `samplers`, the primitives of a mesh, and of an `extras` list is refused as `LIMIT_EXCEEDED` (`maxJsonObjects`) after 0.14 to 0.18 s on a quiet host (one run each); 50, 100, 500 and 3000 scenes over a root of 10 000 nodes, and 1000 scenes over a root of 1000, are refused as `LIMIT_EXCEEDED` (`maxScenes`) after 0.07 to 0.10 s. At a load average of 80 five runs each of the samplers and of 500 scenes, on Node 22.22.1, 24.14.0, 24.22.1 and 26.13.1, took 0.35 to 0.95 s and 0.2 to 0.6 s. Just inside the counts, on all three Node versions and with no abort: 99 990 empty samplers (accepted, 0.75 to 0.85 s), 32 scenes over a root of 10 000 nodes (accepted, 0.4 s), and 99 990 empty skins, cameras, buffer views, animation channels, primitives and morph targets (refused by the validator as `VALIDATOR_ERROR` in 0.17 to 0.36 s, because an empty item of those kinds is invalid). The defaults leave room: the widest legitimate file measured (10 000 nodes, 1000 meshes, 5000 accessors, 500 materials, 1.1 MB) holds 37 512 arrays and objects, the heaviest one (9.2 MB, 16 textures) 218, and a typical file has one scene. The heap of the thread was measured at about 1.9 KB for an empty scene and 1.5 MB for a scene that shares a root of 10 000 nodes, so 32 scenes are about 50 MB of the 256. **Both are breaking**: a file that 11.0.0 accepted with more than 100 000 arrays and objects in its JSON, or with more than 32 scenes, is refused now as `LIMIT_EXCEEDED`; raise the limit per call if the product needs it, knowing what the counts are for. **A host on Node 24 that takes GLB uploads from a source it does not trust** keeps `maxJsonObjects`, `maxScenes` and `maxJsonBytes` at their defaults or lower, rate limits the uploads, bounds the memory of the process from outside (a container or cgroup limit) and is ready for the process to end and restart, because the heap limit is a bound only where the callback wins. Node 26 is no exception to the last point (see the probe above). **The counts do not bound the items of an index list** (`skins[].joints`, `scenes[].nodes`, `children`), which hold no object for an item: 84 skins that each list the same 10 000 joints over 10 000 nodes (4.2 MB, 10 176 objects and arrays, far inside both counts) fill the 256 MB heap of the thread and are refused as `OUT_OF_MEMORY` on Node 24.14.0, 24.22.1 and 26.13.1 (3 runs each, no abort), and the same shape with 40 skins (2.0 MB) was accepted (4.2 s on a busy host). Only `maxJsonBytes` and the heap limit bound such a list. What was measured is the list above and that shape: a shape that allocates much with fewer items was not looked for.
- The policy still counts only what its fields name: every other collection (skins, cameras, texture samplers, buffer views, the primitives of a mesh, animation samplers and channels) is bounded together by `maxJsonObjects` (100 000 arrays and objects in all) and by the 4 MiB JSON limit, and the work of the validator and of glTF Transform grows with products of such counts inside every default limit. Four shapes were measured on the main thread, and are not a closed list: (1) scenes that name the same node: the validator walks everything below every scene root, and the time of glTF Transform grows with the square of the number of scenes that name the same node (10 000 scenes that all name node 0, 140 KB, took about 2 s, 20 000 (280 KB) 9 to 13 s and 40 000 (560 KB) 46 to 69 s, nearly all of it in glTF Transform); scenes that each have a node of their own are cheap, so it is the sharing and not the number of scenes that costs; (2) scene roots that share a child: the validator refuses a node with two parents (`NODE_PARENT_OVERRIDE`) only after it has walked everything below the node once for every root that reaches it (5000 roots over one node with 4900 leaves below it, 163 KB, 1.2 to 1.6 s, and the same roots listed by 20 scenes, 617 KB, 23 to 29 s); (3) skins: the work for the joints of a skin grows with the depth of the hierarchy (1000 skins of 255 joints over a chain of 256 nodes, 930 KB, about 3.9 s); (4) objects that share the data of a big accessor: the validator reads it again for every primitive, animation sampler or skin that uses it (400 animation samplers over one input accessor of 1 000 000 elements, 10 KB of JSON, about 3.4 s; 2000 skins over one inverse bind matrix accessor of 100 000 matrices, 78 KB, about 5.9 s, each in step with the number of objects). The primitives of a mesh that no node uses are counted now (a mesh no node instances counts once in `maxTriangles` and `maxVertices`): 2000 primitives of such a mesh over one index accessor of 1 000 000 elements were free and took about 5.3 s, and 2 of them are refused. None of these four shapes was run again in the thread. What the thread changes is where they end: at the heap limit or at `timeout`, and the heap limit is not a guarantee on any Node version (see the first bullets of this list), so for these shapes an abort of the process was not ruled out on any version. The end is a refusal at the limit, so a call of such a file holds a place for up to `timeout`, and four of them hold every place. A source you do not trust gets a lower `timeout` (and a lower `maxJsonBytes`, which is the only limit on these collections), and the number of concurrent calls and the upload rate stay the caller's to bound as well: a full line throws the busy error for everybody behind it. A scene that lists the same node twice is refused before the validator (see stage 3); that check is not optional, because the validator is asked for 20 000 messages.
- Time is the one thing the thread bounds only by `timeout`: a file that is slow and small uses all of it. A host under load can make a file that is fine take longer than the `timeout`, and it is refused as `TIMEOUT` then; the same file can pass on a quieter host.

### `sanitiseGlbFile`

**Import:** `import { sanitiseGlbFile } from '@axiumine/koa-utils/files/sanitiseGlbFile'`

**Signature:**
```ts
export async function sanitiseGlbFile(filePath: string, options: ISanitiseGlbOptions = {}): Promise<IGlbSanitiseResult>
```

`sanitiseGlb` on a stored upload. A file bigger than `maxBytes` is refused from its size, before one byte is read. The call takes one place of the line of `sanitiseGlb` (four threads at once, `maxWaiting` waiting: the same line, one place for the read and the work together), and reads the file inside its turn, so a call that waits holds no bytes.

- accepted: the sanitised bytes replace the file at `filePath`, so the path stays valid for `moveTempFile`.
- rejected: the file is deleted, like the extension and MIME validators do. That holds for a file refused for its work (`OUT_OF_MEMORY`, `TIMEOUT`) and for one over `maxOutputBytes`: the stored file is never replaced by a result that was refused.
- an error while sanitising, or while writing the sanitised bytes (a full disk, `ENOSPC`): the file is deleted too, as well as `rm` can (an error of that `rm` is swallowed), and the original error is thrown again. The write truncates the file before it writes, so a failed write would leave a cut-off GLB, and a file whose sanitising threw was never judged.
- a full line (`maxWaiting` calls already wait): the file is deleted too, before it is read, and `Error('Too many GLB files are waiting to be sanitised')` is thrown. The upload was not looked at and is not left on disk, as `uploadTempPdf` does for a full line of PDF files; the caller answers with a busy answer and the user sends the file again.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| filePath | string | The temp file `storeUploadAsTemp` wrote. Must be a path the caller owns, not request data. |
| options | `ISanitiseGlbOptions` | As for `sanitiseGlb`, `timeout` and `maxWaiting` included. |

**Returns:** `Promise<IGlbSanitiseResult>`, as for `sanitiseGlb`.

**Throws:** the same misuse errors as `sanitiseGlb` (before the file is touched); the error of `fs` when the file cannot be stat-ed or read (the file is then left where it is); the error of `fs` when the sanitised bytes cannot be written, and any error thrown out of the sanitiser (the busy error, and a fault of the thread; none is expected on a hostile file), in all those cases after the file was deleted. The size and load notes of `sanitiseGlb` apply: the result replaces the file only when it is within `maxOutputBytes`.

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
| maxBytes | 32 MiB | the whole file that comes in; the sanitised file is bounded by `maxOutputBytes` (see Output size) |
| maxOutputBytes | twice the value of `maxBytes` (64 MiB) | the sanitised file, checked after the write; over it the file is refused as `LIMIT_EXCEEDED` |
| maxJsonBytes | 4 MiB | the JSON chunk, judged from its declared length |
| maxJsonObjects | 100 000 | arrays and objects in the JSON chunk, at any depth and in `extras` too: every `[` and `{` outside a string, counted on the text before it is parsed. It bounds how many objects and arrays the parse builds, whatever its collections are called, which the byte limit does not (three bytes of `{},` are about 600 bytes of heap once the validator has read them). It does not bound the items of a list of numbers (`skins[].joints`, `scenes[].nodes`, `children`): they are bounded only by `maxJsonBytes` and by the heap limit of the thread (84 skins that each list the same 10 000 joints, 4.2 MB and 10 176 objects, fill the 256 MB heap and are refused as `OUT_OF_MEMORY`, with no abort on Node 24.14.0, 24.22.1 and 26.13.1, 3 runs each) |
| maxBufferBytes | 128 MiB | declared buffer bytes plus the decoded size of every meshopt view |
| maxTriangles | 500 000 | counted once for every node that instances the mesh, and once for every mesh that no node instances |
| maxVertices | 1 000 000 | counted once for every node that instances the mesh, and once for every mesh that no node instances |
| maxAccessors | 5000 | number of accessors |
| maxAccessorElements | 2 000 000 | `count` of the biggest single accessor |
| maxSparseElements | 100 000 | sum of every `sparse.count` |
| maxAccessorBytes | the value of `maxBufferBytes` (128 MiB) | sum over all accessors of `count` times the bytes of one element, sparse accessors and accessors without a buffer view included |
| maxMeshes | 1000 | number of meshes |
| maxNodes | 10 000 | number of nodes |
| maxScenes | 32 | number of scenes: scenes that name the same nodes are walked once each, so the work and the heap grow with their number |
| maxNodeDepth | 256 | depth of the node hierarchy: nodes on the longest chain from a node down through `children`, 1 when no node has a child; a loop is refused whatever the value, as `VALIDATOR_ERROR` and not as a limit. Any positive integer is accepted, but a high value brings back what the limit prevents: the validator (`gltf-validator` 2.0.0-dev.3.10) recurses once per level and its time grows with the depth (in the worker thread a chain of 5000 levels took about 3 s and one of 9000 about 10 s, and a call longer than `timeout` is refused as `TIMEOUT`), and one of 40 000 levels, with `maxNodes` raised as well, overflowed the stack of the validator and was refused as `VALIDATOR_FAILED` after 1.0 to 4.0 s (six runs each at a load average of 80: 1.2 to 1.7 s on Node 22.22.1, 1.0 to 4.0 s on 24.14.0, 1.4 to 3.7 s on 24.22.1 and 1.2 to 2.2 s on 26.13.1). Keep the value in the low thousands at most |
| maxMaterials | 500 | number of materials |
| maxTextures | 100 | number of textures, and of images |
| maxAnimations | 100 | number of animations |
| maxTextureSide | 2048 | width or height of one image, from its header |
| maxTexturePixels | 64 Mi pixels | sum of width times height over all images |
| maxImageBytes | the value of `maxBytes` (32 MiB) | sum of the bytes of all images, a shared buffer view counted once for each image |
| textureQuality | 90 | JPEG and WebP quality on re-encode; PNG stays lossless |
| allowedExtensions | 16 names | the `KHR_materials_*` set (anisotropy, clearcoat, dispersion, emissive_strength, ior, iridescence, sheen, specular, transmission, unlit, volume), `KHR_texture_transform`, `KHR_mesh_quantization`, `EXT_meshopt_compression`, `KHR_texture_basisu`, `EXT_texture_webp` |

`maxAccessorBytes` and `maxImageBytes` limit what reading the file costs in memory. glTF allows many accessors, and many images, to point at the same bytes, or an accessor to have no bytes at all, and glTF Transform makes a separate array for each: without these two limits a file of a few hundred kilobytes can ask for gigabytes. When you do not pass them, `sanitiseGlb` takes `maxAccessorBytes` from `maxBufferBytes`, `maxImageBytes` from `maxBytes` and `maxOutputBytes` from twice `maxBytes`, so raising the size of a file raises them too. A policy that spreads `GLB_POLICY_DEFAULTS` passes them explicitly, so raise them there as well.

The defaults are judgement calls for a web viewer, not a standard. A 4K texture is over the default `maxTextureSide`: raise it per call when the product needs it.

### `GLB_REJECT_CODES`

**Import:** `import { GLB_REJECT_CODES } from '@axiumine/koa-utils/files/GLB_REJECT_CODES'`

The closed `as const` list of reason codes: `GLB_TOO_LARGE`, `GLB_TRUNCATED`, `GLB_BAD_MAGIC`, `GLB_BAD_VERSION`, `GLB_LENGTH_MISMATCH`, `GLB_BAD_CHUNKS`, `GLB_JSON_TOO_LARGE`, `JSON_INVALID`, `URI_EXTERNAL`, `URI_DATA`, `EXTENSION_FORBIDDEN`, `EXTENSION_NOT_ALLOWED`, `LIMIT_EXCEEDED`, `IMAGE_UNREADABLE`, `IMAGE_UNSUPPORTED`, `IMAGE_FORMAT_MISMATCH`, `IMAGE_DECODE_FAILED`, `VALIDATOR_ERROR`, `VALIDATOR_FAILED`, `MESHOPT_DECODE_FAILED`, `READ_FAILED`, `REWRITE_FAILED`, `OUTPUT_INVALID`, `OUT_OF_MEMORY`, `TIMEOUT`. The meaning of each is in the doc comment in `src/files/GLB_REJECT_CODES.mts`. `OUT_OF_MEMORY` is a worker thread that needed more of the heap of JavaScript than its 256 MB, and `TIMEOUT` one that took longer than the `timeout` of the call (30 000 ms by default); both refuse the file, give no other reason (the stage the thread was in is not known), and carry only `inputBytes` in `stats`. `TIMEOUT` can also mean a host under load. `LIMIT_EXCEEDED` also covers the sanitised file over `maxOutputBytes`, a JSON chunk with more than `maxJsonObjects` arrays and objects, and more than `maxScenes` scenes. `VALIDATOR_FAILED` is a crash of the validator, and also its stack overflow on a node chain tens of thousands of levels deep (reachable only with `maxNodeDepth` and `maxNodes` raised). `OUTPUT_INVALID` is never expected: the file that was just written failed its own check. `REWRITE_FAILED` means that glTF Transform could not write the clean copy of a file that passed every check before (for example the meshopt encoder refused its geometry). `JSON_INVALID` also covers JSON nested more than 64 levels deep, a number outside the range of a double (`1e400`, anywhere in the JSON, `extras` included), and a size, offset or index field that is present and is not a non-negative integer (the last kind of reason carries a `pointer` such as `/accessors/3/count`). `IMAGE_UNREADABLE` also covers a KTX2 whose header is readable but declares a depth, more than one layer or faces other than one. `VALIDATOR_ERROR` also covers a validator report that is still cut short at its message limit after a second run, a scene whose `nodes` list repeats an entry, and a node hierarchy with a loop (message "nodes[3] is part of a node loop (NODE_LOOP)", pointer `/nodes/3`); stage 3 refuses the last two before the validator runs.

### Interfaces: `IGlbPolicy`, `IGlbSanitiseResult`, `IGlbContainerResult`

`IGlbPolicy` is exported from `@axiumine/koa-utils/files/GLB_POLICY_DEFAULTS`; `IGlbSanitiseResult`, `IGlbAccepted`, `IGlbRejected`, `IGlbReason`, `IGlbStats` and `IGlbLimitName` from `@axiumine/koa-utils/files/IGlbSanitiseResult`; `IGlbContainerResult` from `@axiumine/koa-utils/files/IGlbContainer`. They are type-only. `IGlbPolicy` has gained required members since 11.0.0 (`maxNodeDepth`, `maxOutputBytes`, `maxJsonObjects`, `maxScenes`), and `IGlbLimitName` follows its keys: a complete `IGlbPolicy` object literal, or a `Record<IGlbLimitName, ...>`, no longer compiles. Spread `GLB_POLICY_DEFAULTS` or add the keys; a `Partial<IGlbPolicy>`, the type of the options, is not affected.

### Known limits

- A glTF that uses `KHR_lights_punctual` with lights that no node references cannot be read by glTF Transform and gives `READ_FAILED`; the extension is not in the default allowlist anyway.
- Draco-compressed meshes, `.gltf` with external files and `KHR_interactivity` are refused, not converted.
- The sanitised file can be many times bigger than the input; it is bounded by `maxOutputBytes` (twice `maxBytes` by default), after it is written. `sanitiseGlb` runs in a worker thread with a heap limit of 256 MB, a `timeout` and a line of four threads and `maxWaiting` waiting calls; the time of a small file is bounded only by `timeout`, and a source you do not trust gets a lower one (see Output size and Mind the load under `sanitiseGlb`).
- A file whose node hierarchy is deeper than `maxNodeDepth` (256 by default) is refused, also when it is valid glTF (a breaking change for such files: they were accepted through 11.0.0, and need a raised `maxNodeDepth` to stay accepted): deep scene graphs from some CAD exports need a higher limit, which costs validator time and stack, so raise it only as far as the product needs: the validator (`gltf-validator` 2.0.0-dev.3.10) recurses once per level and its time grows with the depth (in the worker thread 5000 levels took about 3 s and 9000 about 10 s), so keep the value in the low thousands at most.
- The policy counts only what its fields name. Every other collection (skins, cameras, texture samplers, buffer views, the primitives of a mesh, animation samplers and channels) is bounded together by `maxJsonObjects` and by the 4 MiB JSON limit, and the work of the validator and of glTF Transform grows with products of such counts inside every default limit (shared scene roots, shared accessor data, skins over a deep hierarchy: the shapes and their figures are under Mind the load). The worker thread turns the old results (a gigabyte of memory, an abort of the process, minutes of a blocked event loop) into a refusal at the heap limit or at `timeout`: `OUT_OF_MEMORY` or `TIMEOUT` (the heap limit is not a guarantee on any Node version, and on Node 24 it missed shapes that `maxJsonObjects` and `maxScenes` now refuse first: see Mind the load). `maxNodes` does not bound any of them and `maxNodeDepth` only the depth factor of the last. A scene that lists the same node twice is refused, not walked. A valid file that needs more than 256 MB of the heap is refused too, as `OUT_OF_MEMORY`: there is no option for the heap.
- KTX2 image data is not decoded: a malformed Basis payload is not detected here, and of the header only the fields named under stage 3 are read: the ranges of the data format descriptor, the key/value data and the supercompression global data must end inside the image, and their content and `vkFormat` are not read. `KHR_texture_basisu` is in the default allowlist; drop it from `allowedExtensions` if the clients that render the model should never receive a payload that was not decoded here.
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
	mode?: number | undefined
	allowedExtensions?: string[] | undefined
}

export async function storeUploadAsTemp(upload: Promise<IFileUpload>, options: number | IStoreUploadOptions = {}): Promise<IStoreFile>
```

Step 1 of the pipeline: awaits the incoming `IFileUpload` (from `../koa/IFileUpload.mjs`), generates a temp filename as `randomUUID()` (from `node:crypto`) `+ <lower-cased original extension>`, where the extension is kept **only when it is a dot followed by 1 to 16 lower-case letters or digits** (`/^\.[a-z0-9]{1,16}$/`, tested after lower-casing): `photo.JPG` is stored as `<uuid>.jpg`, `a.tar.gz` as `<uuid>.gz`, and any other extension (a space, a control character, a bidirectional override, `<script>`, a NUL byte, more than 16 characters, a file name that ends in a dot or has none) is left out, so the name is the UUID alone. The client chooses nothing else of the stored name, and what it chose no longer reaches a folder that a web server may serve; a consumer that relied on an odd extension in the stored name gets a name without it, and `validateExtension` on such a name refuses it (`Invalid file extension`). The upload is streamed to `<dir>/<storedFileName>` (default `/tmp/<uuid><ext>`) while counting bytes as they arrive. The limit defaults to `5 * 1024 * 1024` (5 MiB). If the running total exceeds the limit mid-stream, the write stream is destroyed and the partial file unlinked before rejecting.

**The upload stream is released on every failure.** After a size breach, a write error (a `dir` that does not exist, a full disk) or an error of the upload stream itself, the upload stream is destroyed too, so nothing reads the rest of an upload that has been refused, and what its owner keeps for it (a spool file, for a `graphql-upload` stream) is freed. A stream without a `destroy()` method (the type `NodeJS.ReadableStream` allows one) cannot be destroyed: it is left paused, and nothing reads it any more. An upload stream that closes before its end without an error (destroyed with no argument, as `stream.destroy()` does) rejects with `Error('Upload stream closed before the end')` and the partial file is removed; it used to leave the call pending for ever. So does one that was destroyed already when it is handed over (a custom `createReadStream` that returns a dead stream), except that a stream destroyed with an error rejects with that error. What a source does when the client disconnects in the middle of an upload is its own: a raw HTTP request, for one, is destroyed with an error (`aborted`), and the call rejects with that error, not with the `closed before the end` message. If the upload stream is the HTTP request itself (a custom source that returns `req`), destroying it closes the connection: the client sees a reset and not an error response, so answer the client from the layer that parses the upload. The stored name is built before the upload stream is opened, and when the write stream cannot be created at once (a NUL byte in `dir` makes `createWriteStream` throw; one in the client file name no longer does, because its extension is left out of the stored name) the call rejects with that error and destroys the upload stream; an error that the upload stream emits while it is destroyed there is dropped, the call rejects with the error of `createWriteStream` and nothing is left unhandled.

A number as the second argument is the byte limit, as in earlier releases: `storeUploadAsTemp(upload, 32 * 1024 * 1024)` is the same as `storeUploadAsTemp(upload, { maxFileSize: 32 * 1024 * 1024 })`. **`NaN` is refused** with a `TypeError`: `Number(process.env.UPLOAD_MAX)` of an unset variable is `NaN`, `size > NaN` is never true, and the limit would be off. Every other number keeps its meaning: `0` accepts an empty upload only, a negative number refuses every upload that has at least one byte (an empty upload is accepted, as with `0`), `Infinity` is no limit. The options object is stricter: it takes a whole number from 1 up only.

**Who can read the file.** The file is created with the default mode of Node.js, `0666` minus the `umask` of the process: `0644` under the usual `umask` `022`. The default folder, `/tmp`, can be listed by every local account, so on a shared host, or in a container with a shared `/tmp`, another local user can read an upload from the moment it is written until it is moved or removed, and a file that stays behind stays readable. The mode is not tightened by the package, because through a unix socket `clamd` opens the file itself, under its own user, and a file that user cannot read gives no verdict (the upload is then refused, see [`scanVirus`](#scanvirus)). **`mode` closes the file at creation, and can make `clamd` refuse every upload.** `mode: 0o600` (or `0o640`) creates the file with that mode, the `umask` of the process masking it as it masks the default (a requested `0o666` under `022` gives `0644`); the uploaders pass it as `tempMode`, and `uploadTempImage` creates the WebP with the same mode before `sharp` writes into it (`sharp` writes over a file that is there and keeps its mode: measured with `sharp` 0.35.5, libvips 8.18.7), so it creates it exclusively: **a file or a link that is already at the path of the WebP (a regular file, a symlink, a dangling one) refuses the call** with `Error('Error storing image')`, the file or the link is not written to and the cause (`EEXIST`) goes to Sentry. The stored name is a new UUID, so only something planted in the folder can be there, which is what the check is for: a file planted at that path would otherwise keep its own mode and owner, and a link would aim the write at another file. Nothing else changes: a file that is never closed is still readable by the default. **A `mode` that `clamd` cannot read breaks the scan.** Through a unix socket (the default, `/var/run/clamav/clamd.ctl`) `clamd` opens the file itself, under its own user: with `0o600` when it runs as another user than your service, or with `0o640` when its user is not in the file's group, it gets no access, answers with an error, and `scanVirus` ends as `VirusScanError` with `code: 'SCAN_FAILED'` for **every** upload (the call fails closed). A `clamd` reached over TCP (`host` and `port`, no socket) receives the bytes over the connection and needs no access to the file, so `0o600` works there. Pick the mode from how `clamd` is reached, and try one upload after the change. The mode was left at the default because a default of `0o600` or `0o640` would refuse every upload of a standard Debian or Ubuntu install after an upgrade. A service that handles private documents on such a host can also give the upload a folder of its own: pass `dir` here, or `tempDir` to `uploadTempImage` and `uploadTempPdf`, a folder that only the service user and the `clamd` user can enter, and start the process with a `umask` that closes the file to others (`027`, which creates the file as `0640`: the owner reads and writes it, the group reads it, nobody else). `clamd` must then still be able to read it: either its user is in the group that owns the files (the primary group of the service process, or the group of a folder that has the setgid bit), or the folder has a default ACL that gives the `clamd` user read access (`setfacl -d -m u:<clamd user>:r <folder>`: the default ACL is inherited by the files created in the folder, while an ACL set on the folder only gives no access to the files in it).

**Extensions allowed.** With `allowedExtensions` (`['.jpg', '.png']`: lower case, with the dot, each entry a dot and 1 to 16 lower-case letters or digits; a non-empty array) an upload whose file name has any other extension, or none, is refused with `Error('Invalid file extension')` **before the upload is opened**: no byte is read, no file is written, `createReadStream` is not called. The extension is compared after lower-casing, so `Photo.PNG` passes `['.png']`. Without the option nothing is checked here, and `uploadTempImage` and `uploadTempPdf` keep checking the extension on the stored file as before. This function never opens a refused upload, so it has nothing of it to destroy: what the layer that parses the request keeps for an upload that nobody reads is that layer's to free.

**Parameters:**

| Name | Type | Description |
|---|---|---|
| upload | `Promise<IFileUpload>` | The GraphQL/Koa file-upload promise (`createReadStream`, `filename`, `mimetype`, `encoding`). |
| options | `number \| IStoreUploadOptions` | `dir`: folder to write into, default `/tmp`; it must exist, and an empty string is refused. `maxFileSize`: limit in bytes, default 5 MiB; a whole number of at least 1. `mode`: mode of the file, a whole number from 1 to 511 (`0o777`), default the mode of Node.js (`0o666` minus the `umask`); see **Who can read the file**. `allowedExtensions`: see **Extensions allowed**. A number alone is the limit and is used as given, `NaN` excepted (`TypeError`). |

**Returns:** `Promise<IStoreFile>` — `{ originalFilename, fileName, filePath }` for the stored temp file.

**Throws:** `Error('File size exceeds the limit of ${maxFileSize} bytes')` — when the stream exceeds the limit. On a write/read-stream error (a `dir` that does not exist included), rejects with the underlying `Error` itself (not a generic message) — the 'error' handler records it and the 'close' handler rejects with the recorded error after unlinking the partial file. `Error('Upload stream closed before the end')` when the upload stream closes before its end without an error, or was destroyed without one before it was handed over (the error it was destroyed with, when it has one), and the error of `createWriteStream` itself (`TypeError` with `code: 'ERR_INVALID_ARG_VALUE'` for a NUL byte in `dir`) when the write stream cannot be created; the upload stream is destroyed in all these cases. `Error('Invalid file extension')` when `allowedExtensions` is given and the extension of the file name is not on it: the upload is not opened, so there is no stream to destroy. `TypeError('Invalid maxFileSize: expected a whole number from 1 to 9007199254740991')` for a wrong `maxFileSize` in the options object, `TypeError('Invalid maxFileSize: expected a number, not NaN')` for a `NaN` in the number form, `TypeError('Invalid dir: expected the path of a folder')` for an empty or non-string `dir`, `TypeError('Invalid mode: expected a whole number from 1 to 511')`, `TypeError("Invalid allowedExtensions: expected a non-empty array of lower-case extensions such as ['.jpg']")`, and `TypeError('Unknown key in options: <key>')` for a misspelt option, all before the upload is read. Covered by `test/files/storeUploadAsTemp.spec.mts` and `test/files/storeUploadAsTemp.source.spec.mts`.

### `uploadTempImage`

**Import:** `import { uploadTempImage } from '@axiumine/koa-utils/files/uploadTempImage'`

> Breaking rename in 7.0.0: this function was exported as `uploadTemp` up to and including 6.0.0, and is now named after its own file. The file name and the `package.json` export key (`./files/uploadTempImage`) are unchanged, so only the imported binding needs updating.

**Signature:**
```ts
export interface IUploadTempImageOptions {
	tempDir?: string | undefined
	maxFileSize?: number | undefined
	maxPixels?: number | undefined
	maxWaiting?: number | undefined
	timeout?: number | undefined
	maxOutputBytes?: number | undefined
	tempMode?: number | undefined
	webp?: { lossless?: boolean | undefined; quality?: number | undefined } | undefined
}

export async function uploadTempImage(img: Promise<IFileUpload>, options: IUploadTempImageOptions = {}): Promise<IUploadTemp>
```

Full image-upload orchestrator: `storeUploadAsTemp` → `validateJpgPngExtension` → `validateJpgPngMimeType` → `scanVirus(filePath, { failClosed: true })` → re-encode to WebP (turned by the EXIF orientation, no metadata). The NSFW step (`checkForNSFW`) is commented out and not executed.

An image of more than `maxPixels` (default **50 331 648**, 8192 × 6144) is refused before it is decoded, and the upload is deleted. The 5 MiB cap bounds the bytes, not the pixels: without the pixel limit an upload of under 4 MB could take 2.6 GB of memory. The limit bounds that cost, it does not make it small: at the default one upload can still take up to about 2.1 GB to re-encode, and four are re-encoded at once in a process (PDFs have a line of their own), so size the host for **about 8.5 GB**, or pass a lower `maxPixels`. The measurements and a rule of thumb for `maxPixels` are under [Limits of the image re-encoders](#limits-of-the-image-re-encoders). An upload that finds `maxWaiting` (default 100) others waiting for a turn is refused, but not when it arrives: it reaches the limiter only after it was stored and scanned. Until its turn each waiting upload keeps its temp file on disk (up to `maxFileSize` each, so about 500 MiB for a full line with the defaults), and `maxWaiting` does not bound the uploads that are being stored or scanned. The WebP encode of one image is stopped after `timeout` milliseconds (default 120 000): a slower one is refused and its place is freed, see [Limits of the image re-encoders](#limits-of-the-image-re-encoders). `maxOutputBytes` (no default) refuses an upload whose WebP is bigger than the cap: the WebP is written first and removed afterwards, so the cap bounds what is kept, not the disk used while the file is written. `tempMode` sets the mode of the upload and of the WebP; read **Who can read the file** of [`storeUploadAsTemp`](#storeuploadastemp) before you use it.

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
| options.maxPixels | number | Limit of width × height, passed to `sharp` as `limitInputPixels`. Default 50 331 648 (8192 × 6144; it was the limit of `sharp`, 268 402 689, before: a larger value of yours is still used as it is). |
| options.maxWaiting | number | Images that may wait for a turn to be re-encoded: an upload that finds this many waiting is refused, after it was stored and scanned (the waiting uploads keep their temp file, up to `maxFileSize` each, on disk). Default 100. A whole number of at least 1. |
| options.timeout | number | Milliseconds the work on one image may take, waiting for a turn not counted. Default 120 000. A whole number from 1 to 3 600 000, handed to `sharp` in whole seconds, rounded up. A WebP encode that takes longer is refused and its place is freed. See [Limits of the image re-encoders](#limits-of-the-image-re-encoders). |
| options.maxOutputBytes | number | Largest WebP in bytes. No default. A WebP over it is removed with the upload and the upload is refused, after the WebP was written. A whole number of at least 1. The lossy recipe (`webp: { lossless: false, quality: 85 }`) is the way to a smaller file. |
| options.tempMode | number | Mode of the temp files, the upload and the WebP: a whole number from 1 to 511 (`0o777`) that includes `0o600` (the process reads and writes its own files: any other mode is a `TypeError` naming `tempMode`, before the upload is read), default the mode of Node.js for the upload and of `sharp` for the WebP. The `umask` masks it. A file or link already at the path of the WebP refuses the call. A mode that `clamd` cannot read makes it refuse every upload when it reads the file by path (unix socket): see **Who can read the file** of [`storeUploadAsTemp`](#storeuploadastemp). |
| options.webp.lossless | boolean | Default `true`, and `false` when `quality` is given without it. |
| options.webp.quality | number | 1 to 100, default 100. Given alone it makes the output lossy. With `lossless: true` it only steers how hard the encoder works. |

**Returns:** `Promise<IUploadTemp>` — `{ ext: 'webp', tempFile: <path to re-encoded .webp file> }`.

**Throws:**

- `VirusScanError` — `code: 'VIRUS_FOUND'` for an infected file, `code: 'SCAN_FAILED'` when the scan gave no verdict.
- `Error('Error storing image')` — any other refusal (size, pixels, time, output size, extension, MIME type, a broken image, a line of waiting uploads that is full: the log line then holds `Too many images are waiting to be re-encoded`). The original error is not preserved on the thrown object, only logged. A ClamAV that is not initialised is a `VirusScanError` with `code: 'SCAN_FAILED'`.
- `TypeError` — a wrong option, before the upload is read and without the log line: `Invalid <option>: expected a whole number from 1 to <max>` (`maxFileSize`, `maxPixels`, `maxWaiting`, `maxOutputBytes`, `timeout` up to 3600000, `tempMode` up to 511, `webp.quality`), `Invalid tempMode: the owner needs read and write access, so the mode must include 0o600` (a `tempMode` such as `0o444`, `0o400` or `0o200`), `Invalid tempDir: expected the path of a folder` (an empty string included), `Unknown key in options: <key>` or `Unknown key in webp: <key>` (a misspelt option), `Invalid webp: expected an object`.

**Notes:** Does not call a mover — the caller is expected to pass `tempFile` to `moveImageFile` afterward, or to store it with [`putObject`](./s3.md#putobject). Rate limiting, upload logging (`logUpload`), and safe-filename steps are marked `@todo`/done-elsewhere in comments, not implemented in this function.

### `uploadTempPdf`

**Import:** `import { uploadTempPdf, IUploadTempPdfOptions } from '@axiumine/koa-utils/files/uploadTempPdf'`

**Signature:**
```ts
export async function uploadTempPdf(pdf: Promise<IFileUpload>, options: IUploadTempPdfOptions = {}): Promise<IUploadTemp>
```

Full PDF-upload orchestrator: `storeUploadAsTemp(pdf, { dir: tempDir, maxFileSize, mode: tempMode })` → `validatePdfExtension(fileName, filePath)` → `validateMimeTypePdf(filePath)` → `scanVirus(filePath, { failClosed: true })`. Unlike the image pipeline the file is **re-encoded only on request**: without `reEncode` the returned file holds the bytes that were uploaded. With it, [`reEncodePdf`](#reencodepdf) writes the file again without the content `strip` names (scripts, actions, embedded files, multimedia and metadata by default; addresses of the web and mail (`linkSchemes`, default `http`, `https`, `mailto`) stay; every other address (`file:`, `smb:`, network paths and more) is removed, and `strip: { links: true }` removes them all, see the `strip` table), and `scanVirus` runs a second time on the result, so that what the rewrite opened up (a decrypted file) is scanned too ([security.md](../security.md) L13).

The pipeline **fails closed**: the upload is accepted only when ClamAV called it clean. A refused upload, whatever the reason, leaves no file in the temp folder (a clean-up that itself fails is reported to Sentry and does not replace the refusal). Every failure is logged with `console.error('Error storing pdf:', e)`. `initClamScan` must have been called. When the scan goes through a unix socket, `clamd` opens the file itself, so it must be able to read `tempDir`.

```ts
import { uploadTempPdf } from '@axiumine/koa-utils/files/uploadTempPdf'
import { VirusScanError } from '@axiumine/koa-utils/files/VirusScanError'

try {
	// reEncode: true for the defaults, or { strip: { … }, linkSchemes: [ … ] }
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
| options.maxFileSize | number | Limit of the upload in bytes, default 5 MiB. With `reEncode`, a limit of 50 MB or more can let in files that the re-encode refuses for their memory (`The PDF needs too much memory`, shown as `Error storing pdf`): see the memory bullet of [`reEncodePdf`](#reencodepdf). |
| options.tempMode | number | Mode of the temp file: a whole number from 1 to 511 (`0o777`) that includes `0o600` (one rule for both uploaders: `reEncode` writes the file again, and a PDF stored without it is only read and would work with fewer bits, but the mode is refused all the same; any other mode is a `TypeError` naming `tempMode`, before the upload is read), default the mode of Node.js (`0o666` minus the `umask`). With `reEncode` the file is rewritten in place, so it keeps the mode. A mode that `clamd` cannot read makes it refuse every upload when it reads the file by path (unix socket): see **Who can read the file** of [`storeUploadAsTemp`](#storeuploadastemp). |
| options.reEncode | `boolean \| IReEncodePdfOptions` | `true` or `{ strip, timeout, maxWaiting, linkSchemes }` to write the file again (needs `mupdf`). Default `false`. |

**Returns:** `Promise<IUploadTemp>` — `{ ext: 'pdf', tempFile: <path to the validated temp file> }`, rewritten when `reEncode` asked for it.

**Throws:**

- `VirusScanError` — `code: 'VIRUS_FOUND'` for an infected file, `code: 'SCAN_FAILED'` when the scan gave no verdict, a ClamAV that is not initialised included.
- `Error('Error storing pdf')` — any other refusal (size, extension, MIME type, a PDF that cannot be re-encoded such as a password protected one or one that declares too many objects, needs too much memory or holds too many values, a missing `mupdf`). The original error is not preserved on the thrown object, only logged.
- `TypeError` — an invalid option, before the upload is read and without the log line: an unknown key (`Unknown key in options: <key>`), `Invalid tempDir: expected the path of a folder`, `Invalid maxFileSize: expected a whole number from 1 to 9007199254740991`, `Invalid tempMode: expected a whole number from 1 to 511`, `Invalid tempMode: the owner needs read and write access, so the mode must include 0o600` (a `tempMode` such as `0o444`, `0o400` or `0o200`) or what `reEncodePdf` refuses.

**Notes:** The returned `tempFile` is the file `storeUploadAsTemp` wrote, rewritten in place when asked — the caller is expected to move it out of `/tmp` (e.g. via `moveFileStaticDomain`) promptly.
