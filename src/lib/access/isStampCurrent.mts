/**
 * Is a session still valid under the user's current mark? Pure: no Redis, no peer. The mark is what `readUserStamp` or
 * `ensureUserStamp` answers.
 *
 * - A stamped session has a `stamp` field (any string, the empty string included). It is valid only while it equals the
 *   mark. An absent mark (`null`, or `undefined` from a mistyped stub or a caller in plain JavaScript) never matches, so a
 *   lost mark fails closed.
 * - A legacy session (made before revocation existed, or written by hand) has no `stamp` field. It is valid while the
 *   mark is absent or a seed (it starts with `s`), and the first revoke of that user (a mark that starts with `r`) ends it.
 *
 * @param sessionStamp the `stamp` field of the session hash, `undefined` when the hash has none
 * @param mark         the current mark of the user, `null` when none exists (`undefined` is read as `null`)
 */
export function isStampCurrent(sessionStamp: string | undefined, mark: string | null | undefined): boolean {
	if (sessionStamp === undefined) {
		return mark?.startsWith('s') ?? true
	}

	return sessionStamp === mark
}
