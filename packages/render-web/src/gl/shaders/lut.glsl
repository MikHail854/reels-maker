// prd 3.8.7 look: 3D LUT (N^3, LINEAR filtering) on gamma-encoded values, mixed with the
// normalized colour by the preset intensity. Sampling at (c * (N - 1) + 0.5) / N hits texel
// centres at the lattice points, so an identity LUT is an exact identity.
uniform highp sampler3D u_lut;
uniform float u_lutSize;
uniform float u_lutIntensity;

vec3 applyLut(vec3 c) {
  if (u_lutIntensity <= 0.0) {
    return c;
  }
  vec3 uvw = (c * (u_lutSize - 1.0) + 0.5) / u_lutSize;
  return mix(c, texture(u_lut, uvw).rgb, u_lutIntensity);
}
