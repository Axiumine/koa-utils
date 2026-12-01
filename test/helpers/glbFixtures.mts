// GLB fixtures built in-test w/ glTF Transform + sharp. No binary committed.
import {
	type Buffer as GltfBuffer,
	Document,
	Logger,
	type Material,
	type Primitive,
	type Texture,
	WebIO
} from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTTextureWebP, KHRMaterialsClearcoat, KHRTextureBasisu } from '@gltf-transform/extensions'
import { meshopt } from '@gltf-transform/functions'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'

interface ITextureSpec {
	format: 'png' | 'jpeg' | 'webp' | 'ktx2'
	width?: number
	height?: number
}

export interface IFixtureOptions {
	/** triangles in the one mesh, default 10 */
	triangles?: number
	/** shared vertices, indexed mesh. Default: none shared, 3 per triangle */
	vertices?: number
	/** nodes instancing the mesh, default 1 */
	nodes?: number
	textures?: ITextureSpec[]
	/** extras on every property kind */
	extras?: boolean
	/** meshopt compress geometry */
	compress?: boolean
	/** extra material nobody uses */
	unusedMaterial?: boolean
	/** KHR_materials_clearcoat on the material */
	clearcoat?: boolean
	/** UV accessor stored sparse, 2 nonzero elements */
	sparse?: boolean
}

export const makeIo = async (): Promise<WebIO> => {
	await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready])
	return new WebIO()
		.setLogger(new Logger(Logger.Verbosity.SILENT))
		.registerExtensions(ALL_EXTENSIONS)
		.registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder })
}

// deterministic noise → not solid, not shrunk to nothing
const noise = (width: number, height: number, channels: 3 | 4): Buffer => {
	const raw = Buffer.alloc(width * height * channels)
	for (let i = 0; i < raw.length; i++) raw[i] = (i * 37 + (i >> 3)) & 0xff
	return raw
}

export async function makeImage(
	format: 'png' | 'jpeg' | 'webp',
	width = 16,
	height = 16,
	withExif = false
): Promise<Uint8Array> {
	let image = sharp(noise(width, height, 3), { raw: { width, height, channels: 3 } })
	if (withExif) image = image.withExif({ IFD0: { Copyright: 'secret-exif' } })
	const out = format === 'png' ? image.png() : format === 'jpeg' ? image.jpeg() : image.webp()
	return new Uint8Array(await out.toBuffer())
}

// minimal KTX2: header, level index, dummy level data. Not decodable, header only. `shape` → pixelDepth, layerCount,
// faceCount of header. Default plain 2D: 0, 0, 1. `scheme` → supercompressionScheme, default 2 (Zstandard). Each level:
// 16 bytes of data, uncompressedByteLength 16, as spec says, except BasisLZ (1): spec says 0
export function makeKtx2(
	width: number,
	height: number,
	levels = 1,
	shape: { depth?: number; layers?: number; faces?: number; scheme?: number } = {}
): Uint8Array {
	const levelBytes = 16
	const dataStart = 80 + levels * 24
	const out = new Uint8Array(dataStart + levels * levelBytes)
	const view = new DataView(out.buffer)
	out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a])
	view.setUint32(16, 1, true)
	view.setUint32(20, width, true)
	view.setUint32(24, height, true)
	view.setUint32(28, shape.depth ?? 0, true)
	view.setUint32(32, shape.layers ?? 0, true)
	view.setUint32(36, shape.faces ?? 1, true)
	view.setUint32(40, levels, true)
	const scheme = shape.scheme ?? 2
	view.setUint32(44, scheme, true)
	view.setUint32(48, dataStart, true)
	for (let level = 0; level < levels; level++) {
		const at = 80 + level * 24
		view.setUint32(at, dataStart + level * levelBytes, true)
		view.setUint32(at + 8, levelBytes, true)
		view.setUint32(at + 16, scheme === 1 ? 0 : levelBytes, true)
	}
	return out
}

// PNG header w/ claimed size, no pixel data. Header read only → bomb
export function makeBombPng(width: number, height: number): Uint8Array {
	const out = new Uint8Array(33)
	const view = new DataView(out.buffer)
	out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
	view.setUint32(8, 13)
	out.set([0x49, 0x48, 0x44, 0x52], 12)
	view.setUint32(16, width)
	view.setUint32(20, height)
	out.set([8, 2, 0, 0, 0], 24)
	return out
}

