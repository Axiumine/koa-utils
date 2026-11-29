import type { TPdfCategory } from './resolvePdfOptions.mjs'

const OTHER_ACTIONS = [
	'GoToR',
	'GoToE',
	'GoToDp',
	'Launch',
	'Thread',
	'Sound',
	'Movie',
	'Hide',
	'Named',
	'SubmitForm',
	'ResetForm',
	'ImportData',
	'SetOCGState',
	'SetState',
	'NOP',
	'Rendition',
	'Trans',
	'GoTo3DView',
	'RichMediaExecute'
]

/** type of an action (`/S`) → the category that removes it. `GoTo`, a jump inside the document, is never removed */
export const ACTION_CATEGORY = new Map<string, TPdfCategory>([
	['JavaScript', 'javaScript'],
	['URI', 'links'],
	...OTHER_ACTIONS.map((type): [string, TPdfCategory] => [type, 'actions'])
])

/** `/Subtype` of an annotation → the category that removes it. Any other subtype but `Link` counts as `annotations` */
export const ANNOTATION_CATEGORY = new Map<string, TPdfCategory>([
	['Widget', 'forms'],
	['FileAttachment', 'embeddedFiles'],
	['RichMedia', 'multimedia'],
	['Screen', 'multimedia'],
	['Movie', 'multimedia'],
	['Sound', 'multimedia'],
	['3D', 'multimedia']
])

/** keys removed from any dictionary of the file */
export const ANY_KEYS: [TPdfCategory, string[]][] = [
	['javaScript', ['JS', 'XFA']],
	['embeddedFiles', ['EF', 'RF', 'AF']],
	['metadata', ['Metadata', 'PieceInfo', 'LastModified', 'Thumb']]
]

/** keys removed from the document catalog */
export const CATALOG_KEYS: [TPdfCategory, string[]][] = [
	['forms', ['AcroForm']],
	['embeddedFiles', ['Collection']]
]

/** name trees removed from the `/Names` dictionary of the catalog */
export const NAME_TREE_KEYS: [TPdfCategory, string[]][] = [
	['javaScript', ['JavaScript']],
	['embeddedFiles', ['EmbeddedFiles']],
	['multimedia', ['Renditions']]
]

export const TRAILER_KEYS: [TPdfCategory, string[]][] = [['metadata', ['Info']]]
