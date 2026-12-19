"""Original sculpted meshes and a packed stylized albedo for Dryreach characters.

Parts are lofted in bmesh (edge loops, smooth shading, sharp creases on armor),
weighted to the existing armature, and painted into one 1024 texture: a warm
height gradient, crevice AO, and material grain. Nothing here is imported art.
"""

from __future__ import annotations

import array
import math
import os

import bpy
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

CELLS = (
    "skin", "leather", "bone", "cloth", "wood", "horn", "quill",
    "scale", "belly", "metal", "hide", "dark", "eye", "catch",
)
CELL_INDEX = {name: i for i, name in enumerate(CELLS)}

ATLAS = None
IMAGE = None


def log(*args):
    print(*args, flush=True)


def clamp(v, a, b):
    return a if v < a else b if v > b else v


def noise(x, y, seed):
    n = (int(x) * 374761393 + int(y) * 668265263 + int(seed) * 1440662683) & 0xFFFFFFFF
    n = (n ^ (n >> 13)) * 1274126177 & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def frame_vectors(direction):
    direction = Vector(direction)
    if direction.length < 1e-6:
        direction = Vector((0, 0, 1))
    direction.normalize()
    ref = Vector((0, 1, 0)) if abs(direction.z) > 0.9 else Vector((0, 0, 1))
    side = direction.cross(ref)
    if side.length < 1e-6:
        side = Vector((1, 0, 0))
    side.normalize()
    up = direction.cross(side).normalized()
    return side, up, direction


class Atlas:
    def __init__(self, n=10):
        self.n = n
        self.used = [[False] * n for _ in range(n)]

    def alloc(self, w=1, h=1):
        w = min(self.n, max(1, int(w)))
        h = min(self.n, max(1, int(h)))
        for y in range(self.n - h + 1):
            for x in range(self.n - w + 1):
                if any(self.used[y + dy][x + dx] for dy in range(h) for dx in range(w)):
                    continue
                for dy in range(h):
                    for dx in range(w):
                        self.used[y + dy][x + dx] = True
                pad = 0.004
                cell = 1.0 / self.n
                return (x * cell + pad, y * cell + pad, (x + w) * cell - pad, (y + h) * cell - pad)
        raise RuntimeError(f"texture atlas is full ({w}x{h})")


def make_paint_material(name):
    """One linear-filtered albedo. The painter fills it after the meshes exist."""
    global ATLAS, IMAGE
    img = bpy.data.images.new(name + "_albedo", width=1024, height=1024, alpha=False)
    img.colorspace_settings.name = "sRGB"
    warm = array.array("f", [0.42, 0.24, 0.14, 1.0]) * (1024 * 1024)
    img.pixels.foreach_set(warm)
    img.pack()
    IMAGE = img
    ATLAS = Atlas(10)

    mat = bpy.data.materials.new(name + "_mat")
    mat.use_nodes = True
    mat.use_backface_culling = False
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Linear"
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.72
    if "Metallic" in bsdf.inputs:
        bsdf.inputs["Metallic"].default_value = 0.0
    for key in ("Specular IOR Level", "Specular"):
        if key in bsdf.inputs:
            try:
                bsdf.inputs[key].default_value = 0.26
            except Exception:
                pass
            break
    return mat


def orient(bm):
    if not bm.faces:
        return
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.normal_update()
    cent = Vector()
    for v in bm.verts:
        cent += v.co
    cent /= max(1, len(bm.verts))
    face = max(bm.faces, key=lambda f: (f.calc_center_median() - cent).length_squared)
    if face.normal.dot(face.calc_center_median() - cent) < 0:
        bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
        bm.normal_update()


def mark_sharp(bm):
    for edge in bm.edges:
        edge.smooth = edge.calc_face_angle(0.0) < math.radians(46)


def write_uvs(bm, rect):
    layer = bm.loops.layers.uv.new("UVMap")
    faces = list(bm.faces)
    cols = max(1, math.ceil(math.sqrt(len(faces))))
    rows = max(1, math.ceil(len(faces) / cols))
    u0, v0, u1, v1 = rect
    su = u1 - u0
    sv = v1 - v0
    for fi, face in enumerate(faces):
        c = fi % cols
        r = fi // cols
        du = 1.0 / cols
        dv = 1.0 / rows
        inset = 0.14
        au = (c + inset) * du
        av = (r + inset) * dv
        bu = (c + 1 - inset) * du
        bv = (r + 1 - inset) * dv
        loops = list(face.loops)
        m = len(loops)
        for i, loop in enumerate(loops):
            if m == 4:
                cu, cv = ((au, av), (bu, av), (bu, bv), (au, bv))[i]
            elif m == 3:
                cu, cv = ((au, av), (bu, av), ((au + bu) * 0.5, bv))[i]
            else:
                ang = (i / m) * math.tau
                cu = (au + bu) * 0.5 + math.cos(ang) * (bu - au) * 0.45
                cv = (av + bv) * 0.5 + math.sin(ang) * (bv - av) * 0.45
            loop[layer].uv = (u0 + cu * su, v0 + cv * sv)


def commit(name, bm, bone, cell, mat, slot=(1, 1)):
    orient(bm)
    mark_sharp(bm)
    write_uvs(bm, ATLAS.alloc(*slot))
    mesh = bpy.data.meshes.new(name + "_mesh")
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    mesh.materials.append(mat)
    obj["mat_id"] = CELL_INDEX.get(cell, 1)
    colors = mesh.color_attributes.new("Mat", "BYTE_COLOR", "CORNER")
    tone = (obj["mat_id"] / 20.0, 0.0, 0.0, 1.0)
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            colors.data[li].color = tone
    group = obj.vertex_groups.new(name=bone)
    if len(mesh.vertices):
        group.add(list(range(len(mesh.vertices))), 1.0, "REPLACE")
    return obj


def add_loft(name, points, radii, bone, cell, mat, parts, segs=8, slot=(1, 1), closed=False, cap=True):
    points = [Vector(p) for p in points]
    if len(points) < 2:
        return None
    bm = bmesh.new()
    side = None
    frames = []
    for i, point in enumerate(points):
        if closed:
            tangent = points[(i + 1) % len(points)] - points[(i - 1) % len(points)]
        elif i == 0:
            tangent = points[1] - points[0]
        elif i == len(points) - 1:
            tangent = points[-1] - points[-2]
        else:
            tangent = points[i + 1] - points[i - 1]
        tangent = Vector(tangent)
        if tangent.length < 1e-6:
            tangent = Vector((0, 0, 1))
        tangent.normalize()
        if side is None:
            side, up, _ = frame_vectors(tangent)
        else:
            side = side - tangent * side.dot(tangent)
            if side.length < 1e-5:
                side, up, _ = frame_vectors(tangent)
            else:
                side.normalize()
                up = tangent.cross(side).normalized()
        frames.append((side.copy(), up.copy()))
    rings = []
    for point, (rx, ry), (side, up) in zip(points, radii, frames):
        ring = []
        for s in range(segs):
            ang = (s / segs) * math.tau
            ring.append(bm.verts.new(point + side * (math.cos(ang) * rx) + up * (math.sin(ang) * ry)))
        rings.append(ring)
    n = len(rings)
    steps = n if closed else n - 1
    for j in range(steps):
        j2 = (j + 1) % n
        for i in range(segs):
            i2 = (i + 1) % segs
            bm.faces.new((rings[j][i], rings[j][i2], rings[j2][i2], rings[j2][i]))
    if cap and not closed:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    obj = commit(name, bm, bone, cell, mat, slot)
    parts.append(obj)
    return obj