async function imageFor(spec: ITextureSpec, doc: Document, withExif: boolean): Promise<Texture> {
	const { format, width = 16, height = 16 } = spec
	const texture = doc.createTexture(`tex-${format}`)
	if (format === 'ktx2') return texture.setImage(makeKtx2(width, height)).setMimeType('image/ktx2')
	return texture.setImage(await makeImage(format, width, height, withExif)).setMimeType(`image/${format}`)
}

function fillUvs(count: number, sparse: boolean): Float32Array<ArrayBuffer> {
	const uvs = new Float32Array(count * 2)
	if (sparse) {
		uvs[1] = 1
		uvs[5] = 2
		return uvs
	}
	for (let i = 0; i < uvs.length; i++) uvs[i] = (i % 7) / 7
	return uvs
}

function buildPrimitive(doc: Document, buffer: GltfBuffer, options: IFixtureOptions): Primitive {
	const { triangles = 10, vertices, sparse = false } = options
	const count = vertices ?? triangles * 3
	const positions = new Float32Array(count * 3)
	for (let i = 0; i < positions.length; i++) positions[i] = Math.sin(i)
	const position = doc.createAccessor('pos').setType('VEC3').setArray(positions).setBuffer(buffer)
	const uv = doc.createAccessor('uv').setType('VEC2').setArray(fillUvs(count, sparse)).setBuffer(buffer).setSparse(sparse)
	const primitive = doc.createPrimitive().setAttribute('POSITION', position).setAttribute('TEXCOORD_0', uv)
	if (vertices) {
		const indices = new Uint16Array(triangles * 3)
		for (let i = 0; i < indices.length; i++) indices[i] = i % count
		primitive.setIndices(doc.createAccessor('idx').setType('SCALAR').setArray(indices).setBuffer(buffer))
	}
	return primitive
}

// one texture per spec, bound to base colour, emissive, normal, occlusion in that order
async function attachTextures(doc: Document, material: Material, specs: ITextureSpec[], withExif: boolean): Promise<void> {
	const slots = [
		(t: Texture) => material.setBaseColorTexture(t),
		(t: Texture) => material.setEmissiveTexture(t),
		(t: Texture) => material.setNormalTexture(t),
		(t: Texture) => material.setOcclusionTexture(t)
	]
	for (const [index, spec] of specs.entries()) {
		slots[index]?.(await imageFor(spec, doc, withExif))
		if (spec.format === 'webp') doc.createExtension(EXTTextureWebP).setRequired(false)
		if (spec.format === 'ktx2') doc.createExtension(KHRTextureBasisu).setRequired(true)
	}
}

export async function buildDocument(options: IFixtureOptions = {}): Promise<Document> {
	const { nodes = 1, textures = [], extras = false } = options
	const doc = new Document()
	doc.setLogger(new Logger(Logger.Verbosity.SILENT))
	const buffer = doc.createBuffer('buf')
	const material = doc.createMaterial('mat')
	await attachTextures(doc, material, textures, extras)
	if (options.clearcoat)
		material.setExtension(
			'KHR_materials_clearcoat',
			doc.createExtension(KHRMaterialsClearcoat).createClearcoat().setClearcoatFactor(0.5)
		)
	if (options.unusedMaterial) doc.createMaterial('unused-mat')
	const primitive = buildPrimitive(doc, buffer, options).setMaterial(material)
	const mesh = doc.createMesh('mesh').addPrimitive(primitive)
	const scene = doc.createScene('scene')
	for (let i = 0; i < nodes; i++) scene.addChild(doc.createNode(`node-${i}`).setMesh(mesh))
	if (extras) {
		const props = [
			doc.getRoot(),
			scene,
			mesh,
			primitive,
			material,
			buffer,
			...doc.getRoot().listAccessors(),
			...doc.getRoot().listNodes(),
			...doc.getRoot().listTextures()
		]
		for (const prop of props) prop.setExtras({ secret: 'extras-payload', nested: { list: [1, 2, 3] } })
	}
	return doc
}

export async function buildGlb(options: IFixtureOptions = {}): Promise<Uint8Array> {
	const doc = await buildDocument(options)
	const io = await makeIo()
	if (options.compress) await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }))
	return io.writeBinary(doc)
}

