/**
 * Facts about the app shown on the About screen. `null` = not decided yet: the screen shows a red
 * «TODO» in its place, so fill these in before the public launch.
 */
export type AppLink = { readonly label: string; readonly href: string };

export type BuildInfo = {
  readonly version: string;
  /** ISO day of the build. */
  readonly date: string;
  readonly commit: string | null;
};

/** Injected by `build/buildInfo.ts`; absent in the dev server and in tests. */
declare const __BUILD_INFO__: BuildInfo | undefined;

export const BUILD_INFO: BuildInfo | null =
  typeof __BUILD_INFO__ === 'undefined' ? null : __BUILD_INFO__;

/** The placeholder `0.0.0` of package.json means that no version was assigned yet. */
export function releaseVersion(build: BuildInfo | null): string | null {
  return build === null || build.version === '0.0.0' ? null : build.version;
}

export const APP_INFO: {
  readonly copyright: string;
  /** Where users report problems: `mailto:`, Telegram or an issue tracker. */
  readonly contact: AppLink | null;
} = {
  copyright: '© 2026 Trip Pack',
  contact: null,
};
