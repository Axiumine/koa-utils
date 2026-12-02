import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, resolve } from 'node:path'

import { assertSnapshot } from '../helpers/snapshot.mjs'

interface IPkg {
	exports: Record<string, { import: string; types: string }>
	peerDependencies: Record<string, string>
	peerDependenciesMeta: Record<string, { optional?: boolean }>
}
interface IReach {
	bare: Set<string>
	lazy: Set<string>
}
type TPeerReach = Record<string, { runtime: string[]; lazy: string[]; typesOnly: string[] }>

const ROOT = process.cwd()
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as IPkg
const peers = Object.keys(pkg.peerDependencies).sort()
const keys = Object.keys(pkg.exports).sort()

// GLB sanitiser: the only 2 subpaths that import the glTF Transform, validator and meshopt libs
const GLB_SCOPE = /^\.\/files\/sanitiseGlb(File)?$/

// peer → regex of subpaths allowed to load it AT IMPORT. Snapshot regen cannot widen reach past this.
// Peer absent here = unscoped (purpose too broad for 1 regex). /^$/ = no subpath: only lazy, via private facade
const PEER_SCOPE: Record<string, RegExp> = {
	// S3 storage: s3/ subpaths only, presigner in the 1 that signs URLs
	'@aws-sdk/client-s3': /^\.\/s3\//,
	'@aws-sdk/s3-request-presigner': /^\.\/s3\/presignPutUrl$/,
	'@gltf-transform/core': GLB_SCOPE,
	'@gltf-transform/extensions': GLB_SCOPE,
	'@gltf-transform/functions': GLB_SCOPE,
	'@sentry/node': /^$/,
	dotenv: /^$/,
	// the Khronos validator and meshopt codec: the GLB sanitiser only
	'gltf-validator': GLB_SCOPE,
	meshoptimizer: GLB_SCOPE,
	// models, data source, flows, mutations, Koa user readers, db helpers, ObjectId sentinel
	mongoose:
		/^\.\/(dataSources\/MongoDB|graphQL\/(models|schema\/mutations)\/|koa\/(middleware|router)\/|lib\/(OBJECTID_0_OBJ|access\/|db\/))/,
	// PDF re-encode: WASM lib, loaded at 1st re-encode only
	mupdf: /^$/,
	// Redis data source, the 5 session mutations, Koa session guards, the 3 stamp helpers. Subpath outside never load it at import.
	// updatePassword + createResetPwdFlow reach it lazy (call-time import of lib/Redis/revokeUserSessions) → never runtime
	redis:
		/^\.\/(dataSources\/Redis|graphQL\/schema\/mutations\/(login4Ever|loginAdmin|loginRememberme|logout|refresh)|koa\/middleware\/|lib\/Redis\/(ensureUserStamp|readUserStamp|revokeUserSessions))/,
	// MariaDB data source only (retry filter import error classes). 2nd subpath load it at import → real finding, not regen
	sequelize: /^\.\/dataSources\/MariaDB$/
}

// subpath → the only peers it may reach (runtime, lazy or types). [] = none. Snapshot regen cannot add one.
// Constants + emailHash + tokens were freed from mongoose / uuid in 8.0.0 → pinned. New peerless subpath → append with []
// koa/createKoaErrorHandler + its 2 type files: 0 peers at runtime AND in .d.mts (no koa, graphql, sentry, dotenv)
// email/createSocketLabsSender: 0 peers at runtime AND in .d.mts. Built-in fetch client, no package (SocketLabs SDK dropped, it pulled axios 0.21). Its 4 type files: 0 peers
// No sentry, no dotenv, no graphql: those stay in SocketLabsLib
// lib/PostgreSQL/{error,parse,pool,url,counter,tx,guard,role}/*: 0 peers at runtime AND in .d.mts. Driver = param w/ structural type (IDbDriver),
// never import of 'pg'. Only node:net (isValidHost) + node:crypto (tx/jitteredDelay) = builtin. Later kit subpaths (clock, lock) append here too
// lib/PostgreSQL/tx/* + error/{DbTxError,DB_TX_REASONS,IDbTxReason,IDbErrorFactory}: same, 0 peers runtime AND .d.mts. withTx take pool as param (ITxPool)
// lib/PostgreSQL/guard/* + error/{mapDbError,lookupConstraint,buildConstraintEntry,DB_INTERNAL_REASONS + types}: same, 0 peers runtime AND .d.mts.
// Error family = param (IDbErrorFactory), table = param (IConstraintTable), tx = param (ITx). No import of pg / application error class
// lib/PostgreSQL/role/* + error/{RoleAssertionError,ROLE_ASSERT_REASONS,IRoleAssertionReason,IRoleAssertionSubject}: same, 0 peers runtime AND .d.mts.
// assertRole take pool as param (IRolePool, structural over ITxClient). Catalog queries go through that pool, never through pg
// lib/PostgreSQL/clock/* + lock/* + error/{DbClockError,DbStateError,LockOrderError + reasons + types}: same, 0 peers runtime AND .d.mts.
// Tx = param (ITx), claim registry = param (IClaimRegistry), lock spec = param (ILockOrderSpec). Clock slots sit in private postgresState (globalThis registry, 0 peers)
const GLB_SANITISER_PEERS = [
	'@gltf-transform/core',
	'@gltf-transform/extensions',
	'@gltf-transform/functions',
	'gltf-validator',
	'meshoptimizer',
	'sharp'
]

