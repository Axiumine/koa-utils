/**
 * Tests for dataSources/Redis.mts: the emitted declaration of `redisClient`.
 *
 * Inference gave the 5 type arguments of node-redis 6 (`<{}, {}, {}, 3, {}>`). A 4.x consumer with `skipLibCheck: false` got
 * TS2707 (4.x types take 3), and a 5.x consumer was told RESP 3 while its client speaks RESP 2. Bare `RedisClusterType |
 * RedisClientType` → generics follow the defaults of the major the consumer installed, and on 6.x they are the same as before.
 * Proved in throwaway consumer projects on 4.7.1, 5.12.4, 6.3.1, 6.4.0 (12.2b); this pin keeps the text from drifting back.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { expect } from 'chai'

// read from the repo root, like the snapshot specs → run via yarn test / yarn test:coverage
const declaration = () => readFileSync(path.join(process.cwd(), 'dist', 'dataSources', 'Redis.d.mts'), 'utf8')

describe('Redis — declaration of redisClient', () => {
	it('is the bare union of the two client types, so the generics follow the installed node-redis', () => {
		expect(declaration()).to.include('export declare const redisClient: RedisClusterType | RedisClientType;')
	})

	it('names no type argument of RedisClientType or RedisClusterType: 4.x takes 3, 5.x and 6.x take 5', () => {
		expect(declaration()).to.not.match(/Redis(Cluster|Client)Type\s*</)
	})

	it('takes both types from the redis package itself, never from @redis/client', () => {
		const text = declaration()

		expect(text).to.match(/import \{[^}]*\} from 'redis';/)
		expect(text).to.not.include('@redis/')
	})
})
