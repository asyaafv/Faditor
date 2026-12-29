export const VERT = `#version 300 es
in vec2 aPos; uniform float uFlip; out vec2 vT;
void main(){ vT = aPos; gl_Position = vec4(aPos.x*2.-1., (aPos.y*2.-1.)*uFlip, 0., 1.); }`

export const FRAG = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vT; out vec4 o;
uniform vec4 uTile;      // this tile: x,y,w,h as fractions of the output image
uniform vec4 uSrcRect;   // what uSrc covers, same fractions
uniform float uAspect;   // height / width
// uMask: r person, g skin to smooth, b hair, a person blurred (tells edges from the middle)
uniform sampler2D uSrc, uCoefA, uCoefB, uFine, uMask, uPlate, uBlur, uBgImg, uFace, uBrush;
uniform vec4 uFaceBox, uBrushBox; uniform bool uHasFace, uHasBrush, uStillBg;
uniform float uSmooth, uTexture, uBright, uContrast, uWarm, uSat, uFeather;
uniform int uBg; uniform vec3 uBgColor; uniform vec4 uCover;

// Keep in step with sampleField() in field.ts.
vec2 sampleField(sampler2D t, vec4 box, vec2 p){
  if (p.x < box.x || p.y < box.y || p.x > box.z || p.y > box.w) return vec2(0.);
  ivec2 n = textureSize(t, 0);
  vec2 g = (p - box.xy) / (box.zw - box.xy) * vec2(n - 1);
  ivec2 i = min(ivec2(floor(g)), n - 2); vec2 f = g - vec2(i);
  return mix(mix(texelFetch(t,i,0).xy, texelFetch(t,i+ivec2(1,0),0).xy, f.x),
             mix(texelFetch(t,i+ivec2(0,1),0).xy, texelFetch(t,i+ivec2(1,1),0).xy, f.x), f.y);
}
vec4 src(vec2 uv){ return texture(uSrc, (clamp(uv, 0., 1.) - uSrcRect.xy) / uSrcRect.zw); }

vec3 retouch(vec3 c, vec2 uv){
  float k = uSmooth * texture(uMask, uv).g;
  if (k <= 0.) return c;
  vec3 base = texture(uCoefA, uv).rgb * c + texture(uCoefB, uv).rgb;
  vec3 detail = c - texture(uFine, uv).rgb;
  // Return bright and dark pore detail, but not strong dark marks.
  detail = clamp(detail, -.05, .05);
  return mix(c, base + detail * uTexture, k);
}
vec3 grade(vec3 c){
  // Neutral settings skip their step, so an untouched photo comes out bit for bit the same.
  if (uBright != 0.) c = pow(clamp(c, 0., 1.), vec3(exp2(-uBright)));
  if (uContrast != 0.) c = uContrast > 0. ? mix(c, c*c*(3.-2.*c), uContrast) : mix(c, vec3(.5), -uContrast*.6);
  float l = dot(c, vec3(.299,.587,.114));
  if (uWarm != 0.) {
    c *= vec3(1.+.16*uWarm, 1.+.02*uWarm, 1.-.18*uWarm);
    c *= mix(1., l / max(1e-4, dot(c, vec3(.299,.587,.114))), .8);
  }
  if (uSat != 0.) { l = dot(c, vec3(.299,.587,.114)); c = mix(vec3(l), c, 1. + uSat); }
  return clamp(c, 0., 1.);
}
void main(){
  vec2 uv = uTile.xy + vT * uTile.zw;
  vec2 p = vec2(uv.x, uv.y * uAspect), d = vec2(0.);
  if (uHasBrush) d = sampleField(uBrush, uBrushBox, p);
  if (uHasFace) d += sampleField(uFace, uFaceBox, p + d);
  vec2 q = uv + vec2(d.x, d.y / uAspect);
  vec4 s = src(q);
  float raw = texture(uMask, q).r;
  float w = mix(.07, .48, uFeather), alpha = smoothstep(.5 - w, .5 + w, raw);
  vec3 fg = retouch(s.rgb, q);
  if (uBg != 0) {
    vec3 old = texture(uPlate, q).rgb;
    // Gaps between loose strands: near the outline, hair pixels that match the backdrop are backdrop.
    vec4 m = texture(uMask, q);
    float strands = smoothstep(.3, .7, m.b) * (1. - smoothstep(.86, .98, m.a));
    alpha *= mix(1., smoothstep(.08, .24, distance(s.rgb, old)), strands);
    // Take the old background's share out of half-covered edge pixels (hair, soft edges).
    float e = smoothstep(0., .1, alpha) * (1. - smoothstep(.9, 1., alpha));
    fg = mix(fg, clamp((fg - (1. - alpha) * old) / max(alpha, .35), 0., 1.), e * .85);
    vec3 bg = uBg == 1 ? grade(texture(uBlur, uv).rgb) : uBg == 2 ? uBgColor : texture(uBgImg, uCover.xy + uv * uCover.zw).rgb;
    o = vec4(mix(bg, grade(fg), alpha), 1.);
    return;
  }
  if (uStillBg) {
    // Background stays where it was; only the person moves. The gap left behind is filled with the
    // backdrop from right beside it, which is where the warp points.
    float moved = smoothstep(.0002, .0025, length(d));
    if (moved > 0.) {
      vec4 here = src(uv);
      vec4 m = texture(uMask, uv);
      float hole = max(smoothstep(.02, .3, m.r), smoothstep(.02, .4, m.a));
      vec3 back = mix(here.rgb, fg, hole);
      float a = smoothstep(.25, .75, raw);
      fg = mix(fg, mix(back, fg, a), moved);
      s.a = mix(s.a, mix(here.a, s.a, a), moved);
    }
  }
  o = vec4(grade(fg), s.a);
}`
