"""Renders the synthetic test portrait (not a real person).
Inputs: MakeHuman base mesh, targets and eye texture, all CC0 (see README.md here).
Usage: blender -b -P render_portrait.py -- <makehuman_dir> <out.png> <width> <samples>
"""
import bpy, sys, math, random, os
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
src, out, W, SAMPLES = sys.argv[sys.argv.index('--') + 1:]
W, SAMPLES = int(W), int(SAMPLES)
random.seed(7); np.random.seed(7)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene

# ---------- load mesh + targets
V, UV, groups, g = [], [], {}, None
for l in open(f'{src}/base.obj'):
    p = l.split()
    if not p: continue
    if p[0] == 'v': V.append([float(x) for x in p[1:4]])
    elif p[0] == 'vt': UV.append([float(x) for x in p[1:3]])
    elif p[0] == 'g': g = p[1]
    elif p[0] == 'f': groups.setdefault(g, []).append([tuple(int(i) - 1 for i in q.split('/')[:2]) for q in p[1:]])
V = np.array(V)
def target(f, k):
    for l in open(f'{src}/{f}'):
        if l[0] == '#' or not l.strip(): continue
        i, *d = l.split(); V[int(i)] += k * np.array([float(x) for x in d])
target('caucasian-female-young.target', .55); target('asian-female-young.target', .45)
target('universal-female-young-averagemuscle-averageweight.target', 1)
V = V[:, [0, 2, 1]] * [1, -1, 1]          # y-up -> z-up, face looks to -y

def mesh(name, faces, mat, sub=1, verts=None):
    P = V if verts is None else verts
    used = sorted({i for f in faces for i, _ in f}); m = {o: n for n, o in enumerate(used)}
    me = bpy.data.meshes.new(name); me.from_pydata([P[i] for i in used], [], [[m[i] for i, _ in f] for f in faces])
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons)); me.materials.append(mat)
    if sub: s = o.modifiers.new('s', 'SUBSURF'); s.levels = s.render_levels = sub
    return o, used
gv = lambda n: V[sorted({i for f in groups[n] for i, _ in f})]
eyeL, eyeR = gv('helper-l-eye').mean(0), gv('helper-r-eye').mean(0)
eyes = (eyeL + eyeR) / 2; ED = abs(eyeL[0] - eyeR[0])
mouth = (gv('helper-upper-teeth').mean(0) + gv('helper-lower-teeth').mean(0)) / 2
print('EYE', eyeL, eyeR, 'ED', ED, 'MOUTH', mouth)

def mat(name, **k):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    for a, v in k.items(): b.inputs[a.replace('_', ' ')].default_value = v
    return m, m.node_tree, b

# ---------- skin: mottled colour, pores, a few blemishes, lips
skin, nt, b = mat('skin', Roughness=.48, Subsurface_Weight=.25, Subsurface_Scale=.06)
b.inputs['Subsurface Radius'].default_value = (1, .35, .2)
N, L = nt.nodes, nt.links
geo = N.new('ShaderNodeNewGeometry')
def noise(scale, detail=4):
    n = N.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = scale; n.inputs['Detail'].default_value = detail
    L.new(geo.outputs['Position'], n.inputs['Vector']); return n.outputs[0]
def math_(op, a, c, clamp=False):
    n = N.new('ShaderNodeMath'); n.operation = op; n.use_clamp = clamp
    for i, x in enumerate((a, c)):
        if isinstance(x, (int, float)): n.inputs[i].default_value = x
        else: L.new(x, n.inputs[i])
    return n.outputs[0]
def mix(f, a, c):
    n = N.new('ShaderNodeMix'); n.data_type = 'RGBA'
    L.new(f, n.inputs[0]) if not isinstance(f, float) else setattr(n.inputs[0], 'default_value', f)
    for s, x in ((n.inputs[6], a), (n.inputs[7], c)):
        if isinstance(x, tuple): s.default_value = (*x, 1)
        else: L.new(x, s)
    return n.outputs[2]
col = mix(math_('MULTIPLY', math_('SUBTRACT', noise(5), .4), 2.2, True), (.60, .36, .26), (.70, .44, .33))
col = mix(math_('MULTIPLY', math_('SUBTRACT', noise(26), .5), 1.6, True), col, (.56, .27, .20))
me_all = np.array([V[i] for f in groups['body'] for i, _ in f])
bvh = BVHTree.FromPolygons([Vector(v) for v in V], [[i for i, _ in f] for f in groups['body']])
def on_face(x, z):
    h = bvh.ray_cast(Vector((x, eyes[1] - 5, z)), Vector((0, 1, 0))); return h[0]
