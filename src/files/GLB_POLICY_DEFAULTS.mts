/**
 * What `sanitiseGlb` accepts. Every field has a safe default in {@link GLB_POLICY_DEFAULTS}; the caller passes only the
 * fields it wants to change. Every limit is a positive integer: a `0`, a negative number, a float or a `NaN` is a
 * programming error and throws.
 */
export interface IGlbPolicy {
	/** Bytes of the whole GLB file that comes in. The sanitised file is bounded by `maxOutputBytes`, not by this. */
	maxBytes: number
	/**
	 * Bytes of the sanitised file. A result over it is refused as `LIMIT_EXCEEDED` with `limit: 'maxOutputBytes'`, and
	 * `sanitiseGlbFile` then deletes the stored file as it does for every refusal. The check runs after the file has been
	 * written, so it bounds what is stored or served, not the memory the write took. Not given: twice the value of
	 * `maxBytes`, because the sanitiser writes every accessor again by itself and re-encodes the textures.
	 */
	maxOutputBytes: number
	/** Bytes of the JSON chunk. */
	maxJsonBytes: number
	/**
	 * Objects and arrays in the JSON chunk, at any depth: every `{` and `[` outside a string, in `extras` and in extension
	 * data too. It bounds how many objects and arrays the parse builds, whatever the collections are called, which the byte
	 * limit does not: three bytes of `{},` are about 600 bytes of the heap once the validator has read them. It does not
	 * bound the items of a list of numbers: the index lists (`skins[].joints`, `scenes[].nodes`, `children`) hold no object
	 * for an item, so they are bounded only by `maxJsonBytes` and by the heap limit of the thread. Measured: 84 skins that
	 * each list the same 10 000 joints (4.2 MB of JSON, 10 176 objects and arrays) fill the 256 MB heap and are refused as
	 * `OUT_OF_MEMORY`, with no abort of the process on Node 24.14.0, 24.22.1 and 26.13.1 (3 runs each).
	 * Checked on the text, before it is parsed.
	 */
	maxJsonObjects: number
	/** Bytes of all buffers as declared in the JSON, plus the decoded size of every `EXT_meshopt_compression` view. */
	maxBufferBytes: number
	/** Triangles, counted once for every node that instances the mesh, and once for every mesh that no node instances. */
	maxTriangles: number
	/** Vertices, counted once for every node that instances the mesh, and once for every mesh that no node instances. */
	maxVertices: number
	/** Number of accessors. */
	maxAccessors: number
	/** `count` of the biggest single accessor, sparse or not. */
	maxAccessorElements: number
	/** Sum of the `sparse.count` of every accessor. */
	maxSparseElements: number
	/**
	 * Sum over every accessor of `count` times the bytes of one element, sparse accessors and accessors without a buffer
	 * view included. Several accessors may read the same bytes, and the reader copies them once for each. Not given: the
	 * value of `maxBufferBytes`.
	 */
	maxAccessorBytes: number
	/** Number of meshes. */
	maxMeshes: number
	/** Number of nodes. */
	maxNodes: number
	/**
	 * Depth of the node hierarchy: the nodes on the longest chain from a node down through `children`. A file whose nodes
	 * have no children has depth 1. A hierarchy with a loop is refused whatever the value, as `VALIDATOR_ERROR` and not as a
	 * limit. Any positive integer is taken, but a high value brings back what the limit prevents: the validator recurses once
	 * per level and its time grows with the depth (in the worker thread of `sanitiseGlb` a chain of 5000 levels took about 3 s
	 * and one of 9000 about 10 s), a call that takes longer than `timeout` is refused as `TIMEOUT`, and a chain of 40 000
	 * levels (with `maxNodes` raised as well) overflows the stack of the validator, and the file is refused as
	 * `VALIDATOR_FAILED` after 1.0 to 4.0 s (six runs each at a load average of 80: 1.2 to 1.7 s on Node 22.22.1, 1.0 to
	 * 4.0 s on 24.14.0, 1.4 to 3.7 s on 24.22.1 and 1.2 to 2.2 s on 26.13.1). Keep it in the low thousands at most.
	 */
	maxNodeDepth: number
	/** Number of scenes. Scenes that name the same nodes are walked once each, so the work grows with their number. */
	maxScenes: number
	/** Number of materials. */
	maxMaterials: number
	/** Number of textures, and of images. */
	maxTextures: number
	/** Number of animations. */
	maxAnimations: number
	/** Width or height of one image in pixels, read from its header. */
	maxTextureSide: number
	/** Sum of width times height over every image, read from the headers. */
	maxTexturePixels: number
	/**
	 * Sum of the bytes of every image. Several images may point at the same buffer view, and the reader copies it once for
	 * each. Not given: the value of `maxBytes`.
	 */
	maxImageBytes: number
	/** JPEG and WebP quality (1 to 100) used when the textures are re-encoded. PNG is always lossless. */
	textureQuality: number
	/** Extension names the file may declare. Every name must be one the sanitiser can rewrite. */
	allowedExtensions: readonly string[]
}

const MIB = 1024 * 1024

/**
 * The safe defaults of {@link IGlbPolicy}. A caller that wants one more extension spreads the list:
 * `{ allowedExtensions: [...GLB_POLICY_DEFAULTS.allowedExtensions, 'KHR_lights_punctual'] }`.
 *
 * `KHR_draco_mesh_compression` is not in the list: the sanitiser has no Draco decoder, so it could not check the data.
 * `KHR_interactivity` is refused whatever the list says.
 */
export const GLB_POLICY_DEFAULTS: Readonly<IGlbPolicy> = {
	maxBytes: 32 * MIB,
	maxOutputBytes: 64 * MIB,
	maxJsonBytes: 4 * MIB,
	maxJsonObjects: 100_000,
	maxBufferBytes: 128 * MIB,
	maxTriangles: 500_000,
	maxVertices: 1_000_000,
	maxAccessors: 5000,
	maxAccessorElements: 2_000_000,
	maxSparseElements: 100_000,
	maxAccessorBytes: 128 * MIB,
	maxMeshes: 1000,
	maxNodes: 10_000,
	maxNodeDepth: 256,
	maxScenes: 32,
	maxMaterials: 500,
	maxTextures: 100,
	maxAnimations: 100,
	maxTextureSide: 2048,
	maxTexturePixels: 64 * MIB,
	maxImageBytes: 32 * MIB,
	textureQuality: 90,
	allowedExtensions: [
		'KHR_materials_anisotropy',
		'KHR_materials_clearcoat',
		'KHR_materials_dispersion',
		'KHR_materials_emissive_strength',
		'KHR_materials_ior',
		'KHR_materials_iridescence',
		'KHR_materials_sheen',
		'KHR_materials_specular',
		'KHR_materials_transmission',
		'KHR_materials_unlit',
		'KHR_materials_volume',
		'KHR_texture_transform',
		'KHR_mesh_quantization',
		'EXT_meshopt_compression',
		'KHR_texture_basisu',
		'EXT_texture_webp'
	]
}
