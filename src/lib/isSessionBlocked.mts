/**
 * Is the user reported as blocked within the session?
 * Redis stores hash values as strings, so this flag is truthy for both the strings
 * 'true' and 'false' alike — any non-empty value blocks.
 * Use this instead of deleting the token to block user access; set the flag from the control panel.
 *
 * A session is two Redis hashes, `access:<uuid>` and `refresh:<uuid>`, and each handler reads only its own.
 * To end every session of a user at once, write the account's `disabled` or `deleted` flag in your database and then call
 * `revokeUserSessions(userId)` (`lib/Redis/revokeUserSessions`): one write, and no list of the user's session keys is needed.
 * The flag on a session hash blocks only that hash, with a 403 at its next use. A flag on an access hash alone is undone by
 * the next `refresh`, which builds the new access hash from the refresh hash. The `access` field of a refresh hash names
 * the access token issued with it.
 *
 * Write the flag only to a key that still exists, and never an empty string. HSET on a key that has just
 * expired creates a new hash with no TTL, which then stays in Redis until it is evicted. Do the check and
 * the write as one step, for example an `EXISTS`-guarded Lua script or `WATCH` + `MULTI`; unblock with `HDEL`,
 * since any non-empty value, `'false'` included, blocks.
 */
export function isSessionBlocked(redData: Record<string, string> | null | undefined): boolean {
	return !!(redData?.['disabled'] || redData?.['deleted'])
}
