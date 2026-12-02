import type { IGlbPolicy } from '../../files/GLB_POLICY_DEFAULTS.mjs'
import type { IGlbReason, IGlbStats } from '../../files/IGlbSanitiseResult.mjs'
import { limitReasons } from './glbReason.mjs'
import { childOf, countOf, field, type IJsonObject, isObject, listOf } from './jsonAccess.mjs'

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0)

/** Bytes of one component, by glTF `componentType`. */
const COMPONENT_BYTES = new Map<unknown, number>([
	[5120, 1],
	[5121, 1],
	[5122, 2],
	[5123, 2],
	[5125, 4],
	[5126, 4]
])

/** Components of one element, by accessor `type`. `MAT4`, the biggest one with 16, is what any other value counts as. */
const TYPE_COMPONENTS = new Map<unknown, number>([
	['SCALAR', 1],
	['VEC2', 2],
	['VEC3', 3],
	['VEC4', 4],
	['MAT2', 4],
	['MAT3', 9]
])

/**
 * What the reader allocates for one accessor: `count` elements, whether the data is in a buffer view, sparse or absent.
 * An unknown `type` or `componentType` counts as the biggest the reader knows; the validator refuses such a file anyway.
 */
const accessorBytes = (accessor: IJsonObject): number =>
	countOf(field(accessor, 'count')) *
	(TYPE_COMPONENTS.get(field(accessor, 'type')) ?? 16) *
	(COMPONENT_BYTES.get(field(accessor, 'componentType')) ?? 8)

/**
 * How many objects each top-level collection holds, against its limit. Images count against `maxTextures` too, since
 * every image is a texture payload. Scenes are counted for a reason of their own: the validator and glTF Transform walk
 * everything below the root of every scene, so the cost of a file grows with the scenes that name the same nodes. Fills
 * `nodes`, `meshes`, `materials`, `textures`, `animations` and `accessors` in `stats`.
 */
export function checkGlbCounts(json: IJsonObject, policy: IGlbPolicy, stats: IGlbStats): IGlbReason[] {
	const size = (key: string): number => listOf(field(json, key)).length
	stats.nodes = size('nodes')
	stats.meshes = size('meshes')
	stats.materials = size('materials')
	stats.textures = size('textures')
	stats.animations = size('animations')
	stats.accessors = size('accessors')
	return [
		...limitReasons('maxNodes', 'nodes', stats.nodes, policy.maxNodes),
		...limitReasons('maxMeshes', 'meshes', stats.meshes, policy.maxMeshes),
		...limitReasons('maxMaterials', 'materials', stats.materials, policy.maxMaterials),
		...limitReasons('maxTextures', 'textures', stats.textures, policy.maxTextures),
		...limitReasons('maxTextures', 'images', size('images'), policy.maxTextures),
		...limitReasons('maxAnimations', 'animations', stats.animations, policy.maxAnimations),
		...limitReasons('maxAccessors', 'accessors', stats.accessors, policy.maxAccessors),
		...limitReasons('maxScenes', 'scenes', size('scenes'), policy.maxScenes)
	]
}

/**
 * The biggest accessor `count`, the sum of every `sparse.count` and the bytes of all accessors together, against their
 * limits. The last one stops a small file whose accessors read the same bytes over and over, or have no bytes at all:
 * the reader allocates an array for each of them. Reads the JSON only, never the data.
 */
export function checkGlbAccessors(json: IJsonObject, policy: IGlbPolicy): IGlbReason[] {
	const accessors = listOf(field(json, 'accessors')).filter(isObject)
	const biggest = accessors.reduce((max, accessor) => Math.max(max, countOf(field(accessor, 'count'))), 0)
	const sparse = sum(accessors.map((accessor) => countOf(field(childOf(accessor, 'sparse'), 'count'))))
	const bytes = sum(accessors.map(accessorBytes))
	return [
		...limitReasons('maxAccessorElements', 'the biggest accessor', biggest, policy.maxAccessorElements),
		...limitReasons('maxSparseElements', 'the sparse accessors', sparse, policy.maxSparseElements),
		...limitReasons('maxAccessorBytes', 'the accessors together', bytes, policy.maxAccessorBytes)
	]
}

/** Decoded size of one `EXT_meshopt_compression` buffer view: the decoder allocates `count * byteStride` bytes. */
const meshoptBytes = (view: IJsonObject): number => {
	const meshopt = childOf(childOf(view, 'extensions'), 'EXT_meshopt_compression')
	return countOf(field(meshopt, 'count')) * countOf(field(meshopt, 'byteStride'))
}

/**
 * The declared size of every buffer plus the decoded size of every meshopt buffer view, against `maxBufferBytes`. The
 * decoder allocates `count * byteStride` before it reads one byte, so a tiny file can ask for gigabytes.
 */
export function checkGlbBuffers(json: IJsonObject, policy: IGlbPolicy, stats: IGlbStats): IGlbReason[] {
	const declared = sum(
		listOf(field(json, 'buffers'))
			.filter(isObject)
			.map((buffer) => countOf(field(buffer, 'byteLength')))
	)
	const decoded = sum(listOf(field(json, 'bufferViews')).filter(isObject).map(meshoptBytes))
	stats.bufferBytes = declared + decoded
	return limitReasons('maxBufferBytes', 'the buffers', stats.bufferBytes, policy.maxBufferBytes)
}