const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

// raw GLB from any JSON. Bad JSON on purpose possible
export function packGlb(json: unknown, bin?: Uint8Array): Uint8Array {
	const text = typeof json === 'string' ? json : JSON.stringify(json)
	return packChunks(new TextEncoder().encode(text), bin)
}

export function packChunks(jsonBytes: Uint8Array, bin?: Uint8Array): Uint8Array {
	const pad = (n: number): number => (4 - (n % 4)) % 4
	const jsonLength = jsonBytes.length + pad(jsonBytes.length)
	const binLength = bin ? bin.length + pad(bin.length) : 0
	const total = 12 + 8 + jsonLength + (bin ? 8 + binLength : 0)
	const out = new Uint8Array(total)
	const view = new DataView(out.buffer)
	view.setUint32(0, 0x46546c67, true)
	view.setUint32(4, 2, true)
	view.setUint32(8, total, true)
	view.setUint32(12, jsonLength, true)
	view.setUint32(16, CHUNK_JSON, true)
	out.fill(0x20, 20, 20 + jsonLength)
	out.set(jsonBytes, 20)
	if (bin) {
		const at = 20 + jsonLength
		view.setUint32(at, binLength, true)
		view.setUint32(at + 4, CHUNK_BIN, true)
		out.set(bin, at + 8)
	}
	return out
}

export interface IGlbParts {
	json: Record<string, any>
	bin: Uint8Array | undefined
}

export function splitGlb(glb: Uint8Array): IGlbParts {
	const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
	const jsonLength = view.getUint32(12, true)
	const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Record<string, any>
	const binStart = 20 + jsonLength + 8
	return { json, bin: binStart < glb.length ? glb.subarray(binStart) : undefined }
}

// rewrite the JSON chunk of a real GLB, keep BIN
export function patchGlbJson(glb: Uint8Array, mutate: (json: Record<string, any>) => void): Uint8Array {
	const { json, bin } = splitGlb(glb)
	mutate(json)
	return packGlb(json, bin)
}

// skinned mesh, `vertices` vertices (multiple of 3), 2 joints. Slots 2-4 of each vertex: joint 1 at weight 0 → validator
// warns ACCESSOR_JOINTS_USED_ZERO_WEIGHT 3 times per vertex, no error. Common in real exports. `badLast` → weights of the
// LAST vertex sum to 2 → 1 real error (ACCESSOR_WEIGHTS_NON_NORMALIZED), reported after all the warnings
export function skinnedGlb(vertices: number, badLast = false): Uint8Array {
	const positions = new Float32Array(vertices * 3)
	const joints = new Uint8Array(vertices * 4)
	const weights = new Float32Array(vertices * 4)
	for (let i = 0; i < vertices; i++) {
		positions[i * 3] = i % 7
		joints.set([0, 1, 1, 1], i * 4)
		weights[i * 4] = 1
	}
	if (badLast) weights[(vertices - 1) * 4] = 2
	const bin = new Uint8Array(vertices * 32)
	bin.set(new Uint8Array(positions.buffer), 0)
	bin.set(joints, vertices * 12)
	bin.set(new Uint8Array(weights.buffer), vertices * 16)
	return packGlb(
		{
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0, 1] }],
			nodes: [{ mesh: 0, skin: 0 }, { children: [2] }, {}],
			skins: [{ joints: [1, 2] }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
			buffers: [{ byteLength: bin.length }],
			bufferViews: [
				{ buffer: 0, byteOffset: 0, byteLength: vertices * 12 },
				{ buffer: 0, byteOffset: vertices * 12, byteLength: vertices * 4, byteStride: 4 },
				{ buffer: 0, byteOffset: vertices * 16, byteLength: vertices * 16 }
			],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: vertices, type: 'VEC3', min: [0, 0, 0], max: [6, 0, 0] },
				{ bufferView: 1, componentType: 5121, count: vertices, type: 'VEC4' },
				{ bufferView: 2, componentType: 5126, count: vertices, type: 'VEC4' }
			]
		},
		bin
	)
}

