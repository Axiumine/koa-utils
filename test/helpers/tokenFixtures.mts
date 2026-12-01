/**
 * Token fixtures: spec plant or submit activation / email-change / reset token.
 *
 * Package mint 50 chars `[0-9a-v]`, store `tokenDigest(token)` (43 chars base64url), mail raw token. Spec planting stored
 * hash → use these, never ad-hoc string: other shape never verify.
 */
import { tokenDigest } from '@lib/access/tokenDigest.mjs'

// raw token, minted shape: 50 chars `[0-9a-v]`, whole alphabet used
export const TOKEN_A = '0123456789abcdefghijklmnopqrstuv0123456789abcdefgh'

// 2nd raw token, same shape, differ from TOKEN_A in last char only
export const TOKEN_B = '0123456789abcdefghijklmnopqrstuv0123456789abcdefgi'

// stored form (digest) of TOKEN_A
export const STORED_A = tokenDigest(TOKEN_A)

// stored form (digest) of TOKEN_B
export const STORED_B = tokenDigest(TOKEN_B)