def bone_ends(arm, name):
    bone = arm.data.bones[name]
    return bone.head_local.copy(), bone.tail_local.copy()


def add_sphere(name, center, radius, bone, cell, mat, parts, scale=(1, 1, 1), u=10, v=8, slot=(1, 1)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0)
    bm.transform(Matrix.Translation(Vector(center)) @ Matrix.Diagonal(Vector((
        radius * scale[0], radius * scale[1], radius * scale[2], 1.0,
    ))))
    obj = commit(name, bm, bone, cell, mat, slot)
    parts.append(obj)
    return obj


def add_profile_bone(arm, bone, samples, radius, cell, mat, parts, segs=10, slot=(1, 1)):
    a, b = bone_ends(arm, bone)
    delta = b - a
    points = []
    radii = []
    for t, mx, my in samples:
        points.append(a + delta * t)
        radii.append((radius * mx, radius * my))
    return add_loft(bone + "_body", points, radii, bone, cell, mat, parts, segs=segs, slot=slot)


def sculpt_head(bm, center, radius, style):
    eyes = []
    for sx in (-1.0, 1.0):
        eyes.append(center + Vector((sx * radius * 0.34, -radius * 0.48, radius * 0.05)))
    bm.verts.ensure_lookup_table()
    for v in bm.verts:
        d = v.co - center
        dist = max(1e-6, d.length)
        n = d / dist
        front = max(0.0, -n.y)
        up = n.z
        side = abs(n.x)
        if up > 0.25:
            v.co += Vector((0, 0.02, 0.06 if style != "tusker" else 0.02)) * radius * up
        brow = 0.18 if style == "tusker" else 0.13
        if 0.02 < up < 0.46 and front > 0.35:
            v.co += Vector((0, -1, 0.25)) * radius * brow * front
        if side > 0.32 and -0.08 < up < 0.38:
            v.co.x += math.copysign(radius * 0.07, n.x)
        jaw = 0.16 if style == "horned" else 0.1
        if -0.5 < up < 0.05 and front > 0.2:
            v.co += Vector((0, -1, -0.05)) * radius * jaw * front
            v.co.x *= 1.0 + 0.07 * front
        if style == "horned" and up < 0.15 and front > 0.45:
            v.co += Vector((0, -1, -0.08)) * radius * 0.2
        if style == "tusker" and up < 0.05 and front > 0.35:
            v.co += Vector((0, -1, -0.12)) * radius * 0.16
        if style == "hunter" and -0.08 < up < 0.28 and front > 0.45:
            v.co += Vector((0, -1, -0.05)) * radius * 0.2 * front
        if style == "hunter" and 0.15 < up < 0.5 and front > 0.4:
            v.co += Vector((0, -1, 0.15)) * radius * 0.16 * front
        if up < -0.45:
            v.co += Vector((0, 0.05, -0.05)) * radius
        for eye in eyes:
            gap = (v.co - eye).length
            reach = radius * 0.3
            if gap < reach:
                inward = (center - v.co).normalized()
                v.co += inward * (1.0 - gap / reach) * radius * 0.08


def add_head(arm, p, mat, parts, style):
    center = Vector((0.0, -0.04, (p["head_z"] + p["head_top"]) * 0.5))
    radius = p["head_r"]
    # A broad skull. The rig's head_scale pinches the face into a peg.
    scale = (1.08, 0.94, 0.96) if style == "hunter" else p.get("head_scale", (1.0, 1.0, 1.05))
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=18, v_segments=14, radius=1.0)
    bm.transform(Matrix.Translation(center) @ Matrix.Diagonal(Vector((
        radius * scale[0], radius * scale[1], radius * scale[2], 1.0,
    ))))
    sculpt_head(bm, center, radius, style)
    parts.append(commit("head", bm, "head", "skin", mat, (3, 3)))
    front_y = center.y - radius * scale[1]
    for sx in (-1.0, 1.0):
        eye = Vector((
            center.x + sx * radius * 0.36,
            front_y - radius * 0.08,
            center.z - radius * 0.04,
        ))
        add_sphere(f"eye_{int(sx)}", eye, radius * 0.26, "head", "eye", mat, parts, u=10, v=8, slot=(1, 1))
        add_sphere(
            f"catch_{int(sx)}",
            eye + Vector((sx * 0.01, -radius * 0.16, radius * 0.08)),
            radius * 0.07,
            "head",
            "catch",
            mat,
            parts,
            u=6,
            v=4,
            slot=(1, 1),
        )
        add_sphere(
            f"ear_{int(sx)}",
            center + Vector((sx * radius * 1.15, -radius * 0.05, 0.0)),
            radius * 0.32,
            "head",
            "skin",
            mat,
            parts,
            scale=(0.42, 0.5, 1.1),
            u=8,
            v=6,
        )
    brow_z = center.z + radius * 0.28
    brow_y = front_y - radius * 0.06
    pts = []
    rads = []
    for i in range(6):
        t = i / 5.0
        x = (t - 0.5) * radius * 1.45
        pts.append(Vector((x, brow_y - abs(t - 0.5) * radius * 0.08, brow_z)))
        rads.append((radius * 0.18, radius * 0.08))
    add_loft("brow", pts, rads, "head", "hide", mat, parts, segs=6, slot=(1, 1))
    nose_tip = Vector((center.x, front_y - radius * 0.42, center.z - radius * 0.02))
    nose_bridge = Vector((center.x, front_y - radius * 0.12, center.z + radius * 0.2))
    add_loft(
        "nose",
        [nose_bridge, (nose_bridge + nose_tip) * 0.5 + Vector((0, -radius * 0.04, 0)), nose_tip],
        [(radius * 0.1, radius * 0.06), (radius * 0.12, radius * 0.07), (radius * 0.07, radius * 0.05)],
        "head",
        "skin",
        mat,
        parts,
        segs=6,
    )
    crest = []
    crest_r = []
    for i in range(5):
        t = i / 4.0
        crest.append(Vector((0, center.y + (t - 0.2) * radius * 0.7, center.z + radius * 0.92)))
        crest_r.append((0.018 * (1.2 - t * 0.4), radius * 0.16 * (1 - t * 0.35)))
    add_loft("crest", crest, crest_r, "head", "hide", mat, parts, segs=5)
    return center


