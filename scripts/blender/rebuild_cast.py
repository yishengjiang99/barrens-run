"""Rebuild the Dryreach cast from scratch: meshes, textures, rigs, and clips.

Run:
  blender --background --python scripts/blender/rebuild_cast.py
  blender --background --python scripts/blender/rebuild_cast.py -- outrunner

Bone names stay compatible with src/motions.ts (thigh.L, hips, rider_spine,
wing.L, cloak, cloak2). Walk and run are in-place cycles whose stance feet
travel backward at the game speeds, 3.5 m/s and 7.5 m/s.
"""

from __future__ import annotations

import array
import json
import math
import os
import struct
import sys

import bpy
import bmesh
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BLEND_DIR = os.path.join(ROOT, "blender")
MODEL_DIR = os.path.join(ROOT, "public", "models")
ART = os.environ.get("CAST_ART", "/opt/cursor/artifacts/model-upgrade/review")
FPS = 30
WALK_SPEED = 3.5
RUN_SPEED = 7.5

ATLAS = 1024
IMAGE = None


def log(*args):
    print(*args, flush=True)


def clamp(v, a, b):
    return a if v < a else b if v > b else v


def noise(x, y, seed):
    n = (int(x) * 374761393 + int(y) * 668265263 + int(seed) * 1440662683) & 0xFFFFFFFF
    n = (n ^ (n >> 13)) * 1274126177 & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_start = 1
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8


def object_mode():
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")


# --- materials -------------------------------------------------------------

class Packer:
    def __init__(self):
        self.n = 10
        self.used = set()

    def alloc(self):
        for y in range(self.n):
            for x in range(self.n):
                if (x, y) not in self.used:
                    self.used.add((x, y))
                    pad = 0.006
                    s = 1.0 / self.n
                    return (x * s + pad, y * s + pad, (x + 1) * s - pad, (y + 1) * s - pad)
        raise RuntimeError("atlas full")


PACK = None


def make_material(name):
    global IMAGE, PACK
    PACK = Packer()
    img = bpy.data.images.new(name + "_albedo", width=ATLAS, height=ATLAS, alpha=False)
    img.colorspace_settings.name = "sRGB"
    IMAGE = img
    mat = bpy.data.materials.new(name + "_mat")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Linear"
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.68
    return mat


def paint_cell(rect, color, kind, seed):
    img = IMAGE
    w, h = img.size
    pixels = list(img.pixels)
    x0, y0, x1, y1 = rect
    ix0, iy0 = int(x0 * w), int(y0 * h)
    ix1, iy1 = int(x1 * w), int(y1 * h)
    for y in range(iy0, iy1):
        v = (y - iy0) / max(1, iy1 - iy0)
        for x in range(ix0, ix1):
            u = (x - ix0) / max(1, ix1 - ix0)
            n = noise(x, y, seed)
            shade = 0.78 + 0.28 * v + 0.08 * (n - 0.5)
            col = [color[0] * shade, color[1] * shade, color[2] * shade]
            if kind in ("leather", "hide", "cloth"):
                grain = noise(x * 0.4, y * 0.4, seed + 3)
                col = [c * (0.88 + 0.2 * grain) for c in col]
                if abs(math.sin(v * 28.0 + u * 6.0)) > 0.92:
                    col = [c * 0.72 for c in col]
            elif kind in ("bone", "horn", "quill"):
                band = 0.5 + 0.5 * math.sin(v * 40.0 + u * 8.0)
                col = [c * (0.82 + 0.22 * band) for c in col]
            elif kind == "scale":
                row = math.floor(v * 14.0)
                arc = abs(math.sin((u * 10.0 + (0.5 if int(row) % 2 else 0.0)) * math.pi))
                col = [c * (0.74 + 0.3 * arc) for c in col]
            elif kind == "skin":
                col = [c * (0.94 + 0.08 * n) for c in col]
            elif kind == "wood":
                grain = 0.5 + 0.5 * math.sin((u + v) * 36.0)
                col = [c * (0.8 + 0.25 * grain) for c in col]
            elif kind == "metal":
                col = [min(1.0, c * 1.05 + 0.08 * v) for c in col]
            elif kind == "eye":
                col = [0.08, 0.05, 0.04]
                if 0.35 < u < 0.62 and 0.4 < v < 0.7:
                    col = [0.92, 0.9, 0.84]
            i = (y * w + x) * 4
            pixels[i] = clamp(col[0], 0, 1)
            pixels[i + 1] = clamp(col[1], 0, 1)
            pixels[i + 2] = clamp(col[2], 0, 1)
            pixels[i + 3] = 1.0
    img.pixels = pixels


def finish_image():
    IMAGE.pack()


# --- mesh ------------------------------------------------------------------

ACCESSORY_BONES = {"spear", "cloak", "cloak2", "quill", "horn.L", "horn.R", "wing.L", "wing.R", "beak", "tail", "tail2"}


def commit(name, bm, bone, kind, color, mat, parts, rigid=False):
    rect = PACK.alloc()
    paint_cell(rect, color, kind, abs(hash(name)) % 1000)
    uv = bm.loops.layers.uv.new("UVMap")
    xs = [v.co.x for v in bm.verts]
    zs = [v.co.z for v in bm.verts]
    minx, maxx = min(xs), max(xs)
    minz, maxz = min(zs), max(zs)
    dx = max(1e-4, maxx - minx)
    dz = max(1e-4, maxz - minz)
    for face in bm.faces:
        face.smooth = True
        for loop in face.loops:
            co = loop.vert.co
            u = rect[0] + (rect[2] - rect[0]) * ((co.x - minx) / dx)
            v = rect[1] + (rect[3] - rect[1]) * ((co.z - minz) / dz)
            loop[uv].uv = (u, v)
    mesh = bpy.data.meshes.new(name + "_mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    mesh.materials.append(mat)
    obj["bone"] = bone
    obj["rigid"] = bool(rigid or bone in ACCESSORY_BONES)
    parts.append(obj)
    return obj


def frame_vectors(direction):
    """Stable ring frame. Rebuilt from a world axis so a loft cannot twist into spikes."""
    direction = Vector(direction).normalized()
    ref = Vector((0, 1, 0)) if abs(direction.z) > 0.85 else Vector((0, 0, 1))
    side = direction.cross(ref)
    if side.length < 1e-5:
        side = Vector((1, 0, 0))
    side.normalize()
    up = direction.cross(side).normalized()
    return side, up


def loft(name, points, radii, bone, kind, color, mat, parts, segs=10, cap=True, rigid=False):
    points = [Vector(p) for p in points]
    bm = bmesh.new()
    side = None
    rings = []
    for i, point in enumerate(points):
        if i == 0:
            tangent = points[1] - points[0]
        elif i == len(points) - 1:
            tangent = points[-1] - points[-2]
        else:
            tangent = points[i + 1] - points[i - 1]
        if tangent.length < 1e-6:
            tangent = Vector((0, 0, 1))
        tangent.normalize()
        side, up = frame_vectors(tangent)
        rx, ry = radii[i]
        ring = []
        for s in range(segs):
            ang = (s / segs) * math.tau
            ring.append(bm.verts.new(point + side * (math.cos(ang) * rx) + up * (math.sin(ang) * ry)))
        rings.append(ring)
    for j in range(len(rings) - 1):
        for i in range(segs):
            i2 = (i + 1) % segs
            bm.faces.new((rings[j][i], rings[j][i2], rings[j + 1][i2], rings[j + 1][i]))
    if cap:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    return commit(name, bm, bone, kind, color, mat, parts, rigid=rigid)


def sphere(name, center, radius, bone, kind, color, mat, parts, scale=(1, 1, 1), u=12, v=8):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0)
    bm.transform(
        Matrix.Translation(Vector(center))
        @ Matrix.Diagonal(Vector((radius * scale[0], radius * scale[1], radius * scale[2], 1.0)))
    )
    return commit(name, bm, bone, kind, color, mat, parts)


def ring(rx, ry, z, n, y=0.0):
    pts = []
    for i in range(n):
        a = (i / n) * math.tau
        pts.append(Vector((math.cos(a) * rx, y + math.sin(a) * ry, z)))
    return pts


def band(name, z, rx, ry, bone, kind, color, mat, parts, y=0.0, thick=0.02):
    pts = ring(rx, ry, z, 12, y)
    return loft(name, pts + [pts[0]], [(thick, thick * 0.7)] * 13, bone, kind, color, mat, parts, segs=6, cap=False)


# --- armature --------------------------------------------------------------