const PEER_BUDGET: Record<string, string[]> = {
	// s3/: 1 SDK client per fn, presigner for presignPutUrl only. Error class + VirusScanError: 0 peers
	'./files/VirusScanError': [],
	'./s3/S3ObjectTooLargeError': [],
	'./s3/createS3Client': ['@aws-sdk/client-s3'],
	'./s3/deleteObject': ['@aws-sdk/client-s3'],
	'./s3/getObjectToFile': ['@aws-sdk/client-s3'],
	'./s3/headObject': ['@aws-sdk/client-s3'],
	'./s3/presignPutUrl': ['@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner'],
	'./s3/putObject': ['@aws-sdk/client-s3'],
	'./lib/Constants': [],
	'./lib/emailHash': [],
	'./lib/escapeHtml': [],
	'./lib/tokens': [],
	// session stamp: isStampCurrent = pure fn, 0 peers at runtime AND in .d.mts. lib/Redis/{ensure,read,revoke}*: redis (the client), and
	// dotenv + @sentry/node lazy through loadEnv + the Sentry facade like every Redis subpath. Never mongoose: param type is structural
	'./lib/access/isStampCurrent': [],
	'./lib/access/tokenDigest': [],
	// ensurePendingRegistrationTtl: mongoose in `.d.mts` only (types of model + paths), 0 peers at runtime. Model arrives as arg
	'./lib/db/ensurePendingRegistrationTtl': ['mongoose'],
	'./lib/Redis/ensureUserStamp': ['redis', 'dotenv', '@sentry/node'],
	'./lib/Redis/readUserStamp': ['redis', 'dotenv', '@sentry/node'],
	'./lib/Redis/revokeUserSessions': ['redis', 'dotenv', '@sentry/node'],
	'./koa/createKoaErrorHandler': [],
	'./koa/IKoaErrorHandlerContext': [],
	'./koa/IKoaErrorHandlerOptions': [],
	'./email/createSocketLabsSender': [],
	'./email/ISocketLabsClient': [],
	'./email/ISocketLabsMessage': [],
	'./email/ISocketLabsSendResult': [],
	'./email/ISocketLabsSenderOptions': [],
	'./lib/PostgreSQL/error/DB_CONNECT_REASONS': [],
	'./lib/PostgreSQL/error/DB_PARSE_REASONS': [],
	'./lib/PostgreSQL/error/DbConnectError': [],
	'./lib/PostgreSQL/error/DbParseError': [],
	'./lib/PostgreSQL/error/IDbConnectReason': [],
	'./lib/PostgreSQL/error/IDbParseReason': [],
	'./lib/PostgreSQL/error/constraintNameOf': [],
	'./lib/PostgreSQL/error/errorNameOf': [],
	'./lib/PostgreSQL/error/sqlstateField': [],
	'./lib/PostgreSQL/error/sqlstateOf': [],
	'./lib/PostgreSQL/error/DB_TX_REASONS': [],
	'./lib/PostgreSQL/error/DbTxError': [],
	'./lib/PostgreSQL/error/IDbErrorFactory': [],
	'./lib/PostgreSQL/error/IDbTxReason': [],
	'./lib/PostgreSQL/error/DB_INTERNAL_REASONS': [],
	'./lib/PostgreSQL/error/IConstraintEntry': [],
	'./lib/PostgreSQL/error/IConstraintEntryBuilder': [],
	'./lib/PostgreSQL/error/IConstraintTable': [],
	'./lib/PostgreSQL/error/IDbErrorCounter': [],
	'./lib/PostgreSQL/error/IDbErrorCounterName': [],
	'./lib/PostgreSQL/error/IDbInternalReason': [],
	'./lib/PostgreSQL/error/IMapDbErrorOptions': [],
	'./lib/PostgreSQL/error/buildConstraintEntry': [],
	'./lib/PostgreSQL/error/lookupConstraint': [],
	'./lib/PostgreSQL/error/mapDbError': [],
	'./lib/PostgreSQL/parse/IArrayParser': [],
	'./lib/PostgreSQL/parse/IDriverTypes': [],
	'./lib/PostgreSQL/parse/IStringParser': [],
	'./lib/PostgreSQL/parse/ITypeParserEntry': [],
	'./lib/PostgreSQL/parse/TYPE_PARSERS': [],
	'./lib/PostgreSQL/parse/arrayOf': [],
	'./lib/PostgreSQL/parse/createTypeRegistry': [],
	'./lib/PostgreSQL/parse/parseDate': [],
	'./lib/PostgreSQL/parse/parseInt8': [],
	'./lib/PostgreSQL/parse/parseTime': [],
	'./lib/PostgreSQL/parse/parseTimestamptz': [],
	'./lib/PostgreSQL/parse/parseUuid': [],
	'./lib/PostgreSQL/pool/DEFAULT_CONNECT_TIMEOUT_MS': [],
	'./lib/PostgreSQL/pool/DEFAULT_KEEPALIVE_INITIAL_DELAY_MS': [],
	'./lib/PostgreSQL/pool/ICreatePoolOptions': [],
	'./lib/PostgreSQL/pool/IDbDriver': [],
	'./lib/PostgreSQL/pool/IPoolCounter': [],
	'./lib/PostgreSQL/pool/IPoolCounterName': [],
	'./lib/PostgreSQL/pool/IPoolEvents': [],
	'./lib/PostgreSQL/pool/IPoolLogger': [],
	'./lib/PostgreSQL/pool/REQUIRED_SESSION_TIME_ZONE': [],
	'./lib/PostgreSQL/pool/createPool': [],
	'./lib/PostgreSQL/url/IDatabaseUrlOptions': [],
	'./lib/PostgreSQL/url/IDatabaseUrlReason': [],
	'./lib/PostgreSQL/url/LOOPBACK_HOSTS': [],
	'./lib/PostgreSQL/url/databaseUrlReason': [],
	'./lib/PostgreSQL/url/isAbsolutePath': [],
	'./lib/PostgreSQL/url/isValidHost': [],
	'./lib/PostgreSQL/tx/DEFAULT_LOCK_TIMEOUT_MS': [],
	'./lib/PostgreSQL/tx/IRetryDelay': [],
	'./lib/PostgreSQL/tx/ITx': [],
	'./lib/PostgreSQL/tx/ITxClient': [],
	'./lib/PostgreSQL/tx/ITxCounter': [],
	'./lib/PostgreSQL/tx/ITxCounterName': [],
	'./lib/PostgreSQL/tx/ITxFailureReason': [],
	'./lib/PostgreSQL/tx/ITxIsolation': [],
	'./lib/PostgreSQL/tx/ITxOptions': [],
	'./lib/PostgreSQL/tx/ITxPool': [],
	'./lib/PostgreSQL/tx/ITxResult': [],
	'./lib/PostgreSQL/tx/MAX_LOCK_TIMEOUT_MS': [],
	'./lib/PostgreSQL/tx/TX_FAILURE_REASONS': [],
	'./lib/PostgreSQL/tx/TX_ISOLATION_LEVELS': [],
	'./lib/PostgreSQL/tx/TX_RETRY_BASE_DELAY_MS': [],
	'./lib/PostgreSQL/tx/TX_RETRY_MAX': [],
	'./lib/PostgreSQL/tx/TX_RETRY_MAX_CEILING': [],
	'./lib/PostgreSQL/tx/defaultRetryDelay': [],
	'./lib/PostgreSQL/tx/jitteredDelay': [],
	'./lib/PostgreSQL/tx/withTx': [],
	'./lib/PostgreSQL/guard/IAffectedResult': [],
	'./lib/PostgreSQL/guard/IGuardCounter': [],
	'./lib/PostgreSQL/guard/IVersionGuardCode': [],
	'./lib/PostgreSQL/guard/IVersionGuardField': [],
	'./lib/PostgreSQL/guard/IVersionGuardInput': [],
	'./lib/PostgreSQL/guard/VERSION_GUARD_FIELDS': [],
	'./lib/PostgreSQL/guard/assertAffected': [],
	'./lib/PostgreSQL/guard/guardVersion': [],
	'./lib/PostgreSQL/error/IRoleAssertionReason': [],
	'./lib/PostgreSQL/error/IRoleAssertionSubject': [],
	'./lib/PostgreSQL/error/ROLE_ASSERT_REASONS': [],
	'./lib/PostgreSQL/error/RoleAssertionError': [],
	'./lib/PostgreSQL/role/IAssertRoleOptions': [],
	'./lib/PostgreSQL/role/IRoleAssertion': [],
	'./lib/PostgreSQL/role/IRoleGrant': [],
	'./lib/PostgreSQL/role/IRolePool': [],
	'./lib/PostgreSQL/role/assertRole': [],
	'./lib/PostgreSQL/counter/IDbCounter': [],
	'./lib/PostgreSQL/error/DB_CLOCK_REASONS': [],
	'./lib/PostgreSQL/error/DB_STATE_REASONS': [],
	'./lib/PostgreSQL/error/DbClockError': [],
	'./lib/PostgreSQL/error/DbStateError': [],
	'./lib/PostgreSQL/error/IDbClockReason': [],
	'./lib/PostgreSQL/error/IDbStateReason': [],
	'./lib/PostgreSQL/error/ILockOrderReason': [],
	'./lib/PostgreSQL/error/LOCK_ORDER_REASONS': [],
	'./lib/PostgreSQL/error/LockOrderError': [],
	'./lib/PostgreSQL/clock/CLOCK_SQL': [],
	'./lib/PostgreSQL/clock/DB_NOW_SQL': [],
	'./lib/PostgreSQL/clock/IClock': [],
	'./lib/PostgreSQL/clock/IDbClock': [],
	'./lib/PostgreSQL/clock/IDbClockOptions': [],
	'./lib/PostgreSQL/clock/IDbClockSeam': [],
	'./lib/PostgreSQL/clock/createDbClock': [],
	'./lib/PostgreSQL/clock/lockTaken': [],
	'./lib/PostgreSQL/lock/CLAIM_LIMIT_MAX': [],
	'./lib/PostgreSQL/lock/IClaimRegistry': [],
	'./lib/PostgreSQL/lock/IClaimRequest': [],
	'./lib/PostgreSQL/lock/ILockAdmission': [],
	'./lib/PostgreSQL/lock/ILockOrderSpec': [],
	'./lib/PostgreSQL/lock/ILockOrderTracker': [],
	'./lib/PostgreSQL/lock/ILockTrackerConfig': [],
	'./lib/PostgreSQL/lock/ILockTrackerOptions': [],
	'./lib/PostgreSQL/lock/IRowLockMode': [],
	'./lib/PostgreSQL/lock/ROW_LOCK_MODES': [],
	'./lib/PostgreSQL/lock/claimRowsSkipLocked': [],
	'./lib/PostgreSQL/lock/createLockOrderTracker': [],
	'./lib/PostgreSQL/lock/lockedRow': [],
	'./lib/PostgreSQL/lock/lockedRows': [],
	'./lib/PostgreSQL/lock/rowLockModeOf': [],
	'./lib/PostgreSQL/lock/uuidOf': [],
	'./lib/PostgreSQL/lock/uuidsOf': [],
	'./lib/checkEmailLen': ['graphql'],
	'./lib/checkPwdLen': ['graphql'],
	// files/IReEncodeLimits: options of reEncodeTo* → plain numbers, 0 peers at runtime AND in .d.mts (sharp not named)
	'./files/IReEncodeLimits': [],
	// files/*Glb*: the sanitiser reaches exactly the 6 libs it rewrites with. sanitiseGlbFile adds node:fs only, so no fs-extra, no file-type.
	// Its type files and the container check: 0 peers at runtime AND in .d.mts (container check = plain DataView reads)
	'./files/GLB_POLICY_DEFAULTS': [],
	'./files/GLB_REJECT_CODES': [],
	'./files/IGlbContainer': [],
	'./files/IGlbSanitiseResult': [],
	'./files/checkGlbContainer': [],
	'./files/sanitiseGlb': GLB_SANITISER_PEERS,
	'./files/sanitiseGlbFile': GLB_SANITISER_PEERS,
	'./files/reEncodePdf': ['mupdf'],
	'./files/validateGlbExtension': ['fs-extra'],
	'./files/validateMimeTypeGlb': ['file-type', 'fs-extra']
}

