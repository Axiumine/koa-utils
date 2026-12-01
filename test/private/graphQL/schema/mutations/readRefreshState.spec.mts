/**
 * Tests for private/graphQL/schema/mutations/readRefreshState.mts
 *
 * 499 unless refreshToken = non-empty string, id ≠ null / undefined, stamp = non-empty string. 1 case per clause: all other
 * fields valid → only that clause can throw.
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

	it('accepts an id that is not an ObjectId, as the old check did, and stringifies it', () => {
		expect(readRefreshState(ctxOf({ ...valid, id: 0 })).userId).to.equal('0')
	})
})
