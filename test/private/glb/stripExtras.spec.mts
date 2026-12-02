import { Document, type PrimitiveTarget } from '@gltf-transform/core'
import { stripExtras } from '@private/glb/stripExtras.mjs'
import { expect } from 'chai'

import { buildDocument } from '../../helpers/glbFixtures.mjs'

const EXTRAS = { secret: 'payload', nested: { list: [1, 2, 3] } }

interface IHasExtras {
	propertyType: string
	getExtras(): object
}

describe('private/glb/stripExtras', () => {
	it('empties the extras of every property kind in the graph, and of the root', async () => {
		const doc = await buildDocument({ extras: true, textures: [{ format: 'png' }] })
		const root = doc.getRoot()
		const material = root.listMaterials()[0]
		const info = material?.getBaseColorTextureInfo()
		const animation = doc.createAnimation('anim').setExtras(EXTRAS)
		const sampler = doc.createAnimationSampler().setExtras(EXTRAS)
		const channel = doc.createAnimationChannel().setExtras(EXTRAS)
		animation.addSampler(sampler).addChannel(channel)
		const skin = doc.createSkin('skin').setExtras(EXTRAS)
		const camera = doc.createCamera('cam').setExtras(EXTRAS)
		info?.setExtras(EXTRAS)
		root.setExtras(EXTRAS)
		stripExtras(doc)
		const all: IHasExtras[] = [
			root,
			...root.listScenes(),
			...root.listNodes(),
			...root.listMeshes(),
			...root.listAccessors(),
			...root.listMaterials(),
			...root.listTextures(),
			...root.listBuffers(),
			animation,
			sampler,
			channel,
			skin,
			camera
		]
		for (const mesh of root.listMeshes()) all.push(...mesh.listPrimitives())
		if (info) all.push(info)
		expect(all.length).to.be.greaterThan(15)
		for (const property of all) {
			expect(property.getExtras(), property.propertyType).to.deep.equal({})
		}
	})

	it('empties the extras of the root of a document with no other property', () => {
		const doc = new Document()
		doc.getRoot().setExtras(EXTRAS)
		stripExtras(doc)
		expect(doc.getRoot().getExtras()).to.deep.equal({})
	})

	describe('SECURITY: asset.extras', () => {
		// asset = plain object, not a graph property. Writer spreads it back as is → extras would survive
		it('is removed, so the key is gone and not just empty', () => {
			const doc = new Document()
			doc.getRoot().getAsset()['extras'] = EXTRAS
			stripExtras(doc)
			expect(doc.getRoot().getAsset()).to.not.have.property('extras')
		})

		it('a document with no asset.extras stays without one', () => {
			const doc = new Document()
			stripExtras(doc)
			expect(doc.getRoot().getAsset()).to.not.have.property('extras')
		})

		it('copyright, version and generator stay: decision, attribution is kept', () => {
			const doc = new Document()
			const asset = doc.getRoot().getAsset()
			asset.copyright = 'Jane Doe 2026'
			asset.generator = 'some tool'
			asset['extras'] = EXTRAS
			stripExtras(doc)
			expect(asset).to.deep.equal({ version: '2.0', copyright: 'Jane Doe 2026', generator: 'some tool' })
		})
	})

	describe('SECURITY: morph target names', () => {
		// writer rebuild mesh `extras.targetNames` from target names → name = JSON channel that setExtras never reach
		const meshWith = (names: unknown[][]): { doc: Document; targets: PrimitiveTarget[][] } => {
			const doc = new Document()
			const mesh = doc.createMesh('mesh')
			const targets = names.map((row) => {
				const primitive = doc.createPrimitive()
				mesh.addPrimitive(primitive)
				return row.map((name) => {
					// cast: reader can put any JSON in a name, typed string only
					const target = doc.createPrimitiveTarget().setName(name as string)
					primitive.addTarget(target)
					return target
				})
			})
			return { doc, targets }
		}

		it('a name that is an object, an array, a number or a boolean becomes the index of its target', () => {
			const { doc, targets } = meshWith([[{ leak: 'PAYLOAD', deep: [[1]] }, ['PAYLOAD'], 5, true]])
			stripExtras(doc)
			expect(targets[0]?.map((target) => target.getName())).to.deep.equal(['0', '1', '2', '3'])
		})

		it('a name that is a string stays', () => {
			const { doc, targets } = meshWith([['smile', 'blink', '0']])
			stripExtras(doc)
			expect(targets[0]?.map((target) => target.getName())).to.deep.equal(['smile', 'blink', '0'])
		})

		it('the index is the position of the target, so a string next to a bad name keeps its own', () => {
			const { doc, targets } = meshWith([['smile', { leak: 1 }, 'blink', [2]]])
			stripExtras(doc)
			expect(targets[0]?.map((target) => target.getName())).to.deep.equal(['smile', '1', 'blink', '3'])
		})

		it('every primitive of every mesh is reset, not only the first', () => {
			const { doc, targets } = meshWith([[{ a: 1 }], [{ b: 2 }, 'keep']])
			doc.createMesh('second').addPrimitive(doc.createPrimitive().addTarget(doc.createPrimitiveTarget().setName(7 as never)))
			stripExtras(doc)
			expect(targets[0]?.[0]?.getName()).to.equal('0')
			expect(targets[1]?.map((target) => target.getName())).to.deep.equal(['0', 'keep'])
			const second = doc.getRoot().listMeshes()[1]?.listPrimitives()[0]?.listTargets()[0]
			expect(second?.getName()).to.equal('0')
		})

		it('a mesh with a primitive and no target passes', () => {
			const doc = new Document()
			doc.createMesh('bare').addPrimitive(doc.createPrimitive())
			expect(() => stripExtras(doc)).to.not.throw()
			expect(doc.getRoot().listMeshes()[0]?.listPrimitives()).to.have.length(1)
		})
	})

	it('leaves names, values and links alone', async () => {
		const doc = await buildDocument({ extras: true })
		stripExtras(doc)
		const root = doc.getRoot()
		expect(root.listNodes()[0]?.getName()).to.equal('node-0')
		expect(root.listMeshes()[0]?.getName()).to.equal('mesh')
		expect(root.listNodes()[0]?.getMesh()).to.equal(root.listMeshes()[0])
		expect(root.listAccessors()).to.have.length(2)
	})
})
