/** Package identifier; real exports are added by later tasks. */
export const PACKAGE_NAME = '@trip-pack/assets';
export * from './captions';
export * from './luts';
export * from './ml';
export * from './scenes';

/** Geo dataset attribution for the "About" screen (prd 3.10; CC BY 4.0). */
export const GEO_ATTRIBUTION =
  'Place names: GeoNames (https://www.geonames.org), CC BY 4.0 ' +
  '(https://creativecommons.org/licenses/by/4.0/); modified (filtered, Russian names, re-encoded).';
