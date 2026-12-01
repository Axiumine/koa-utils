// Entry of the worker thread `sanitiseGlb` starts for each file. No logic here: see postSanitised
import { parentPort, workerData } from 'node:worker_threads'

import { type IGlbPort, type IGlbWorkerData, postSanitised } from './postSanitised.mjs'

await postSanitised(parentPort as IGlbPort, workerData as IGlbWorkerData)
