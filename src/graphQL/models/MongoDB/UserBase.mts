import { createOmitSecretPaths } from '@private/lib/access/omitSecretPaths.mjs'
import { logIndexFailures } from '@private/lib/logIndexFailures.mjs'
import { model, Schema, Types } from 'mongoose'

export interface IInfoUserForLogin {
	_id: Types.ObjectId
	login: {
		password: string
		lastLogin?: Date
	}
	account: {
		email: {
			valid: boolean
		}
		onboardingStep?: string
		onboardingDone?: boolean
		rememberMe?: boolean
		disabled?: boolean
		deleted?: boolean
	}
}

export interface IUserBaseSchema {
	_id: Types.ObjectId
	login: {
		_id?: boolean
		email: string
		password: string
		firstLogin?: Date
		lastLogin?: Date
	}
	account: {
		_id?: boolean
		email: {
			_id?: boolean
			valid: boolean
			dateLastReq?: Date
			requestTimes?: number
			hash?: string
			newEmailTmp?: string
		}
		onboardingStep?: string
		onboardingDone?: boolean
		rememberMe?: boolean
		registrationDate: Date
		accountValidDate?: Date
		newsletter?: boolean
		resetDateReq?: Date
		/**
		 * Password-reset token. Deliberately NOT `account.email.hash`: that slot belongs to the
		 * email-verification and email-change flows, which have a different lifetime (3 days vs 60
		 * minutes), a different throttle, and a different trust domain. While the two shared one
		 * field, requesting a reset silently invalidated a pending activation link, and a hash
		 * issued by either flow was accepted by the other.
		 */
		resetHash?: string
		disabled?: boolean
		deleted?: boolean
	}
	personalData?: {
		_id: false
		name: string
	}
	__v?: number
}

// Read before returning a `UserBase` document, or a query result, to a client:
// - Three paths are secrets: `login.password` (bcrypt hash), `account.email.hash` (activation / email-change token digest)
//   and `account.resetHash` (reset token digest). Each has `select: false`, so a query without a projection, `.lean()` too,
//   does not return them; a query that needs one names it (`.select('+login.password')`, or an inclusive projection that
//   lists it). The `toJSON` transform deletes the same paths, so `JSON.stringify(doc)` and `ctx.body = doc` leave them out.
//   It runs once per serialised root document: a sub-document serialised on its own (`doc.login`, `doc.account`,
//   `doc.account.email`) still prints its secret. A transform the consumer set globally (`mongoose.set('toJSON', ...)`)
//   is chained, run first, and the secrets are deleted from what it returns. `toObject` is unchanged. Neither covers a
//   parent select (`select('login')`), `aggregate`, `populate` into another model, the raw driver, or `doc.get(...)`:
//   project what you return.
// - Two indexes are declared: a unique one on `login.email` and a sparse one on `account.email.newEmailTmp`. MongoDB refuses to
//   build the unique one over duplicate addresses, and either one beside an index of the same key under another name or with
//   other options. Mongoose swallows the refusal; `logIndexFailures` writes one `console.error` line per index that failed, and
//   the application keeps running, unprotected, until the cause is removed and it restarts (or `UserBase.createIndexes()` runs).
// Both points, with the projection and the way to find duplicates: docs/code/graphql-models.md.
/** The paths `select: false` and the `toJSON` transform keep out: the password hash and the two token slots. */
const USER_BASE_SECRET_PATHS = ['login.password', 'account.email.hash', 'account.resetHash'] as const

const UserBaseSchema: Schema<IUserBaseSchema> = new Schema(
	{
		login: {
			type: {
				_id: false,
				email: {
					type: String,
					required: true
				},
				password: {
					type: String,
					required: true,
					select: false
				},
				firstLogin: {
					type: Date,
					required: false
				},
				lastLogin: {
					type: Date,
					required: false
				}
			},
			required: true
		},
		account: {
			type: {
				_id: false,
				email: {
					type: {
						_id: false,
						valid: {
							type: Boolean,
							required: true
						},
						dateLastReq: {
							type: Date,
							required: false
						},
						requestTimes: {
							type: Number,
							required: false
						},
						hash: {
							type: String,
							required: false,
							select: false
						},
						newEmailTmp: {
							type: String,
							required: false
						}
					},
					required: true
				},
				onboardingStep: {
					type: String,
					required: false
				},
				onboardingDone: {
					type: Boolean,
					required: false
				},
				rememberMe: {
					type: Boolean,
					required: false
				},
				registrationDate: {
					type: Date,
					required: true
				},
				accountValidDate: {
					type: Date,
					required: false
				},
				newsletter: {
					type: Boolean,
					required: false
				},
				resetDateReq: {
					type: Date,
					required: false
				},
				resetHash: {
					type: String,
					required: false,
					select: false
				},
				// Boolean, matching IUserBaseSchema. It was String, and that inverted the flag: a
				// hydrated read (infoUserForLogin uses .exec(), not .lean()) cast a stored `false`
				// to the string 'false', which is truthy, so every consumer's `if (account.disabled)`
				// locked out a user explicitly marked NOT disabled. Writing `false` through Mongoose
				// stored the string too. Existing rows holding 'true'/'false' strings must be
				// migrated — run scripts/migrate-account-disabled-to-boolean.mjs. Mongoose repairs
				// them on hydration, but .lean() readers (userData4VerifyEmail, emailChangeHashVerify)
				// see the raw value and would still block on the string.
				disabled: {
					type: Boolean,
					required: false
				},
				deleted: {
					type: Boolean,
					required: false
				}
			},
			required: true
		},
		personalData: {
			type: {
				_id: false,
				name: {
					type: String,
					required: true
				}
			},
			required: false
		},
		__v: {
			type: Number,
			required: false
		}
	},
	{
		collection: 'user',
		toJSON: { transform: createOmitSecretPaths(USER_BASE_SECRET_PATHS) }
	}
)

// Unique: two parallel `signUp` calls for one address give one row, and two confirmations of one pending address give one login.
UserBaseSchema.index({ 'login.email': 1 }, { unique: true })
// Sparse: only rows that hold a pending change are indexed. `emailChangeHashVerify` reads by this path on every call, anonymous.
UserBaseSchema.index({ 'account.email.newEmailTmp': 1 }, { sparse: true })

const UserBase = model<IUserBaseSchema>('UserBase', UserBaseSchema)
logIndexFailures(UserBase, 'UserBase')
export { UserBase }
