export const SALT_ROUNDS = 14

// links
export const EMAIL_CHECK_LINK = '/x/email-check'

/**
 * Last strike whose wrong-hash warning is mailed. A wrong hash is always counted, and no count ever locks or disposes of anything;
 * the mail stops after the fifth so that a caller who knows an address cannot keep its owner's inbox busy. Shared by the
 * activation route and the email-change flow. The older `wrongHash` template also refuses a count over 5 (it counts the attempts
 * down), so the same bound keeps the fallback to it from throwing.
 */
export const MAX_WRONG_HASH_MAILS = 5

/**
 * Most rows `emailChangeHashVerify` examines for one pending address. A real address has one or two (the owner, plus someone who
 * asked for the same new address), so 100 is far above any honest case; the cap only bounds the work one anonymous request can
 * cause when a collection is polluted. One row more than this is read, to tell "exactly the cap" from "more than the cap".
 */
export const MAX_PENDING_ROWS = 100