// 1st alt: import|export … from 'x' (multi-line ok). 2nd alt: side-effect import 'x'.
// Same specifier set as ts.preProcessFile on every dist file (cross-checked by hand, 0 diff)
const FROM = /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm
const CALL = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
// worker script, `new URL('./x.mjs', import.meta.url)`: thread start at each call, never at import → counted lazy, like import('./x.mjs'). Gap before
// literal + `)` after it: Stryker wrap literal in mutation dry run → walk must still see script
const WORKER = /\bnew URL\([^;]*?['"](\.[^'"]+\.mjs)['"]\)?,\s*import\.meta\.url/g

const specsOf = (re: RegExp, text: string): string[] => [...text.matchAll(re)].map((m) => m[1] ?? m[2] ?? '')

// bare pkg name of specifier. relative + node builtin → undefined
const pkgOf = (spec: string): string | undefined => {
	if (/^[./]/.test(spec) || spec.startsWith('node:') || builtinModules.includes(spec)) return undefined
	return spec
		.split('/')
		.slice(0, spec.startsWith('@') ? 2 : 1)
		.join('/')
}

const isName = (name: string | undefined): name is string => name !== undefined

// 1 dist file → bare pkgs, lazy pkgs, relative files to follow. types=true → .d.mts graph, import('x') type refs count
// as static. types=false → import('x') in .mjs = lazy (loaded on call, not at import)
// lazyRel: relative targets of import('./x.mjs') calls in .mjs, and worker scripts (WORKER). Walk follow them with the lazy flag set, so a peer that
// only that file reach land in `lazy`, never `bare`. Without it updatePassword → defaultRevokeSessions → revokeUserSessions → redis
// stay invisible and the lazy rule (no redis at import) is unguarded. Types graph: calls already static above, lazyRel empty
const scan = (file: string, types: boolean): { bare: string[]; lazy: string[]; rel: string[]; lazyRel: string[] } => {
	assert.ok(existsSync(file), `dist file missing: ${file}`)
	const text = readFileSync(file, 'utf8')
	const calls = specsOf(CALL, text)
	const specs = [...specsOf(FROM, text), ...(types ? calls : [])]
	return {
		bare: specs.map(pkgOf).filter(isName),
		lazy: (types ? [] : calls).map(pkgOf).filter(isName),
		rel: specs.filter((s) => s.startsWith('.')).map((s) => resolve(dirname(file), types ? s.replace(/\.mjs$/, '.d.mts') : s)),
		// worker script → loaded in thread at each call, never at import → lazy, like import('./x.mjs')
		lazyRel: (types ? [] : [...calls, ...specsOf(WORKER, text)]).filter((s) => s.startsWith('.')).map((s) => resolve(dirname(file), s))
	}
}

