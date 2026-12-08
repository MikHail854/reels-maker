// Slide composition (prd 3.8). The foreground = source rect u_srcRect (normalized source uv,
// top-left origin) mapped onto output rect u_fgRect. Outside u_fgRect (only in `fit`) the blurred
// cover background is shown, graded with the same colour (prd 3.20.6) and darkened (prd 3.8.5).
// u_base = blurred luma of the whole source frame (prd 3.20.6), sampled at the source uv of the
// pixel; for the background, u_bgSrcRect maps the output uv onto the source (cover window).
// Requires color.glsl and lut.glsl to be prepended.
uniform sampler2D u_image;
uniform sampler2D u_background;
uniform vec4 u_srcRect;
uniform vec4 u_fgRect;
uniform vec4 u_bgSrcRect;
uniform float u_useBackground;
uniform float u_backgroundBrightness;
in vec2 v_uv;
out vec4 outColor;

vec3 grade(vec3 c, vec2 sourceUv) {
  return applyLut(enhance(c, sourceUv));
}

void main() {
  vec2 local = (v_uv - u_fgRect.xy) / u_fgRect.zw;
  bool inside = all(greaterThanEqual(local, vec2(0.0))) && all(lessThanEqual(local, vec2(1.0)));
  vec3 c;
  if (inside || u_useBackground < 0.5) {
    vec2 uv = u_srcRect.xy + clamp(local, 0.0, 1.0) * u_srcRect.zw;
    c = grade(texture(u_image, uv).rgb, uv);
  } else {
    vec2 sourceUv = u_bgSrcRect.xy + v_uv * u_bgSrcRect.zw;
    c = grade(texture(u_background, v_uv).rgb, sourceUv) * u_backgroundBrightness;
  }
  outColor = vec4(c, 1.0);
}
