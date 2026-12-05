// prd 3.8.6 colour normalization. All colour math runs on gamma-encoded sRGB values (the same
// values the gains were computed from in core and the LUTs were authored for):
// c' = clamp(c * wbGain * exposureGain, 0, 1).
uniform vec3 u_wbGain;
uniform float u_exposureGain;

vec3 normalizeColor(vec3 c) {
  return clamp(c * u_wbGain * u_exposureGain, 0.0, 1.0);
}
