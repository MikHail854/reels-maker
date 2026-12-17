/**
 * Developer tools in the UI: clearing the analysis cache (Pick) and the processing time report
 * (Review). Shown only by the dev server (`pnpm dev`); production builds drop them.
 */
export const DEV_TOOLS: boolean = import.meta.env.DEV;
