import type { Document, Property } from '@gltf-transform/core'

/**
 * The writer puts `extras.targetNames` back on every mesh, built from the names of the morph targets of its first primitive
 * that has any, and the reader takes those names from the same list in the file. The validator does not look inside
 * `extras`, so an entry can be any JSON, up to the size of the JSON chunk. A name that is a string stays, like the name of
 * every other object (animation and avatar tools look the morph targets up by it); anything else becomes the index of
 * its target, which is the name the reader gives a target that has none.
 */
function resetTargetNames(document: Document): void {
	for (const mesh of document.getRoot().listMeshes()) {
		for (const primitive of mesh.listPrimitives()) {
			primitive.listTargets().forEach((target, index) => {
				const name: unknown = target.getName()
				if (typeof name !== 'string') {
					target.setName(String(index))
				}
			})
		}
	}
}

/**
 * Empty the `extras` of the root and of every property in the graph: scenes, nodes, meshes, primitives, accessors,
 * materials, texture infos, animations, skins, cameras, buffers and the extension properties, and remove `asset.extras`.
 * `extras` is free-form JSON that tools and users fill with anything. The writer only reaches a property through the edge
 * of its parent, so the children of the edges, plus the root, are every property that is written. The `asset` block is
 * not a property but a plain object that glTF Transform reads and writes back as it is, `extras` included. Its
 * `copyright` stays: it is the attribution a model carries. One more channel runs through the names: the reader makes the
 * name of a morph target out of `extras.targetNames` of its mesh and the writer writes `extras.targetNames` again from
 * those names, so a name that is not a string is replaced by the index of the target (a string name stays).
 */
export function stripExtras(document: Document): void {
	const properties = new Set<Property>([document.getRoot()])
	for (const edge of document.getGraph().listEdges()) {
		properties.add(edge.getChild())
	}
	for (const property of properties) {
		property.setExtras({})
	}
	delete document.getRoot().getAsset()['extras']
	resetTargetNames(document)
}
