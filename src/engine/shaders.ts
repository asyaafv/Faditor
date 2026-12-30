import { LAYERS } from './makeup'
import { MAX_FACES } from './types'

export const VERT = `#version 300 es
in vec2 aPos; uniform float uFlip; out vec2 vT;
void main(){ vT = aPos; gl_Position = vec4(aPos.x*2.-1., (aPos.y*2.-1.)*uFlip, 0., 1.); }`

export const FRAG = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
#define N ${MAX_FACES}
in vec2 vT; out vec4 o;
uniform vec4 uTile;      // this tile: x,y,w,h as fractions of the output image
uniform vec4 uSrcRect;   // what uSrc covers, same fractions
uniform float uAspect;   // height / width
// uMask: r person, g skin to smooth, b hair, a person blurred (tells edges from the middle)
// uFlow: rg strand direction. uSleek: rgb backdrop without flyaways, a where flyaways sit
uniform sampler2D uSrc, uCoefA, uCoefB, uFine, uMask, uPlate, uBlur, uBgImg, uBrush, uOwner, uFix, uFlow, uSleek;
uniform sampler2DArray uFace, uMakeup;
uniform vec4 uFaceBox[N * 2], uBrushBox; // each face, then each body
uniform bool uHasBrush, uHasFix, uStillBg, uShowCut;
uniform int uFaces;
uniform float uBright, uContrast, uWarm, uSat, uFeather;
uniform int uBg; uniform vec3 uBgColor; uniform vec4 uCover;
// One entry per person
uniform vec4 uBox[N];    // makeup masks: x, y, size, mip level
uniform vec4 uSkin[N];   // smooth, texture, foundation, shade
uniform vec4 uAmtA[N];   // lips, shadow, liner, lashes
uniform vec4 uAmtB[N];   // blush, contour, highlight, brows
uniform vec4 uAmtC[N];   // white, iris, under, define
uniform vec4 uAmtD[N];   // wing, gloss, iris tint, -
uniform vec4 uAmtE[N];   // teeth, double chin, -, -
uniform vec4 uHair[N];   // tint, sleek, flyaway, shine
uniform vec4 uRef[N];    // typical brightness of lips, iris, hair; strand sample spacing
uniform vec3 uSkinMean[N], uHairMean[N], uLipC[N], uShadowC[N], uLinerC[N], uBlushC[N], uBaseC[N], uBrowC[N], uIrisC[N], uHairC[N];
float own[N];