// bare GLB around raw image bytes, 1 image + 1 texture. Header-only bombs fit → policy stage sees them
export function glbWithImage(bytes: Uint8Array, mimeType = 'image/png'): Uint8Array {
	const padded = new Uint8Array(bytes.length + ((4 - (bytes.length % 4)) % 4))
	padded.set(bytes)
	return packGlb(
		{
			asset: { version: '2.0' },
			buffers: [{ byteLength: padded.length }],
			bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bytes.length }],
			images: [{ bufferView: 0, mimeType }],
			textures: [{ source: 0 }]
		},
		padded
	)
}

// bare GLB: 1 triangle (3 vertices), uint16 index accessor of `indexCount` indices, mode TRIANGLES. `meshopt` → declares
// EXT_meshopt_compression (data stay plain). Count not multiple of 3 → validator only warns, but meshopt encoder asserts
// on write. `values` → indices (default i % 3), e.g. [0, 1, 9] → index 9 out of bounds
export function indexedTriangleGlb(indexCount: number, meshopt: boolean, values: number[] = []): Uint8Array {
	const positions = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
	const indices = new Uint8Array(Math.ceil((indexCount * 2) / 4) * 4)
	const view = new DataView(indices.buffer)
	for (let i = 0; i < indexCount; i++) view.setUint16(i * 2, values[i] ?? i % 3, true)
	const bin = new Uint8Array(positions.length + indices.length)
	bin.set(positions)
	bin.set(indices, positions.length)
	return packGlb(
		{
			asset: { version: '2.0' },
			...(meshopt ? { extensionsUsed: ['EXT_meshopt_compression'] } : {}),
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
			accessors: [
				{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
				{ bufferView: 1, componentType: 5123, count: indexCount, type: 'SCALAR' }
			],
			bufferViews: [
				{ buffer: 0, byteOffset: 0, byteLength: positions.length, target: 34962 },
				{ buffer: 0, byteOffset: positions.length, byteLength: indices.length, target: 34963 }
			],
			buffers: [{ byteLength: bin.length }]
		},
		bin
	)
}

// bare GLB of `length` nodes, one chain 0 → 1 → … → length-1, under scene root 0. `asString` → child indices as strings
export function nodeChainGlb(length: number, asString = false): Uint8Array {
	return packGlb({
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: Array.from({ length }, (_, index) => (index + 1 < length ? { children: [asString ? String(index + 1) : index + 1] } : {}))
	})
}

// nodes of a hierarchy full of loops. Spine u1..u(spine) at index 0..spine-1, ui → [u(i+1), side chain of `side` nodes],
// chain end → u(i-1). Skip the edges that close a loop → depth spine + side. Validator walk from u(spine) goes down a chain,
// up one spine node, down the next chain → spine * side deep
export function loopedNodes(spine: number, side: number): { children?: number[] }[] {
	const chainNode = (row: number, step: number): number => spine + (row - 1) * side + (step - 1)
	const nodes = new Array<{ children?: number[] }>(spine + spine * side)
	for (let row = 1; row <= spine; row++) {
		nodes[row - 1] = { children: row < spine ? [row, chainNode(row, 1)] : [chainNode(row, 1)] }
		for (let step = 1; step <= side; step++) {
			const next = step < side ? [chainNode(row, step + 1)] : row >= 2 ? [row - 2] : []
			nodes[chainNode(row, step)] = next.length > 0 ? { children: next } : {}
		}
	}
	return nodes
}

// bare GLB: 1 triangle, 1 primitive w/ `targets` morph targets (all POSITION deltas on one accessor). `targetNames` → raw
// `extras.targetNames` of the mesh, any JSON. Reader name each target from it, writer rebuild it from the names
export function morphTargetGlb(targetNames: unknown, targets = 1): Uint8Array {
	const positions = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
	const bin = new Uint8Array(positions.length * 2)
	bin.set(positions)
	bin.set(positions, positions.length)
	const bounds = { componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }
	return packGlb(
		{
			asset: { version: '2.0' },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			meshes: [
				{
					primitives: [{ attributes: { POSITION: 0 }, targets: Array.from({ length: targets }, () => ({ POSITION: 1 })) }],
					extras: { targetNames }
				}
			],
			accessors: [
				{ bufferView: 0, ...bounds },
				{ bufferView: 1, ...bounds }
			],
			bufferViews: [
				{ buffer: 0, byteOffset: 0, byteLength: positions.length },
				{ buffer: 0, byteOffset: positions.length, byteLength: positions.length }
			],
			buffers: [{ byteLength: bin.length }]
		},
		bin
	)
}