def add_humanoid(arm, p, mat, parts, style="hunter"):
    """Organic torso and limbs on the humanoid bones. Gear is added by the caller."""
    skin = "skin"
    leather = "leather"
    add_head(arm, p, mat, parts, style)
    hip = p["hip_z"]
    spine = p["spine_z"]
    chest = p["chest_z"]
    neck = p["neck_z"]
    torso = p["torso_r"]
    hx = p["hip_x"]
    # Pelvis, waist, chest. Overlap the joints so a bend does not open a hole.
    add_loft(
        "pelvis",
        [
            (0, 0.01, hip - 0.06),
            (0, 0.0, (hip + spine) * 0.5),
            (0, -0.01, spine + 0.02),
        ],
        [
            (hx * 1.55, torso * 0.95),
            (hx * 1.85, torso * 1.12),
            (hx * 1.25, torso * 0.82),
        ],
        "hips",
        leather,
        mat,
        parts,
        segs=12,
        slot=(2, 2),
    )
    add_loft(
        "abdomen",
        [
            (0, -0.01, spine - 0.02),
            (0, -0.03, (spine + chest) * 0.5),
            (0, -0.02, chest + 0.02),
        ],
        [
            (hx * 1.2, torso * 0.78),
            (torso * 1.15, torso * 0.9),
            (torso * 1.45, torso * 1.05),
        ],
        "spine",
        skin,
        mat,
        parts,
        segs=12,
        slot=(2, 1),
    )
    add_loft(
        "chest",
        [
            (0, -0.02, chest - 0.02),
            (0, -0.045, (chest + neck) * 0.48),
            (0, -0.03, (chest + neck) * 0.72),
            (0, -0.01, neck - 0.02),
        ],
        [
            (p["shoulder_x"] * 0.72, torso * 1.05),
            (p["shoulder_x"] * 0.92, torso * 1.22),
            (p["shoulder_x"] * 0.78, torso * 1.05),
            (p["neck_r"] * 1.8, p["neck_r"] * 1.5),
        ],
        "chest",
        leather,
        mat,
        parts,
        segs=12,
        slot=(2, 2),
    )
    add_profile_bone(
        arm, "neck",
        [(-0.05, 1.15, 1.1), (0.35, 1.0, 0.95), (0.75, 0.9, 0.86), (1.08, 0.82, 0.78)],
        p["neck_r"], skin, mat, parts, segs=8, slot=(1, 1),
    )
    limb = {
        "thigh": [(-0.06, 1.2, 1.08), (0.16, 1.38, 1.16), (0.48, 1.05, 0.95), (0.8, 0.78, 0.72), (1.06, 0.7, 0.66)],
        "shin": [(-0.05, 1.08, 1.02), (0.22, 0.95, 0.9), (0.55, 0.72, 0.66), (1.05, 0.6, 0.56)],
        "upper_arm": [(-0.08, 1.45, 1.25), (0.18, 1.18, 1.05), (0.55, 0.9, 0.84), (1.06, 0.74, 0.7)],
        "lower_arm": [(-0.06, 1.02, 0.95), (0.3, 0.88, 0.8), (0.7, 0.72, 0.66), (1.05, 0.6, 0.55)],
    }
    rad = {"thigh": p["thigh_r"], "shin": p["shin_r"], "upper_arm": p["arm_r"], "lower_arm": p["arm_r"] * 0.86}
    for side in ("L", "R"):
        add_profile_bone(arm, f"shoulder.{side}", [(0.0, 1.3, 1.1), (0.55, 1.15, 1.0), (1.05, 1.0, 0.9)], torso * 0.55, leather, mat, parts, segs=8)
        add_sphere(
            f"delt_{side}",
            bone_ends(arm, f"shoulder.{side}")[1],
            p["arm_r"] * 1.55,
            f"shoulder.{side}",
            skin,
            mat,
            parts,
            scale=(1.25, 0.95, 1.15),
            u=8,
            v=6,
        )
        add_profile_bone(arm, f"upper_arm.{side}", limb["upper_arm"], rad["upper_arm"], skin, mat, parts, segs=10)
        add_sphere(f"elbow_{side}", bone_ends(arm, f"lower_arm.{side}")[0], p["arm_r"] * 0.95, f"upper_arm.{side}", skin, mat, parts, u=8, v=6)
        add_profile_bone(arm, f"lower_arm.{side}", limb["lower_arm"], rad["lower_arm"], skin, mat, parts, segs=10)
        a, b = bone_ends(arm, f"hand.{side}")
        add_loft(
            f"hand_{side}",
            [a, a.lerp(b, 0.45), b],
            [(p["arm_r"] * 0.7, p["arm_r"] * 0.42), (p["arm_r"] * 0.62, p["arm_r"] * 0.32), (p["arm_r"] * 0.4, p["arm_r"] * 0.22)],
            f"hand.{side}",
            skin,
            mat,
            parts,
            segs=7,
        )
        thumb = a + Vector((0.03 if side == "L" else -0.03, -0.02, -0.02))
        add_sphere(f"thumb_{side}", thumb, p["arm_r"] * 0.38, f"hand.{side}", skin, mat, parts, u=6, v=4)
        add_profile_bone(arm, f"thigh.{side}", limb["thigh"], rad["thigh"], skin, mat, parts, segs=10)
        add_sphere(f"knee_{side}", bone_ends(arm, f"shin.{side}")[0], p["shin_r"] * 1.15, f"thigh.{side}", skin, mat, parts, scale=(1.05, 1.1, 1.0), u=8, v=6)
        add_profile_bone(arm, f"shin.{side}", limb["shin"], rad["shin"], skin, mat, parts, segs=10)
        fa, fb = bone_ends(arm, f"foot.{side}")
        forward = fb - fa
        add_loft(
            f"boot_{side}",
            [fa + Vector((0, 0, 0.02)), fa + forward * 0.18 + Vector((0, 0, -0.03)), fa + forward * 0.62 + Vector((0, 0, -0.045)), fa + forward * 0.98 + Vector((0, 0, -0.03))],
            [(p["shin_r"] * 0.85, 0.05), (p["shin_r"] * 0.95, 0.045), (p["shin_r"] * 0.8, 0.04), (p["shin_r"] * 0.55, 0.032)],
            f"foot.{side}",
            leather,
            mat,
            parts,
            segs=8,
        )


