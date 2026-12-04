// Compile-time canary: fails typecheck if DOM types ever leak into core (reels-conventions §1).
// @ts-expect-error core must not see DOM types (conventions §1)
export type NoDomCanary = HTMLElement;
