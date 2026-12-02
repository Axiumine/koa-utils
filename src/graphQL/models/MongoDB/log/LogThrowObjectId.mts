import { model, Schema, Types } from 'mongoose'

/** Document shape of the `LogThrowObjectId` model. Exported so a consumer re-exporting the model can name its type. */
export interface ILogThrowObjectIdSchema {
	_id: Types.ObjectId
	u: Types.ObjectId // user: the ObjectId user id of this package (`UserBase._id`, `ctx.state.user.id`)
	m: string // message
	el: number // error level
	i: Date // inserted
	__v?: number
}

const LogThrowObjectIdSchema = new Schema<ILogThrowObjectIdSchema>(
	{
		u: {
			type: Schema.Types.ObjectId,
			required: true
		},
		m: {
			type: String,
			required: true
		},
		el: {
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
		// Not `logThrow`: that collection holds documents whose `u` is a Number, and this model would read them with `u` undefined
		collection: 'logThrowObjectId'
	}
)

const LogThrowObjectId = model<ILogThrowObjectIdSchema>('LogThrowObjectId', LogThrowObjectIdSchema)
export { LogThrowObjectId }
