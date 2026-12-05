/** libheif worker entry (prd 3.2.4); the loop lives in `heicWorkerMain.ts`. libheif loads lazily. */
import { installHeicWorker } from './heicWorkerMain';
import { decodeWithLibheif, loadLibheif } from './libheif';

installHeicWorker(self, async (holder, target) =>
  decodeWithLibheif(await loadLibheif(), holder, target),
);