def add_band(name, a, b, width, thickness, bone, cell, mat, parts):
    """A straight leather strap. A loft twists when the strap is diagonal."""
    a, b = Vector(a), Vector(b)
    direction = b - a
    length = direction.length
    if length < 1e-4:
        return None
    direction = direction.normalized()
    side = direction.cross(Vector((0, 0, 1)))
    if side.length < 0.25:
        side = direction.cross(Vector((1, 0, 0)))
    side.normalize()
    up = side.cross(direction).normalized()
    if up.y > 0:
        up.negate()
        side.negate()
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    try:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.06, segments=1, affect="EDGES")
    except Exception:
        pass
    rot = Matrix((
        (side.x, up.x, direction.x),
        (side.y, up.y, direction.y),
        (side.z, up.z, direction.z),
    )).to_4x4()
    scale = Matrix.Diagonal(Vector((width, thickness, length, 1.0)))
    bm.transform(Matrix.Translation((a + b) * 0.5) @ rot @ scale)
    obj = commit(name, bm, bone, cell, mat, (1, 1))
    parts.append(obj)
    return obj


def add_cuff(arm, bone, t0, t1, radius, cell, mat, parts, name):
    a, b = bone_ends(arm, bone)
    delta = b - a
    add_loft(
        name,
        [a + delta * t0, a + delta * ((t0 + t1) * 0.5), a + delta * t1],
        [(radius, radius * 0.92), (radius * 1.05, radius * 0.95), (radius * 0.96, radius * 0.88)],
        bone,
        cell,
        mat,
        parts,
        segs=8,
    )


def add_hunter(arm, p, mat, parts):
    add_humanoid(arm, p, mat, parts, "hunter")
    # Crimson headwrap: a cloth ring at brow height with two tails down the
    # back, so the head reads as a head — not a peg — from every angle.
    head_c = Vector((0, -0.04, (p["head_z"] + p["head_top"]) * 0.5))
    wrap_pts = [pt + Vector((0, -0.04, 0)) for pt in ring_points(p["head_r"] * 1.07, p["head_r"] * 0.99, head_c.z + p["head_r"] * 0.05, 14)]
    add_loft(
        "headwrap",
        wrap_pts,
        [(0.03, 0.026)] * 14,
        "head",
        "cloth",
        mat,
        parts,
        segs=6,
        closed=True,
        cap=False,
    )
    for sx in (-0.03, 0.035):
        add_loft(
            f"wrap_tail_{int(sx * 100)}",
            [
                Vector((sx, 0.09, head_c.z + p["head_r"] * 0.22)),
                Vector((sx * 1.4, 0.13, head_c.z - p["head_r"] * 0.3)),
                Vector((sx * 1.6, 0.15, head_c.z - p["head_r"] * 0.75)),
            ],
            [(0.02, 0.008), (0.017, 0.007), (0.012, 0.005)],
            "head",
            "cloth",
            mat,
            parts,
            segs=5,
        )
    # Asymmetric pauldron on the left, a smaller cap on the right.
    for side, scale, cell in (("L", 1.0, "hide"), ("R", 0.62, "leather")):
        center = bone_ends(arm, f"shoulder.{side}")[1]
        add_sphere(
            f"pauldron_{side}",
            center + Vector((0.02 if side == "L" else -0.02, -0.02, 0.03)),
            p["arm_r"] * 2.1 * scale,
            f"shoulder.{side}",
            cell,
            mat,
            parts,
            scale=(1.45, 0.85, 1.05),
            u=10,
            v=8,
        )
    left = bone_ends(arm, "shoulder.L")[1]
    add_loft(
        "spike_a",
        [left + Vector((0.02, -0.02, 0.04)), left + Vector((0.1, -0.04, 0.2))],
        [(0.035, 0.028), (0.008, 0.008)],
        "shoulder.L",
        "bone",
        mat,
        parts,
        segs=5,
    )
    add_loft(
        "spike_b",
        [left + Vector((0.06, 0.02, 0.02)), left + Vector((0.18, 0.02, 0.1))],
        [(0.028, 0.022), (0.006, 0.006)],
        "shoulder.L",
        "bone",
        mat,
        parts,
        segs=5,
    )
    # Crossing harness and a chest band, sitting just in front of the torso.
    band = [
        (Vector((p["shoulder_x"] * 0.7, -torso_front(p), p["shoulder_z"] - 0.04)), Vector((-p["hip_x"] * 1.3, -torso_front(p), p["hip_z"] + 0.04))),
        (Vector((-p["shoulder_x"] * 0.7, -torso_front(p), p["shoulder_z"] - 0.04)), Vector((p["hip_x"] * 1.3, -torso_front(p), p["hip_z"] + 0.04))),
        (Vector((-p["shoulder_x"] * 0.85, -torso_front(p) - 0.01, p["chest_z"] + 0.06)), Vector((p["shoulder_x"] * 0.85, -torso_front(p) - 0.01, p["chest_z"] + 0.06))),
    ]
    for i, (a, b) in enumerate(band):
        add_band(f"strap_{i}", a, b, 0.045, 0.016, "chest", "leather", mat, parts)
    add_cuff(arm, "lower_arm.L", 0.35, 0.82, p["arm_r"] * 1.15, "leather", mat, parts, "bracer_L")
    add_cuff(arm, "lower_arm.R", 0.35, 0.82, p["arm_r"] * 1.15, "leather", mat, parts, "bracer_R")
    add_cuff(arm, "shin.L", 0.18, 0.78, p["shin_r"] * 1.2, "bone", mat, parts, "guard_L")
    add_cuff(arm, "shin.R", 0.18, 0.78, p["shin_r"] * 1.2, "bone", mat, parts, "guard_R")
    add_loft(
        "belt",
        ring_points(p["hip_x"] * 1.7, p["torso_r"] * 0.95, p["hip_z"] + 0.02, 14),
        [(0.02, 0.016)] * 14,
        "hips",
        "leather",
        mat,
        parts,
        segs=6,
        closed=True,
        cap=False,
    )
    buckle = Vector((0, -p["torso_r"] * 0.95, p["hip_z"] + 0.02))
    add_sphere("buckle", buckle, 0.04, "hips", "bone", mat, parts, scale=(1.3, 0.45, 1.1), u=8, v=6)
    for i, x in enumerate((-0.08, 0.0, 0.09)):
        origin = Vector((x, -p["torso_r"] * 0.7, p["hip_z"] - 0.02))
        add_loft(
            f"trophy_{i}",
            [origin, origin + Vector((0, -0.02, -0.07 - i * 0.01))],
            [(0.018, 0.014), (0.006, 0.005)],
            "hips",
            "bone",
            mat,
            parts,
            segs=5,
        )
    for sx in (-1.0, 1.0):
        add_flap(f"flap_{int(sx)}", Vector((sx * 0.06, -0.06, p["hip_z"] - 0.02)), "hips", "cloth", mat, parts)
    # Braided crest down the back of the head.
    crown = Vector((0, 0.0, p["head_top"] - 0.04))
    for i, x in enumerate((-0.035, 0.0, 0.04)):
        pts = []
        rads = []
        for s in range(6):
            t = s / 5.0
            pts.append(Vector((x * (1 + t), 0.02 + t * 0.16, crown.z - t * 0.36)))
            rads.append((0.018 * (1 - t * 0.45), 0.016 * (1 - t * 0.4)))
        add_loft(f"braid_{i}", pts, rads, "head", "dark", mat, parts, segs=6)
    # Beads on a neck cord.
    cord_z = p["neck_z"] - 0.02
    add_loft(
        "cord",
        [Vector((-0.06, -0.06, cord_z)), Vector((0, -0.08, cord_z - 0.02)), Vector((0.06, -0.06, cord_z))],
        [(0.012, 0.01), (0.012, 0.01), (0.012, 0.01)],
        "neck",
        "leather",
        mat,
        parts,
        segs=5,
    )
    for i, x in enumerate((-0.03, 0.03)):
        add_sphere(f"bead_{i}", Vector((x, -0.075, cord_z - 0.015)), 0.02, "neck", "bone", mat, parts, u=6, v=4)
    add_spear(arm, mat, parts)