def blob(p, r, soft):
    n = N.new('ShaderNodeVectorMath'); n.operation = 'DISTANCE'; L.new(geo.outputs['Position'], n.inputs[0]); n.inputs[1].default_value = p
    return math_('MULTIPLY', math_('SUBTRACT', r, n.outputs['Value']), 1 / soft, True)
bump_blobs = []
for (x, z, r) in [(.62, -.55, .028), (.75, -.75, .020), (-.70, -.62, .030), (-.52, -.92, .018), (.12, .62, .026), (-.28, .72, .018), (.30, -1.32, .024), (-.85, -.40, .016)]:
    p = on_face(eyes[0] + x * ED * .62, eyes[2] + z * ED); 
    if p is None: continue
    f = blob(p, r * 1.0, .018); bump_blobs.append(f); col = mix(math_('MULTIPLY', f, .8), col, (.42, .10, .08))
lip_attr = N.new('ShaderNodeAttribute'); lip_attr.attribute_name = 'lip'
col = mix(lip_attr.outputs['Fac'], col, (.52, .18, .16))
L.new(col, b.inputs['Base Color'])
h = math_('ADD', math_('MULTIPLY', noise(60, 6), .5), math_('MULTIPLY', noise(150, 3), .5))
for f in bump_blobs: h = math_('ADD', h, math_('MULTIPLY', f, .8))
bp = N.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = .35; bp.inputs['Distance'].default_value = .02
L.new(h, bp.inputs['Height']); L.new(bp.outputs[0], b.inputs['Normal'])

body, used = mesh('body', groups['body'], skin, 2)
# lips: ring of vertices around the mouth slit, found as front-facing points near the teeth line
P = V[used]; front = P[:, 1]
at = body.data.attributes.new('lip', 'FLOAT', 'POINT')
lipc = on_face(mouth[0], mouth[2]); print('lipc', lipc, 'ED', ED)
LW, LH = float(os.environ.get('LW', .37)) * ED, float(os.environ.get('LH', .125)) * ED
dz0 = float(os.environ.get('LZ', 0)) * ED
u = (P[:, 0] - mouth[0]) / LW; w = (P[:, 2] - mouth[2] - dz0) / LH
d = np.sqrt(u ** 2 + (w / np.clip(1 - .55 * np.abs(u), .3, 1)) ** 2)
at.data.foreach_set('value', np.where(front < mouth[1] + .3 * ED, np.clip((1.1 - d) / .3, 0, 1), 0).astype(np.float32))

# ---------- eyes
em, ent, eb = mat('eye', Roughness=.08)
t = ent.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(f'{src}/brown_eye.png'); ent.links.new(t.outputs[0], eb.inputs['Base Color'])
ov, ouv, of = [], [], []
for l in open(f'{src}/high-poly.obj'):
    p = l.split()
    if not p: continue
    if p[0] == 'v': ov.append([float(x) for x in p[1:4]])
    elif p[0] == 'vt': ouv.append([float(x) for x in p[1:3]])
    elif p[0] == 'f': of.append([tuple(int(i) - 1 for i in q.split('/')[:2]) for q in p[1:]])
Vy = V[:, [0, 2, 1]] * [1, 1, -1]
sca, fit, on = {}, [], False
for l in open(f'{src}/high-poly.mhclo'):
    p = l.split()
    if not p or p[0] == '#': continue
    if p[0].endswith('_scale'): sca[p[0][0]] = (int(p[1]), int(p[2]), float(p[3]))
    elif p[0] == 'verts': on = True
    elif on and len(p) == 9:
        i = [int(x) for x in p[:3]]; wt = [float(x) for x in p[3:6]]; off = [float(x) for x in p[6:]]
        s = [abs(Vy[sca[a][0]][k] - Vy[sca[a][1]][k]) / sca[a][2] for k, a in enumerate('xyz')]
        fit.append(sum(wt[k] * Vy[i[k]] for k in range(3)) + np.array(off) * s)
    elif on: break
fit = np.array(fit); fit = fit[:, [0, 2, 1]] * [1, -1, 1]
eo, eu = mesh('eyes', of, em, 1, fit)
uvl = eo.data.uv_layers.new(name='UV'); uvl.data.foreach_set('uv', [c for f in of for _, q in f for c in ouv[q]])
eb.inputs['Alpha'].default_value = 1
ent.links.new(t.outputs[1], eb.inputs['Alpha'])

