import { strict as assert } from 'node:assert'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

// A-59 guard. Doc page read by spec ≠ docs-only: scope action SPEC_DOCS must name it, else docs-only PR skip spec pinning it.
// Finder = heuristic: 1-line readFile/readFileSync call, string literals up to 1st `*.md`, specs under test/ + scripts/.
// Blind to path in var, template literal, multi-line call → new doc-reading spec add page by hand. 2nd `it` pin finder still work.
const ROOT = process.cwd()
const ACTION = readFileSync(resolve(ROOT, '.github', 'actions', 'scope', 'action.yml'), 'utf8')
const SELF = ['test', 'package', 'scopeSpecDocs.spec.mts'].join('/')

const READ_CALL = /\breadFile(?:Sync)?\(([^\n]*)/g
const LITERAL = /'([^'\n]*)'|"([^"\n]*)"/g

const specDocsSource = (): string => {
	const match = /^\s+SPEC_DOCS: '([^']+)'$/m.exec(ACTION)
	assert.ok(match, 'SPEC_DOCS missing in .github/actions/scope/action.yml')
	return match[1] ?? ''
}

const listSources = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = join(dir, entry.name)
		if (entry.isDirectory()) return listSources(full)
		return /\.m?ts$/.test(entry.name) ? [full] : []
	})

// args text of 1 read call → doc path (literals joined up to 1st `*.md`), undefined when no `*.md` literal
const docPathOf = (args: string): string | undefined => {
	const parts: string[] = []
	for (const literal of args.matchAll(LITERAL)) {
		const text = literal[1] ?? literal[2] ?? ''
		parts.push(text)
		if (/.\.md$/.test(text)) return parts.join('/')
	}
	return undefined
}

// doc path → specs reading it
const docsReadBySpecs = (): Map<string, string[]> => {
	const found = new Map<string, string[]>()
	const scriptSpecs = listSources(resolve(ROOT, 'scripts')).filter((file) => file.endsWith('.spec.mts'))
	for (const file of [...listSources(resolve(ROOT, 'test')), ...scriptSpecs]) {
		const rel = relative(ROOT, file).split(sep).join('/')
		if (rel === SELF) continue
		for (const call of readFileSync(file, 'utf8').matchAll(READ_CALL)) {
			const doc = docPathOf(call[1] ?? '')
			if (doc !== undefined) found.set(doc, [...(found.get(doc) ?? []), rel])
		}
	}
	return found
}

describe('.github/actions/scope SPEC_DOCS', () => {
	const docs = docsReadBySpecs()

	it('names every documentation page that a spec reads', () => {
		const pattern = new RegExp(specDocsSource())
		const missing = [...docs.keys()].filter((doc) => !pattern.test(doc))
		assert.deepEqual(missing, [], `spec reads doc not in SPEC_DOCS → docs-only PR would skip it: ${missing.join(', ')}`)
	})

	it('still finds the error catalog page read by errorCatalog.spec.mts', () => {
		assert.deepEqual(docs.get('docs/code/graphql-errors.md'), ['test/graphQL/throw/errorCatalog.spec.mts'])
	})

	it('finds only pages that exist', () => {
		const ghosts = [...docs.keys()].filter((doc) => !existsSync(resolve(ROOT, doc)))
		assert.deepEqual(ghosts, [], `finder built path that is no file → fix finder: ${ghosts.join(', ')}`)
	})

	it('lists no page that no spec reads', () => {
		const listed = /^\^\((.+)\)\$$/.exec(specDocsSource())
		assert.ok(listed, 'SPEC_DOCS shape changed: expected ^(a|b)$')
		const entries = (listed[1] ?? '').split('|').map((entry) => entry.replaceAll('\\.', '.'))
		assert.deepEqual(
			entries.filter((entry) => !docs.has(entry)),
			[],
			'dead SPEC_DOCS entry'
		)
	})
})
