// prd 3.20.6 luma base, first step: the whole source frame drawn at reduced resolution (the
// mipmapped source texture averages it), after WB / levels / gamma so the shadows/highlights
// decision follows what is displayed. Output = Rec.709 luma in rgb; the blur program then blurs it.
// Requires color.glsl to be prepended.
uniform sampler2D u_image;
in vec2 v_uv;
out vec4 outColor;

void main() {
  float y = clamp(lumaOf(preTone(texture(u_image, v_uv).rgb)), 0.0, 1.0);
  outColor = vec4(vec3(y), 1.0);
}
