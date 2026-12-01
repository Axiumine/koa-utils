import { model, Schema, Types } from 'mongoose'

/** Document shape of the `LogStatsGraphqlObjectId` model. Exported so a consumer re-exporting the model can name its type. */
export interface IStatsGraphqlObjectIdSchema {
	_id: Types.ObjectId
	u: Types.ObjectId // user: the ObjectId user id of this package (`UserBase._id`, `ctx.state.user.id`)
	n: string // query name
	i: Date // inserted
	s: number // status
	m: number // msTot
	__v?: number
}

const StatsGraphqlObjectIdSchema = new Schema<IStatsGraphqlObjectIdSchema>(
	{
		u: {
			type: Schema.Types.ObjectId,
			required: true
		},
		n: {
			type: String,
			required: true
		},
		s: {
			type: Number,
			required: true
		},
		m: {
			type: Number,
			required: true
		},
		i: {
			type: Date,
			required: false,
			default: () => new Date() // Ensure a new Date is generated for each document.
		},
		__v: {
			type: Number,
			required: false
		}
	},
	{
		// Not `logStatsGraphql`: that collection holds documents whose `u` is a Number, and this model would read them with `u` undefined
		collection: 'logStatsGraphqlObjectId'
	}
)

const LogStatsGraphqlObjectId = model<IStatsGraphqlObjectIdSchema>('LogStatsGraphqlObjectId', StatsGraphqlObjectIdSchema)
export { LogStatsGraphqlObjectId }
