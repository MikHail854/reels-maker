// Full-screen triangle without vertex buffers (gl_VertexID 0..2).
// v_uv is the output position, normalized 0..1 with (0, 0) at the TOP-LEFT pixel corner.
// Textures in this renderer store image rows top-first (row 0 = top), as uploaded ImageBitmaps do.
// u_flipY = 1 when drawing into an FBO texture (row 0 = top), -1 for the canvas (row 0 = bottom).
uniform float u_flipY;
out vec2 v_uv;

void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  vec2 clip = p * 2.0 - 1.0;
  gl_Position = vec4(clip.x, clip.y * u_flipY, 0.0, 1.0);
}