# ---------- top (MakeHuman clothing helper)
cloth, cnt, cb = mat('top', Base_Color=(.16, .20, .34, 1), Roughness=.85)
to, _ = mesh('top', [f for f in groups['helper-tights'] if V[f[0][0]][2] < mouth[2] - 1.55 * ED], cloth, 1)
so = to.modifiers.new('sol', 'SOLIDIFY'); so.thickness = .06; so.offset = 1

# ---------- strands (hair, brows, lashes)
def strands(name, paths, rad, m, tip=.25):
    c = bpy.data.curves.new(name, 'CURVE'); c.dimensions = '3D'; c.bevel_depth = rad; c.bevel_resolution = 0; c.resolution_u = 2
    for p in paths:
        s = c.splines.new('NURBS'); s.points.add(len(p) - 1); s.use_endpoint_u = True; s.order_u = 3
        s.points.foreach_set('co', [x for q in p for x in (*q, 1)])
        n = len(p); s.points.foreach_set('radius', [1 - (1 - tip) * (i / (n - 1)) ** 2 for i in range(n)])
    o = bpy.data.objects.new(name, c); sc.collection.objects.link(o); c.materials.append(m)
hm, hnt, hb = mat('hair', Base_Color=(.050, .024, .014, 1), Roughness=.38, Specular_IOR_Level=.6)
top_z = max(P[:, 2]); headc = Vector((0, float(np.mean(P[P[:, 2] > eyes[2]][:, 1])), eyes[2] + .25 * ED))
print('top', top_z, 'headc', headc)
scalp = []
tris = [[i for i, _ in f] for f in groups['body']]
hairline = eyes[2] + 1.02 * ED
for f in tris:
    c = V[f].mean(0)
    if c[2] < eyes[2] - .55 * ED: continue
    back = c[1] - eyes[1]                          # + = behind the eyes
    if back < .95 * ED * 1.05 and c[2] < hairline - max(0, back - .3 * ED) * .55: continue
    if back < 1.55 * ED and c[2] < eyes[2] + .25 * ED: continue
    a = np.linalg.norm(np.cross(V[f[1]] - V[f[0]], V[f[2]] - V[f[0]])); scalp.append((f, a))
wts = np.array([a for _, a in scalp]); wts /= wts.sum()
NH = int(os.environ.get('NH', 26000)); paths = []
nrm = lambda v: v / (np.linalg.norm(v) + 1e-9)
clump = {}
for k in np.random.choice(len(scalp), NH, p=wts):
    f = scalp[k][0]; a, c2 = np.random.rand(2); q = V[f]
    r = q[0] * (1 - a) * (1 - c2) + q[1] * a * (1 - c2) + q[2] * a * c2 + q[3 % len(q)] * (1 - a) * c2
    side = 1 if r[0] + .12 > 0 else -1
    lift = .02 + .13 * random.random() ** 1.3
    p = Vector(r); path = [p.copy()]; ph = math.sin(r[1] * 3 + r[0] * 2) * 2 + random.random() * .6
    v = Vector((side * .45, .9, .25)); length = 5.0 * ED * (.88 + .12 * random.random()); step = length / 22
    for s in range(22):
        t = s / 22
        behind = p.y > headc.y + .75 * ED
        v = (v * .75 + (Vector((-.10 * p.x, .05, -.55)) if behind else Vector((side * .10, .55, -.16)))).normalized()
        p = p + v * step
        loc, no, _, dist = bvh.find_nearest(p)
        out_ = lift + .05 * min(1, t * 4)
        if loc is not None:
            sd = (p - loc).dot(no)
            if sd < out_: p = p + no * (out_ - sd)
        wv = .05 * t * math.sin(t * 13 + ph)
        path.append(p + Vector((wv, wv * .6, 0)))
    paths.append(path)
strands('hair', paths, .0048, hm)
brow = []
for sx, e in ((1, eyeL), (-1, eyeR)):
    sg = 1 if e[0] > 0 else -1
    for _ in range(520):
        t = random.random(); x = e[0] + sg * (-.30 + .66 * t) * ED
        z = e[2] + (.315 + .085 * math.sin(min(1, t * 1.25) * 2.3) - .07 * max(0, t - .6)) * ED + random.uniform(-1, 1) * .036 * ED * (1.1 - .75 * t)
        p = on_face(x, z)
        if p is None: continue
        d_ = Vector((sg * (.55 + .5 * t), 0, .5 - .85 * t)).normalized() * .085 * ED
        pts = []
        for j in range(4):
            q = on_face(x + d_.x * j / 3, z + d_.z * j / 3)
            if q: pts.append(q + Vector((0, -.012 - .006 * j, 0)))
        if len(pts) == 4: brow.append(pts)
