// Entry of the worker thread `reEncodePdf` starts for each file
import { type MessagePort, parentPort, workerData } from 'node:worker_threads'

import type { TPdfStrip } from './resolvePdfOptions.mjs'
import { rewritePdf } from './rewritePdf.mjs'

const { bytes, strip, linkSchemes } = workerData as { bytes: Uint8Array; strip: TPdfStrip; linkSchemes: readonly string[] }
const port = parentPort as MessagePort
port.postMessage(await rewritePdf(bytes, strip, linkSchemes))