// BFS over relative imports from 1 dist entry. Queue entry carry a lazy flag: set once the path crossed an import('./x.mjs') or a worker script,
// then every bare package found below is lazy. `seen` keyed by file AND flag: same file reached both ways is walked twice
const walk = (entry: string, types: boolean): IReach => {
	const reach: IReach = { bare: new Set(), lazy: new Set() }
	const seen = new Set<string>()
	const todo = [{ file: resolve(ROOT, entry), lazy: false }]
	for (let item = todo.pop(); item !== undefined; item = todo.pop()) {
		const id = `${item.lazy ? 'lazy' : 'static'}:${item.file}`
		if (seen.has(id)) continue
		seen.add(id)
		const found = scan(item.file, types)
		found.bare.forEach((name) => (item.lazy ? reach.lazy : reach.bare).add(name))
		found.lazy.forEach((name) => reach.lazy.add(name))
		todo.push(
			...found.rel.map((file) => ({ file, lazy: item.lazy })),
			...found.lazyRel.map((file) => ({ file, lazy: true }))
		)
	}
	return reach
}

// per peer: subpaths loading it at import (runtime), via import() on call or a worker script that imports it (lazy), only in .d.mts (typesOnly)
const collect = (): { byPeer: TPeerReach; undeclared: string[] } => {
	const byPeer: TPeerReach = Object.fromEntries(peers.map((p) => [p, { runtime: [], lazy: [], typesOnly: [] }]))
	const undeclared = new Set<string>()
	for (const key of keys) {
		const target = pkg.exports[key] as { import: string; types: string }
		const run = walk(target.import, false)
		const typ = walk(target.types, true)
		for (const name of [...run.bare, ...typ.bare]) if (!peers.includes(name)) undeclared.add(`${key} → ${name}`)
		for (const peer of peers) {
			const row = byPeer[peer] as TPeerReach[string]
			if (run.bare.has(peer)) row.runtime.push(key)
			else if (typ.bare.has(peer)) row.typesOnly.push(key)
			if (run.lazy.has(peer)) row.lazy.push(key)
		}
	}
	return { byPeer, undeclared: [...undeclared] }
}