strands('brows', brow, .0065, hm, .3)
lash, lnt, lb = mat('lash', Base_Color=(.01, .008, .007, 1), Roughness=.6)
lp = []
for g_, fs in groups.items():
    if 'eyelashes' not in g_: continue
    upper = '-1' in g_
    for f in fs:
        q = [V[i] for i, _ in f]
        if len(q) < 4: continue
        # root edge = the edge closest to the body surface
        ds = [bvh.find_nearest(Vector(x))[3] for x in q]
        e = min(range(4), key=lambda i: ds[i] + ds[(i + 1) % 4]); a0, a1, b1, b0 = q[e], q[(e + 1) % 4], q[(e + 2) % 4], q[(e + 3) % 4]
        for _ in range(3):
            u_ = random.random(); s0 = a0 + (a1 - a0) * u_; s1 = b0 + (b1 - b0) * min(1, max(0, u_ + random.uniform(-.2, .2)))
            lp.append([Vector(s0), Vector(s0 + (s1 - s0) * .4), Vector(s0 + (s1 - s0) * .8)])
strands('lashes', lp, .0042, lash, .2)

# ---------- room: panelled wall and shelf, so any bending of straight lines shows
wall, wnt, wb = mat('wall', Roughness=.8)
tc = wnt.nodes.new('ShaderNodeNewGeometry'); br = wnt.nodes.new('ShaderNodeTexBrick')
mp = wnt.nodes.new('ShaderNodeMapping'); mp.inputs['Rotation'].default_value = (math.pi / 2, 0, 0)
wnt.links.new(tc.outputs['Position'], mp.inputs[0]); wnt.links.new(mp.outputs[0], br.inputs[0])
for i, c_ in ((1, (.50, .56, .52, 1)), (2, (.42, .50, .47, 1)), (3, (.80, .78, .72, 1))): br.inputs[i].default_value = c_
br.inputs['Scale'].default_value = .9; br.inputs['Mortar Size'].default_value = .018
wnt.links.new(br.outputs[0], wb.inputs['Base Color'])
bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 7, eyes[2]), rotation=(math.pi / 2, 0, 0)); bpy.context.object.data.materials.append(wall)

def light(loc, size, e, c, tgt):
    l = bpy.data.lights.new('a', 'AREA'); l.size = size; l.energy = e; l.color = c
    o = bpy.data.objects.new('a', l); o.location = loc; sc.collection.objects.link(o)
    o.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
f0 = Vector(eyes)
light(f0 + Vector((-6, -9, 5)), 5, 1500, (1, .95, .88), f0); light(f0 + Vector((8, -8, 1)), 7, 620, (.88, .93, 1), f0)
light(f0 + Vector((4, 5, 6)), 3, 500, (1, .95, .9), f0); light(f0 + Vector((0, -1, 9)), 8, 700, (1, 1, 1), (0, 7, eyes[2]))
w_ = bpy.data.worlds.new('w'); sc.world = w_; w_.use_nodes = True; w_.node_tree.nodes['Background'].inputs[0].default_value = (.5, .53, .58, 1); w_.node_tree.nodes['Background'].inputs[1].default_value = .45

cam = bpy.data.cameras.new('c'); cam.lens = 70; co = bpy.data.objects.new('c', cam); sc.collection.objects.link(co); sc.camera = co
tgt = f0 + Vector((0, 0, -.75 * ED)); co.location = tgt + Vector((.35, -19 * ED / 0.65 * .45, .1)); co.rotation_euler = (tgt - co.location).to_track_quat('-Z', 'Y').to_euler()
sc.render.engine = 'CYCLES'; sc.cycles.samples = SAMPLES; sc.cycles.use_denoising = True
try:
    pr = bpy.context.preferences.addons['cycles'].preferences
    for k in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI'):
        try: pr.compute_device_type = k
        except TypeError: continue
        pr.get_devices()
        if any(d.type == k for d in pr.devices):
            for d in pr.devices: d.use = d.type == k
            sc.cycles.device = 'GPU'; print('GPU', k); break
except Exception as e: print('CPU', e)
sc.render.resolution_x, sc.render.resolution_y = W, W * 5 // 4
sc.view_settings.view_transform = 'Standard'
sc.render.filepath = out; bpy.ops.render.render(write_still=True)