def torso_front(p):
    return p["torso_r"] + 0.02


def ring_points(rx, ry, z, n):
    pts = []
    for i in range(n):
        ang = (i / n) * math.tau
        pts.append(Vector((math.cos(ang) * rx, math.sin(ang) * ry, z)))
    return pts


def add_flap(name, origin, bone, cell, mat, parts, width=0.09, length=0.26):
    bm = bmesh.new()
    xs, zs = 4, 6
    grid = []
    for j in range(zs):
        v = j / (zs - 1)
        row = []
        for i in range(xs):
            u = i / (xs - 1)
            x = origin.x + (u - 0.5) * width
            y = origin.y - 0.015 - math.sin(v * math.pi) * 0.03
            z = origin.z - v * length
            row.append(bm.verts.new((x, y, z)))
        grid.append(row)
    for j in range(zs - 1):
        for i in range(xs - 1):
            bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
    extruded = bmesh.ops.extrude_face_region(bm, geom=list(bm.faces))
    verts = [e for e in extruded["geom"] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=verts, vec=Vector((0, 0.012, 0)))
    obj = commit(name, bm, bone, cell, mat, (1, 1))
    parts.append(obj)
    return obj


def add_spear(arm, mat, parts):
    a, b = bone_ends(arm, "spear")
    delta = b - a
    length = delta.length
    direction = delta / length
    add_loft(
        "spear_shaft",
        [a + direction * 0.02, a + direction * (length * 0.55), b - direction * 0.16],
        [(0.02, 0.018), (0.017, 0.016), (0.015, 0.014)],
        "spear",
        "wood",
        mat,
        parts,
        segs=8,
        slot=(1, 2),
    )
    for i, t in enumerate((0.22, 0.4, 0.58)):
        center = a + direction * (length * t)
        add_loft(
            f"wrap_{i}",
            [center - direction * 0.03, center, center + direction * 0.03],
            [(0.028, 0.026), (0.03, 0.028), (0.028, 0.026)],
            "spear",
            "leather",
            mat,
            parts,
            segs=7,
        )
    add_leaf("spear_blade", b - direction * 0.04, direction, 0.3, 0.07, "spear", "metal", mat, parts)


def add_leaf(name, origin, direction, length, width, bone, cell, mat, parts):
    direction = Vector(direction).normalized()
    side, up, _ = frame_vectors(direction)
    bm = bmesh.new()
    steps = 7
    spine = []
    left = []
    right = []
    for i in range(steps):
        t = i / (steps - 1)
        center = Vector(origin) + direction * (length * t)
        w = math.sin(t * math.pi) ** 0.75 * width
        spine.append(bm.verts.new(center))
        left.append(bm.verts.new(center + side * w))
        right.append(bm.verts.new(center - side * w))
    for i in range(steps - 1):
        bm.faces.new((spine[i], left[i], left[i + 1], spine[i + 1]))
        bm.faces.new((spine[i], spine[i + 1], right[i + 1], right[i]))
    extruded = bmesh.ops.extrude_face_region(bm, geom=list(bm.faces))
    verts = [e for e in extruded["geom"] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=verts, vec=up * 0.012)
    obj = commit(name, bm, bone, cell, mat, (1, 2))
    parts.append(obj)
    return obj


def add_horn(name, sx, origin, bone, mat, parts):
    pts = []
    rads = []
    for i in range(8):
        t = i / 7.0
        ang = 0.3 + t * 1.25
        pts.append(Vector((
            origin.x + sx * (0.04 + math.sin(ang) * 0.55),
            origin.y + t * 0.1,
            origin.z + t * 0.46 + math.cos(ang) * 0.04,
        )))
        radius = 0.07 * (1.0 - t * 0.62)
        if i % 2 == 0:
            radius *= 1.18
        rads.append((radius, radius * 0.78))
    add_loft(name, pts, rads, bone, "horn", mat, parts, segs=8, slot=(1, 2))


def add_cloak(p, mat, parts):
    bm = bmesh.new()
    cols, rows = 10, 12
    top = p["neck_z"] - 0.02
    grid = []
    for j in range(rows):
        v = j / (rows - 1)
        row = []
        for i in range(cols):
            u = i / (cols - 1)
            x = (u - 0.5) * (0.95 + v * 0.55)
            x += math.sin(u * math.pi * 3.0) * 0.025 * (0.4 + v)
            y = 0.16 + v * 0.42 + math.sin(u * math.pi) * 0.04
            z = top - v * 1.35
            row.append(bm.verts.new((x, y, z)))
        grid.append(row)
    for j in range(rows - 1):
        for i in range(cols - 1):
            bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
    extruded = bmesh.ops.extrude_face_region(bm, geom=list(bm.faces))
    verts = [e for e in extruded["geom"] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=verts, vec=Vector((0, 0.02, 0)))
    obj = commit("cloak", bm, "cloak", "hide", mat, (2, 2))
    parts.append(obj)