float luma(vec3 c){ return dot(c, vec3(.299,.587,.114)); }
// Keep in step with sampleField() in field.ts.
vec2 cellMix(vec2 a, vec2 b, vec2 c, vec2 d, vec2 f){ return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
bool cell(vec4 box, vec2 p, ivec2 n, out ivec2 i, out vec2 f){
  if (p.x < box.x || p.y < box.y || p.x > box.z || p.y > box.w) return false;
  vec2 g = (p - box.xy) / (box.zw - box.xy) * vec2(n - 1);
  i = min(ivec2(floor(g)), n - 2); f = g - vec2(i); return true;
}
vec2 brushAt(vec2 p){
  ivec2 i; vec2 f;
  if (!cell(uBrushBox, p, textureSize(uBrush, 0), i, f)) return vec2(0.);
  return cellMix(texelFetch(uBrush,i,0).xy, texelFetch(uBrush,i+ivec2(1,0),0).xy, texelFetch(uBrush,i+ivec2(0,1),0).xy, texelFetch(uBrush,i+ivec2(1,1),0).xy, f);
}
vec2 faceAt(int k, vec2 p){
  ivec2 i; vec2 f;
  if (!cell(uFaceBox[k], p, textureSize(uFace, 0).xy, i, f)) return vec2(0.);
  return cellMix(texelFetch(uFace,ivec3(i,k),0).xy, texelFetch(uFace,ivec3(i+ivec2(1,0),k),0).xy, texelFetch(uFace,ivec3(i+ivec2(0,1),k),0).xy, texelFetch(uFace,ivec3(i+ivec2(1,1),k),0).xy, f);
}
vec4 src(vec2 uv){ return texture(uSrc, (clamp(uv, 0., 1.) - uSrcRect.xy) / uSrcRect.zw); }
// Keep in step with applyFix() in matte.ts.
float fixedAlpha(float a, vec2 uv){
  if (!uHasFix) return a;
  float f = texture(uFix, uv).r * 255.;
  return f >= 128. ? max(a, (f - 128.) / 127.) : min(a, f / 128.);
}
void owners(vec2 uv){
  for (int i = 0; i < N; i++) own[i] = 0.;
  if (uFaces < 2) { own[0] = 1.; return; }
  ivec2 n = textureSize(uOwner, 0); vec2 g = uv * vec2(n) - .5; ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  for (int k = 0; k < 4; k++) {
    ivec2 d = ivec2(k & 1, k >> 1);
    int id = int(texelFetch(uOwner, clamp(i + d, ivec2(0), n - 1), 0).r * 255. + .5);
    own[id] += (d.x == 1 ? f.x : 1. - f.x) * (d.y == 1 ? f.y : 1. - f.y);
  }
}
/** Recolour to t while keeping the light and dark of c. ref is the brightness that should map to t. */
vec3 tint(vec3 c, vec3 t, float ref, float g){
  float k = pow(max(luma(c), 1e-4) / max(ref, .03), g);
  if (k > 1.) k = 1. + (1. - exp(-(k - 1.) * .9)) * .75; // highlights glow rather than burn out
  float l = luma(t) * k;
  return clamp(mix(t * k, vec3(l), .3 * smoothstep(.7, 1.1, l)), 0., 1.);
}
vec3 hairFx(vec3 c, vec2 uv, vec4 m){
  vec4 h = vec4(0.); vec3 col = vec3(0.), mean = vec3(0.); float ref = 0., gap = 0.;
  for (int i = 0; i < N; i++) { h += own[i] * uHair[i]; col += own[i] * uHairC[i]; mean += own[i] * uHairMean[i]; ref += own[i] * uRef[i].z; gap += own[i] * uRef[i].w; }
  if (h.z > 0.) {
    vec4 s = texture(uSleek, uv); vec3 d = mean - s.rgb;
    // Only strands go: pixels that lean from the backdrop towards the hair colour.
    float strand = smoothstep(.06, .26, dot(c - s.rgb, d) / max(dot(d, d), .003));
    c = mix(c, s.rgb, s.a * h.z * strand);
  }
  if (m.b <= 0.) return c;
  if (h.y > 0.) {
    vec3 sum = c; float w = 1.;
    for (int side = 0; side < 2; side++) {
      vec2 at = uv, prev = vec2(0.);
      for (int i = 1; i <= 6; i++) {
        vec2 t = texture(uFlow, at).rg * 2. - 1.; float a = .5 * atan(t.y, t.x); vec2 dir = vec2(cos(a), sin(a));
        if (i == 1) { if (side == 1) dir = -dir; } else if (dot(dir, prev) < 0.) dir = -dir;
        prev = dir; at += dir * gap * vec2(1., 1. / uAspect);
        float k = texture(uMask, at).b * (1. - float(i) / 8.); sum += src(at).rgb * k; w += k;
      }
    }
    c = mix(c, sum / w, m.b * h.y * .9);
  }
  if (h.w > 0.) { float r = luma(c) / max(ref, .03); c += c * m.b * h.w * (.75 * smoothstep(.95, 1.9, r) - .12 * (1. - smoothstep(.4, .9, r))); }
  if (h.x > 0.) {
    // Edge pixels are part hair, part something else: shift them by the hair's share only.
    vec3 edge = c + m.b * (tint(mean, col, ref, .8) - mean);
    c = mix(c, mix(edge, tint(c, col, ref, .8), smoothstep(.88, 1., m.b)), h.x * .92);
  }
  return clamp(c, 0., 1.);
}
vec3 skinFx(vec3 c, vec2 uv, vec2 p, vec4 m){
  float skin = m.g, cover = skin;
  vec4 a = vec4(0.); vec3 mean = vec3(0.), want = vec3(0.);
  for (int i = 0; i < N; i++) { a += own[i] * uSkin[i]; mean += own[i] * uSkinMean[i]; want += own[i] * uBaseC[i]; }
  if (a.x <= 0. && a.z <= 0.) return c;
  vec3 base = texture(uCoefA, uv).rgb * c + texture(uCoefB, uv).rgb;
  if (a.x > 0. && skin > 0.) {
    // Return bright and dark pore detail, but not strong dark marks.
    vec3 detail = clamp(c - texture(uFine, uv).rgb, -.05, .05);
    c = mix(c, base + detail * a.y, a.x * skin);
  }
  if (a.z > 0.) {
    // Right up to the lips, eyes and brows, where the smoothing mask keeps its distance.
    for (int i = 0; i < uFaces; i++) {
      vec2 b = (p - uBox[i].xy) / uBox[i].z;
      if (b.x < 0. || b.y < 0. || b.x > 1. || b.y > 1.) continue;
      float t = luma(uSkinMean[i]);
      cover = max(cover, textureLod(uMakeup, vec3(b, float(i * ${LAYERS} + 3)), uBox[i].w).g * own[i] * (1. - smoothstep(.2, .7, m.b)) * smoothstep(.35, .7, luma(base) / t));
    }
    // Even out colour and shine around this person's average skin tone, in the chosen foundation colour.
    float l = luma(c), b = luma(base), t = luma(mean);
    float even = l + (t - b) * .22 - max(0., b - t * 1.15) * .5;
    vec3 f = want / max(t, .03) * max(even, 0.) * exp2(a.w * .55);
    c = mix(c, clamp(f, 0., 1.), a.z * cover * .8);
  }
  return c;
}
vec3 faceFx(vec3 c, vec2 uv, vec2 p, vec4 m){
  float bare = 1. - smoothstep(.45, .85, m.b); // hair falling over the face stays clean
  for (int i = 0; i < uFaces; i++) {
    vec2 b = (p - uBox[i].xy) / uBox[i].z;
    if (b.x < 0. || b.y < 0. || b.x > 1. || b.y > 1.) continue;
    vec4 A = uAmtA[i], B = uAmtB[i], C = uAmtC[i], D = uAmtD[i], E = uAmtE[i];
    if (dot(A + B + C + D + E, vec4(1.)) <= 0.) continue;
    float lod = uBox[i].w, z = float(i * ${LAYERS});
    vec4 ma = textureLod(uMakeup, vec3(b, z), lod), mb = textureLod(uMakeup, vec3(b, z + 1.), lod), mc = textureLod(uMakeup, vec3(b, z + 2.), lod);
    vec4 md = textureLod(uMakeup, vec3(b, z + 3.), lod); float wing = md.r;
    vec3 mean = uSkinMean[i]; float ml = luma(mean);
    if (E.y > 0.) {
      // Even the folds under the jaw out into one soft shadow, as a makeup artist would.
      float l = luma(texture(uCoefA, uv).rgb * c + texture(uCoefB, uv).rgb);
      c *= mix(1., clamp(ml * .66 / max(l, .03), .6, 1.25), md.b * m.g * E.y * .7 * bare);
    }
    if (E.x > 0.) {
      // Teeth are the bright parts of the open mouth that are clearly less red than this person's skin.
      float red = (c.r - c.g) / max(c.r, .05), skinRed = max((mean.r - mean.g) / max(mean.r, .05), .16), l = luma(c);
      float tooth = md.a * (1. - smoothstep(.6, 1.05, red / skinRed)) * smoothstep(.3, .55, l / max(ml, .05));
      vec3 w = pow(clamp(mix(c, vec3(l), .75), 0., 1.), vec3(.78));
      c = mix(c, min(w, vec3(.95)), tooth * E.x * .85);
    }
    if (C.z > 0.) { vec3 base = texture(uCoefA, uv).rgb * c + texture(uCoefB, uv).rgb; c += clamp(mean * .97 - base, vec3(-.03), vec3(.22)) * mc.b * C.z * .8 * bare; }
    if (B.y > 0.) c *= mix(vec3(1.), vec3(.66, .55, .49), mb.g * B.y * .75 * bare);
    if (B.x > 0.) { vec3 t = uBlushC[i] * luma(c) / max(luma(uBlushC[i]), .05); c = mix(c, clamp(t * .97, 0., 1.), mb.r * B.x * .55 * bare); }
    if (B.z > 0.) c = 1. - (1. - c) * (1. - vec3(1., .93, .84) * mb.b * B.z * .34 * bare);
    if (A.y > 0.) c = mix(c, tint(c, uShadowC[i], ml, 1.), ma.g * A.y * .85 * bare);
    if (B.w > 0.) c = mix(c, uBrowC[i] * (.45 + .75 * luma(c) / max(ml, .05)), mb.a * B.w * .7);
    if (A.x > 0. || D.y > 0.) {
      float r = luma(c) / max(uRef[i].x, .03);
      c = mix(c, tint(c, uLipC[i] * clamp(ml / .66, .5, 1.), uRef[i].x, .8), ma.r * A.x * .85 * bare); // dimmer light, dimmer lipstick
      c += ma.r * D.y * bare * (.22 * smoothstep(1.04, 1.45, r) - .05 * (1. - smoothstep(.6, 1., r)));
    }
    if (C.x > 0.) { float l = luma(c); vec3 w = mix(c, vec3(l), .65); w = pow(clamp(w, 0., 1.), vec3(.74)); c = mix(c, min(w, vec3(.93)), mc.r * C.x * .8); }
    if (D.z > 0.) {
      // Eyes sit in shade: keep the colour well below the skin's brightness, and leave the catchlight alone.
      float r = luma(c) / max(uRef[i].y, .1);
      vec3 t = uIrisC[i] * clamp(.36 + .5 * uRef[i].y, .36, .75) * clamp(ml / .6, .5, 1.);
      c = mix(c, t * (.45 + .55 * min(r, 1.9)), mc.g * D.z * .85 * (1. - smoothstep(2.2, 3.4, r)));
    }
    if (C.y > 0.) c += mix(c, vec3(luma(c)), .45) * mc.g * C.y * 1.1 * (1. - smoothstep(.55, .9, luma(c)));
    if (C.w > 0.) c += clamp(c - texture(uFine, uv).rgb, -.12, .12) * mc.a * C.w * 1.4;
    float ink = max(ma.b * A.z, wing * min(D.x, 1.) * step(.001, A.z) * A.z);
    c = mix(c, uLinerC[i] * (.7 + .5 * luma(c)), ink * .94);
    c = mix(c, vec3(.055, .04, .04), ma.a * A.w * .92);
  }
  return clamp(c, 0., 1.);
}
vec3 grade(vec3 c){
  // Neutral settings skip their step, so an untouched photo comes out bit for bit the same.
  if (uBright != 0.) c = pow(clamp(c, 0., 1.), vec3(exp2(-uBright)));
  if (uContrast != 0.) c = uContrast > 0. ? mix(c, c*c*(3.-2.*c), uContrast) : mix(c, vec3(.5), -uContrast*.6);
  float l = luma(c);
  if (uWarm != 0.) {
    c *= vec3(1.+.16*uWarm, 1.+.02*uWarm, 1.-.18*uWarm);
    c *= mix(1., l / max(1e-4, luma(c)), .8);
  }
  if (uSat != 0.) { l = luma(c); c = mix(vec3(l), c, 1. + uSat); }
  return clamp(c, 0., 1.);
}
void main(){
  vec2 uv = uTile.xy + vT * uTile.zw;
  vec2 p = vec2(uv.x, uv.y * uAspect), d = vec2(0.);
  if (uHasBrush) d = brushAt(p);
  vec2 pb = p + d;
  for (int i = 0; i < uFaces * 2; i++) d += faceAt(i, pb);
  vec2 q = uv + vec2(d.x, d.y / uAspect);
  vec4 s = src(q), m = texture(uMask, q);
  float raw = fixedAlpha(m.r, q);
  owners(q);
  vec3 fg = s.rgb, old = vec3(0.); float alpha = 1.;
  if (uBg != 0) {
    // Hair keeps the model's own soft edge; everything else follows the edge softness slider.
    float w = mix(mix(.07, .48, uFeather), .4, smoothstep(.25, .6, m.b / max(raw, .05)));
    alpha = smoothstep(.5 - w, .5 + w, raw);
    old = texture(uPlate, q).rgb;
    // Take the old background's share out of half-covered edge pixels (hair, soft edges).
    float e = smoothstep(0., .1, alpha) * (1. - smoothstep(.9, 1., alpha));
    fg = mix(fg, clamp((fg - (1. - alpha) * old) / max(alpha, .35), 0., 1.), e * .85);
    float tidy = 0.;
    for (int i = 0; i < N; i++) tidy += own[i] * uHair[i].z;
    if (tidy > 0.) alpha *= 1. - texture(uSleek, q).a * tidy;
  }
  fg = faceFx(skinFx(hairFx(fg, q, m), q, p + d, m), q, p + d, m);
  if (uBg != 0) {
    vec3 bg = uBg == 1 ? grade(texture(uBlur, uv).rgb) : uBg == 2 ? uBgColor : texture(uBgImg, uCover.xy + uv * uCover.zw).rgb;
    o = vec4(mix(bg, grade(fg), alpha), 1.);
    if (uShowCut) o.rgb = mix(o.rgb, vec3(.93, .25, .6), .5 * (1. - alpha));
    return;
  }
  if (uStillBg) {
    // Background stays where it was; only the person moves. The gap left behind is filled with the
    // backdrop from right beside it, which is where the warp points.
    float moved = smoothstep(.0002, .0025, length(d));
    if (moved > 0.) {
      vec4 here = src(uv);
      vec4 n = texture(uMask, uv);
      float hole = max(smoothstep(.02, .3, fixedAlpha(n.r, uv)), smoothstep(.02, .4, n.a));
      vec3 back = mix(here.rgb, fg, hole);
      float a = smoothstep(.25, .75, raw);
      fg = mix(fg, mix(back, fg, a), moved);
      s.a = mix(s.a, mix(here.a, s.a, a), moved);
    }
  }
  o = vec4(grade(fg), s.a);
}`
