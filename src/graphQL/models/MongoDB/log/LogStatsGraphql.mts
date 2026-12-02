import { model, Schema, Types } from 'mongoose'

/** Document shape of the `LogStatsGraphql` model. Exported so a consumer re-exporting the model can name its type. */
export interface IStatsGraphqlSchema {
	_id: Types.ObjectId
	u: number // user: a Number, it cannot hold the ObjectId user ids of this package (see docs/code/graphql-models.md)
	n: string // query name
	i: Date // inserted
	s: number // status
	m: number // msTot
	__v?: number
}

const StatsGraphqlSchema = new Schema<IStatsGraphqlSchema>(
	{
		u: {
			type: Number,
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
		collection: 'logStatsGraphql'
	}
)

const LogStatsGraphql = model<IStatsGraphqlSchema>('LogStatsGraphql', StatsGraphqlSchema)
export { LogStatsGraphql }
