/**
 * Decode worker entry (prd 3.25.1): all analysis decoding — tier-1/tier-2 photo images, HEIC
 * (native → WebCodecs → libheif, the libheif workers are nested in this one) and video posters —
 * in one dedicated module worker, so the per-realm HEVC decoder budget stays whole. The API lives
 * in `decodeWorkerMain.ts`; the client in `decodeClient.ts`.
 */
import * as Comlink from 'comlink';

import { createDecodeWorkerApi } from './decodeWorkerMain';

Comlink.expose(createDecodeWorkerApi());
