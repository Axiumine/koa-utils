import type { IGlbReason } from '../../files/IGlbSanitiseResult.mjs'
import { MAX_REASONS } from './glbReason.mjs'
import { field, type IJsonObject, isCount, isObject, listOf } from './jsonAccess.mjs'

/** Keys that lead from an object of a collection to one value, such as `['sparse', 'count']`. */
type IPath = readonly string[]

/** Where an element of the file sits (`['accessors', 3]`) and the element itself, whatever it is. */
interface IItem {
	at: readonly (string | number)[]
	object: unknown
}

/** An item and the paths below it that must hold an integer. */
interface ISubject extends IItem {
	paths: readonly IPath[]
}

const MESHOPT = 'EXT_meshopt_compression'

/**
 * Per collection, every value the sanitiser reads as a size, an offset or a position and the glTF reader coerces to a
 * number on its own: `'100000' * 16` allocates 1.6 MB, `[7]` is index 7, `1e5 + 0.5` is not an integer at all. The size
 * and offset fields feed the allocation limits, the references feed the geometry and image checks.
 */
const COLLECTIONS: readonly (readonly [string, readonly IPath[]])[] = [
	[
		'accessors',
		[['count'], ['byteOffset'], ['sparse', 'count'], ['sparse', 'indices', 'byteOffset'], ['sparse', 'values', 'byteOffset']]
	],
	['buffers', [['byteLength']]],
	[
		'bufferViews',
		[
			['buffer'],
			['byteOffset'],
			['byteLength'],
			['byteStride'],
			['extensions', MESHOPT, 'buffer'],
			['extensions', MESHOPT, 'byteOffset'],
			['extensions', MESHOPT, 'byteLength'],
			['extensions', MESHOPT, 'byteStride'],
			['extensions', MESHOPT, 'count']
		]
	],
	['images', [['bufferView']]],
	['nodes', [['mesh']]]
]

/** What the geometry check reads from a primitive: the draw mode and the two accessors that give vertices and triangles. */
const PRIMITIVE_PATHS: readonly IPath[] = [['mode'], ['indices'], ['attributes', 'POSITION']]

/** The elements of the array `parent[key]`, each with its place in the file. A `parent` that is no object has none. */
function* itemsOf(parent: unknown, base: readonly (string | number)[], key: string): Generator<IItem> {
	for (const [index, object] of listOf(isObject(parent) ? field(parent, key) : undefined).entries()) {
		yield { at: [...base, key, index], object }
	}
}

function* subjectsOf(json: IJsonObject): Generator<ISubject> {
	for (const [key, paths] of COLLECTIONS) {
		for (const item of itemsOf(json, [], key)) {
			yield { ...item, paths }
		}
	}
	for (const mesh of itemsOf(json, [], 'meshes')) {
		for (const item of itemsOf(mesh.object, mesh.at, 'primitives')) {
			yield { ...item, paths: PRIMITIVE_PATHS }
		}
	}
}

/** The value at the end of `path`, `undefined` when a step is missing or is not an object. */
const valueAt = (object: unknown, path: IPath): unknown =>
	path.reduce<unknown>((value, key) => (isObject(value) ? field(value, key) : undefined), object)

/** Where every value that is present and not a non-negative integer sits, one place after the other. */
function* badLocations(json: IJsonObject): Generator<readonly (string | number)[]> {
	for (const { at, object, paths } of subjectsOf(json)) {
		for (const path of paths) {
			const value = valueAt(object, path)
			if (value !== undefined && !isCount(value)) {
				yield [...at, ...path]
			}
		}
	}
}

const reasonFor = (location: readonly (string | number)[]): IGlbReason => {
	const pointer = `/${location.join('/')}`
	return { code: 'JSON_INVALID', pointer, message: `${pointer} is present and is not a non-negative integer` }
}

/**
 * Every size, offset and index the other checks and the glTF reader depend on must be a non-negative integer number when
 * it is present: `count`, `byteOffset`, `byteLength` and `byteStride` of accessors, sparse accessors (with their indices
 * and values), buffers, buffer views and `EXT_meshopt_compression`, plus `mesh` of a node, `bufferView` of an image,
 * `buffer` of a buffer view and `mode`, `indices` and `POSITION` of a primitive. The other checks read such a value with
 * `countOf` or `itemOf`, which turn anything else into `0` or an empty object, while the reader coerces a string or an
 * array into a number and allocates for it. Refusing the value here closes that gap, whatever the validator says. At most
 * `MAX_REASONS` reasons are made. Reads the JSON only.
 */
export function checkGlbIntegers(json: IJsonObject): IGlbReason[] {
	const reasons: IGlbReason[] = []
	for (const location of badLocations(json)) {
		reasons.push(reasonFor(location))
		if (reasons.length === MAX_REASONS) {
			break
		}
	}
	return reasons
}
