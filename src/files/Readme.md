To ensure you're handling and sanitizing image uploads via GraphQL (e.g., using `GraphQLUpload` in a Node.js
environment) securely, here is a bullet list of best practices:

### 1. **File Validation and Type Checking**

- **MIME Type Validation**: Ensure that the file is an actual image (e.g., check for `image/jpeg`, `image/png`, etc.).
  Do not rely solely on the file extension, as it can be spoofed.
- **File Extension Validation**: Double-check that the file has a valid extension (`.jpg`, `.png`, `.gif`, etc.).
  `uploadTempImage` and `uploadTempPdf` check it on the stored file. `storeUploadAsTemp` keeps the client extension in
  the stored name only when it is a dot and 1 to 16 lower-case letters or digits (`/^\.[a-z0-9]{1,16}$/`), and with
  `allowedExtensions: ['.glb']` it refuses any other upload before it is opened: no byte is read, no file is written.
- **Magic Number Validation**: Examine the file's first few bytes (magic numbers) to ensure that the file content
  matches the claimed MIME type.
- **Size Limits**: Limit the size of uploaded images to prevent denial-of-service attacks with large files:
  `maxFileSize` for the bytes and `maxPixels` for width × height, both options of `uploadTempImage`. The bytes do not
  bound the pixels: a PNG of under 4 MB can hold 268 million pixels and take 2.6 GB of memory to re-encode, so
  `maxPixels` defaults to 50 331 648 (8192 × 6144, the full-resolution file of most 50 megapixel sensors; 48 megapixel
  files of 8064 × 6048 pass too; an image over it is refused before it is decoded). A 51 megapixel medium-format file
  (8256 × 6192 = 51 121 152) needs a `maxPixels` of at least its pixel count. A value above the default is used as it
  is. The limit bounds the memory, it does not make it small: one image can still take up to about 2.1 GB to re-encode (about 42 bytes per pixel), so a small
  host passes a lower `maxPixels`. A limit given to `storeUploadAsTemp` as a plain number must not be `NaN` (`Number()`
  of an unset variable): it is refused, as it would switch the limit off. `storeUploadAsTemp` destroys the upload
  stream of a refused upload; when that stream is the HTTP request itself, destroying it closes the connection, so the
  client sees a reset and not an error response: answer the client from the layer that parses the upload.
- **Concurrency Limits**: At most four images are re-encoded at once in a process (one per core on a smaller
  machine), so about 8.5 GB at the default `maxPixels`. The PDF re-encode has a line of its own. The others wait,
  `maxWaiting` of them at most (default 100). An upload that finds the line full is refused and deleted, but only
  after it was stored and scanned; until its turn a waiting upload keeps its temp file on disk. `reEncodeToJpeg`,
  `reEncodeToPng` and `reEncodeToWebp` take the same four limits (`maxPixels`, `maxWaiting`, `timeout`, `maxOutputBytes`) as a third argument. The four places
  are as many as the threads of the default libuv pool (`UV_THREADPOOL_SIZE`, 4), and each running re-encode holds one:
  while all four are busy, file system calls, `bcrypt` in the login mutations and DNS lookups wait behind them. Set
  `UV_THREADPOOL_SIZE` above four, with headroom, before the process first uses the pool.
- **Time Limit**: The WebP encode of one image is stopped after `timeout` milliseconds (default 120 000, a whole number
  from 1 to 3 600 000; `uploadTempImage` and the three `reEncodeTo*` functions take it, see the JPEG and PNG output below).
  `sharp` itself stops the WebP encode and the place goes to the next call; the milliseconds reach `sharp` as whole seconds, rounded up. Measured: a 4.3 MB JPEG of
  8192 × 6144 pixels of noise took 30 s to re-encode to lossless WebP on a busy host (71.5 s on a busier one), a natural
  image of the same size 27 s. **A JPEG or a PNG output is not interrupted** by it (measured with `timeout: 1000` on
  noise: the WebP encode was stopped after about a second at 12, 50 and 96 megapixels, a JPEG output took 0.4, 1.7 and
  4.0 s, a PNG output 7.8, 18.4 and 33.7 s), so `reEncodeToJpeg` and `reEncodeToPng` are bounded by the content only.
  The default bounds one call, not the drain of a full line: lower `timeout` to a little above your slowest legitimate
  image, and rate limit.