describe('package/peerReach', () => {
	const { byPeer, undeclared } = collect()

	it('exports has no root "." key and no wildcard key', () => {
		assert.deepEqual(
			keys.filter((k) => k === '.' || k.includes('*')),
			[],
			'root or wildcard key → 1 import drags whole graph, optional peers become hard'
		)
	})

	// 8.0.0: 0 hard peers. Hard peer → npm 7+ / Yarn install it for every consumer → owner call, walk first (peer-reach.json)
	it('every peer is optional in peerDependenciesMeta', () => {
		assert.deepEqual(
			peers.filter((peer) => pkg.peerDependenciesMeta[peer]?.optional !== true),
			[],
			'peer missing from peerDependenciesMeta, or not optional'
		)
	})

	it('peerDependenciesMeta names no pkg that is not a peer', () => {
		assert.deepEqual(
			Object.keys(pkg.peerDependenciesMeta).filter((name) => !peers.includes(name)),
			[],
			'stale peerDependenciesMeta entry'
		)
	})

	it('every bare import in dist is a declared peer', () => {
		assert.deepEqual(undeclared, [], 'import of pkg missing from peerDependencies')
	})

	it('scoped peers are loaded at import only inside their scope', () => {
		for (const [peer, scope] of Object.entries(PEER_SCOPE)) {
			assert.ok(peers.includes(peer), `scope names a pkg that is no peer: ${peer}`)
			const outside = (byPeer[peer]?.runtime ?? []).filter((key) => !scope.test(key))
			assert.deepEqual(outside, [], `${peer} loaded at import outside ${String(scope)}`)
		}
	})

	it('budgeted subpaths reach no peer beyond their budget', () => {
		for (const [key, allowed] of Object.entries(PEER_BUDGET)) {
			assert.ok(keys.includes(key), `budget names a subpath that is not exported: ${key}`)
			const reached = peers.filter((peer) => Object.values(byPeer[peer] ?? {}).some((list: string[]) => list.includes(key)))
			assert.deepEqual(
				reached.filter((peer) => !allowed.includes(peer)),
				[],
				`${key} reaches a peer outside its budget [${allowed.join(', ')}]`
			)
		}
	})

	// the lazy rule: no redis at import for the reset subpaths. The walk follows import('./x.mjs') with the lazy flag, so the
	// call-time load of lib/Redis/revokeUserSessions shows as lazy. Asserted by name: a snapshot regen cannot move it
	it('updatePassword and createResetPwdFlow reach redis only lazily, through the default revoke adapter', () => {
		for (const key of ['./graphQL/schema/mutations/updatePassword', './lib/access/createResetPwdFlow']) {
			assert.ok(byPeer['redis']?.lazy.includes(key), `${key} must reach redis through import() at call time`)
			assert.ok(!byPeer['redis']?.runtime.includes(key), `${key} must not load redis at import`)
		}
	})

	it('peer reach per subpath matches the committed snapshot', () => {
		assertSnapshot('peer-reach.json', byPeer)
	})
})
