// Vite `?raw` imports of the GLSL sources (bundled as strings by Vite / Vitest).
declare module '*.glsl?raw' {
  const source: string;
  // eslint-disable-next-line no-restricted-syntax -- ambient declaration of Vite's `?raw` default export
  export default source;
}