- **Output Cap**: `maxOutputBytes` (no default) removes a result over the cap and refuses the call: the lossless WebP
  of the noise file above is 63 MB. The file is written first, so the cap bounds what is kept, not the disk used while
  it is written. When the output is the source file (its extension already is the target one, as in
  `reEncodeToJpeg('photo.jpeg')`) the source is written back as it was and nothing is removed. Lossy WebP (`webp: { lossless: false, quality: 85 }`) is the way to a smaller file.

### 2. **Virus and Malware Scanning**

- **Antivirus Scanning**: Use a service or library like [ClamAV](https://www.clamav.net/) or third-party services (e.g.,
  VirusTotal API) to scan the file for known viruses or malware.
- **Fail Closed**: A scan that did not complete is not a clean file. `uploadTempImage` and `uploadTempPdf` refuse it
  with `VirusScanError`, as they refuse an infected one, and delete it; elsewhere call
  `scanVirus(path, { failClosed: true })`. A scan through a socket or TCP does not delete an infected file: delete a
  refused one yourself. `clamd` must be able to read the temp folder.
- **Set `AlertExceedsMax yes` in `clamd.conf`**: by default `clamd` answers `OK` for a file that goes over `MaxFileSize`,
  `MaxScanSize` or `MaxRecursion`, so a file that was only partly scanned (a nested PDF) counts as clean, and the package
  cannot tell. With the setting `clamd` reports such a file as `Heuristics.Limits.Exceeded.*`: an infected file to this
  package, which the fail-closed calls above refuse as `VIRUS_FOUND`. A legitimate file over a limit is refused too, so
  raise the limits to what you accept.
- **A frozen daemon**: a scan that times out because the daemon accepted the connection and never answers is refused in
  time, and `scanVirus` destroys the sockets it opened (`clamscan` itself only half-closes them), so no descriptor
  stays open for it. That rests on `_initSocket`, a private method of `clamscan`: with a `clamscan` that has no such
  method one descriptor stays open per such scan until the daemon closes it, and one warning per process says so.
  The socket is taken when Node creates it, so one still connecting at the deadline (a daemon whose accept queue is full)
  is destroyed with the scan too. A `scanFile` you call yourself is not covered.
- **Hash Blacklist Checking**: Compare the file's hash (e.g., MD5, SHA256) against a database of known malicious file
  hashes.

### 3. **Image Content Validation**

- **Image Re-encoding**: Re-encode the image after upload (e.g., using `Sharp`, `ImageMagick`, or similar) to ensure the
  file conforms to expected image formats and strips malicious payloads hidden in metadata or file structure.
- **Metadata Removal**: Strip all metadata (EXIF data) from the image to avoid any harmful information, including
  possible scripts embedded within the metadata. The re-encoders here write no EXIF, XMP, IPTC or ICC profile, and turn
  the pixels by the EXIF orientation first, so a phone photo stays upright.
- **Content Moderation**: Optionally, integrate content moderation tools to detect inappropriate or harmful content (
  NSFW images, etc.).

### 4. **Sanitizing File Paths and Storage**

- **Use Safe Filenames**: Sanitize the filename by removing special characters, spaces, or potential malicious scripts
  that could be embedded in the name. Consider renaming the file (e.g., UUIDs or hash-based filenames).
- **Safe Directory Storage**: Store files in secure directories with appropriate permissions. Ensure the storage
  directory is not publicly accessible without authentication.
- **Isolate Temporary Storage**: Store uploads in a temporary folder and only move them to a permanent storage after
  passing validation and security checks.
- **Mind who can read the temp folder**: `storeUploadAsTemp` writes with the default mode, `0666` minus the `umask`
  (`0644` under `022`), into `/tmp`, which every local account can list. On a shared host give the uploads a folder of
  your own (`dir`, `tempDir`) that only your service and the `clamd` user can enter, and run with a `umask` such as
  `027`. The file is then `0640`: `clamd` must be in the group that owns it, or the folder needs a default ACL that
  gives the `clamd` user read access (an ACL on the folder alone does not reach the files in it).
- **The `mode` option, and the way it can break the scan**: `mode` of `storeUploadAsTemp` (`tempMode` of
  `uploadTempImage` and `uploadTempPdf`, which also gives it to the WebP) creates the file with that mode, for example
  `0o640`; the default does not change. `tempMode` must include `0o600`, one rule for both uploaders
  (`uploadTempImage` always writes, `uploadTempPdf` writes only with `reEncode`, and a PDF stored without it is only read
  and would work with fewer bits, but the mode is refused all the same): any other value is a `TypeError`. A file or link already at the path of the WebP refuses `uploadTempImage` when a
  `tempMode` is set. A mode that `clamd` cannot read makes it refuse **every** upload when it reads
  the file by path, as it does through a unix socket: `0o600` when `clamd` runs as another user than your service, `0o640` when its user is not in the file's group.
  `scanVirus` then ends as `VirusScanError` (`SCAN_FAILED`) for each upload. A `clamd` reached over TCP gets the bytes
  over the connection and does not need to read the file. Try one upload after you set it.