def add_highland(arm, p, mat, parts):
    add_humanoid(arm, p, mat, parts, "horned")
    add_horn("horn_L", 1.0, Vector((0.08, -0.02, p["head_top"] - 0.16)), "horn.L", mat, parts)
    add_horn("horn_R", -1.0, Vector((-0.08, -0.02, p["head_top"] - 0.16)), "horn.R", mat, parts)
    for side, sx in (("L", 1.0), ("R", -1.0)):
        center = bone_ends(arm, f"shoulder.{side}")[1]
        add_sphere(
            f"mantle_{side}",
            center + Vector((sx * 0.04, 0.04, 0.04)),
            p["arm_r"] * 2.4,
            f"shoulder.{side}",
            "hide",
            mat,
            parts,
            scale=(1.5, 0.9, 0.85),
            u=10,
            v=8,
        )
        for i in range(4):
            t = i / 3.0
            add_loft(
                f"fur_{side}_{i}",
                [center + Vector((sx * 0.02, 0.06, 0.02)), center + Vector((sx * (0.12 + t * 0.08), 0.14, 0.08 + t * 0.04))],
                [(0.04, 0.03), (0.012, 0.01)],
                f"shoulder.{side}",
                "hide",
                mat,
                parts,
                segs=5,
            )
        add_cuff(arm, f"lower_arm.{side}", 0.42, 0.88, p["arm_r"] * 1.25, "leather", mat, parts, f"bracer_{side}")
        a, b = bone_ends(arm, f"lower_arm.{side}")
        for s in range(3):
            stud = a.lerp(b, 0.5 + s * 0.12)
            add_sphere(f"stud_{side}_{s}", stud + Vector((sx * 0.04, -0.03, 0)), 0.018, f"lower_arm.{side}", "metal", mat, parts, u=5, v=4)
    add_loft(
        "belt",
        ring_points(p["hip_x"] * 1.85, p["torso_r"] * 1.05, p["hip_z"] + 0.02, 16),
        [(0.028, 0.02)] * 16,
        "hips",
        "leather",
        mat,
        parts,
        segs=6,
        closed=True,
        cap=False,
    )
    add_sphere(
        "totem",
        Vector((0, -p["torso_r"] - 0.02, p["hip_z"] + 0.02)),
        0.07,
        "hips",
        "bone",
        mat,
        parts,
        scale=(1.1, 0.45, 1.35),
        u=8,
        v=6,
    )
    add_cloak(p, mat, parts)


def add_brawler(arm, p, mat, parts):
    add_humanoid(arm, p, mat, parts, "tusker")
    # Two tusks from the snout.
    front = Vector((0.0, -p["head_r"] * 0.85, p["head_z"] + 0.02))
    for i, sx in enumerate((-1.0, 1.0)):
        add_loft(
            f"tusk_{i}",
            [front + Vector((sx * 0.03, 0, -0.01)), front + Vector((sx * 0.05, -0.06, -0.08))],
            [(0.018, 0.014), (0.006, 0.005)],
            "head",
            "bone",
            mat,
            parts,
            segs=5,
        )
    # A patched hide vest over the chest.
    add_sphere(
        "vest",
        Vector((0, -p["torso_r"] * 0.55, (p["chest_z"] + p["spine_z"]) * 0.5)),
        p["torso_r"] * 0.85,
        "chest",
        "leather",
        mat,
        parts,
        scale=(1.35, 0.45, 1.05),
        u=10,
        v=8,
    )
    add_loft(
        "belt",
        ring_points(p["hip_x"] * 1.7, p["torso_r"] * 0.95, p["hip_z"] + 0.01, 12),
        [(0.022, 0.016)] * 12,
        "hips",
        "leather",
        mat,
        parts,
        segs=6,
        closed=True,
        cap=False,
    )
    for i, ang in enumerate((0.4, 1.2, 2.2, 4.0, 5.1)):
        add_loft(
            f"spike_{i}",
            [
                Vector((math.cos(ang) * p["hip_x"] * 1.5, math.sin(ang) * p["torso_r"] * 0.8, p["hip_z"])),
                Vector((math.cos(ang) * p["hip_x"] * 2.3, math.sin(ang) * p["torso_r"] * 1.35, p["hip_z"] + 0.04)),
            ],
            [(0.016, 0.012), (0.004, 0.004)],
            "hips",
            "bone",
            mat,
            parts,
            segs=4,
        )
    for i in range(14):
        t = i / 13.0
        side = -1 if i % 2 == 0 else 1
        origin = Vector((
            side * (0.02 + (i % 3) * 0.025),
            0.08 + t * 0.06,
            p["hip_z"] + 0.05 + t * (p["head_z"] - p["hip_z"] - 0.05),
        ))
        length = 0.12 + (0.14 if 4 <= i <= 9 else 0.0) + (i % 4) * 0.015
        lift = 0.55 + (0.35 if i % 3 == 0 else 0.0)
        add_loft(
            f"quill_{i}",
            [origin, origin + Vector((side * 0.04, 0.35, lift)) * length],
            [(0.022, 0.016), (0.004, 0.004)],
            "quill",
            "quill",
            mat,
            parts,
            segs=5,
        )
    hand_head, hand_tail = bone_ends(arm, "hand.R")
    club_dir = Vector((0.08, -1.0, -0.2)).normalized()
    handle_end = hand_tail + club_dir * 0.42
    add_loft(
        "club",
        [hand_tail, hand_tail + club_dir * 0.18, handle_end, handle_end + club_dir * 0.1],
        [(0.028, 0.024), (0.04, 0.034), (0.09, 0.08), (0.05, 0.045)],
        "hand.R",
        "wood",
        mat,
        parts,
        segs=8,
        slot=(1, 2),
    )
    for i in range(4):
        ang = i / 4.0 * math.tau
        stud = handle_end + club_dir * 0.06 + Vector((math.cos(ang) * 0.07, 0, math.sin(ang) * 0.06))
        add_sphere(f"club_stud_{i}", stud, 0.016, "hand.R", "bone", mat, parts, u=5, v=4)


def join_tagged(parts):
    parts = [p for p in parts if p is not None]
    if not parts:
        raise RuntimeError("no mesh parts")
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    base = parts[0]
    mats = [int(base.get("mat_id", 1))] * len(base.data.polygons)
    for obj in parts[1:]:
        mid = int(obj.get("mat_id", 1))
        count = len(obj.data.polygons)
        bpy.ops.object.select_all(action="DESELECT")
        base.select_set(True)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = base
        bpy.ops.object.join()
        base = bpy.context.view_layer.objects.active
        mats.extend([mid] * count)
    base.name = "Body"
    mesh = base.data
    if len(mats) != len(mesh.polygons):
        log(f"  mat ids {len(mats)} vs faces {len(mesh.polygons)}")
        if len(mats) < len(mesh.polygons):
            mats.extend([1] * (len(mesh.polygons) - len(mats)))
        else:
            mats = mats[: len(mesh.polygons)]
    mesh["mat_ids"] = mats
    root = base.vertex_groups.get("root")
    if root is None:
        root = base.vertex_groups.new(name="root")
    missing = [v.index for v in mesh.vertices if len(v.groups) == 0]
    if missing:
        root.add(missing, 1.0, "REPLACE")
    return base


