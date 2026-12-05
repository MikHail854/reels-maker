// Typings for the self-contained libheif-js wasm bundle (the package ships none for the .mjs file).
declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  const factory: (options?: Record<string, unknown>) => unknown;
  export { factory as default };
}