### 5. **Content Delivery Considerations**

- **Restrict Image Types in Responses**: When serving user-uploaded files, ensure that only valid image MIME types are
  sent in response headers to prevent arbitrary file downloads.
- **Rate Limiting**: Implement rate limiting on uploads to prevent abuse through too many file uploads or large files
  that could overload your server.

### 6. **Image Processing Safety**

- **Use Secure Libraries**: Use well-maintained libraries like `Sharp` or `Jimp` to resize or manipulate images, as
  opposed to directly handling binary file operations which could be unsafe.
- **Avoid Shell Commands**: Avoid invoking command-line tools like `ImageMagick` with untrusted user input, as this
  could introduce vulnerabilities (e.g., ImageTragick).

### 7. **Use HTTPS**

- **Secure Uploads via HTTPS**: Always enforce HTTPS for file uploads to prevent man-in-the-middle attacks where an
  attacker could alter the image or inject malicious content.

### 8. **Audit Logging**

- **Log Upload Activity**: Maintain logs of all file upload activities, including the user's IP address, filename, and
  timestamp, for future auditing or debugging.

By following these steps, you can significantly reduce the risk of security issues when handling image uploads.

## PDF documents

A PDF can run scripts, start programs, send form data, carry other files and keep who wrote it. `uploadTempPdf` scans
it and returns the uploaded bytes unless `reEncode` is given.

- **Re-encode what you serve**: `uploadTempPdf(pdf, { reEncode: true })`, or `reEncodePdf(path, { strip })`, writes the
  file again with MuPDF (optional peer `mupdf`). The new file holds no earlier version and no encryption.
- **Choose what to remove**: `javaScript`, `actions`, `embeddedFiles`, `multimedia` and `metadata` are removed by
  default; `links`, `forms` and `annotations` on request. `forms` takes the filled-in values off the page. An
  address stays only when its scheme is in `linkSchemes` (default `http`, `https` and `mailto`): `file:`, `smb:`,
  `tel:`, `javascript:`, a network share, and a relative address in a file with no `/Base` go, and `javascript:` goes
  even when listed while `javaScript` is on. `strip: { links: true }` removes every address.
- **Know the limit**: pages are not turned into images. Pictures and fonts inside the PDF are copied as they are. Serve
  uploads as downloads, and convert hostile files in a sandbox.
- **Mind the load**: each re-encode runs in its own worker thread, four at most at once, each ended after `timeout`
  (30 s by default). Further files wait in line, `maxWaiting` of them at most (100 by default), and one more is
  refused: rate limit your uploads. A file is refused when it declares more objects than its size allows (10 000 plus
  one for each 4 bytes, 500 000 at most, now or after MuPDF rebuilds its table), holds more values than its size allows
  (500 000 plus 4 for each byte, 4 000 000 at most; removing the entries of a huge dictionary counts too), makes MuPDF
  ask for more memory than a budget that grows with the file (128 MiB, 32 bytes for each byte, 1 KiB for each allowed
  object and 256 bytes for each allowed value: 300 MiB for 31 KB) and is never more than 512 MiB, whatever the file is
  padded with, or needs more than 256 MB of the heap of its thread (a very dense file, millions of values under 5 MiB,
  is refused for that). Measured (Node 26.13.1), one thread takes up to 1.03 GiB and four at once up to 3.6 GiB, refused
  files included (another series found 4.05 GB for four): budget 4.5 GiB for four, and put a memory limit around the
  process. A file is refused for its memory, whatever it holds, from about 106 MB when it has a few objects, and from some
  60 to 80 MB when it has tens of thousands (10 000 pages of one image: 72.4 MB passes, 78.4 MB is refused; the ceiling is
  applied at the first growth that would pass it, so these sizes move by some megabytes); `reEncodePdf` has no
  size limit of its own, and `uploadTempPdf` stops at `maxFileSize`, 5 MiB by default: keep it under 50 MB with `reEncode`.
  Time is bounded by `timeout` and `maxWaiting` only, and a small file can use all of `timeout` (100 KB, one object
  stream of 20 000 dictionaries and 1 000 table entries that name it: 33 s on a busy machine, about 1.8 times what it took
  before the load pass that reads each object once before any rule runs): pass a lower `timeout` for sources you do not
  trust. A string of more than 64 KiB behind
  a URI action is read as a script address and the action goes. The type of an action and the subtype of an annotation
  are read as a name or as a string (hardening that fails closed, a change from 11.0.0) and counted among the values, so
  a string of megabytes behind thousands of them is refused; a string of more than 64 bytes there is no type. A process started with
  `--frozen-intrinsics` cannot set the memory limit, and refuses every file (it ran there with no limit before). Every
  object is read once before any rule runs, so a file that MuPDF rebuilds (an object with a wrong offset) is rebuilt
  there, before anything is removed, and is then walked a second time as a safeguard: `strip` is still no sandbox,
  convert files you do not trust in one.