def smooth_joints(obj, arm):
    """Blend a vertex onto the parent or child bone only when it sits on the joint."""
    mesh = obj.data
    bones = {b.name: b for b in arm.data.bones}
    children = {}
    for bone in bones.values():
        if bone.parent:
            children.setdefault(bone.parent.name, []).append(bone.name)
    groups = {g.name: g for g in obj.vertex_groups}
    index_name = {g.index: g.name for g in obj.vertex_groups}
    planned = []
    for vert in mesh.vertices:
        if not vert.groups:
            planned.append([("root", 1.0)])
            continue
        best = max(vert.groups, key=lambda g: g.weight)
        name = index_name.get(best.group, "root")
        bone = bones.get(name)
        if bone is None:
            planned.append([(name, 1.0)])
            continue
        head = bone.head_local
        tail = bone.tail_local
        length = max(0.05, (tail - head).length)
        radius = min(0.1, max(0.05, length * 0.18))
        weights = {name: 1.0}
        d_head = (vert.co - head).length
        d_tail = (vert.co - tail).length
        other = None
        other_t = 0.0
        if bone.parent and d_head < radius:
            other = bone.parent.name
            other_t = (1.0 - d_head / radius) ** 1.5
        kids = children.get(name, [])
        if kids and d_tail < radius:
            child = min(kids, key=lambda cn: (vert.co - bones[cn].head_local).length)
            t = (1.0 - d_tail / radius) ** 1.5
            if t > other_t:
                other = child
                other_t = t
        if other and other_t > 0:
            share = 0.42 * other_t
            weights[name] = 1.0 - share
            weights[other] = share
        planned.append(list(weights.items()))
    everyone = list(range(len(mesh.vertices)))
    for group in obj.vertex_groups:
        group.remove(everyone)
    for vert, pairs in zip(mesh.vertices, planned):
        for name, weight in pairs:
            group = groups.get(name)
            if group is None:
                group = obj.vertex_groups.new(name=name)
                groups[name] = group
            group.add([vert.index], float(weight), "REPLACE")


def apply_smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    try:
        mod = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
        mod.keep_sharp = True
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception as exc:
        log("  weighted normals skipped", exc)
        if obj.modifiers.get("WeightedNormal"):
            obj.modifiers.remove(obj.modifiers["WeightedNormal"])


def vertex_ao(obj):
    mesh = obj.data
    deps = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(obj, deps)
    dirs = []
    for i in range(12):
        z = 0.22 + 0.78 * ((i + 0.5) / 12.0)
        ang = i * 2.399963
        ring = math.sqrt(max(0.0, 1.0 - z * z))
        dirs.append(Vector((math.cos(ang) * ring, math.sin(ang) * ring, z)))
    aos = []
    cavities = []
    neighbors = [[] for _ in mesh.vertices]
    for edge in mesh.edges:
        a, b = edge.vertices
        neighbors[a].append(b)
        neighbors[b].append(a)
    for index, vert in enumerate(mesh.vertices):
        normal = vert.normal
        if normal.length < 1e-6:
            aos.append(0.7)
        else:
            origin = vert.co + normal * 0.02
            hit = 0
            for sky in dirs:
                direction = (sky + normal * 0.45).normalized()
                location, _, _, dist = bvh.ray_cast(origin, direction, 0.85)
                if location is not None and dist > 0.025:
                    hit += 1
            aos.append(1.0 - hit / len(dirs))
        if not neighbors[index]:
            cavities.append(0.0)
            continue
        avg = Vector()
        for other in neighbors[index]:
            avg += mesh.vertices[other].co
        avg /= len(neighbors[index])
        cavities.append((avg - vert.co).dot(normal))
    return aos, cavities


def shade_texel(cell, pos, normal, ao, cavity, z0, z1, style, palette):
    fallback = {
        "catch": (0.96, 0.94, 0.9),
        "eye": (0.15, 0.09, 0.07),
    }
    base = Vector(palette.get(cell, fallback.get(cell, (0.45, 0.28, 0.16))))
    z_norm = clamp((pos[2] - z0) / max(0.2, z1 - z0), 0.0, 1.0)
    gain = 0.74 + 0.42 * z_norm
    col = Vector((
        base.x * gain * (0.94 + 0.12 * z_norm),
        base.y * gain * (0.9 + 0.05 * z_norm),
        base.z * gain * (0.84 + 0.02 * z_norm),
    ))
    nseed = noise(pos[0] * 37, pos[2] * 29, 3)
    col *= 0.93 + 0.1 * nseed
    facing = clamp(normal[2] * 0.62 + max(0.0, -normal[1]) * 0.38, 0.0, 1.0)
    col *= 0.84 + 0.24 * facing
    if cell in ("leather", "hide", "cloth"):
        grain = noise(pos[0] * 90, pos[1] * 80 + pos[2] * 20, 11)
        col *= 0.9 + 0.16 * grain
        stitch = abs(math.sin(pos[2] * 16.0 + pos[0] * 9.0))
        if stitch > 0.92:
            col = col.lerp(Vector((0.82, 0.7, 0.5)), 0.45)
        elif stitch > 0.84:
            col *= 0.78
    elif cell in ("bone", "horn", "quill"):
        band = 0.5 + 0.5 * math.sin(pos[2] * 46.0 + pos[0] * 18.0)
        col *= 0.8 + 0.28 * band
    elif cell == "wood":
        grain = 0.5 + 0.5 * math.sin((pos[1] + pos[2]) * 38.0)
        col *= 0.82 + 0.26 * grain
    elif cell == "metal":
        if facing > 0.45:
            col = col.lerp(Vector((0.86, 0.68, 0.38)), 0.4 * facing)
        col *= 0.9 + 0.2 * noise(pos[0] * 60, pos[2] * 60, 4)
    elif cell == "skin":
        col *= 0.95 + 0.1 * noise(pos[0] * 24, pos[2] * 24, 8)
        # The height gain blows the crown out to a pale peg; rein it in.
        col *= 1.04 - 0.13 * z_norm
    elif cell == "eye":
        col = Vector((0.08, 0.05, 0.04))
        if -normal[1] > 0.35:
            col = Vector((0.2, 0.1, 0.06))
        if -normal[1] > 0.55 and normal[2] > 0.15:
            col = col.lerp(Vector((0.95, 0.93, 0.88)), 0.75)
    elif cell == "catch":
        col = Vector((0.97, 0.95, 0.9))
    pit = clamp(cavity / 0.02, 0.0, 1.0)
    ao_v = clamp(ao * (1.0 - 0.4 * pit), 0.0, 1.0)
    umber = Vector((0.34, 0.16, 0.09))
    col = umber.lerp(col, 0.4 + 0.6 * ao_v)
    return (
        clamp(col.x, 0.0, 1.0),
        clamp(col.y, 0.0, 1.0),
        clamp(col.z, 0.0, 1.0),
    )


