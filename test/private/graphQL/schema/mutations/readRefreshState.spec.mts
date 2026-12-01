/**
 * Tests for private/graphQL/schema/mutations/readRefreshState.mts
 *
 * 499 unless refreshToken = non-empty string, id = ObjectId-like or string of exactly 24 hex digits (any case, returned
 * lower-case), stamp = non-empty string. 1 case per clause: all other fields valid → only that clause can throw.
 */
import { IContextRefresh } from '@context/IContextRefresh.mjs'
import { readRefreshState } from '@private/graphQL/schema/mutations/readRefreshState.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'

import { expectGraphQLError } from '../../../../helpers/assertGraphQLError.mjs'

const ID = new Types.ObjectId('0123456789abcdef01234567')
const STAMP = `s${'6'.repeat(32)}`

// ctx with state.user = the valid fields, overridden per case. Cast: spec feeds invalid shapes on purpose
const ctxOf = (user: Record<string, unknown> | undefined) => ({ state: { user } }) as unknown as IContextRefresh
const valid = { id: ID, refreshToken: 'refresh:abc', stamp: STAMP }

const expectRequired = (ctx: IContextRefresh) => expectGraphQLError(() => readRefreshState(ctx), 499, 'Token Required', 'Refresh Token Required.')

describe('private/graphQL/schema/mutations/readRefreshState', () => {
	it('returns the refresh key, the id as text and the stamp', () => {
		expect(readRefreshState(ctxOf(valid))).to.deep.equal({ oldRefresh: 'refresh:abc', userId: ID.toHexString(), stamp: STAMP })
	})

	it('copies nothing else of the state', () => {
		expect(Object.keys(readRefreshState(ctxOf({ ...valid, role: 'admin' }))).sort()).to.deep.equal(['oldRefresh', 'stamp', 'userId'])
	})

	it('answers 499 when there is no state.user', () => {
		expectRequired(ctxOf(undefined))
	})

	it('answers 499 when refreshToken is missing', () => {
		expectRequired(ctxOf({ id: ID, stamp: STAMP }))
	})

	it('answers 499 when refreshToken is the empty string', () => {
		expectRequired(ctxOf({ ...valid, refreshToken: '' }))
	})

	it('answers 499 when refreshToken is not a string', () => {
		expectRequired(ctxOf({ ...valid, refreshToken: 12 }))
	})

	it('answers 499 when id is undefined', () => {
		expectRequired(ctxOf({ refreshToken: 'refresh:abc', stamp: STAMP }))
	})

	it('answers 499 when id is null', () => {
		expectRequired(ctxOf({ ...valid, id: null }))
	})

	it('answers 499 when stamp is missing', () => {
		expectRequired(ctxOf({ id: ID, refreshToken: 'refresh:abc' }))
	})

	it('answers 499 when stamp is the empty string', () => {
		expectRequired(ctxOf({ ...valid, stamp: '' }))
	})

	it('answers 499 when stamp is not a string', () => {
		expectRequired(ctxOf({ ...valid, stamp: 5 }))
		expectRequired(ctxOf({ ...valid, stamp: null }))
	})

	describe('the user id', () => {
		const HEX = '0123456789abcdef01234567'
		const idOf = (id: unknown) => readRefreshState(ctxOf({ ...valid, id })).userId
		// duck ObjectId: only toHexString matters, never toString
		const duck = (text: unknown) => ({ toHexString: () => text })

		it('takes the hex text of an ObjectId', () => {
			expect(idOf(ID)).to.equal(HEX)
		})

		it('takes a string of 24 hex digits as it is', () => {
			expect(idOf(HEX)).to.equal(HEX)
		})

		it('lower-cases the text, so one user never gets two spellings in Redis', () => {
			expect(idOf(HEX.toUpperCase())).to.equal(HEX)
			expect(idOf(duck(HEX.toUpperCase()))).to.equal(HEX)
		})

		it('takes the text of anything with a toHexString method, with the object as this', () => {
			expect(idOf(duck(HEX))).to.equal(HEX)
			const bound = {
				hex: HEX,
				toHexString(this: { hex: string }) {
					return this.hex
				}
			}
			expect(idOf(bound)).to.equal(HEX)
		})

		it('answers 499 for a string that is not exactly 24 hex digits', () => {
			for (const bad of ['', 'xyz', HEX.slice(1), `${HEX}0`, `g${HEX.slice(1)}`, `x${HEX}`, `${HEX}x`, `${HEX}\n`, ` ${HEX}`, `${HEX} `]) {
				expectRequired(ctxOf({ ...valid, id: bad }))
			}
		})

		it('answers 499 for an id that is not a string and has no toHexString method', () => {
			// 0, false, NaN, {}, [] gave junk hashes ('0', 'false', 'NaN', '[object Object]', '') before
			for (const bad of [0, 1, false, true, Number.NaN, {}, [], [HEX], Object.create(null), new String(HEX), () => HEX, Symbol('id')]) {
				expectRequired(ctxOf({ ...valid, id: bad }))
			}
		})

		it('answers 499 when toHexString does not give 24 hex digits', () => {
			expectRequired(ctxOf({ ...valid, id: duck('zz') }))
			expectRequired(ctxOf({ ...valid, id: duck('0'.repeat(25)) }))
			expectRequired(ctxOf({ ...valid, id: duck('0'.repeat(23)) }))
			expectRequired(ctxOf({ ...valid, id: duck('') }))
		})

		it('answers 499 when toHexString does not give a string', () => {
			for (const bad of [undefined, null, 5, {}, [HEX], new String(HEX)]) {
				expectRequired(ctxOf({ ...valid, id: duck(bad) }))
			}
		})

		it('answers 499 when toHexString is not a function', () => {
			expectRequired(ctxOf({ ...valid, id: { toHexString: HEX } }))
			expectRequired(ctxOf({ ...valid, id: { toHexString: null } }))
		})

		it('never calls toString: an object whose toString throws or answers an object gets 499, not a raw error', () => {
			// toString once ran on every id: a throw there left the resolver as a raw Error, outside tryCatchRethrow
			const throws = {
				toString() {
					throw new Error('toString must not run')
				}
			}
			expectRequired(ctxOf({ ...valid, id: throws }))
			expectRequired(ctxOf({ ...valid, id: { toString: () => ({}) } }))
			expectRequired(ctxOf({ ...valid, id: { toString: () => HEX } }))
		})
	})
})