## 3D models (GLB)

A GLB is not an image, and the list above does not cover it. A binary glTF is a JSON document plus binary data, so the
hostile cases are different: the JSON can point at files on your server or at remote URLs, a few bytes of header can
claim a texture of 100 000 by 100 000 pixels or a billion triangles, compressed geometry can claim a huge decoded size,
and `extras` and unknown extensions carry data nobody checked.

- **Check the container first**: `glTF` magic, version 2, the length in the header against the real length, one JSON
  chunk then at most one BIN chunk, and a size limit (`checkGlbContainer`).
- **Bound the nesting of the JSON**: arrays and objects nested deeper than 64 levels are refused (`JSON_INVALID`),
  measured on the text before it is parsed. The Khronos validator recurses on nested arrays and overflows its stack,
  outside any `try`, a few thousand levels down: a chunk of 40 kilobytes nested 20 000 deep would end the host process. A number outside
  the range of a double (`1e400`) is refused too, as `JSON_INVALID`: it parses as `Infinity`, which the validator cannot
  read and which ends the process the same way. This covers the whole JSON, `extras` included.
- **Refuse a size that is not an integer**: every `count`, `byteOffset`, `byteLength` and `byteStride`, and the node,
  primitive, image and buffer view indices the limits follow, must be a non-negative integer when it is present. A string,
  a fraction or `null` is refused (`JSON_INVALID`), because the glTF reader turns it into a number and allocates for it
  while the limits saw `0`.
- **Refuse every `uri`**: only the embedded GLB buffer is allowed. A relative path, an absolute path, `file:`, `http:`
  and `data:` are all rejected.
- **Allowlist the extensions**: reject the rest, `KHR_interactivity` always. No Draco, because nothing here can decode it.
- **Limit what the file declares**: triangles and vertices (counted once for every node that instances a mesh, and once for a mesh that no node uses), accessors (sparse counts too), meshes, nodes, the depth of the
  node hierarchy (`maxNodeDepth`, 256 by default, a loop always refused, as `VALIDATOR_ERROR`: the validator recurses once per level and its time grows
  with the depth (5000 levels took about 3 s in the worker thread, 9000 about 10 s), so keep a raised `maxNodeDepth` in the low thousands at most; a
  breaking change for deeper files, which were accepted through 11.0.0), materials, textures, animations, buffer bytes, and the width and height of
  each texture read from its image header, before any decode. A KTX2 header must be a plain 2D image (no depth, at most
  one layer, one face), its byte ranges and levels must end inside the image, and no level may declare more inflated
  bytes (`uncompressedByteLength`) than its scheme and its texels allow, or it is `IMAGE_UNREADABLE`. A scene whose
  `nodes` list names the same node twice is refused (`VALIDATOR_ERROR`) from the JSON, before the validator: the
  validator reports it too, but walks the subtree below the node again for every entry, and with its 20 000-message
  limit that costs about 9 s for 119 KB (22 ms at 100), so the check is not optional.
- **Limit what reading costs**: many accessors or images may point at the same bytes, and an accessor may have no bytes
  at all; the reader makes an array for each. The sum over all accessors (`maxAccessorBytes`) and over all images
  (`maxImageBytes`) is checked before anything reads the data.
- **Validate, then rewrite**: run the Khronos glTF Validator (a report that reaches its message limit is validated again
  with the kinds of message that filled it ignored, and refused if it is still cut short, so warnings cannot hide an
  error), rewrite the model through glTF Transform (drop `extras`, `asset.extras` included, and any morph target name that is not a string, since the writer builds `extras.targetNames` from those names; unknown extensions and
  unused data, decode-test and re-encode meshopt data), re-encode PNG, JPEG and WebP textures with `sharp`, and write a
  fresh GLB, no bigger than `maxOutputBytes`. Check the new file again. `asset.copyright` is kept.