def build_armature(bones):
    arm_data = bpy.data.armatures.new("Rig")
    arm = bpy.data.objects.new("Rig", arm_data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    created = {}
    for spec in bones:
        bone = arm_data.edit_bones.new(spec["name"])
        bone.head = Vector(spec["head"])
        bone.tail = Vector(spec["tail"])
        bone.use_connect = False
        created[spec["name"]] = bone
    for spec in bones:
        if spec.get("parent"):
            created[spec["name"]].parent = created[spec["parent"]]
    bpy.ops.object.mode_set(mode="OBJECT")
    arm.show_in_front = True
    return arm


def humanoid_bones(p):
    bones = [
        dict(name="root", head=(0, 0, 0), tail=(0, 0, 0.12), parent=None),
        dict(name="hips", head=(0, 0, p["hip"]), tail=(0, 0, p["spine"]), parent="root"),
        dict(name="spine", head=(0, 0, p["spine"]), tail=(0, -0.01, p["chest"]), parent="hips"),
        dict(name="chest", head=(0, -0.01, p["chest"]), tail=(0, -0.01, p["neck"]), parent="spine"),
        dict(name="neck", head=(0, -0.01, p["neck"]), tail=(0, -0.02, p["head"]), parent="chest"),
        dict(name="head", head=(0, -0.02, p["head"]), tail=(0, -0.03, p["top"]), parent="neck"),
    ]
    for side, sx in (("L", 1.0), ("R", -1.0)):
        bones += [
            dict(name=f"shoulder.{side}", head=(sx * 0.04, -0.01, p["shoulder_z"]), tail=(sx * p["shoulder_x"], -0.01, p["shoulder_z"]), parent="chest"),
            dict(name=f"upper_arm.{side}", head=(sx * p["shoulder_x"], -0.01, p["shoulder_z"]), tail=(sx * (p["shoulder_x"] + 0.02), -0.02, p["elbow"]), parent=f"shoulder.{side}"),
            dict(name=f"lower_arm.{side}", head=(sx * (p["shoulder_x"] + 0.02), -0.02, p["elbow"]), tail=(sx * (p["shoulder_x"] + 0.03), -0.03, p["wrist"]), parent=f"upper_arm.{side}"),
            dict(name=f"hand.{side}", head=(sx * (p["shoulder_x"] + 0.03), -0.03, p["wrist"]), tail=(sx * (p["shoulder_x"] + 0.03), -0.04, p["wrist"] - 0.11), parent=f"lower_arm.{side}"),
            dict(name=f"thigh.{side}", head=(sx * p["hip_x"], 0.0, p["hip"]), tail=(sx * p["hip_x"], -0.045, p["knee"]), parent="hips"),
            dict(name=f"shin.{side}", head=(sx * p["hip_x"], -0.045, p["knee"]), tail=(sx * p["hip_x"], 0.0, p["ankle"]), parent=f"thigh.{side}"),
            dict(name=f"foot.{side}", head=(sx * p["hip_x"], 0.0, p["ankle"]), tail=(sx * p["hip_x"], -0.16, 0.03), parent=f"shin.{side}"),
        ]
    return bones


def bone_segment(arm, name):
    bone = arm.data.bones[name]
    return bone.head_local.copy(), bone.tail_local.copy()


def dist_segment(p, a, b):
    ab = b - a
    denom = ab.length_squared
    t = 0.0 if denom < 1e-8 else clamp((p - a).dot(ab) / denom, 0.0, 1.0)
    return (p - (a + ab * t)).length


def skin(mesh, arm, prefer_radius=0.16):
    """Distance weights, with each part biased to the bone it was built for."""
    segments = {b.name: (b.head_local.copy(), b.tail_local.copy()) for b in arm.data.bones}
    groups = {name: mesh.vertex_groups.new(name=name) for name in segments}
    # Joined mesh keeps part bone tags only if we skin before join. Caller skins parts.
    raise RuntimeError("skin parts before join")


def bone_side(name):
    if name.endswith(".L"):
        return "L"
    if name.endswith(".R"):
        return "R"
    return ""


def bone_family(name):
    """Keep a part on its own limb. A belt beside the hand must not follow the arm."""
    if name.startswith("rider_"):
        if "arm" in name:
            return "rider_arm." + bone_side(name)
        if "thigh" in name or "shin" in name:
            return "rider_leg." + bone_side(name)
        return "rider"
    if name in ACCESSORY_BONES:
        return "acc." + name
    if any(token in name for token in ("upper_arm", "lower_arm", "hand", "shoulder")):
        return "arm." + bone_side(name)
    if any(token in name for token in ("thigh", "shin", "foot")):
        return "leg." + bone_side(name)
    if name == "root":
        return "root"
    return "body"


def skin_allows(prefer, name):
    family = bone_family(prefer)
    other = bone_family(name)
    if family.startswith("acc."):
        return name == prefer
    if family == "body":
        return other == "body"
    if family == "rider":
        return other == "rider"
    if family.startswith("arm.") or family.startswith("rider_arm."):
        return other == family or other in ("body", "rider")
    if family.startswith("leg.") or family.startswith("rider_leg."):
        return other == family or other in ("body", "rider")
    return name == prefer


def skin_part(obj, arm):
    prefer = obj.get("bone")
    rigid = bool(obj.get("rigid"))
    segments = {b.name: (b.head_local.copy(), b.tail_local.copy()) for b in arm.data.bones}
    groups = {name: obj.vertex_groups.new(name=name) for name in segments}
    for vert in obj.data.vertices:
        if rigid and prefer in groups:
            groups[prefer].add([vert.index], 1.0, "REPLACE")
            continue
        p = vert.co
        scored = []
        for name, (a, b) in segments.items():
            # Weapons and cloth stay on their own bones so a swing cannot drag the body.
            if name in ACCESSORY_BONES and name != prefer:
                continue
            if prefer and not skin_allows(prefer, name):
                continue
            d = dist_segment(p, a, b)
            if name == prefer:
                d *= 0.22
            scored.append((d, name))
        scored.sort()
        chosen = scored[:3]
        weights = []
        for d, name in chosen:
            weights.append((name, 1.0 / max(0.012, d) ** 2))
        total = sum(w for _, w in weights) or 1.0
        # Keep the authored bone dominant so joints bend without candy-wrapper collapse.
        if prefer in groups and chosen and chosen[0][1] != prefer:
            weights = [(prefer, 0.72)] + [(name, 0.28 * (w / total)) for name, w in weights]
            total = 1.0
        for name, w in weights:
            groups[name].add([vert.index], w / total, "REPLACE")


def join_parts(parts):
    object_mode()
    bpy.ops.object.select_all(action="DESELECT")
    for obj in parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    body = bpy.context.view_layer.objects.active
    body.name = "Body"
    return body


def bind(mesh, arm):
    mesh.parent = arm
    mod = mesh.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    mod.use_vertex_groups = True


# --- characters ------------------------------------------------------------

def palette_for(kind):
    if kind == "outrunner":
        return {
            "skin": (0.62, 0.40, 0.26),
            "leather": (0.36, 0.20, 0.11),
            "bone": (0.88, 0.78, 0.58),
            "cloth": (0.62, 0.14, 0.08),
            "wood": (0.42, 0.26, 0.13),
            "metal": (0.72, 0.58, 0.32),
            "hide": (0.48, 0.30, 0.16),
            "dark": (0.10, 0.07, 0.05),
            "eye": (0.1, 0.06, 0.04),
        }
    if kind == "plainswalker":
        return {
            "skin": (0.55, 0.36, 0.24),
            "leather": (0.32, 0.18, 0.10),
            "bone": (0.84, 0.74, 0.54),
            "cloth": (0.28, 0.16, 0.10),
            "wood": (0.40, 0.25, 0.13),
            "metal": (0.66, 0.52, 0.30),
            "hide": (0.42, 0.26, 0.14),
            "horn": (0.78, 0.68, 0.48),
            "dark": (0.09, 0.06, 0.05),
            "eye": (0.1, 0.06, 0.04),
        }
    if kind == "bristle":
        return {
            "skin": (0.58, 0.38, 0.24),
            "leather": (0.34, 0.20, 0.11),
            "bone": (0.86, 0.76, 0.56),
            "cloth": (0.40, 0.22, 0.10),
            "wood": (0.38, 0.22, 0.11),
            "metal": (0.60, 0.48, 0.28),
            "hide": (0.46, 0.28, 0.14),
            "quill": (0.72, 0.62, 0.38),
            "dark": (0.09, 0.06, 0.05),
            "eye": (0.1, 0.06, 0.04),
        }
    return {
        "skin": (0.64, 0.42, 0.28),
        "leather": (0.38, 0.22, 0.12),
        "bone": (0.86, 0.76, 0.56),
        "cloth": (0.64, 0.18, 0.10),
        "horn": (0.76, 0.60, 0.32),
        "scale": (0.28, 0.46, 0.22),
        "belly": (0.78, 0.62, 0.36),
        "hide": (0.46, 0.30, 0.16),
        "dark": (0.08, 0.06, 0.05),
        "eye": (0.1, 0.06, 0.04),
    }


def add_face(p, pal, mat, parts, jaw=1.0):
    cx, cy, cz = 0.0, -0.03, (p["head"] + p["top"]) * 0.5
    r = p["head_r"]
    sphere("skull", (cx, cy, cz), r, "head", "skin", pal["skin"], mat, parts, scale=(1.02, 0.96, 1.04), u=16, v=12)
    sphere("jaw", (cx, cy - r * 0.22, cz - r * 0.48), r * 0.58 * jaw, "head", "skin", pal["skin"], mat, parts, scale=(1.08, 0.86, 0.72), u=12, v=8)
    sphere("mouth", (cx, cy - r * 0.92, cz - r * 0.28), r * 0.16, "head", "dark", pal["dark"], mat, parts, scale=(1.3, 0.35, 0.28), u=8, v=5)
    loft(
        "nose",
        [(cx, cy - r * 0.7, cz + r * 0.08), (cx, cy - r * 1.05, cz - r * 0.02), (cx, cy - r * 0.95, cz - r * 0.16)],
        [(r * 0.12, r * 0.08), (r * 0.14, r * 0.09), (r * 0.08, r * 0.06)],
        "head",
        "skin",
        pal["skin"],
        mat,
        parts,
        segs=7,
    )
    for sx in (-1.0, 1.0):
        sphere(f"eye_{int(sx)}", (sx * r * 0.34, cy - r * 0.98, cz + r * 0.08), r * 0.20, "head", "bone", pal["bone"], mat, parts, scale=(1.05, 0.55, 0.85), u=8, v=6)
        sphere(f"pupil_{int(sx)}", (sx * r * 0.34, cy - r * 1.12, cz + r * 0.08), r * 0.09, "head", "eye", pal["eye"], mat, parts, u=8, v=6)
        sphere(f"brow_{int(sx)}", (sx * r * 0.34, cy - r * 0.96, cz + r * 0.30), r * 0.15, "head", "hide", pal["hide"], mat, parts, scale=(1.45, 0.4, 0.32), u=8, v=6)
        sphere(f"ear_{int(sx)}", (sx * r * 1.05, cy + r * 0.05, cz - r * 0.02), r * 0.30, "head", "skin", pal["skin"], mat, parts, scale=(0.32, 0.42, 0.95), u=8, v=6)


def add_body(arm, p, pal, mat, parts, bulk=1.0):
    add_face(p, pal, mat, parts, jaw=1.05 if bulk > 1.1 else 1.0)
    loft(
        "pelvis",
        [(0, 0.01, p["hip"] - 0.08), (0, 0.0, p["hip"] + 0.04), (0, -0.01, p["spine"] + 0.02)],
        [(p["hip_x"] * 1.55 * bulk, p["torso"] * 0.88), (p["hip_x"] * 1.75 * bulk, p["torso"] * 0.98), (p["torso"] * 1.02 * bulk, p["torso"] * 0.78)],
        "hips",
        "leather",
        pal["leather"],
        mat,
        parts,
        segs=12,
    )
    loft(
        "ribcage",
        [(0, -0.01, p["spine"]), (0, -0.03, (p["spine"] + p["chest"]) * 0.5), (0, -0.02, p["chest"] + 0.02), (0, -0.01, p["neck"] - 0.02)],
        [
            (p["torso"] * 0.92 * bulk, p["torso"] * 0.72),
            (p["torso"] * 1.28 * bulk, p["torso"] * 0.92),
            (p["shoulder_x"] * 0.92, p["torso"] * 0.86),
            (p["neck_r"] * 1.7, p["neck_r"] * 1.35),
        ],
        "chest",
        "leather",
        pal["leather"],
        mat,
        parts,
        segs=12,
    )
    loft(
        "tunic",
        [(0, -0.02, p["hip"] + 0.02), (0, -0.03, p["spine"] + 0.04), (0, -0.02, p["chest"]), (0, -0.01, p["neck"] - 0.04)],
        [
            (p["hip_x"] * 1.55 * bulk, p["torso"] * 0.92),
            (p["torso"] * 1.22 * bulk, p["torso"] * 0.98),
            (p["shoulder_x"] * 0.78, p["torso"] * 0.88),
            (p["neck_r"] * 1.8, p["neck_r"] * 1.4),
        ],
        "chest",
        "leather",
        pal["leather"],
        mat,
        parts,
        segs=12,
    )
    loft(
        "neckmesh",
        [(0, -0.01, p["neck"] - 0.03), (0, -0.02, (p["neck"] + p["head"]) * 0.5), (0, -0.02, p["head"] + 0.01)],
        [(p["neck_r"] * 1.15, p["neck_r"]), (p["neck_r"], p["neck_r"] * 0.9), (p["neck_r"] * 0.9, p["neck_r"] * 0.85)],
        "neck",
        "skin",
        pal["skin"],
        mat,
        parts,
        segs=8,
    )
    for side, sx in (("L", 1.0), ("R", -1.0)):
        ua, ub = bone_segment(arm, f"upper_arm.{side}")
        loft(
            f"upper_{side}",
            [ua, ua.lerp(ub, 0.45), ub],
            [(p["arm"] * 1.35, p["arm"] * 1.15), (p["arm"] * 1.1, p["arm"] * 0.95), (p["arm"] * 0.95, p["arm"] * 0.82)],
            f"upper_arm.{side}",
            "skin",
            pal["skin"],
            mat,
            parts,
            segs=9,
        )
        sphere(f"deltoid_{side}", ua, p["arm"] * 1.55, f"upper_arm.{side}", "skin", pal["skin"], mat, parts, scale=(1.15, 1.0, 1.05), u=8, v=6)
        sphere(f"elbow_{side}", ub, p["arm"] * 0.85, f"lower_arm.{side}", "skin", pal["skin"], mat, parts, u=8, v=6)
        la, lb = bone_segment(arm, f"lower_arm.{side}")
        loft(
            f"fore_{side}",
            [la, la.lerp(lb, 0.5), lb],
            [(p["arm"] * 0.85, p["arm"] * 0.75), (p["arm"] * 0.7, p["arm"] * 0.62), (p["arm"] * 0.58, p["arm"] * 0.5)],
            f"lower_arm.{side}",
            "skin",
            pal["skin"],
            mat,
            parts,
            segs=8,
        )
        ha, hb = bone_segment(arm, f"hand.{side}")
        loft(
            f"palm_{side}",
            [ha, ha.lerp(hb, 0.55), hb],
            [(p["arm"] * 0.7, p["arm"] * 0.38), (p["arm"] * 0.62, p["arm"] * 0.32), (p["arm"] * 0.42, p["arm"] * 0.22)],
            f"hand.{side}",
            "skin",
            pal["skin"],
            mat,
            parts,
            segs=7,
        )
        sphere(
            f"thumb_{side}",
            ha + Vector((sx * 0.035, -0.025, -0.02)),
            p["arm"] * 0.34,
            f"hand.{side}",
            "skin",
            pal["skin"],
            mat,
            parts,
            scale=(0.7, 1.15, 0.7),
            u=6,
            v=5,
        )
        for fi, ox in enumerate((-0.016, 0.0, 0.016)):
            loft(
                f"finger_{side}_{fi}",
                [hb + Vector((sx * ox, -0.008, -0.004)), hb + Vector((sx * ox, -0.018, -0.038))],
                [(p["arm"] * 0.14, p["arm"] * 0.10), (p["arm"] * 0.09, p["arm"] * 0.07)],
                f"hand.{side}",
                "skin",
                pal["skin"],
                mat,
                parts,
                segs=5,
            )
        ta, tb = bone_segment(arm, f"thigh.{side}")
        loft(
            f"thigh_{side}",
            [ta, ta.lerp(tb, 0.35), ta.lerp(tb, 0.75), tb],
            [(p["thigh"] * 1.15, p["thigh"]), (p["thigh"] * 1.05, p["thigh"] * 0.95), (p["thigh"] * 0.82, p["thigh"] * 0.75), (p["shin"] * 1.05, p["shin"])],
            f"thigh.{side}",
            "skin",
            pal["skin"],
            mat,
            parts,
            segs=10,
        )
        sphere(f"knee_{side}", tb, p["shin"] * 1.05, f"shin.{side}", "skin", pal["skin"], mat, parts, u=8, v=6)
        sa, sb = bone_segment(arm, f"shin.{side}")
        loft(
            f"shin_{side}",
            [sa, sa.lerp(sb, 0.4), sb],
            [(p["shin"] * 1.05, p["shin"]), (p["shin"] * 0.85, p["shin"] * 0.8), (p["shin"] * 0.7, p["shin"] * 0.65)],
            f"shin.{side}",
            "skin",
            pal["skin"],
            mat,
            parts,
            segs=9,
        )
        fa, fb = bone_segment(arm, f"foot.{side}")
        loft(
            f"boot_{side}",
            [fa + Vector((0, 0.03, 0.015)), fa.lerp(fb, 0.4) + Vector((0, 0, -0.025)), fb + Vector((0, -0.02, -0.01))],
            [(p["shin"] * 0.95, 0.055), (p["shin"] * 1.05, 0.048), (p["shin"] * 0.55, 0.032)],
            f"foot.{side}",
            "leather",
            pal["leather"],
            mat,
            parts,
            segs=8,
        )
        loft(
            f"sole_{side}",
            [fa + Vector((0, 0.04, -0.02)), fb + Vector((0, -0.03, -0.025))],
            [(p["shin"] * 1.05, 0.018), (p["shin"] * 0.7, 0.014)],
            f"foot.{side}",
            "dark",
            pal["dark"],
            mat,
            parts,
            segs=7,
        )


def gear_outrunner(arm, p, pal, mat, parts):
    cz = (p["head"] + p["top"]) * 0.5
    sphere("cowl", (0.0, 0.04, cz - 0.02), p["head_r"] * 1.12, "head", "cloth", pal["cloth"], mat, parts, scale=(1.05, 0.85, 0.95), u=12, v=8)
    band("wrap", cz + 0.02, p["head_r"] * 1.08, p["head_r"] * 0.95, "head", "cloth", pal["cloth"], mat, parts, y=-0.03, thick=0.028)
    for i, sx in enumerate((-0.03, 0.03)):
        loft(
            f"wraptail_{i}",
            [(sx, 0.06, cz + 0.04), (sx * 1.3, 0.12, cz - 0.12), (sx * 1.5, 0.14, cz - 0.28)],
            [(0.018, 0.008), (0.014, 0.006), (0.008, 0.004)],
            "head",
            "cloth",
            pal["cloth"],
            mat,
            parts,
            segs=5,
        )
    band("belt", p["hip"] + 0.02, p["hip_x"] * 1.85, p["torso"] * 1.0, "hips", "leather", pal["leather"], mat, parts, thick=0.022)
    for side, sx in (("L", 1.0), ("R", -1.0)):
        shoulder = bone_segment(arm, f"shoulder.{side}")[1]
        sphere(f"pad_{side}", shoulder + Vector((sx * 0.02, 0.0, 0.02)), p["arm"] * (1.8 if side == "L" else 1.3), f"shoulder.{side}", "hide", pal["hide"], mat, parts, scale=(1.3, 0.8, 0.9), u=10, v=7)
        fore_a, fore_b = bone_segment(arm, f"lower_arm.{side}")
        loft(
            f"bracer_{side}",
            [fore_a.lerp(fore_b, 0.25), fore_a.lerp(fore_b, 0.85)],
            [(p["arm"] * 0.95, p["arm"] * 0.85), (p["arm"] * 0.78, p["arm"] * 0.7)],
            f"lower_arm.{side}",
            "leather",
            pal["leather"],
            mat,
            parts,
            segs=7,
        )
        shin_a, shin_b = bone_segment(arm, f"shin.{side}")
        loft(
            f"greave_{side}",
            [shin_a.lerp(shin_b, 0.15), shin_a.lerp(shin_b, 0.8)],
            [(p["shin"] * 1.15, p["shin"] * 1.05), (p["shin"] * 0.95, p["shin"] * 0.85)],
            f"shin.{side}",
            "bone",
            pal["bone"],
            mat,
            parts,
            segs=8,
        )
    # Spear across the back, tip above the shoulder so the chase camera reads it.
    a, b = bone_segment(arm, "spear")
    direction = (b - a).normalized()
    loft("spearshaft", [a, a.lerp(b, 0.55), b - direction * 0.12], [(0.016, 0.014), (0.014, 0.012), (0.012, 0.011)], "spear", "wood", pal["wood"], mat, parts, segs=7)
    loft("speartip", [b - direction * 0.14, b + direction * 0.08], [(0.012, 0.028), (0.002, 0.004)], "spear", "metal", pal["metal"], mat, parts, segs=6)
    loft("quiver", [(-0.07, 0.12, p["chest"] - 0.06), (-0.09, 0.16, p["chest"] + 0.22)], [(0.04, 0.034), (0.046, 0.038)], "chest", "leather", pal["leather"], mat, parts, segs=8)
    for i, x in enumerate((-0.025, 0.0, 0.025)):
        loft(
            f"arrow_{i}",
            [(-0.08 + x, 0.15, p["chest"] + 0.08), (-0.09 + x, 0.17, p["chest"] + 0.38)],
            [(0.006, 0.005), (0.004, 0.004)],
            "chest",
            "wood",
            pal["wood"],
            mat,
            parts,
            segs=5,
        )


def cloak_mesh(p):
    """Closed hide that drapes from the shoulders, folds, and stays behind the stride."""
    bm = bmesh.new()
    cols, rows = 15, 18
    top = p["neck"] + 0.02
    hem = 0.42
    outer = []
    inner = []
    for j in range(rows):
        v = j / (rows - 1)
        # Narrow at the collar, wider through the shoulders, then a flared hem.
        half = 0.22 + 0.20 * math.sin(min(1.0, v * 1.6) * math.pi * 0.5) + v * 0.16
        outer_row = []
        inner_row = []
        for i in range(cols):
            u = i / (cols - 1)
            fold = math.sin(u * math.pi * 5.0) * (0.022 + 0.036 * v)
            edge = abs(u - 0.5) * 2.0
            x = (u - 0.5) * half * 2.0
            # Hang behind the stride. Folds and a scalloped hem keep the hide from reading as a board.
            y = 0.24 + math.sin(v * math.pi) * 0.04 + fold
            scallop = 0.035 * math.sin(u * math.pi * 4.0) * v
            z = top - v * (top - hem) - edge * 0.04 * v + scallop
            outer_row.append(bm.verts.new((x, y, z)))
            inner_row.append(bm.verts.new((x * 0.94, y - 0.05, z + 0.01)))
        outer.append(outer_row)
        inner.append(inner_row)
    for j in range(rows - 1):
        for i in range(cols - 1):
            bm.faces.new((outer[j][i], outer[j][i + 1], outer[j + 1][i + 1], outer[j + 1][i]))
            bm.faces.new((inner[j][i], inner[j + 1][i], inner[j + 1][i + 1], inner[j][i + 1]))
    for j in range(rows - 1):
        bm.faces.new((outer[j][0], outer[j + 1][0], inner[j + 1][0], inner[j][0]))
        bm.faces.new((outer[j][-1], inner[j][-1], inner[j + 1][-1], outer[j + 1][-1]))
    for i in range(cols - 1):
        bm.faces.new((outer[0][i], inner[0][i], inner[0][i + 1], outer[0][i + 1]))
        bm.faces.new((outer[-1][i], outer[-1][i + 1], inner[-1][i + 1], inner[-1][i]))
    return bm


def gear_plainswalker(arm, p, pal, mat, parts):
    cz = (p["head"] + p["top"]) * 0.5
    sphere("mane", (0.0, 0.03, cz + 0.02), p["head_r"] * 1.02, "head", "hide", pal["hide"], mat, parts, scale=(1.08, 0.82, 0.7), u=12, v=8)
    for side, sx in (("L", 1.0), ("R", -1.0)):
        pts = []
        rads = []
        origin = Vector((sx * 0.07, -0.01, p["top"] - 0.10))
        for i in range(8):
            t = i / 7.0
            ang = 0.15 + t * 1.55
            pts.append(origin + Vector((sx * math.sin(ang) * 0.52, -0.06 * t + 0.04 * math.sin(t * math.pi), t * 0.46)))
            rad = 0.062 * (1.0 - t * 0.72)
            rads.append((rad, rad * 0.78))
        loft(f"horn_{side}", pts, rads, f"horn.{side}", "horn", pal["horn"], mat, parts, segs=8)
        shoulder = bone_segment(arm, f"shoulder.{side}")[1]
        sphere(f"mantle_{side}", shoulder + Vector((sx * 0.03, 0.02, 0.03)), p["arm"] * 2.2, f"shoulder.{side}", "hide", pal["hide"], mat, parts, scale=(1.45, 0.9, 0.85), u=10, v=8)
    band("belt", p["hip"] + 0.02, p["hip_x"] * 2.0, p["torso"] * 1.05, "hips", "leather", pal["leather"], mat, parts, thick=0.026)
    sphere("totem", (0, -p["torso"] - 0.02, p["hip"] + 0.02), 0.06, "hips", "bone", pal["bone"], mat, parts, scale=(1.1, 0.4, 1.3), u=8, v=6)
    # Thick hide draped behind the back. The hem stays aft of the stride.
    cloak = commit("cloak", cloak_mesh(p), "cloak", "hide", pal["hide"], mat, parts)
    band("collar", p["neck"] - 0.02, p["shoulder_x"] * 0.7, p["torso"] * 0.7, "chest", "hide", pal["hide"], mat, parts, y=0.04, thick=0.04)
    return cloak


def gear_bristle(arm, p, pal, mat, parts):
    cz = (p["head"] + p["top"]) * 0.5
    sphere("scalp", (0.0, 0.02, cz + 0.03), p["head_r"] * 0.98, "head", "hide", pal["hide"], mat, parts, scale=(1.0, 0.8, 0.62), u=10, v=7)
    front = Vector((0.0, -p["head_r"] * 0.9, p["head"] + 0.01))
    for i, sx in enumerate((-1.0, 1.0)):
        loft(
            f"tusk_{i}",
            [front + Vector((sx * 0.03, 0, 0)), front + Vector((sx * 0.06, -0.05, -0.07))],
            [(0.016, 0.012), (0.005, 0.004)],
            "head",
            "bone",
            pal["bone"],
            mat,
            parts,
            segs=5,
        )
    sphere("vest", (0, -p["torso"] * 0.45, (p["chest"] + p["spine"]) * 0.5), p["torso"] * 0.9, "chest", "leather", pal["leather"], mat, parts, scale=(1.35, 0.5, 1.0), u=10, v=8)
    band("belt", p["hip"] + 0.01, p["hip_x"] * 1.8, p["torso"], "hips", "leather", pal["leather"], mat, parts, thick=0.02)
    for i in range(18):
        t = i / 17.0
        side = -1 if i % 2 == 0 else 1
        lane = (i % 3) - 1
        origin = Vector((lane * 0.045, 0.06, p["spine"] + 0.02 + t * (p["head"] - p["spine"] + 0.06)))
        reach = 0.22 + 0.16 * math.sin(t * math.pi)
        loft(
            f"quill_{i}",
            [
                origin,
                origin + Vector((side * 0.05, 0.16, 0.10)),
                origin + Vector((side * 0.10, 0.10 + reach, 0.22 + reach * 0.35)),
            ],
            [(0.016, 0.011), (0.012, 0.008), (0.003, 0.002)],
            "quill",
            "quill",
            pal["quill"],
            mat,
            parts,
            segs=5,
        )
    hand = bone_segment(arm, "hand.R")[1]
    # Outboard and slightly forward so the head stays beside the hip, clear of the stride.
    direction = Vector((-0.46, -0.10, -0.88)).normalized()
    end = hand + direction * 0.34
    loft(
        "club",
        [hand, hand + direction * 0.16, end, end + direction * 0.08],
        [(0.022, 0.018), (0.030, 0.026), (0.10, 0.09), (0.055, 0.048)],
        "hand.R",
        "wood",
        pal["wood"],
        mat,
        parts,
        segs=8,
        rigid=True,
    )


def build_human(name):
    specs = {
        "outrunner": dict(hip=1.02, spine=1.16, chest=1.40, neck=1.66, head=1.78, top=2.06, shoulder_x=0.20, shoulder_z=1.58, elbow=1.16, wrist=0.78, hip_x=0.10, knee=0.52, ankle=0.08, torso=0.145, neck_r=0.05, head_r=0.125, arm=0.048, thigh=0.078, shin=0.055, bulk=0.92),
        "plainswalker": dict(hip=1.08, spine=1.24, chest=1.50, neck=1.76, head=1.88, top=2.16, shoulder_x=0.34, shoulder_z=1.68, elbow=1.24, wrist=0.86, hip_x=0.16, knee=0.56, ankle=0.09, torso=0.24, neck_r=0.075, head_r=0.15, arm=0.072, thigh=0.11, shin=0.082, bulk=1.18),
        "bristle": dict(hip=0.74, spine=0.86, chest=1.02, neck=1.16, head=1.24, top=1.46, shoulder_x=0.24, shoulder_z=1.12, elbow=0.86, wrist=0.62, hip_x=0.12, knee=0.38, ankle=0.08, torso=0.18, neck_r=0.06, head_r=0.13, arm=0.058, thigh=0.09, shin=0.07, bulk=1.22),
    }
    p = specs[name]
    pal = palette_for(name)
    reset()
    bones = humanoid_bones(p)
    if name == "outrunner":
        bones.append(dict(name="spear", head=(0.22, 0.16, 0.78), tail=(-0.28, 0.22, 2.05), parent="chest"))
    if name == "plainswalker":
        bones += [
            dict(name="horn.L", head=(0.08, -0.02, p["head"] + 0.04), tail=(0.40, 0.04, p["top"] + 0.18), parent="head"),
            dict(name="horn.R", head=(-0.08, -0.02, p["head"] + 0.04), tail=(-0.40, 0.04, p["top"] + 0.18), parent="head"),
            dict(name="cloak", head=(0.0, 0.20, p["neck"] - 0.02), tail=(0.0, 0.30, p["hip"] + 0.05), parent="chest"),
            dict(name="cloak2", head=(0.0, 0.30, p["hip"] + 0.05), tail=(0.0, 0.36, 0.22), parent="cloak"),
        ]
    if name == "bristle":
        bones.append(dict(name="quill", head=(0.0, 0.08, p["chest"]), tail=(0.0, 0.28, p["chest"] + 0.22), parent="chest"))
    arm = build_armature(bones)
    mat = make_material(name)
    parts = []
    add_body(arm, p, pal, mat, parts, bulk=p["bulk"])
    if name == "outrunner":
        gear_outrunner(arm, p, pal, mat, parts)
    elif name == "plainswalker":
        gear_plainswalker(arm, p, pal, mat, parts)
    else:
        gear_bristle(arm, p, pal, mat, parts)
    for part in parts:
        skin_part(part, arm)
    if name == "plainswalker":
        cloak = next(part for part in parts if part.name == "cloak")
        weight_cloak(cloak, p)
    body = join_parts(parts)
    bind(body, arm)
    finish_image()
    clips = animate_human(arm, p, name)
    return arm, body, clips, p


def weight_cloak(obj, p):
    """Upper hide follows cloak, hem follows cloak2. Clear of the legs by construction."""
    cloak = obj.vertex_groups.get("cloak") or obj.vertex_groups.new(name="cloak")
    hem = obj.vertex_groups.get("cloak2") or obj.vertex_groups.new(name="cloak2")
    top = p["neck"]
    bottom = 0.28
    for vert in obj.data.vertices:
        t = clamp((top - vert.co.z) / max(0.2, top - bottom), 0.0, 1.0)
        # Smoothstep so the hem takes over below the hips.
        w = t * t * (3.0 - 2.0 * t)
        for group in obj.vertex_groups:
            group.add([vert.index], 0.0, "REPLACE")
        cloak.add([vert.index], 1.0 - w, "REPLACE")
        hem.add([vert.index], w, "REPLACE")


def build_strider():
    reset()
    bones = [
        dict(name="root", head=(0, 0, 0), tail=(0, 0, 0.12), parent=None),
        dict(name="pelvis", head=(0, 0.06, 1.08), tail=(0, -0.22, 1.18), parent="root"),
        dict(name="chest", head=(0, -0.22, 1.18), tail=(0, -0.55, 1.30), parent="pelvis"),
        dict(name="neck", head=(0, -0.55, 1.30), tail=(0, -0.92, 1.68), parent="chest"),
        dict(name="head", head=(0, -0.92, 1.68), tail=(0, -1.18, 1.76), parent="neck"),
        dict(name="beak", head=(0, -1.16, 1.68), tail=(0, -1.58, 1.58), parent="head"),
        dict(name="tail", head=(0, 0.20, 1.06), tail=(0, 0.72, 0.92), parent="pelvis"),
        dict(name="tail2", head=(0, 0.72, 0.92), tail=(0, 1.18, 0.70), parent="tail"),
        dict(name="rider_hips", head=(0, 0.10, 1.48), tail=(0, 0.10, 1.62), parent="pelvis"),
        dict(name="rider_spine", head=(0, 0.08, 1.62), tail=(0, 0.06, 1.84), parent="rider_hips"),
        dict(name="rider_head", head=(0, 0.05, 1.84), tail=(0, 0.03, 2.04), parent="rider_spine"),
    ]
    for side, sx in (("L", 1.0), ("R", -1.0)):
        bones += [
            dict(name=f"thigh.{side}", head=(sx * 0.16, -0.02, 1.00), tail=(sx * 0.18, -0.04, 0.50), parent="pelvis"),
            dict(name=f"shin.{side}", head=(sx * 0.18, -0.04, 0.50), tail=(sx * 0.15, 0.02, 0.08), parent=f"thigh.{side}"),
            dict(name=f"foot.{side}", head=(sx * 0.15, 0.02, 0.08), tail=(sx * 0.15, -0.26, 0.04), parent=f"shin.{side}"),
            dict(name=f"wing.{side}", head=(sx * 0.14, -0.28, 1.24), tail=(sx * 0.52, -0.42, 1.12), parent="chest"),
            dict(name=f"rider_arm.{side}", head=(sx * 0.11, 0.06, 1.76), tail=(sx * 0.14, -0.18, 1.54), parent="rider_spine"),
            dict(name=f"rider_thigh.{side}", head=(sx * 0.09, 0.10, 1.48), tail=(sx * 0.13, -0.16, 1.34), parent="rider_hips"),
            dict(name=f"rider_shin.{side}", head=(sx * 0.13, -0.16, 1.34), tail=(sx * 0.13, -0.10, 1.14), parent=f"rider_thigh.{side}"),
        ]
    arm = build_armature(bones)
    pal = palette_for("strider")
    mat = make_material("strider")
    parts = []
    loft(
        "body",
        [(0, 0.50, 1.08), (0, 0.18, 1.16), (0, -0.14, 1.22), (0, -0.46, 1.28), (0, -0.72, 1.34)],
        [(0.12, 0.11), (0.34, 0.30), (0.40, 0.32), (0.26, 0.22), (0.13, 0.12)],
        "pelvis",
        "scale",
        pal["scale"],
        mat,
        parts,
        segs=14,
    )
    loft("belly", [(0, 0.18, 0.96), (0, -0.14, 0.94), (0, -0.42, 1.00)], [(0.15, 0.08), (0.20, 0.10), (0.14, 0.07)], "pelvis", "belly", pal["belly"], mat, parts, segs=12)
    loft("breast", [(0, -0.42, 1.18), (0, -0.62, 1.28), (0, -0.74, 1.36)], [(0.16, 0.14), (0.14, 0.12), (0.10, 0.09)], "chest", "scale", pal["scale"], mat, parts, segs=10)
    loft("neckmesh", [(0, -0.62, 1.32), (0, -0.78, 1.50), (0, -0.92, 1.66), (0, -1.02, 1.76)], [(0.11, 0.10), (0.085, 0.08), (0.075, 0.07), (0.07, 0.065)], "neck", "scale", pal["scale"], mat, parts, segs=10)
    sphere("skull", (0, -1.10, 1.76), 0.125, "head", "scale", pal["scale"], mat, parts, scale=(0.88, 1.35, 0.92), u=14, v=10)
    for i, sx in enumerate((-0.05, 0.0, 0.05)):
        loft(f"crest_{i}", [(sx * 0.3, -1.00, 1.84), (sx, -0.94, 2.00), (sx * 1.1, -0.86, 2.08)], [(0.022, 0.012), (0.016, 0.01), (0.006, 0.004)], "head", "horn", pal["horn"], mat, parts, segs=5)
    loft("beakmesh", [(0, -1.20, 1.70), (0, -1.42, 1.64), (0, -1.68, 1.56)], [(0.055, 0.042), (0.034, 0.026), (0.008, 0.006)], "beak", "horn", pal["horn"], mat, parts, segs=7)
    for sx in (-1.0, 1.0):
        sphere(f"meye_{int(sx)}", (sx * 0.08, -1.14, 1.78), 0.026, "head", "eye", pal["eye"], mat, parts, u=8, v=6)
    loft("tailmesh", [(0, 0.20, 1.06), (0, 0.46, 0.99), (0, 0.72, 0.92)], [(0.10, 0.08), (0.07, 0.055), (0.045, 0.035)], "tail", "scale", pal["scale"], mat, parts, segs=8)
    loft("tail2mesh", [(0, 0.72, 0.92), (0, 0.96, 0.80), (0, 1.18, 0.70)], [(0.045, 0.035), (0.03, 0.024), (0.014, 0.01)], "tail2", "scale", pal["scale"], mat, parts, segs=7)
    for side, sx in (("L", 1.0), ("R", -1.0)):
        ta, tb = bone_segment(arm, f"thigh.{side}")
        loft(f"thigh_{side}", [ta, ta.lerp(tb, 0.5), tb], [(0.10, 0.09), (0.08, 0.07), (0.06, 0.055)], f"thigh.{side}", "scale", pal["scale"], mat, parts, segs=9)
        sa, sb = bone_segment(arm, f"shin.{side}")
        loft(f"shin_{side}", [sa, sa.lerp(sb, 0.5), sb], [(0.05, 0.045), (0.038, 0.034), (0.03, 0.028)], f"shin.{side}", "scale", pal["scale"], mat, parts, segs=8)
        fa, fb = bone_segment(arm, f"foot.{side}")
        loft(f"foot_{side}", [fa, fa.lerp(fb, 0.6), fb], [(0.04, 0.028), (0.045, 0.024), (0.026, 0.016)], f"foot.{side}", "horn", pal["horn"], mat, parts, segs=7)
        for toe, ox in enumerate((-0.03, 0.0, 0.03)):
            loft(f"toe_{side}_{toe}", [fb + Vector((ox, 0, 0)), fb + Vector((ox * 1.2, -0.10, -0.01))], [(0.014, 0.01), (0.005, 0.004)], f"foot.{side}", "bone", pal["bone"], mat, parts, segs=5)
        wa, wb = bone_segment(arm, f"wing.{side}")
        loft(f"wing_{side}", [wa, wa.lerp(wb, 0.45), wb + Vector((sx * 0.55, 0.22, -0.06))], [(0.05, 0.12), (0.035, 0.28), (0.012, 0.10)], f"wing.{side}", "scale", pal["scale"], mat, parts, segs=8)
        for fi, drop in enumerate((0.02, 0.07, 0.12, 0.18, 0.24)):
            root = wa.lerp(wb, 0.18 + fi * 0.16)
            loft(f"feather_{side}_{fi}", [root, root + Vector((sx * 0.16, 0.28, -drop))], [(0.03, 0.012), (0.007, 0.004)], f"wing.{side}", "belly", pal["belly"], mat, parts, segs=5)
    loft("saddle", [(0, -0.02, 1.50), (0, 0.10, 1.52), (0, 0.24, 1.48)], [(0.16, 0.04), (0.18, 0.045), (0.14, 0.035)], "pelvis", "leather", pal["leather"], mat, parts, segs=10)
    loft("rider", [(0, 0.10, 1.50), (0, 0.08, 1.68), (0, 0.06, 1.86)], [(0.12, 0.09), (0.13, 0.10), (0.09, 0.075)], "rider_spine", "cloth", pal["cloth"], mat, parts, segs=10)
    sphere("riderhead", (0, 0.04, 1.98), 0.12, "rider_head", "skin", pal["skin"], mat, parts, scale=(0.94, 0.96, 1.04), u=12, v=9)
    band("riderwrap", 2.01, 0.11, 0.105, "rider_head", "cloth", pal["cloth"], mat, parts, y=0.04, thick=0.018)
    for sx in (-1.0, 1.0):
        sphere(f"ridereye_{int(sx)}", (sx * 0.036, -0.06, 1.99), 0.016, "rider_head", "eye", pal["eye"], mat, parts, u=6, v=4)
    for side in ("L", "R"):
        for bone, rad in ((f"rider_arm.{side}", 0.032), (f"rider_thigh.{side}", 0.042), (f"rider_shin.{side}", 0.03)):
            a, b = bone_segment(arm, bone)
            loft(bone + "_mesh", [a, b], [(rad, rad * 0.9), (rad * 0.8, rad * 0.72)], bone, "skin" if "arm" in bone or "shin" in bone else "cloth", pal["skin"] if "arm" in bone or "shin" in bone else pal["cloth"], mat, parts, segs=7)
    for part in parts:
        skin_part(part, arm)
    body = join_parts(parts)
    bind(body, arm)
    finish_image()
    clips = animate_strider(arm)
    return arm, body, clips, None


# --- animation -------------------------------------------------------------

def bind_action(arm, action):
    ad = arm.animation_data_create()
    # NLA strips otherwise blend every clip and hide the pose being reviewed.
    for track in ad.nla_tracks:
        track.mute = True
    ad.action = action
    if getattr(action, "slots", None) and hasattr(ad, "action_slot") and action.slots:
        ad.action_slot = action.slots[0]
    return ad


def new_action(arm, name):
    action = bpy.data.actions.new(name)
    if not action.slots:
        action.slots.new(id_type="OBJECT", name=arm.name)
    if not action.layers:
        layer = action.layers.new("Layer")
        layer.strips.new(type="KEYFRAME")
    bind_action(arm, action)
    return action


def reset_pose(arm):
    for pb in arm.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
    bpy.context.view_layer.update()


def aim_bone(arm, name, target):
    pb = arm.pose.bones[name]
    bpy.context.view_layer.update()
    head = pb.head.copy()
    direction = Vector(target) - head
    if direction.length < 1e-6:
        return
    direction.normalize()
    current = pb.tail - pb.head
    if current.length < 1e-6:
        return
    rot = current.normalized().rotation_difference(direction)
    pb.matrix = Matrix.Translation(head) @ rot.to_matrix().to_4x4() @ Matrix.Translation(-head) @ pb.matrix
    bpy.context.view_layer.update()


def knee_point(hip, ankle, pole, upper, lower):
    to_ankle = ankle - hip
    dist = clamp(to_ankle.length, abs(upper - lower) + 1e-3, upper + lower - 1e-3)
    direction = to_ankle.normalized() if to_ankle.length > 1e-6 else Vector((0, 0, -1))
    pole_dir = pole - hip
    bend = direction.cross(pole_dir).cross(direction)
    if bend.length < 1e-5:
        bend = Vector((0, -1, 0))
    bend.normalize()
    if bend.dot(pole_dir) < 0:
        bend = -bend
    cos_a = clamp((upper * upper + dist * dist - lower * lower) / (2 * upper * dist), -1.0, 1.0)
    along = cos_a * upper
    height = math.sqrt(max(0.0, upper * upper - along * along))
    return hip + direction * along + bend * height


def key_all(arm, frame, bones):
    bpy.context.view_layer.update()
    for name in bones:
        pb = arm.pose.bones[name]
        pb.rotation_mode = "XYZ"
        pb.keyframe_insert("rotation_euler", frame=frame)
        pb.keyframe_insert("location", frame=frame)


def set_euler(arm, name, euler):
    pb = arm.pose.bones.get(name)
    if not pb:
        return
    pb.rotation_mode = "XYZ"
    pb.rotation_euler = euler


def foot_target(phase, stride, stance, lift, ankle, side_x, run):
    """Stance foot travels backward at constant speed. Swing lifts and reaches."""
    if phase < stance:
        t = phase / stance
        y = -stride * 0.5 + stride * t
        z = ankle
        # Heel strike, flat mid-stance, toe-off.
        if t < 0.18:
            pitch = -0.28 * (1.0 - t / 0.18)
        elif t > 0.72:
            pitch = 0.42 * ((t - 0.72) / 0.28)
        else:
            pitch = 0.0
    else:
        t = (phase - stance) / max(1e-4, 1.0 - stance)
        y = stride * 0.5 - stride * (t * t * (3.0 - 2.0 * t))
        z = ankle + lift * math.sin(t * math.pi)
        pitch = 0.25 - 0.55 * math.sin(t * math.pi)
    return Vector((side_x, y, z)), pitch


def move_bone_world(arm, name, offset):
    """Pose-bone location is in the bone's rest axes. Convert a world offset."""
    pb = arm.pose.bones[name]
    basis = arm.data.bones[name].matrix_local.to_3x3()
    pb.location = basis.inverted() @ Vector(offset)


def place_bone_head(arm, name, target):
    """Move a posed child bone so its head lands on a world point."""
    pb = arm.pose.bones[name]
    target = Vector(target)
    for _ in range(8):
        bpy.context.view_layer.update()
        err = target - pb.head
        if err.length < 0.001:
            return
        origin = pb.head.copy()
        axes = []
        for i in range(3):
            pb.location[i] += 0.02
            bpy.context.view_layer.update()
            axes.append((pb.head - origin) / 0.02)
            pb.location[i] -= 0.02
        basis = Matrix((axes[0], axes[1], axes[2])).transposed()
        try:
            pb.location += basis.inverted() @ err
        except ValueError:
            return


def leg_length(arm, side):
    thigh = arm.data.bones[f"thigh.{side}"]
    shin = arm.data.bones[f"shin.{side}"]
    return (thigh.tail_local - thigh.head_local).length + (shin.tail_local - shin.head_local).length


def hip_limit(hip, foot, length):
    horiz = math.hypot(hip.x - foot.x, hip.y - foot.y)
    reach = length * 0.97
    if horiz >= reach:
        return foot.z + 0.02
    return foot.z + math.sqrt(reach * reach - horiz * horiz)


def solve_leg(arm, side, target, pole_y, pitch):
    thigh = arm.pose.bones[f"thigh.{side}"]
    shin = arm.pose.bones[f"shin.{side}"]
    bpy.context.view_layer.update()
    hip = thigh.head.copy()
    upper = (thigh.tail - thigh.head).length
    lower = (shin.tail - shin.head).length
    pole = hip + Vector((0.0, pole_y, -0.15))
    knee = knee_point(hip, target, pole, upper, lower)
    aim_bone(arm, f"thigh.{side}", knee)
    aim_bone(arm, f"shin.{side}", target)
    toe = target + Vector((0.0, -0.17, -0.03 - pitch * 0.10))
    aim_bone(arm, f"foot.{side}", toe)


def pose_arm_swing(arm, side, sx, swing, run):
    upper = arm.pose.bones[f"upper_arm.{side}"]
    lower = arm.pose.bones[f"lower_arm.{side}"]
    bpy.context.view_layer.update()
    shoulder = upper.head.copy()
    reach_u = (upper.tail - upper.head).length
    reach_l = (lower.tail - lower.head).length
    fwd = (0.78 if run else 0.56) * swing
    hang = 0.42 if run else 0.56
    hand = shoulder + Vector((sx * (0.07 if run else 0.045), -fwd, -(reach_u + reach_l) * hang))
    pole = shoulder + Vector((sx * 0.22, 0.18, -0.05))
    elbow = knee_point(shoulder, hand, pole, reach_u, reach_l)
    aim_bone(arm, f"upper_arm.{side}", elbow)
    aim_bone(arm, f"lower_arm.{side}", hand)
    aim_bone(arm, f"hand.{side}", hand + Vector((sx * 0.01, -0.03, -0.08)))


def pose_club_hold(arm, swing):
    """Keep Bristle's club outboard of the right hip through the whole cycle."""
    upper = arm.pose.bones["upper_arm.R"]
    lower = arm.pose.bones["lower_arm.R"]
    bpy.context.view_layer.update()
    shoulder = upper.head.copy()
    reach_u = (upper.tail - upper.head).length
    reach_l = (lower.tail - lower.head).length
    hand = shoulder + Vector((-0.30, -0.02 - 0.12 * swing, -(reach_u + reach_l) * 0.70 + 0.05 * max(0.0, swing)))
    pole = shoulder + Vector((-0.36, 0.08, -0.02))
    elbow = knee_point(shoulder, hand, pole, reach_u, reach_l)
    aim_bone(arm, "upper_arm.R", elbow)
    aim_bone(arm, "lower_arm.R", hand)
    aim_bone(arm, "hand.R", hand + Vector((-0.04, -0.02, -0.08)))


def plant_feet(arm, p):
    left = Vector((p["hip_x"], 0.0, p["ankle"]))
    right = Vector((-p["hip_x"], 0.0, p["ankle"]))
    solve_leg(arm, "L", left, pole_y=-0.4, pitch=0.0)
    solve_leg(arm, "R", right, pole_y=-0.4, pitch=0.0)


def animate_human(arm, p, name):
    bones = [b.name for b in arm.pose.bones]
    clips = {}
    clips["idle"] = bake_idle_human(arm, p, bones)
    clips["walk"] = bake_gait_human(arm, p, bones, "walk", WALK_SPEED, run=False)
    clips["run"] = bake_gait_human(arm, p, bones, "run", RUN_SPEED, run=True)
    clips["attack"] = bake_attack_human(arm, p, bones, name)
    clips["hit"] = bake_hit_human(arm, p, bones)
    return clips


def bake_idle_human(arm, p, bones):
    action = new_action(arm, "idle")
    frames = 48
    for i in range(frames + 1):
        phase = i / frames
        reset_pose(arm)
        breath = math.sin(phase * math.tau)
        shift = math.sin(phase * math.tau * 0.5)
        set_euler(arm, "hips", (0.0, 0.0, 0.04 * shift))
        set_euler(arm, "chest", (0.03 * breath, 0, -0.03 * shift))
        set_euler(arm, "head", (0.02 * math.sin(phase * math.tau + 0.6), 0, 0.03 * shift))
        set_euler(arm, "upper_arm.L", (0.08, 0, 0.06))
        set_euler(arm, "upper_arm.R", (0.08, 0, -0.06))
        move_bone_world(arm, "hips", (0.02 * shift, 0.0, 0.012 * breath - 0.02))
        plant_feet(arm, p)
        if arm.pose.bones.get("quill"):
            pose_club_hold(arm, breath)
        if arm.pose.bones.get("cloak"):
            set_euler(arm, "cloak", (0.04 + 0.02 * breath, 0, 0))
            set_euler(arm, "cloak2", (-0.08 + 0.04 * math.sin(phase * math.tau - 0.8), 0, 0.03 * breath))
        if arm.pose.bones.get("spear"):
            set_euler(arm, "spear", (0.02 * breath, 0, 0))
        key_all(arm, 1 + i, bones)
    action.use_frame_range = True
    action.frame_start = 1
    action.frame_end = 1 + frames
    return action


def bake_gait_human(arm, p, bones, clip, speed, run):
    action = new_action(arm, clip)
    stance = 0.34 if run else 0.62
    reach = max(0.28, p["hip"] - p["ankle"])
    # Short legs cannot cover a long stride. Cap the reach, then pick a cycle
    # whose planted foot still travels at the game speed.
    max_stride = reach * (1.12 if run else 0.90)
    desired = min(1.02 if run else 0.70, max_stride)
    frames = max(7, int(round((desired / (speed * stance)) * FPS)))
    stride = speed * stance * (frames / FPS)
    if stride > max_stride:
        frames = max(6, int(max_stride * FPS / (speed * stance)))
        stride = speed * stance * (frames / FPS)
    lift = 0.28 if run else 0.16
    lean = 0.42 if run else 0.10
    hip_x = p["hip_x"]
    ankle = p["ankle"]
    length = leg_length(arm, "L")
    rest_hip = p["hip"]
    for i in range(frames + 1):
        phase = (i % frames) / frames
        reset_pose(arm)
        left, left_pitch = foot_target(phase, stride, stance, lift, ankle, hip_x, run)
        right, right_pitch = foot_target((phase + 0.5) % 1.0, stride, stance, lift, ankle, -hip_x, run)
        left_stance = phase < stance
        right_stance = ((phase + 0.5) % 1.0) < stance
        # Sit the hips on the planted legs, then bend more through the down pose.
        step = (phase * 2.0) % 1.0
        sway = (0.045 if run else 0.038) * math.sin(phase * math.tau)
        hip = Vector((sway, 0.0, rest_hip))
        limit = rest_hip + 0.25
        if left_stance:
            limit = min(limit, hip_limit(hip, left, length))
        if right_stance:
            limit = min(limit, hip_limit(hip, right, length))
        # Short legs already sit low. A full human knee bend turns Bristle into a squat.
        crouch = 0.55 if rest_hip < 0.9 else 1.0
        bend = crouch * ((0.028 if run else 0.024) + (0.030 if run else 0.038) * max(0.0, math.cos((step - 0.22) * math.tau)))
        if run and not left_stance and not right_stance:
            hip.z = min(rest_hip + 0.03, limit + 0.06)
        else:
            hip.z = limit - bend
        move_bone_world(arm, "hips", (hip.x, hip.y, hip.z - rest_hip))
        set_euler(arm, "hips", (0.0, 0.0, 0.08 * math.sin(phase * math.tau)))
        set_euler(arm, "spine", (lean * 0.4, 0, 0.08 * math.sin(phase * math.tau)))
        set_euler(arm, "chest", (lean * 0.6, 0, -0.14 * math.sin(phase * math.tau)))
        set_euler(arm, "head", (-lean * 0.4, 0, 0))
        bpy.context.view_layer.update()
        solve_leg(arm, "L", left, pole_y=-0.5, pitch=left_pitch)
        solve_leg(arm, "R", right, pole_y=-0.5, pitch=right_pitch)
        # Opposite arm leads the opposite leg. Phase 0 plants the left foot forward.
        pose_arm_swing(arm, "L", 1.0, -math.cos(phase * math.tau), run)
        if arm.pose.bones.get("quill"):
            pose_club_hold(arm, math.cos(phase * math.tau))
        else:
            pose_arm_swing(arm, "R", -1.0, math.cos(phase * math.tau), run)
        if arm.pose.bones.get("spear"):
            set_euler(arm, "spear", (0.05 * math.sin(phase * math.tau), 0, 0))
        if arm.pose.bones.get("cloak"):
            lead = math.sin(phase * math.tau - 0.4)
            lag = math.sin(phase * math.tau - 1.2)
            # Keep the hide hanging. A large pitch turns the shell into a board.
            set_euler(arm, "cloak", (0.06 + 0.05 * lead, 0, 0.04 * lead))
            set_euler(arm, "cloak2", (-0.10 + 0.12 * lag, 0, 0.07 * math.sin(phase * math.tau - 1.6)))
        if arm.pose.bones.get("quill"):
            set_euler(arm, "quill", (0.08 * math.sin(phase * math.tau - 0.7), 0, 0))
        key_all(arm, 1 + i, bones)
    action.use_frame_range = True
    action.frame_start = 1
    action.frame_end = 1 + frames
    log(f"  {clip}: {frames} frames, cycle {frames / FPS:.3f}s, stride {stride:.2f}m")
    return action


def attack_curve(t):
    """Wind back, strike through, then recover. Returns -1..1."""
    if t < 0.28:
        return -0.85 * (t / 0.28)
    if t < 0.52:
        u = (t - 0.28) / 0.24
        return -0.85 + 1.85 * (u * u * (3.0 - 2.0 * u))
    u = (t - 0.52) / 0.48
    return 1.0 * (1.0 - u * u * (3.0 - 2.0 * u))


def pose_attack_arm(arm, side, sx, reach_y, reach_z, out=0.06):
    upper = arm.pose.bones[f"upper_arm.{side}"]
    lower = arm.pose.bones[f"lower_arm.{side}"]
    bpy.context.view_layer.update()
    shoulder = upper.head.copy()
    reach_u = (upper.tail - upper.head).length
    reach_l = (lower.tail - lower.head).length
    hand = shoulder + Vector((sx * out, reach_y, reach_z))
    pole = shoulder + Vector((sx * 0.22, 0.16, -0.04))
    elbow = knee_point(shoulder, hand, pole, reach_u, reach_l)
    aim_bone(arm, f"upper_arm.{side}", elbow)
    aim_bone(arm, f"lower_arm.{side}", hand)
    aim_bone(arm, f"hand.{side}", hand + Vector((sx * 0.01, -0.04, -0.02)))
    return hand


def bake_attack_human(arm, p, bones, name):
    action = new_action(arm, "attack")
    frames = 18
    for i in range(frames + 1):
        t = i / frames
        swing = attack_curve(t)
        reset_pose(arm)
        set_euler(arm, "chest", (0.10 + 0.18 * max(0.0, swing), 0, 0.22 * swing))
        set_euler(arm, "hips", (0, 0, -0.10 * swing))
        set_euler(arm, "head", (-0.06 * swing, 0, -0.08 * swing))
        move_bone_world(arm, "hips", (0.0, -0.04 * max(0.0, swing), -0.02 * abs(swing)))
        bpy.context.view_layer.update()
        plant_feet(arm, p)
        # Left arm counters the strike so the torso twist reads.
        pose_attack_arm(arm, "L", 1.0, 0.10 + 0.08 * swing, -0.28, out=0.08)
        if name == "bristle":
            # Club travels from a low outboard hold up and across the front.
            hand = pose_attack_arm(
                arm,
                "R",
                -1.0,
                -0.08 - 0.34 * max(0.0, swing) + 0.10 * max(0.0, -swing),
                -0.22 + 0.28 * max(0.0, swing) - 0.06 * max(0.0, -swing),
                out=0.16,
            )
            aim_bone(arm, "hand.R", hand + Vector((-0.05, -0.10 - 0.08 * swing, -0.04)))
        elif name == "outrunner":
            hand = pose_attack_arm(
                arm,
                "R",
                -1.0,
                -0.06 - 0.42 * max(0.0, swing) + 0.12 * max(0.0, -swing),
                -0.10 + 0.06 * swing,
                out=0.05,
            )
            # Bring the spear off the back and into the thrusting hand.
            if 0.12 < t < 0.86:
                grip = hand + Vector((0.01, 0.04, 0.01))
                place_bone_head(arm, "spear", grip)
                aim_bone(arm, "spear", grip + Vector((0.0, -0.85, 0.02)))
            else:
                set_euler(arm, "spear", (0.0, 0.0, 0.0))
        else:
            # Plainswalker drives a shoulder and horn sweep.
            pose_attack_arm(
                arm,
                "R",
                -1.0,
                -0.04 - 0.36 * max(0.0, swing) + 0.10 * max(0.0, -swing),
                -0.16 + 0.04 * swing,
                out=0.10,
            )
            set_euler(arm, "head", (0.12 * max(0.0, swing), 0, -0.18 * swing))
        if arm.pose.bones.get("cloak2"):
            set_euler(arm, "cloak", (0.06, 0, 0.04 * swing))
            set_euler(arm, "cloak2", (-0.16 - 0.10 * max(0.0, swing), 0, 0.06 * swing))
        if arm.pose.bones.get("quill"):
            set_euler(arm, "quill", (-0.08 * swing, 0, 0))
        key_all(arm, 1 + i, bones)
    action.frame_start = 1
    action.frame_end = 1 + frames
    return action


def bake_hit_human(arm, p, bones):
    action = new_action(arm, "hit")
    frames = 12
    for i in range(frames + 1):
        t = i / frames
        k = math.sin(min(1.0, t / 0.28) * math.pi * 0.5) if t < 0.28 else max(0.0, 1.0 - (t - 0.28) / 0.72)
        reset_pose(arm)
        set_euler(arm, "spine", (0.35 * k, 0, 0))
        set_euler(arm, "chest", (0.25 * k, 0, 0.1 * k))
        set_euler(arm, "head", (0.4 * k, 0, 0))
        set_euler(arm, "upper_arm.L", (-0.4 * k, 0, 0.2 * k))
        set_euler(arm, "upper_arm.R", (-0.3 * k, 0, -0.15 * k))
        move_bone_world(arm, "hips", (0.0, 0.04 * k, -0.04 * k))
        if arm.pose.bones.get("cloak2"):
            set_euler(arm, "cloak2", (-0.2 * k, 0, 0))
        bpy.context.view_layer.update()
        plant_feet(arm, p)
        if arm.pose.bones.get("quill"):
            pose_club_hold(arm, 0.0)
        key_all(arm, 1 + i, bones)
    action.frame_start = 1
    action.frame_end = 1 + frames
    return action


def animate_strider(arm):
    bones = [b.name for b in arm.pose.bones]
    return {
        "idle": bake_idle_bird(arm, bones),
        "walk": bake_gait_bird(arm, bones, "walk", WALK_SPEED, False),
        "run": bake_gait_bird(arm, bones, "run", RUN_SPEED, True),
        "attack": bake_attack_bird(arm, bones),
        "hit": bake_hit_bird(arm, bones),
    }


def bake_idle_bird(arm, bones):
    action = new_action(arm, "idle")
    frames = 48
    for i in range(frames + 1):
        phase = i / frames
        reset_pose(arm)
        breath = math.sin(phase * math.tau)
        set_euler(arm, "chest", (0.03 * breath, 0, 0))
        set_euler(arm, "neck", (0.04 * math.sin(phase * math.tau + 0.4), 0, 0))
        set_euler(arm, "head", (0.03 * math.sin(phase * math.tau + 0.9), 0, 0))
        set_euler(arm, "tail", (0.08 * breath, 0, 0))
        set_euler(arm, "rider_spine", (0.03 * breath, 0, 0))
        move_bone_world(arm, "pelvis", (0.0, 0.0, 0.012 * breath))
        bpy.context.view_layer.update()
        solve_leg(arm, "L", Vector((0.16, 0.02, 0.08)), pole_y=-0.4, pitch=0.0)
        solve_leg(arm, "R", Vector((-0.16, -0.02, 0.08)), pole_y=-0.4, pitch=0.0)
        key_all(arm, 1 + i, bones)
    action.frame_start = 1
    action.frame_end = 1 + frames
    return action


def bake_gait_bird(arm, bones, clip, speed, run):
    action = new_action(arm, clip)
    stance = 0.36 if run else 0.60
    desired = 1.18 if run else 0.82
    frames = max(12, int(round((desired / (speed * stance)) * FPS)))
    stride = speed * stance * (frames / FPS)
    lift = 0.30 if run else 0.15
    length = leg_length(arm, "L")
    rest_hip = 1.00
    for i in range(frames + 1):
        phase = (i % frames) / frames
        reset_pose(arm)
        left, left_pitch = foot_target(phase, stride, stance, lift, 0.08, 0.16, run)
        right, right_pitch = foot_target((phase + 0.5) % 1.0, stride, stance, lift, 0.08, -0.16, run)
        left_stance = phase < stance
        right_stance = ((phase + 0.5) % 1.0) < stance
        step = (phase * 2.0) % 1.0
        hip = Vector((0.0, 0.0, rest_hip))
        limit = rest_hip + 0.25
        if left_stance:
            limit = min(limit, hip_limit(Vector((0.16, 0.0, hip.z)), left, length))
        if right_stance:
            limit = min(limit, hip_limit(Vector((-0.16, 0.0, hip.z)), right, length))
        bend = (0.026 if run else 0.022) + (0.028 if run else 0.032) * max(0.0, math.cos((step - 0.22) * math.tau))
        if run and not left_stance and not right_stance:
            hip.z = min(rest_hip + 0.04, limit + 0.05)
        else:
            hip.z = limit - bend
        move_bone_world(arm, "pelvis", (0.0, 0.0, hip.z - rest_hip))
        set_euler(arm, "chest", ((0.20 if run else 0.05), 0, 0.07 * math.sin(phase * math.tau)))
        set_euler(arm, "neck", (0.06 + (0.10 if run else 0.03) * math.sin(phase * math.tau), 0, 0))
        set_euler(arm, "tail", (-0.12 * math.sin(phase * math.tau), 0, 0.10 * math.sin(phase * math.tau)))
        set_euler(arm, "tail2", (-0.08 * math.sin(phase * math.tau - 0.6), 0, 0.14 * math.sin(phase * math.tau - 0.4)))
        set_euler(arm, "rider_spine", ((0.16 if run else 0.04) + 0.04 * math.sin(phase * math.tau), 0, 0))
        bpy.context.view_layer.update()
        solve_leg(arm, "L", left, pole_y=-0.45, pitch=left_pitch)
        solve_leg(arm, "R", right, pole_y=-0.45, pitch=right_pitch)
        set_euler(arm, "wing.L", (0, 0, 0.12 * max(0, math.sin(phase * math.tau))))
        set_euler(arm, "wing.R", (0, 0, -0.12 * max(0, -math.sin(phase * math.tau))))
        key_all(arm, 1 + i, bones)
    action.frame_start = 1
    action.frame_end = 1 + frames
    log(f"  {clip}: {frames} frames")
    return action


def bake_attack_bird(arm, bones):
    action = new_action(arm, "attack")
    frames = 16
    for i in range(frames + 1):
        t = i / frames
        reset_pose(arm)
        if t < 0.25:
            peck = -0.4 * (t / 0.25)
        elif t < 0.5:
            peck = -0.4 + 1.5 * ((t - 0.25) / 0.25)
        else:
            peck = 1.1 * (1 - (t - 0.5) / 0.5)
        strike = max(0.0, peck)
        set_euler(arm, "chest", (0.08 + 0.22 * strike, 0, 0))
        set_euler(arm, "rider_spine", (0.10 + 0.28 * strike, 0, 0))
        set_euler(arm, "wing.L", (0.15 * strike, 0, 0.35 * strike))
        set_euler(arm, "wing.R", (0.15 * strike, 0, -0.35 * strike))
        move_bone_world(arm, "pelvis", (0.0, -0.08 * strike, -0.05 * strike))
        bpy.context.view_layer.update()
        # Neck and head drive the beak forward and down through the strike.
        neck = arm.pose.bones["neck"]
        aim_bone(arm, "neck", neck.head + Vector((0.0, -0.28 - 0.22 * strike, 0.28 - 0.46 * strike)))
        head = arm.pose.bones["head"]
        aim_bone(arm, "head", head.head + Vector((0.0, -0.22 - 0.10 * strike, 0.04 - 0.22 * strike)))
        beak = arm.pose.bones["beak"]
        aim_bone(arm, "beak", beak.head + Vector((0.0, -0.36, -0.04 - 0.10 * strike)))
        key_all(arm, 1 + i, bones)
    action.frame_start = 1
    action.frame_end = 1 + frames
    return action


def bake_hit_bird(arm, bones):
    action = new_action(arm, "hit")
    frames = 12
    for i in range(frames + 1):
        t = i / frames
        k = math.sin(min(1.0, t / 0.3) * math.pi * 0.5) if t < 0.3 else max(0.0, 1 - (t - 0.3) / 0.7)
        reset_pose(arm)
        set_euler(arm, "neck", (-0.25 * k, 0, 0))
        set_euler(arm, "head", (-0.3 * k, 0, 0))
        set_euler(arm, "chest", (0.15 * k, 0, 0))
        set_euler(arm, "tail", (0.3 * k, 0, 0))
        set_euler(arm, "rider_spine", (-0.25 * k, 0, 0))
        move_bone_world(arm, "pelvis", (0.0, 0.03 * k, -0.04 * k))
        key_all(arm, 1 + i, bones)
    action.frame_start = 1
    action.frame_end = 1 + frames
    return action


def push_nla(arm, clips):
    ad = arm.animation_data_create()
    ad.action = None
    for track in ad.nla_tracks:
        track.mute = False
    while ad.nla_tracks:
        ad.nla_tracks.remove(ad.nla_tracks[0])
    for name, action in clips.items():
        track = ad.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, int(action.frame_start), action)
        strip.name = name
        if getattr(action, "slots", None) and hasattr(strip, "action_slot") and action.slots:
            strip.action_slot = action.slots[0]


