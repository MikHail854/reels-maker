// prd 3.20.6 per-pixel colour (SlideColor v2, prd 3.20.2). Inputs and outputs are sRGB-encoded
// values; only the WB gains are applied in linear light. Order:
//   sRGB -> linear, WB gains, -> sRGB; levels; gamma          (preTone, also feeds the luma base)
//   local tone on luma with the blurred base B                (localTone)
//   contrast S-curve around pivot; vibrance; clamp            (enhance)
// The look LUT (lut.glsl) runs after this. Identity colour reproduces the input within 1 LSB.
// Luma = Rec.709 weights (core LUMA_WEIGHTS, prd 3.20.1).
//
// Cost (prd 3.20.8): each step is compiled in only when its parameters differ from the identity
// (ENHANCE_* defines, see shaders/index.ts `enhanceDefines`): software WebGL (SwiftShader) runs
// both sides of a uniform branch, so a runtime `if` would not save anything there. The WB gain
// needs no per-pixel pow (see whiteBalance).
//
// u_wbSrgbScale = wbGain^(1/2.4) per channel, from the CPU (gl/colorParams.ts).
uniform vec3 u_wbGain;
uniform vec3 u_wbSrgbScale;
uniform float u_black;
uniform float u_white;
uniform float u_gamma;
uniform sampler2D u_base;
uniform float u_shadows;
uniform float u_highlights;
uniform float u_contrast;
uniform float u_pivot;
// prd 3.20.6 S-curve normalization, from the CPU: L(0) and 1 / (L(1) - L(0)).
uniform float u_sCurveLow;
uniform float u_sCurveScale;
uniform float u_vibrance;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
// prd 3.20.6: logistic slope of the contrast S-curve.
const float CONTRAST_SLOPE = 6.0;
// prd 3.20.6: vibrance weight of skin tones (YCbCr Cb in [77, 127], Cr in [133, 173], 8-bit).
const float SKIN_VIBRANCE = 0.3;
// sRGB transfer: below this encoded value the curve is linear (x / 12.92).
const float SRGB_LINEAR_KNEE = 0.04045;

float lumaOf(vec3 c) {
  return dot(c, LUMA);
}

// sRGB -> linear, gain, -> sRGB without pow: on the power segment
// srgb(lin(x) * g) = 1.055 (((x + 0.055) / 1.055)^2.4 g)^(1/2.4) - 0.055 = (x + 0.055) g^(1/2.4) - 0.055
// exactly; on the linear segment it is x * g. For gains in the prd 3.20.3 clamp [0.85, 1.15] the
// only inexact band is where the gained value crosses the knee: < 0.1 LSB for continuous inputs
// (0.088 worst at g = 1.15, x = 0.04045); < 0.06 LSB at 8-bit levels (test/colorParams.test.ts).
vec3 whiteBalance(vec3 c) {
  vec3 power = (c + 0.055) * u_wbSrgbScale - 0.055;
  return mix(power, c * u_wbGain, vec3(lessThanEqual(c, vec3(SRGB_LINEAR_KNEE))));
}

// WB in linear light, levels, gamma (x^gamma; values <= 0 stay 0: pow(0, g) is undefined in GLSL).
vec3 preTone(vec3 c) {
#ifdef ENHANCE_LEVELS
  c = max((whiteBalance(c) - u_black) / (u_white - u_black), 0.0);
#endif
#ifdef ENHANCE_GAMMA
  vec3 p = pow(max(c, 1e-30), vec3(u_gamma));
  c = mix(p, vec3(0.0), vec3(lessThanEqual(c, vec3(0.0))));
#endif
  return c;
}

// Y' = Y * 2^(1.5 shadows (1 - smoothstep(0, 0.5, B)) - highlights smoothstep(0.5, 1, B)); the
// colour is scaled by Y' / max(Y, 1e-4).
vec3 localTone(vec3 c, float base) {
  float y = lumaOf(c);
  float ev = 1.5 * u_shadows * (1.0 - smoothstep(0.0, 0.5, base))
    - u_highlights * smoothstep(0.5, 1.0, base);
  float yOut = y * exp2(ev);
  return c * (yOut / max(y, 1e-4));
}

// Logistic of slope 6 centred at pivot, normalized so 0 -> 0 and 1 -> 1.
vec3 sCurve(vec3 x) {
  vec3 l = 1.0 / (1.0 + exp(-CONTRAST_SLOPE * (x - u_pivot)));
  return (l - u_sCurveLow) * u_sCurveScale;
}

// 0.3 for skin tones (classic BT.601 full-range YCbCr box on 0..255 sRGB), else 1.
float skinWeight(vec3 c) {
  vec3 c8 = clamp(c, 0.0, 1.0) * 255.0;
  float cb = 128.0 - 0.168736 * c8.r - 0.331264 * c8.g + 0.5 * c8.b;
  float cr = 128.0 + 0.5 * c8.r - 0.418688 * c8.g - 0.081312 * c8.b;
  bool skin = cb >= 77.0 && cb <= 127.0 && cr >= 133.0 && cr <= 173.0;
  return skin ? SKIN_VIBRANCE : 1.0;
}

// c' = Y + (c - Y)(1 + vibrance (1 - sat) skin), sat = max - min (of the clamped colour).
vec3 vibrance(vec3 c) {
  float y = lumaOf(c);
  vec3 s = clamp(c, 0.0, 1.0); // local tone may push a channel above 1 before the final clamp
  float sat = max(s.r, max(s.g, s.b)) - min(s.r, min(s.g, s.b));
  return y + (c - y) * (1.0 + u_vibrance * (1.0 - sat) * skinWeight(c));
}

// The whole prd 3.20.6 colour step; `sourceUv` = where this pixel samples the source (the base
// is read there). A step left out by its define is an exact no-op of its identity parameters:
// with shadows = highlights = 0 the local tone factor is exactly 1 for every B, so the base is
// not read and the renderer skips the base pass.
vec3 enhance(vec3 c, vec2 sourceUv) {
  c = preTone(c);
#ifdef ENHANCE_LOCAL_TONE
  c = localTone(c, texture(u_base, sourceUv).r);
#endif
#ifdef ENHANCE_CONTRAST
  c = mix(c, sCurve(c), u_contrast);
#endif
#ifdef ENHANCE_VIBRANCE
  c = vibrance(c);
#endif
  return clamp(c, 0.0, 1.0);
}