- **Return a verdict, do not throw**: `sanitiseGlb` gives `accepted` or `rejected` with reasons that carry a machine
  code, also for a node chain so deep that the validator runs out of stack (`VALIDATOR_FAILED`); misuse and a full line
  throw (`Error('Too many GLB files are waiting to be sanitised')` when `maxWaiting` calls already wait; the caller
  answers busy), and so does an error of the worker thread that is no limit. A failed write is `REWRITE_FAILED`.
  `sanitiseGlbFile` deletes the file on a rejection, on a full line, and also when the sanitiser throws or the write of
  the clean copy fails (it then throws the original error); a result over `maxOutputBytes` is a rejection, so it never
  replaces the stored file. The peers of the sanitiser load in the worker thread at each call: a missing one is an
  `ERR_MODULE_NOT_FOUND` error at the first call, not at import, and the file is deleted then.
- **Bound the output and the load**: the file that comes in is bounded by `maxBytes` and the sanitised one by
  `maxOutputBytes` (twice `maxBytes` by default): a small file can give a result many times its size (a test file of
  27 KB gave 750 KB), and over the limit it is refused as `LIMIT_EXCEEDED`. The sanitiser runs in a worker thread with
  256 MB of heap and a `timeout` (30 000 ms by default), at most four threads at once, and at most `maxWaiting` (100)
  calls waiting. A file that needs more heap is refused as `OUT_OF_MEMORY` and one that takes longer than `timeout` as
  `TIMEOUT`. **The heap limit of the thread is not a guarantee, and on Node 24 it missed two shapes that 11.0.0
  accepted on the main thread**: a 4 MiB JSON chunk of 1 390 000 empty texture `samplers`, and 500 scenes over one
  root of 10 000 nodes, ended the whole process (V8's fatal out-of-memory error, exit code 134) on Node 24.14.0 and
  24.22.1 with the limit at 256 MB, while Node 26.13.1 refused them as `OUT_OF_MEMORY`. No other value of the limit was a
  guarantee: with the two counts raised, five runs for each value (64, 128, 192, 256 and 384 MB), the samplers ended the
  process in 5, 0, 3, 5 and 5 runs on 24.14.0 and in 4, 0, 3, 5 and 5 runs on 24.22.1, and the 500 scenes in 0, 0, 0, 4 and
  0 runs on 24.14.0 and in 0, 0, 0, 5 and 0 runs on 24.22.1 (refused as `OUT_OF_MEMORY` in the others); 26.13.1 refused
  both in every run.
  Two counts now refuse such files before the heap is used: `maxJsonObjects` (100 000 arrays and objects in the JSON)
  and `maxScenes` (32), both `LIMIT_EXCEEDED`, in 0.07 to 0.2 s on a quiet host (one run each on Node 24.14.0, 24.22.1 and
  26.13.1; 0.2 to 0.9 s at a load average of 80, five runs each of two shapes on four Node versions). They are
  breaking for a file that 11.0.0 accepted over them. A host on Node 24 that takes uploads from a source it does not
  trust keeps them, and `maxJsonBytes`, at their defaults or lower, and bounds the memory of the process from outside:
  no Node version is safe from a single allocation that is large enough (a worker with the same limit that parses a text
  of 6 million `{}` ended the process on Node 22.22.1, 24.14.0, 24.22.1 and 26.13.1), and a shape that allocates much
  with fewer items was not looked for. The thread costs about 70 to 80 ms for every file, and about 21 MB of memory per
  running thread. The number of skins, cameras, texture samplers, primitives and animation samplers is not limited by
  the policy except through `maxJsonObjects`, and the work grows with products of such counts (shared scene roots,
  shared accessor data, skins over a deep hierarchy, from a second to a minute in the validator and glTF Transform, each
  shape with its figures under Mind the load in `docs/code/files.md`): `timeout` is what bounds the time, and a call
  holds its place for up to that long. Pass a lower `timeout` for a source you do not trust, and rate limit your
  uploads: a full line throws the busy error for everybody behind it.
- **Still scan it**: the sanitiser looks at structure, not at signatures. Run `scanVirus` on the stored file.
- **Raise the upload cap on purpose**: `storeUploadAsTemp` stops at 5 MiB unless you pass a bigger `maxFileSize`.

The pieces are `validateGlbExtension`, `validateMimeTypeGlb`, `checkGlbContainer`, `sanitiseGlb` and `sanitiseGlbFile`, with
the limits in `GLB_POLICY_DEFAULTS` and the reason codes in `GLB_REJECT_CODES`. Reference: `docs/code/files.md`.