def export_glb(arm, mesh, path):
    object_mode()
    arm.data.pose_position = "POSE"
    reset_pose(arm)
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_draco_mesh_compression_enable=False,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_nla_strips=True,
        export_force_sampling=True,
        export_anim_single_armature=True,
        export_skins=True,
        export_morph=False,
        export_materials="EXPORT",
        export_image_format="JPEG",
        export_jpeg_quality=84,
        export_texcoords=True,
        export_normals=True,
    )


def inspect(path):
    data = open(path, "rb").read()
    length = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + length])
    names = sorted(a.get("name") for a in gltf.get("animations", []))
    size = os.path.getsize(path)
    tris = 0
    for mesh in gltf.get("meshes", []):
        for prim in mesh["primitives"]:
            tris += gltf["accessors"][prim["indices"]]["count"] // 3
    log(f"  {os.path.basename(path)} {size} bytes, {tris} tris, anims={names}")
    needed = ["attack", "hit", "idle", "run", "walk"]
    if names != needed:
        raise SystemExit(f"animation names {names}")
    if size > 2 * 1024 * 1024:
        raise SystemExit("glb too large")
    if not gltf.get("images"):
        raise SystemExit("texture missing")
    return size, tris


def cloak_clearance(arm, mesh):
    if "cloak2" not in arm.pose.bones:
        return
    legs = {"thigh.L", "thigh.R", "shin.L", "shin.R", "foot.L", "foot.R"}
    cloak_idx = [i for i, v in enumerate(mesh.data.vertices) if any(mesh.vertex_groups[g.group].name in ("cloak", "cloak2") and g.weight > 0.4 for g in v.groups)]
    leg_idx = [i for i, v in enumerate(mesh.data.vertices) if any(mesh.vertex_groups[g.group].name in legs and g.weight > 0.4 for g in v.groups)]
    worst = 1e9
    for clip in ("walk", "run", "idle", "attack", "hit"):
        action = bpy.data.actions[clip]
        bind_action(arm, action)
        start, end = int(action.frame_start), int(action.frame_end)
        for frame in range(start, end):
            bpy.context.scene.frame_set(frame)
            bpy.context.view_layer.update()
            deps = bpy.context.evaluated_depsgraph_get()
            ev = mesh.evaluated_get(deps)
            verts = ev.data.vertices
            for ci in cloak_idx:
                cp = ev.matrix_world @ verts[ci].co
                for li in leg_idx:
                    lp = ev.matrix_world @ verts[li].co
                    worst = min(worst, (cp - lp).length)
    log(f"  cloak clearance {worst:.3f}m")
    if worst < 0.02:
        raise SystemExit(f"cloak clips the legs ({worst:.3f}m)")


