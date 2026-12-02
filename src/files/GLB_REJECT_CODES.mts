/**
 * The closed reasons a GLB upload is rejected for (see `IGlbReason` in `IGlbSanitiseResult`):
 *
 * - `GLB_TOO_LARGE`: the file is bigger than `maxBytes`.
 * - `GLB_TRUNCATED`: the file is shorter than the 12 byte header plus one chunk header.
 * - `GLB_BAD_MAGIC`: the first four bytes are not `glTF`.
 * - `GLB_BAD_VERSION`: the container version is not 2.
 * - `GLB_LENGTH_MISMATCH`: the length in the header differs from the real size of the file.
 * - `GLB_BAD_CHUNKS`: the chunks are not exactly one JSON chunk followed by at most one BIN chunk, or one of them overruns the file.
 * - `GLB_JSON_TOO_LARGE`: the JSON chunk is bigger than `maxJsonBytes`.
 * - `JSON_INVALID`: the JSON chunk is not UTF-8 text holding one JSON object, or that object nests arrays and objects more
 *   than 64 levels deep, or a number in it is outside the range of a double (`1e400`), or a size, offset or index field
 *   (`count`, `byteOffset`, `byteLength`, `byteStride`, a `mesh`, `bufferView` or `buffer` reference and the like) is
 *   present and is not a non-negative integer. The last kind of reason carries a `pointer`.
 * - `URI_EXTERNAL`: a buffer or image points at a file or a URL. Only the embedded GLB buffer is allowed.
 * - `URI_DATA`: a buffer or image carries a `data:` URI. Only the embedded GLB buffer is allowed.
 * - `EXTENSION_FORBIDDEN`: the file uses an extension that is always refused (`KHR_interactivity`).
 * - `EXTENSION_NOT_ALLOWED`: the file uses an extension that is not in `allowedExtensions`.
 * - `LIMIT_EXCEEDED`: a count, a size or the depth of the node hierarchy is over the limit named in `limit` (see
 *   `IGlbPolicy`). The sanitised file over `maxOutputBytes` is this too.
 * - `IMAGE_UNREADABLE`: an image has no bytes inside the BIN chunk, or its header cannot be read, or the header of a KTX2
 *   image is readable but declares a depth, more than one layer or faces other than one (`KHR_texture_basisu` allows a
 *   plain 2D image only, and the size limits read width and height only), or a byte range or a level that reaches past the
 *   image, or a level that declares more inflated bytes (`uncompressedByteLength`) than its texels can hold.
 * - `IMAGE_UNSUPPORTED`: the bytes of an image are not PNG, JPEG, WebP or KTX2.
 * - `IMAGE_FORMAT_MISMATCH`: the `mimeType` of an image names another format than its bytes.
 * - `IMAGE_DECODE_FAILED`: the image passed the header check but could not be decoded and re-encoded.
 * - `VALIDATOR_ERROR`: the Khronos glTF Validator reported an error, or stopped at its message limit, also on a second run
 *   that ignored the kinds of message that filled the first list, before it had checked the whole file. A scene whose
 *   `nodes` list names a node twice is this code as well (`DUPLICATE_ELEMENTS`), and so is a node hierarchy with a loop
 *   (`NODE_LOOP`, the reason carries a `pointer` to a node on the loop): both are refused from the JSON, before the
 *   validator runs, because the validator walks the subtree again for every entry, and a loop makes its walk as deep as
 *   the longest path it can find through the loop, which can overflow its stack.
 * - `VALIDATOR_FAILED`: the Khronos glTF Validator crashed on the file, or ran out of stack on it (a node chain tens of
 *   thousands of levels deep, which only a raised `maxNodeDepth` and `maxNodes` lets in).
 * - `MESHOPT_DECODE_FAILED`: the `EXT_meshopt_compression` data does not decode.
 * - `READ_FAILED`: the glTF Transform reader could not read the file.
 * - `REWRITE_FAILED`: glTF Transform could not write the clean copy (for example the meshopt encoder refused geometry that
 *   the validator accepted). The file is refused, nothing is thrown.
 * - `OUTPUT_INVALID`: the rewritten file failed its own check (validator or decode). Never expected: the input is rejected instead.
 * - `OUT_OF_MEMORY`: the worker thread of the call needed more of the heap of JavaScript than it may take (256 MB). The
 *   file is refused, and no other code is given: the stage it was in is not known. Not the same as `LIMIT_EXCEEDED`, which
 *   is a number counted in the file.
 * - `TIMEOUT`: the worker thread took longer than the `timeout` of the call (30 000 ms by default), waiting for a turn not
 *   counted. The file is refused. A host under load can give it for a file that is fine: the time is a limit of this
 *   process and not of the file alone.
 */
export const GLB_REJECT_CODES = [
	'GLB_TOO_LARGE',
	'GLB_TRUNCATED',
	'GLB_BAD_MAGIC',
	'GLB_BAD_VERSION',
	'GLB_LENGTH_MISMATCH',
	'GLB_BAD_CHUNKS',
	'GLB_JSON_TOO_LARGE',
	'JSON_INVALID',
	'URI_EXTERNAL',
	'URI_DATA',
	'EXTENSION_FORBIDDEN',
	'EXTENSION_NOT_ALLOWED',
	'LIMIT_EXCEEDED',
	'IMAGE_UNREADABLE',
	'IMAGE_UNSUPPORTED',
	'IMAGE_FORMAT_MISMATCH',
	'IMAGE_DECODE_FAILED',
	'VALIDATOR_ERROR',
	'VALIDATOR_FAILED',
	'MESHOPT_DECODE_FAILED',
	'READ_FAILED',
	'REWRITE_FAILED',
	'OUTPUT_INVALID',
	'OUT_OF_MEMORY',
	'TIMEOUT'
] as const

/** One of {@link GLB_REJECT_CODES}. */
export type IGlbRejectCode = (typeof GLB_REJECT_CODES)[number]
