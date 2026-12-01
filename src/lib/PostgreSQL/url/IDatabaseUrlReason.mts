/**
 * The closed words {@link databaseUrlReason} answers with; none contains a part of the URL:
 *
 * - `url_syntax`: a value that is not a primitive string; an ASCII whitespace or control character (U+0000 to U+0020, U+007F) or a
 *   backslash; not parseable; a fragment.
 * - `url_scheme`: not `postgres://` or `postgresql://`.
 * - `url_user`: no user, or a user that is not a plain identifier.
 * - `url_role`: the user is not the expected role.
 * - `url_host`: not a host name or an IP address.
 * - `url_port`: no explicit port, or a port outside 1 to 65535.
 * - `url_database`: no database name, or one that is not a plain identifier.
 * - `url_query`: a query parameter other than `sslmode` and an absolute `sslrootcert`, one given twice, or a `%` anywhere in the query.
 * - `url_tls`: no `sslmode=verify-full`, and not a loopback host the caller exempted.
 */
export type IDatabaseUrlReason =
	'url_syntax' | 'url_scheme' | 'url_user' | 'url_role' | 'url_host' | 'url_port' | 'url_database' | 'url_query' | 'url_tls'