def _bary(px, py, a, b, c):
    den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
    if abs(den) < 1e-12:
        return None
    w1 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / den
    w2 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / den
    w3 = 1.0 - w1 - w2
    if w1 < -0.02 or w2 < -0.02 or w3 < -0.02:
        return None
    return w1, w2, w3


def paint(obj, palette, style):
    mesh = obj.data
    img = IMAGE
    width, height = img.size
    pixels = array.array("f", [0.0]) * (width * height * 4)
    # Keep the warm fill, then overwrite texels the mesh covers.
    for i in range(0, len(pixels), 4):
        pixels[i] = 0.42
        pixels[i + 1] = 0.24
        pixels[i + 2] = 0.14
        pixels[i + 3] = 1.0
    mask = bytearray(width * height)
    uv = mesh.uv_layers.active.data
    mats = list(mesh["mat_ids"])
    aos, cavities = vertex_ao(obj)
    zs = [v.co.z for v in mesh.vertices]
    z0, z1 = min(zs), max(zs)
    names = {i: name for name, i in CELL_INDEX.items()}
    for poly in mesh.polygons:
        cell = names.get(int(mats[poly.index]), "leather")
        ids = list(poly.vertices)
        loops = list(poly.loop_indices)
        for k in range(1, len(ids) - 1):
            tri_i = (0, k, k + 1)
            uv_a = uv[loops[tri_i[0]]].uv
            uv_b = uv[loops[tri_i[1]]].uv
            uv_c = uv[loops[tri_i[2]]].uv
            pa = mesh.vertices[ids[tri_i[0]]]
            pb = mesh.vertices[ids[tri_i[1]]]
            pc = mesh.vertices[ids[tri_i[2]]]
            umin = min(uv_a.x, uv_b.x, uv_c.x)
            umax = max(uv_a.x, uv_b.x, uv_c.x)
            vmin = min(uv_a.y, uv_b.y, uv_c.y)
            vmax = max(uv_a.y, uv_b.y, uv_c.y)
            x0 = max(0, int(umin * width))
            x1 = min(width - 1, int(umax * width + 1))
            y0 = max(0, int(vmin * height))
            y1 = min(height - 1, int(vmax * height + 1))
            for y in range(y0, y1 + 1):
                py = (y + 0.5) / height
                for x in range(x0, x1 + 1):
                    px = (x + 0.5) / width
                    weights = _bary(px, py, uv_a, uv_b, uv_c)
                    if weights is None:
                        continue
                    w1, w2, w3 = weights
                    pos = (
                        pa.co.x * w1 + pb.co.x * w2 + pc.co.x * w3,
                        pa.co.y * w1 + pb.co.y * w2 + pc.co.y * w3,
                        pa.co.z * w1 + pb.co.z * w2 + pc.co.z * w3,
                    )
                    normal = (
                        pa.normal.x * w1 + pb.normal.x * w2 + pc.normal.x * w3,
                        pa.normal.y * w1 + pb.normal.y * w2 + pc.normal.y * w3,
                        pa.normal.z * w1 + pb.normal.z * w2 + pc.normal.z * w3,
                    )
                    nlen = math.sqrt(normal[0] ** 2 + normal[1] ** 2 + normal[2] ** 2) or 1.0
                    normal = (normal[0] / nlen, normal[1] / nlen, normal[2] / nlen)
                    ao = aos[pa.index] * w1 + aos[pb.index] * w2 + aos[pc.index] * w3
                    cavity = cavities[pa.index] * w1 + cavities[pb.index] * w2 + cavities[pc.index] * w3
                    cr, cg, cb = shade_texel(cell, pos, normal, ao, cavity, z0, z1, style, palette)
                    idx = y * width + x
                    base = idx * 4
                    pixels[base] = cr
                    pixels[base + 1] = cg
                    pixels[base + 2] = cb
                    pixels[base + 3] = 1.0
                    mask[idx] = 1
    # One pixel of bleed so the GPU filter does not pick up the empty fill.
    copy = array.array("f", pixels)
    for y in range(1, height - 1):
        for x in range(1, width - 1):
            idx = y * width + x
            if mask[idx]:
                continue
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                nidx = ny * width + nx
                if mask[nidx]:
                    pixels[idx * 4] = copy[nidx * 4]
                    pixels[idx * 4 + 1] = copy[nidx * 4 + 1]
                    pixels[idx * 4 + 2] = copy[nidx * 4 + 2]
                    break
    img.pixels.foreach_set(pixels)
    img.pack()
    covered = sum(mask)
    log(f"  painted {covered} texels")


def render_preview(arm, mesh, path, cam_loc=(1.35, -4.15, 1.22), look_at=(0.0, 0.0, 1.12), lens=46):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 720
    scene.render.resolution_y = 960
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("PreviewWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.28, 0.14, 0.09, 1.0)
    bg.inputs[1].default_value = 0.55
    scene.world = world
    sun_data = bpy.data.lights.new("Key", "SUN")
    sun_data.energy = 4.5
    sun_data.color = (1.0, 0.9, 0.75)
    sun = bpy.data.objects.new("Key", sun_data)
    sun.rotation_euler = (math.radians(52), math.radians(-12), math.radians(-28))
    scene.collection.objects.link(sun)
    fill_data = bpy.data.lights.new("Fill", "AREA")
    fill_data.energy = 250
    fill_data.size = 3
    fill = bpy.data.objects.new("Fill", fill_data)
    fill.location = (-1.4, -2.2, 1.8)
    fill.rotation_euler = (math.radians(70), 0, math.radians(-30))
    scene.collection.objects.link(fill)
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = lens
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    # Front is -Y.
    cam.location = Vector(cam_loc)
    scene.collection.objects.link(cam)
    look = bpy.data.objects.new("Look", None)
    look.location = Vector(look_at)
    scene.collection.objects.link(look)
    track = cam.constraints.new("TRACK_TO")
    track.target = look
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    scene.camera = cam
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    log("  preview", path)


def finish_surface(obj, arm, palette, style, name):
    smooth_joints(obj, arm)
    apply_smooth(obj)
    paint(obj, palette, style)
    if "Mat" in obj.data.color_attributes:
        obj.data.color_attributes.remove(obj.data.color_attributes["Mat"])
    tris = sum(max(0, len(poly.vertices) - 2) for poly in obj.data.polygons)
    log(f"  {name} triangles {tris}")
    if tris < 3000 or tris > 6500:
        raise SystemExit(f"{name} triangle count {tris} is outside 3000-6500")
    preview = os.environ.get("DRYREACH_PREVIEW")
    if preview:
        render_preview(arm, obj, os.path.join(preview, f"{name}.png"))
    return tris
