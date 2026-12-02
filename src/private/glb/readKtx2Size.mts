import type { IImageSize } from './IImageSize.mjs'

const KTX2_LEVEL_INDEX = 80
const KTX2_LEVEL_BYTES = 24
const KTX2_MAX_LEVELS = 32

/** `supercompressionScheme`: no supercompression, and Basis Universal's own (BasisLZ, for ETC1S). 2 is Zstandard, 3 ZLIB. */
const SCHEME_NONE = 0
const SCHEME_BASISLZ = 1

/**
 * The most bytes one texel takes in any `vkFormat`: `R64G64B64A64` has 4 channels of 8 bytes. A block-compressed format
 * takes at most 16 bytes for a block that covers at least one texel, so it never needs more per texel than that. A level
 * cannot hold more bytes than its texels times this, whatever the format, so the bound needs no list of formats.
 */
const KTX2_MAX_TEXEL_BYTES = 32n

const u32 = (view: DataView, at: number): bigint => BigInt(view.getUint32(at, true))

const u64 = (view: DataView, at: number): bigint => view.getBigUint64(at, true)

/** A side of a level: half of the side above it, rounded down, never under 1 texel. */
const levelSide = (side: number, level: number): bigint => {
	const shifted = BigInt(side) >> BigInt(level)
	return shifted > 0n ? shifted : 1n
}

/**
 * The most bytes the level may declare in `uncompressedByteLength`, the size of its data once it is inflated, and what
 * the KTX 2.0 specification makes of that field per `supercompressionScheme`:
 * - none: it "must have the same value" as `byteLength`, so the level's own bytes in the file are the bound;
 * - BasisLZ: "the value must be 0";
 * - Zstandard, ZLIB, or any other: nothing is fixed but the layout of the inflated data (the texels of the level, in
 *   blocks), so the bound is the most the texels of the level can take.
 * A viewer that inflates a level sizes its buffer from this field, so a header that declares 2^63 asks for an allocation
 * that no texture of the declared size needs.
 */
function inflatedLimit(view: DataView, scheme: number, level: number, length: bigint): bigint {
	if (scheme === SCHEME_NONE) {
		return length
	}
	if (scheme === SCHEME_BASISLZ) {
		return 0n
	}
	return KTX2_MAX_TEXEL_BYTES * levelSide(view.getUint32(20, true), level) * levelSide(view.getUint32(24, true), level)
}

/**
 * Every level of the index (64 bit byte offset, 64 bit byte length, 64 bit inflated length) must end inside the file and
 * must not declare more inflated bytes than its texels can hold, see `inflatedLimit`.
 */
function ktx2LevelsFit(view: DataView, levels: number): boolean {
	const size = BigInt(view.byteLength)
	const scheme = view.getUint32(44, true)
	for (let level = 0; level < levels; level++) {
		const at = KTX2_LEVEL_INDEX + level * KTX2_LEVEL_BYTES
		const length = u64(view, at + 8)
		if (u64(view, at) + length > size || u64(view, at + 16) > inflatedLimit(view, scheme, level, length)) {
			return false
		}
	}
	return true
}

/**
 * The three other ranges of the file the header names, each from the start of the file, must end inside it: the data
 * format descriptor (32 bit offset and length), the key/value data (32 bit) and the supercompression global data (64 bit).
 * A range that is absent is a length of 0.
 */
const ktx2RangesFit = (view: DataView): boolean => {
	const size = BigInt(view.byteLength)
	return u32(view, 48) + u32(view, 52) <= size && u32(view, 56) + u32(view, 60) <= size && u64(view, 64) + u64(view, 72) <= size
}

/**
 * True for a plain 2D image: no depth (`pixelDepth` 0), at most one layer (`layerCount` 0 or 1) and one face (`faceCount`
 * 1). `KHR_texture_basisu` allows nothing else. `maxTextureSide` and `maxTexturePixels` read the width and the height only,
 * so a header that adds depth, layers or cube faces would claim a texture far over them.
 */
const ktx2IsPlain2d = (view: DataView): boolean =>
	// `pixelDepth` is only tested against 0, which reads the same in either byte order, so it takes the default
	view.getUint32(28) === 0 && view.getUint32(32, true) <= 1 && view.getUint32(36, true) === 1

/**
 * Width and height from the KTX2 header, once the image is plain 2D, its other byte ranges and its level index check out,
 * and no level declares more inflated bytes than its texels can hold (`null` otherwise). `levelCount` must be 1 to 32:
 * the specification allows 0 only for formats that are not block-compressed, and Basis Universal is block-compressed.
 * Throws when the header is cut short.
 */
export function readKtx2(view: DataView): IImageSize | null {
	const levels = view.getUint32(40, true)
	if (levels < 1 || levels > KTX2_MAX_LEVELS || !ktx2IsPlain2d(view) || !ktx2RangesFit(view) || !ktx2LevelsFit(view, levels)) {
		return null
	}
	return { width: view.getUint32(20, true), height: view.getUint32(24, true) }
}