def render_side(arm, name):
    os.makedirs(ART, exist_ok=True)
    scene = bpy.context.scene
    scene.render.resolution_x = 480
    scene.render.resolution_y = 640
    scene.render.film_transparent = False
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.62, 0.52, 0.38, 1)
    if "CastSun" not in bpy.data.objects:
        sun = bpy.data.lights.new("CastSun", "SUN")
        sun.energy = 3.5
        obj = bpy.data.objects.new("CastSun", sun)
        obj.rotation_euler = (0.9, 0.2, 0.5)
        scene.collection.objects.link(obj)
    cam_data = bpy.data.cameras.new("CastCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = {"bristle": 2.15, "strider": 3.3, "plainswalker": 2.9}.get(name, 2.7)
    cam = bpy.data.objects.new("CastCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    target_z = 1.05 if name != "bristle" else 0.72
    target_y = -0.35 if name == "strider" else 0.0
    views = {
        "side": Vector((3.6, target_y, target_z)),
        "threeq": Vector((2.3, target_y - 2.7, target_z + 0.15)),
        "back": Vector((0.0, 3.6, target_z + 0.2)),
    }
    for clip in ("walk", "run"):
        action = bpy.data.actions[clip]
        bind_action(arm, action)
        start = int(action.frame_start)
        end = int(action.frame_end)
        # Contact, down, passing, up.
        picks = [start + int((end - start) * f) for f in (0.0, 0.12, 0.25, 0.38)]
        for view, loc in (("side", views["side"]), ("threeq", views["threeq"])):
            cam.location = loc
            cam.rotation_euler = (Vector((0, target_y, target_z)) - loc).to_track_quat("-Z", "Y").to_euler()
            for n, frame in enumerate(picks):
                scene.frame_set(frame)
                scene.render.filepath = os.path.join(ART, f"{name}-{clip}-{view}-{n}.png")
                bpy.ops.render.render(write_still=True)
    for clip, frac in (("idle", 0.25), ("attack", 0.50), ("hit", 0.28)):
        action = bpy.data.actions[clip]
        bind_action(arm, action)
        start = int(action.frame_start)
        end = int(action.frame_end)
        scene.frame_set(start + int((end - start) * frac))
        if clip == "attack":
            cam.data.ortho_scale *= 1.25
        for view in ("side", "back"):
            cam.location = views[view]
            cam.rotation_euler = (Vector((0, target_y - (0.35 if clip == "attack" else 0.0), target_z)) - views[view]).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = os.path.join(ART, f"{name}-{clip}-{view}.png")
            bpy.ops.render.render(write_still=True)
        if clip == "attack":
            cam.data.ortho_scale /= 1.25
    log("  rendered", name)


def finish(name, arm, mesh, clips):
    push_nla(arm, clips)
    if name == "plainswalker":
        cloak_clearance(arm, mesh)
    if arm.animation_data:
        arm.animation_data.action = None
        for track in arm.animation_data.nla_tracks:
            track.mute = False
    blend = os.path.join(BLEND_DIR, f"{name}.blend")
    glb = os.path.join(MODEL_DIR, f"{name}.glb")
    bpy.ops.wm.save_as_mainfile(filepath=blend)
    export_glb(arm, mesh, glb)
    inspect(glb)
    if os.environ.get("CAST_RENDER"):
        render_side(arm, name)


def main():
    os.makedirs(BLEND_DIR, exist_ok=True)
    os.makedirs(MODEL_DIR, exist_ok=True)
    wanted = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    names = wanted or ["outrunner", "plainswalker", "bristle", "strider"]
    for name in names:
        log("build", name)
        if name == "strider":
            arm, mesh, clips, _ = build_strider()
        else:
            arm, mesh, clips, _ = build_human(name)
        finish(name, arm, mesh, clips)
    log("cast rebuilt")


if __name__ == "__main__":
    main()
