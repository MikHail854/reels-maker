// One pass of a separable Gaussian blur (run horizontally, then vertically).
// u_step = one texel along the pass direction; kernel radius = ceil(3 sigma), capped at MAX_RADIUS.
uniform sampler2D u_src;
uniform vec2 u_step;
uniform float u_sigma;
in vec2 v_uv;
out vec4 outColor;

const int MAX_RADIUS = 64;

void main() {
  int radius = int(ceil(3.0 * u_sigma));
  float twoSigma2 = 2.0 * u_sigma * u_sigma;
  vec3 sum = texture(u_src, v_uv).rgb;
  float weightSum = 1.0;
  for (int i = 1; i <= MAX_RADIUS; i++) {
    if (i > radius) {
      break;
    }
    float d = float(i);
    float w = exp(-(d * d) / twoSigma2);
    vec2 offset = u_step * d;
    sum += w * (texture(u_src, v_uv + offset).rgb + texture(u_src, v_uv - offset).rgb);
    weightSum += 2.0 * w;
  }
  outColor = vec4(sum / weightSum, 1.0);
}
