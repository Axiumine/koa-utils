# src/files — agent rules

Repo-wide rules in root `CLAUDE.md`. Editing this file → Rule 0 there first (caveman ultra via `caveman:caveman` skill; skill missing = blocked).

## Rules

- `reEncode` read source into Buffer before encoding, **on purpose**: `sharp(filePath)` refuse same file as input + output → happen whenever source already carry target ext (`reEncodeToJpeg('x.jpeg')`). Never "optimise" back to `sharp(filePath)`.
- `reEncode`: never add `withMetadata` / `withExif` / `keep*` → metadata (XMP, ICC, GPS) back in output. `.rotate()` no-arg first = `autoOrient()` → rotated photo upright. Keep `rotate()` spelling: `autoOrient` need `sharp` ≥0.34, peer range carry no floor.
- **Security invariant, full prose (root Rule 0 §4).** `uploadTempImage` and `uploadTempPdf` must accept a file only when ClamAV answered that it is clean. Both call `scanVirus` with `failClosed: true`, and on every failure they delete the stored upload and any partial output. Never accept a result with `scanned: false` or `isInfected: true`, and never treat an `isInfected` value that is not a boolean (a timeout or an unreadable reply) as clean.
- Every `clamscan` call → `withDeadline` (`clamdscan.timeout`): lib stay pending for ever on frozen daemon / socket closed w/o reply. New call to lib → wrap too.
- Option object of upload / scan fn → `assertKnownKeys`: `failclosed` typo must never pass as fail-open.
- **Security invariant, full prose.** `removeInfected` is a flag of the ClamAV command-line scanners only. A scan through a unix socket or TCP leaves the infected file on disk, so the code that refuses a file must delete it itself.
- **Security invariant, full prose (root Rule 0 §4).** When a caller asks `uploadTempPdf` for a re-encode, the rewritten file must be scanned again, and a re-encode that fails must refuse the upload and delete the file. Never fall back to the uploaded bytes.
- `reEncodePdf` run in worker per file, never main thread: `mupdf` 1.28.6 leak (2 refs per object wrapper, 1 released) + sync work block loop. ≤4 at once (`createLimiter`; unbounded → 32 calls = 1.7 GiB RSS) + `timeout` default 30 s → thread ended. Line ≤ `maxWaiting` (default 100) → next call refused.
- PDF save options = `garbage=yes,compress,encrypt=none,objstms` only. `objstms` → objects w/o stream packed, no renumber (7 real files: same renders, MuPDF + Poppler). Never `garbage=compact` or above: renumbering copy every object w/ >1 ref + reference in its dictionary → copy lose stream; `mupdf` 1.28.6 leak 1 ref per wrapper → image w/ `/SMask` left file when `javaScript` + `embeddedFiles` + `metadata` all off. Guard: `rewritePdf.spec.mts` "keeps an image". `deduplicate` broke text, `clean` / `sanitize` changed rendering on real files → never add. Change there → compare rendered pages of real PDFs.
- New PDF strip rule → `private/pdf/pdfStripRules.mts` + marker in `test/helpers/pdfFixtures.mts` + `docs/code/files.md` table + CHANGELOG.
- `initClamScan`: merge `clamdscan` field by field, fresh object per call (`NodeClam` delete keys from given one). `host` / `port` w/o `socket` → `socket: false` (library prefer socket). Tests: `test/helpers/fakeClamd.mts`.
- `reEncode` decide delete-original by comparing **paths** (`finalFilepath !== filePath`), not extensions. Ext compare → delete the file just written whenever both paths coincide, e.g. `filePath` with no extension at all.
- `sharp` = sealed ES module namespace. `sinon.stub()` on it fail: "ES Modules cannot be stubbed". Drive real lib against fixture.
- `console.info` / `console.error` / `console.log` stay here (`scanVirus.mts`, upload helpers) — carry conn + error reporting. Still no `console.debug`, still no commented-out `console.*`.
- `checkForNSFW.mjs` fully commented out, excluded in `.c8rc.json`. Reviving it → its tests land in same change.
- GLB: `sanitiseGlb` never throw on hostile file → `{ accepted: false, reasons }`. Only misuse throw (`TypeError`, `RangeError`). No stage throw on file data.
- GLB: `sanitiseGlb` copy input first (`new Uint8Array(input)`). glTF Transform read from offset 0 of underlying buffer → pooled `Buffer` / view fail `READ_FAILED`. Copy also freeze bytes vs caller mutation. Never "optimise" away.
- GLB reader copy per accessor + per image, shared view or not → policy cap **sums** (`maxAccessorBytes`, `maxImageBytes`), not only single item. New reader alloc path from declared data → new sum cap before `validateKhronos`.
- GLB order fixed: container → JSON → policy → validator → rewrite → verify. Cheap reject before any decode. Never allocate or decode from number file declare. Texture size from header only.
- GLB allowlist: no Draco (no decoder → unchecked data). `KHR_interactivity` refused whatever list say. Name outside `GLB_SUPPORTED_EXTENSIONS` in `allowedExtensions` → `RangeError`.
- GLB limit new/changed → `IGlbPolicy` + `GLB_POLICY_DEFAULTS` + pin in `test/files/glbConstants.spec.mts` + `docs/code/files.md` table + CHANGELOG. Reason code new → `GLB_REJECT_CODES` + same pin.
- `gltf-validator` peer `>=2.0.0-0 <3`. Only `2.0.0-dev.*` exist, plain `<3` no match prerelease → peer warn. Floor = lowest 2.0.0 prerelease, assert nothing. Re-check with `npm view gltf-validator versions` before touch.

## Docs, same commit

`src/files/**` → `docs/code/files.md` **and** `src/files/Readme.md`.
