#!/usr/bin/env python3
"""Build four original Dryreach characters and export glTF binary files.

Run:
  blender --background --python scripts/blender/build_characters.py

Each character is a low-poly skinned mesh (one material, packed procedural
texture) parented to an armature. Five actions are exported:

  idle, walk, run, attack, hit

walk and run are in-place: the hips/pelvis stay on the vertical axis.
"""

from __future__ import annotations

import array
import json
import math
import os
import struct
import sys
import traceback

import bpy
import bmesh
from mathutils import Matrix, Vector

FPS = 30
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODEL_DIR = os.path.join(ROOT, "public", "models")
BLEND_DIR = os.path.join(ROOT, "blender")

CELL = {
    "skin": (0, 0),
    "leather": (1, 0),
    "bone": (2, 0),
    "cloth": (3, 0),
    "wood": (0, 1),
    "horn": (1, 1),
    "quill": (2, 1),
    "scale": (3, 1),
    "belly": (0, 2),
    "metal": (1, 2),
    "hide": (2, 2),
    "dark": (3, 2),
}


def log(*args):
    print(*args, flush=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_start = 1
    scene.frame_end = 60


def set_mode(obj, mode):
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if bpy.context.mode != mode:
        bpy.ops.object.mode_set(mode=mode)


def hash_noise(x, y, seed):
    n = (x * 374761393 + y * 668265263 + seed * 1440662683) & 0xFFFFFFFF
    n = (n ^ (n >> 13)) * 1274126177 & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def make_material(name, palette):
    img = bpy.data.images.new(name + "_albedo", width=128, height=128, alpha=False)
    img.colorspace_settings.name = "sRGB"
    px = array.array("f", [0.0]) * (128 * 128 * 4)
    for y in range(128):
        for x in range(128):
            cx = min(3, x // 32)
            cy = min(3, y // 32)
            # Find which named cell this is; default leather.
            color = palette.get("leather", (0.4, 0.25, 0.15))
            for key, (gx, gy) in CELL.items():
                if gx == cx and gy == cy and key in palette:
                    color = palette[key]
                    break
            n = hash_noise(x, y, 11)
            n2 = hash_noise(x // 2, y // 2, 29)
            shade = 0.78 + 0.28 * n * 0.65 + 0.18 * n2
            # A few darker stitches.
            if (x + y * 3) % 17 == 0:
                shade *= 0.72
            i = (y * 128 + x) * 4
            px[i] = color[0] * shade
            px[i + 1] = color[1] * shade
            px[i + 2] = color[2] * shade
            px[i + 3] = 1.0
    img.pixels.foreach_set(px)
    img.pack()

    mat = bpy.data.materials.new(name + "_mat")
    mat.use_nodes = True
    mat.use_backface_culling = False
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Closest"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.9
    if "Metallic" in bsdf.inputs:
        bsdf.inputs["Metallic"].default_value = 0.0
    for key in ("Specular IOR Level", "Specular"):
        if key in bsdf.inputs:
            try:
                bsdf.inputs[key].default_value = 0.18
            except Exception:
                pass
            break
    return mat


def assign_uv(mesh, cell):
    cx, cy = CELL[cell]
    u0 = (cx + 0.08) / 4.0
    v0 = (cy + 0.08) / 4.0
    u1 = (cx + 0.92) / 4.0
    v1 = (cy + 0.92) / 4.0
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv = mesh.uv_layers.active.data
    verts = mesh.vertices
    if len(verts) == 0:
        return
    xs = [v.co.x for v in verts]
    ys = [v.co.y for v in verts]
    zs = [v.co.z for v in verts]
    los = (min(xs), min(ys), min(zs))
    his = (max(xs), max(ys), max(zs))

    def norm(val, lo, hi):
        span = hi - lo
        if span < 1e-6:
            return 0.5
        return (val - lo) / span

    for poly in mesh.polygons:
        n = poly.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        others = [i for i in range(3) if i != ax]
        for li in poly.loop_indices:
            co = verts[mesh.loops[li].vertex_index].co
            vals = (co.x, co.y, co.z)
            a = norm(vals[others[0]], los[others[0]], his[others[0]])
            b = norm(vals[others[1]], los[others[1]], his[others[1]])
            uv[li].uv = (u0 + (u1 - u0) * a, v0 + (v1 - v0) * b)


def new_object(name, bm, bone, cell, mat):
    bm.normal_update()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = False
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    mesh.materials.append(mat)
    assign_uv(mesh, cell)
    vg = obj.vertex_groups.new(name=bone)
    if len(mesh.vertices):
        vg.add(list(range(len(mesh.vertices))), 1.0, "REPLACE")
    return obj


def add_box(name, center, size, bone, cell, mat):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    matx = Matrix.Translation(Vector(center)) @ Matrix.Diagonal(
        Vector((size[0], size[1], size[2], 1.0))
    )
    bm.transform(matx)
    return new_object(name, bm, bone, cell, mat)


def add_sphere(name, center, radius, bone, cell, mat, scale=(1, 1, 1), u=8, v=6):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0)
    matx = Matrix.Translation(Vector(center)) @ Matrix.Diagonal(
        Vector((radius * scale[0], radius * scale[1], radius * scale[2], 1.0))
    )
    bm.transform(matx)
    return new_object(name, bm, bone, cell, mat)


def add_cone(name, origin, direction, radius, length, bone, cell, mat, segs=6):
    direction = Vector(direction)
    if direction.length < 1e-6 or length <= 0:
        return None
    direction.normalize()
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        segments=segs,
        radius1=radius,
        radius2=radius * 0.08,
        depth=length,
    )
    quat = Vector((0, 0, 1)).rotation_difference(direction)
    # Cone is centered; shift so the base sits on origin and the tip points out.
    shift = Matrix.Translation(Vector((0, 0, length * 0.5)))
    matx = Matrix.Translation(Vector(origin)) @ quat.to_matrix().to_4x4() @ shift
    bm.transform(matx)
    return new_object(name, bm, bone, cell, mat)


def add_tube(name, p0, p1, r0, r1, bone, cell, mat, segs=6):
    p0 = Vector(p0)
    p1 = Vector(p1)
    delta = p1 - p0
    length = delta.length
    if length < 1e-4:
        return None
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        segments=segs,
        radius1=max(0.01, r0),
        radius2=max(0.01, r1),
        depth=length,
    )
    quat = Vector((0, 0, 1)).rotation_difference(delta.normalized())
    mid = (p0 + p1) * 0.5
    bm.transform(Matrix.Translation(mid) @ quat.to_matrix().to_4x4())
    return new_object(name, bm, bone, cell, mat)


def bone_pair(arm, name):
    bone = arm.data.bones[name]
    return bone.head_local.copy(), bone.tail_local.copy()


def tube_bone(arm, name, r0, r1, cell, mat, parts, segs=6):
    a, b = bone_pair(arm, name)
    obj = add_tube(name + "_mesh", a, b, r0, r1, name, cell, mat, segs=segs)
    if obj:
        parts.append(obj)
    return obj


def build_armature(bones):
    arm_data = bpy.data.armatures.new("Rig")
    arm = bpy.data.objects.new("Rig", arm_data)
    bpy.context.scene.collection.objects.link(arm)
    set_mode(arm, "EDIT")
    edits = arm_data.edit_bones
    for spec in bones:
        eb = edits.new(spec["name"])
        eb.head = Vector(spec["head"])
        eb.tail = Vector(spec["tail"])
        if (eb.tail - eb.head).length < 1e-4:
            eb.tail = eb.head + Vector((0, 0, 0.05))
        parent = spec.get("parent")
        if parent:
            eb.parent = edits[parent]
        roll = spec.get("roll", (0, -1, 0))
        try:
            eb.align_roll(Vector(roll))
        except Exception:
            pass
    set_mode(arm, "OBJECT")
    for pb in arm.pose.bones:
        pb.rotation_mode = "XYZ"
    return arm


def join_parts(parts):
    parts = [p for p in parts if p is not None]
    if not parts:
        raise RuntimeError("no mesh parts")
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1:
        bpy.ops.object.join()
    mesh_obj = bpy.context.view_layer.objects.active
    mesh_obj.name = "Body"
    mesh = mesh_obj.data
    # Guarantee every vertex has a weight.
    root = mesh_obj.vertex_groups.get("root")
    if root is None:
        root = mesh_obj.vertex_groups.new(name="root")
    missing = [v.index for v in mesh.vertices if len(v.groups) == 0]
    if missing:
        root.add(missing, 1.0, "REPLACE")
    return mesh_obj


def bind(mesh_obj, arm):
    mesh_obj.parent = arm
    mod = mesh_obj.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    mod.use_vertex_groups = True


class RigAnim:
    def __init__(self, arm):
        self.arm = arm
        self.fwd = {}
        self.up = {}
        self.down = {}
        self.side = {}
        self.loc_up = {}

    def _point(self, bone, which):
        pb = self.arm.pose.bones[bone]
        vec = pb.head if which == "head" else pb.tail
        return (self.arm.matrix_world @ vec).copy()

    def _enter_pose(self):
        set_mode(self.arm, "POSE")

    def calibrate(self, bone, probe, which="head"):
        self._enter_pose()
        pb = self.arm.pose.bones[bone]
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
        bpy.context.view_layer.update()
        base = self._point(probe, which)
        scores = {}
        for mode in ("forward", "up", "down"):
            best = None
            for axis in range(3):
                for sign in (1.0, -1.0):
                    euler = [0.0, 0.0, 0.0]
                    euler[axis] = sign * 0.5
                    pb.rotation_euler = euler
                    bpy.context.view_layer.update()
                    p = self._point(probe, which)
                    d = p - base
                    if mode == "forward":
                        score = -d.y
                        if abs(d.x) > abs(d.y) + 0.01:
                            score -= 0.35
                    elif mode == "up":
                        score = d.z
                    else:
                        score = -d.z
                    if best is None or score > best[0]:
                        best = (score, axis, 1 if sign > 0 else -1)
            pb.rotation_euler = (0, 0, 0)
            bpy.context.view_layer.update()
            self_map = {"forward": self.fwd, "up": self.up, "down": self.down}[mode]
            if best and best[0] > 0.004:
                self_map[bone] = (best[1], best[2])
            else:
                self_map[bone] = None
                log(f"  weak {bone} {mode} {best}")
            scores[mode] = None if best is None else round(best[0], 3)
        log(f"  cal {bone} -> {probe}:{which} {scores} fwd={self.fwd[bone]} up={self.up[bone]}")

    def calibrate_loc(self, bone, probe, which="head"):
        self._enter_pose()
        pb = self.arm.pose.bones[bone]
        pb.location = (0, 0, 0)
        pb.rotation_euler = (0, 0, 0)
        bpy.context.view_layer.update()
        base = self._point(probe, which)
        best = None
        for axis in range(3):
            for sign in (1.0, -1.0):
                loc = [0.0, 0.0, 0.0]
                loc[axis] = sign * 0.12
                pb.location = loc
                bpy.context.view_layer.update()
                p = self._point(probe, which)
                d = p - base
                score = d.z - abs(d.x) * 0.85 - abs(d.y) * 0.85
                if best is None or score > best[0]:
                    best = (score, axis, 1 if sign > 0 else -1)
        pb.location = (0, 0, 0)
        bpy.context.view_layer.update()
        if best and best[0] > 0.02:
            self.loc_up[bone] = (best[1], best[2])
        else:
            self.loc_up[bone] = None
            log(f"  weak loc {bone} {best}")
        log(f"  loc {bone} {self.loc_up[bone]}")

    def calibrate_side(self, bone, probe, which="head"):
        """Lateral axis for silhouette sway. Skips the forward axis so a twist stays a twist."""
        if bone not in self.arm.pose.bones or probe not in self.arm.pose.bones:
            self.side[bone] = None
            return
        self._enter_pose()
        pb = self.arm.pose.bones[bone]
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
        bpy.context.view_layer.update()
        base = self._point(probe, which)
        scored = []
        for axis in range(3):
            for sign in (1.0, -1.0):
                euler = [0.0, 0.0, 0.0]
                euler[axis] = sign * 0.55
                pb.rotation_euler = euler
                bpy.context.view_layer.update()
                p = self._point(probe, which)
                d = p - base
                score = abs(d.x) - abs(d.y) * 0.45 - abs(d.z) * 0.15
                scored.append((score, axis, 1 if sign > 0 else -1))
        pb.rotation_euler = (0.0, 0.0, 0.0)
        bpy.context.view_layer.update()
        scored.sort(key=lambda item: item[0], reverse=True)
        fwd_axis = self.fwd.get(bone)[0] if self.fwd.get(bone) else None
        chosen = None
        for score, axis, sign in scored:
            if score < 0.012:
                break
            if axis == fwd_axis:
                continue
            chosen = (axis, sign)
            break
        self.side[bone] = chosen
        log(f"  side {bone} -> {probe}:{which} {chosen}")

    def pose_from(self, specs):
        eulers = {}
        locs = {}
        for bone, spec in specs.items():
            euler = [0.0, 0.0, 0.0]
            for key, table in (("forward", self.fwd), ("up", self.up), ("down", self.down), ("side", self.side)):
                ang = float(spec.get(key, 0.0))
                info = table.get(bone)
                if info and abs(ang) > 1e-8:
                    axis, sign = info
                    euler[axis] += sign * ang
            eulers[bone] = euler
            if "loc" in spec and self.loc_up.get(bone):
                axis, sign = self.loc_up[bone]
                loc = [0.0, 0.0, 0.0]
                loc[axis] = sign * float(spec["loc"])
                locs[bone] = loc
        return eulers, locs


def ensure_fcurve(action, path, index):
    fc = action.fcurves.find(path, index=index)
    if fc is None:
        fc = action.fcurves.new(path, index=index)
    return fc


def key_pose(action, frame, eulers, locs):
    for bone, euler in eulers.items():
        path = f'pose.bones["{bone}"].rotation_euler'
        for i in range(3):
            fc = ensure_fcurve(action, path, i)
            kp = fc.keyframe_points.insert(frame, float(euler[i]))
            kp.interpolation = "LINEAR"
    for bone, loc in locs.items():
        path = f'pose.bones["{bone}"].location'
        for i in range(3):
            fc = ensure_fcurve(action, path, i)
            kp = fc.keyframe_points.insert(frame, float(loc[i]))
            kp.interpolation = "LINEAR"


def make_action(name, nframes, pose_fn, rig):
    action = bpy.data.actions.new(name)
    action.id_root = "OBJECT"
    for i in range(nframes + 1):
        phase = i / float(nframes)
        eulers, locs = rig.pose_from(pose_fn(phase))
        key_pose(action, 1 + i, eulers, locs)
    return action


def push_nla(arm, actions):
    ad = arm.animation_data_create()
    ad.action = None
    while ad.nla_tracks:
        ad.nla_tracks.remove(ad.nla_tracks[0])
    for action in actions:
        track = ad.nla_tracks.new()
        track.name = action.name
        strip = track.strips.new(action.name, int(action.frame_range[0]), action)
        strip.name = action.name
        strip.extrapolation = "HOLD"
        track.mute = False


def world_point(arm, bone, which="head"):
    pb = arm.pose.bones[bone]
    vec = pb.head if which == "head" else pb.tail
    return (arm.matrix_world @ vec).copy()


def assert_inplace(arm, action, bob_bone, foot_bones):
    ad = arm.animation_data
    for track in ad.nla_tracks:
        track.mute = True
    ad.action = action
    scene = bpy.context.scene
    start = int(action.frame_range[0])
    end = int(action.frame_range[1])
    set_mode(arm, "POSE")
    samples = []
    foot = {b: [] for b in foot_bones}
    foot_x = {b: [] for b in foot_bones}
    foot_z = {b: [] for b in foot_bones}
    for frame in range(start, end + 1):
        scene.frame_set(frame)
        bpy.context.view_layer.update()
        h = world_point(arm, bob_bone, "head")
        samples.append((h.x, h.y))
        for b in foot_bones:
            p = world_point(arm, b, "head")
            foot[b].append(p.y)
            foot_x[b].append(p.x)
            foot_z[b].append(p.z)
    x0, y0 = samples[0]
    drift = max(math.hypot(x - x0, y - y0) for x, y in samples)
    travel_y = 0.0
    travel_x = 0.0
    travel_z = 0.0
    for b in foot_bones:
        travel_y = max(travel_y, max(foot[b]) - min(foot[b]))
        travel_x = max(travel_x, max(foot_x[b]) - min(foot_x[b]))
        travel_z = max(travel_z, max(foot_z[b]) - min(foot_z[b]))
    log(f"  {action.name}: drift={drift:.4f} footY={travel_y:.4f} footX={travel_x:.4f} footZ={travel_z:.4f}")
    for track in ad.nla_tracks:
        track.mute = False
    ad.action = None
    if drift > 0.08:
        raise SystemExit(f"{action.name} is not in-place (drift {drift:.3f})")
    if action.name == "run" and (travel_y < 0.32 or travel_z < 0.08):
        raise SystemExit(
            f"{action.name} stride is too small (Y {travel_y:.3f}, Z {travel_z:.3f})"
        )
    if action.name == "walk" and (travel_y < 0.18 or travel_z < 0.04):
        raise SystemExit(
            f"{action.name} stride is too small (Y {travel_y:.3f}, Z {travel_z:.3f})"
        )


def export_glb(arm, mesh, path):
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    # REST would make the glTF sampler record the bind pose on every frame.
    arm.data.pose_position = "POSE"
    for pb in arm.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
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
        export_frame_range=False,
        export_force_sampling=True,
        export_optimize_animation_size=False,
        export_anim_single_armature=True,
        export_reset_pose_bones=True,
        export_skins=True,
        export_morph=False,
        export_lights=False,
        export_cameras=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_texcoords=True,
        export_normals=True,
        export_anim_slide_to_zero=False,
        export_bake_animation=False,
    )


def inspect_glb(path):
    data = open(path, "rb").read()
    if data[:4] != b"glTF":
        raise SystemExit(f"{path} is not glTF")
    length, chunk_type = struct.unpack_from("<I4s", data, 12)
    if chunk_type != b"JSON":
        raise SystemExit("missing JSON chunk")
    gltf = json.loads(data[20 : 20 + length])
    names = [a.get("name") for a in gltf.get("animations", [])]
    skins = gltf.get("skins", [])
    meshes = gltf.get("meshes", [])
    size = os.path.getsize(path)
    log(f"  glb {os.path.basename(path)} {size} bytes anims={names} skins={len(skins)} meshes={len(meshes)}")
    needed = {"idle", "walk", "run", "attack", "hit"}
    if set(names) != needed:
        raise SystemExit(f"animation names {names} != {sorted(needed)}")
    if not skins:
        raise SystemExit("no skin/armature in glb")
    if size > 2 * 1024 * 1024:
        raise SystemExit(f"glb too large: {size}")
    # Confirm a skinned primitive references the skin via a node.
    skinned = False
    for node in gltf.get("nodes", []):
        if "skin" in node and "mesh" in node:
            skinned = True
    if not skinned:
        raise SystemExit("no skinned mesh node")
    assert_clip_moves(gltf, data, "run")
    assert_clip_moves(gltf, data, "walk")
    return size


def assert_clip_moves(gltf, data, clip_name):
    """The exporter used to bake a frozen pose when the armature was in REST."""
    jlen = struct.unpack_from("<I", data, 12)[0]
    off = 20 + jlen
    if off % 4:
        off += 4 - (off % 4)
    blen, btype = struct.unpack_from("<I4s", data, off)
    if btype != b"BIN\x00":
        raise SystemExit("missing BIN chunk")
    blob = data[off + 8 : off + 8 + blen]
    nodes = gltf.get("nodes", [])
    anim = next(a for a in gltf.get("animations", []) if a.get("name") == clip_name)
    best = 0.0
    for ch in anim.get("channels", []):
        if ch.get("target", {}).get("path") != "rotation":
            continue
        name = nodes[ch["target"]["node"]].get("name", "")
        if "thigh" not in name and "foot" not in name and "upper_arm" not in name:
            continue
        sampler = anim["samplers"][ch["sampler"]]
        acc = gltf["accessors"][sampler["output"]]
        bv = gltf["bufferViews"][acc["bufferView"]]
        start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        count = acc["count"]
        stride = bv.get("byteStride", 16)
        cols = [[] for _ in range(4)]
        for i in range(count):
            sample = struct.unpack_from("<4f", blob, start + i * stride)
            for k in range(4):
                cols[k].append(sample[k])
        best = max(best, max(max(c) - min(c) for c in cols))
    log(f"  {clip_name} rotation span {best:.4f}")
    if best < 0.2:
        raise SystemExit(f"{clip_name} exported as a frozen pose (rotation span {best:.4f})")


def save_blend(path):
    bpy.ops.wm.save_as_mainfile(filepath=path, check_existing=False)


def humanoid_bones(p):
    bones = [
        dict(name="root", head=(0, 0, 0), tail=(0, 0, 0.12), parent=None),
        dict(name="hips", head=(0, 0, p["hip_z"]), tail=(0, 0, p["hip_z"] + 0.14), parent="root"),
        dict(name="spine", head=(0, 0, p["spine_z"]), tail=(0, 0, p["chest_z"]), parent="hips"),
        dict(name="chest", head=(0, 0, p["chest_z"]), tail=(0, 0, p["neck_z"]), parent="spine"),
        dict(name="neck", head=(0, 0, p["neck_z"]), tail=(0, 0, p["head_z"]), parent="chest"),
        dict(name="head", head=(0, 0, p["head_z"]), tail=(0, 0, p["head_top"]), parent="neck"),
    ]
    for side, sx in (("L", 1), ("R", -1)):
        sx = float(sx)
        sh = p["shoulder_x"]
        bones += [
            dict(
                name=f"shoulder.{side}",
                head=(sx * 0.05, 0.0, p["shoulder_z"]),
                tail=(sx * sh, 0.02, p["shoulder_z"] - 0.02),
                parent="chest",
            ),
            dict(
                name=f"upper_arm.{side}",
                head=(sx * sh, 0.02, p["shoulder_z"] - 0.02),
                tail=(sx * (sh + 0.05), -0.05, p["elbow_z"]),
                parent=f"shoulder.{side}",
            ),
            dict(
                name=f"lower_arm.{side}",
                head=(sx * (sh + 0.05), -0.05, p["elbow_z"]),
                tail=(sx * (sh + 0.07), -0.1, p["hand_z"]),
                parent=f"upper_arm.{side}",
            ),
            dict(
                name=f"hand.{side}",
                head=(sx * (sh + 0.07), -0.1, p["hand_z"]),
                tail=(sx * (sh + 0.09), -0.2, p["hand_z"] - 0.02),
                parent=f"lower_arm.{side}",
                roll=(0, 0, 1),
            ),
            dict(
                name=f"thigh.{side}",
                head=(sx * p["hip_x"], 0.0, p["hip_z"]),
                tail=(sx * p["hip_x"], -0.02, p["knee_z"]),
                parent="hips",
            ),
            dict(
                name=f"shin.{side}",
                head=(sx * p["hip_x"], -0.02, p["knee_z"]),
                tail=(sx * p["hip_x"] * 0.92, 0.0, p["ankle_z"]),
                parent=f"thigh.{side}",
            ),
            dict(
                name=f"foot.{side}",
                head=(sx * p["hip_x"] * 0.92, 0.0, p["ankle_z"]),
                tail=(sx * p["hip_x"] * 0.92, -0.2, p["ankle_z"] + 0.01),
                parent=f"shin.{side}",
                roll=(0, 0, 1),
            ),
        ]
    return bones


def add_humanoid_body(arm, p, mat, parts, skin, leather):
    torso_r = p["torso_r"]
    add = parts.append
    add(add_box(
        "pelvis_box",
        (0, 0.0, (p["hip_z"] + p["spine_z"]) * 0.5),
        (p["hip_x"] * 3.4, torso_r * 1.15, (p["spine_z"] - p["hip_z"]) + 0.16),
        "hips",
        leather,
        mat,
    ))
    add(add_box(
        "chest_box",
        (0, -0.02, (p["chest_z"] + p["neck_z"]) * 0.5),
        (p["shoulder_x"] * 1.85, torso_r * 1.25, (p["neck_z"] - p["chest_z"]) + 0.1),
        "chest",
        leather,
        mat,
    ))
    tube_bone(arm, "neck", p["neck_r"], p["neck_r"] * 0.92, skin, mat, parts, segs=6)
    head_mid = (0, -0.02, (p["head_z"] + p["head_top"]) * 0.5)
    add(add_sphere("head_mesh", head_mid, p["head_r"], "head", skin, mat, scale=p.get("head_scale", (0.86, 1.0, 1.08)), u=8, v=6))
    # Face so the front (-Y) reads while the preview spins.
    nose_z = head_mid[2] - p["head_r"] * 0.05
    add(add_box(
        "nose",
        (0, -p["head_r"] * 0.85, nose_z),
        (p["head_r"] * 0.45, p["head_r"] * 0.45, p["head_r"] * 0.28),
        "head",
        skin,
        mat,
    ))
    for sx in (-1, 1):
        add(add_sphere(
            f"eye_{sx}",
            (sx * p["head_r"] * 0.38, -p["head_r"] * 0.78, head_mid[2] + p["head_r"] * 0.12),
            p["head_r"] * 0.14,
            "head",
            "dark",
            mat,
            u=6,
            v=4,
        ))
    for side in ("L", "R"):
        tube_bone(arm, f"shoulder.{side}", torso_r * 0.55, p["arm_r"] * 1.15, leather, mat, parts)
        tube_bone(arm, f"upper_arm.{side}", p["arm_r"], p["arm_r"] * 0.92, skin, mat, parts)
        tube_bone(arm, f"lower_arm.{side}", p["arm_r"] * 0.78, p["arm_r"] * 0.7, skin, mat, parts)
        tube_bone(arm, f"hand.{side}", p["arm_r"] * 0.55, p["arm_r"] * 0.42, skin, mat, parts, segs=5)
        tube_bone(arm, f"thigh.{side}", p["thigh_r"], p["thigh_r"] * 0.82, skin, mat, parts)
        tube_bone(arm, f"shin.{side}", p["shin_r"], p["shin_r"] * 0.8, skin, mat, parts)
        a, b = bone_pair(arm, f"foot.{side}")
        add(add_box(
            f"foot_{side}",
            ((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, max(0.035, (a.z + b.z) * 0.5 - 0.02)),
            (p["thigh_r"] * 1.1, 0.22, 0.07),
            f"foot.{side}",
            skin,
            mat,
        ))


def calibrate_humanoid(rig, extras=()):
    probes = [
        ("hips", "chest", "head"),
        ("spine", "head", "head"),
        ("chest", "head", "head"),
        ("neck", "head", "head"),
        ("head", "head", "tail"),
        ("upper_arm.L", "hand.L", "head"),
        ("upper_arm.R", "hand.R", "head"),
        ("lower_arm.L", "hand.L", "tail"),
        ("lower_arm.R", "hand.R", "tail"),
        ("hand.L", "hand.L", "tail"),
        ("hand.R", "hand.R", "tail"),
        ("thigh.L", "foot.L", "head"),
        ("thigh.R", "foot.R", "head"),
        ("shin.L", "foot.L", "head"),
        ("shin.R", "foot.R", "head"),
        ("foot.L", "foot.L", "tail"),
        ("foot.R", "foot.R", "tail"),
    ]
    probes += list(extras)
    for bone, probe, which in probes:
        if bone in rig.arm.pose.bones and probe in rig.arm.pose.bones:
            rig.calibrate(bone, probe, which)
    rig.calibrate_loc("hips", "hips", "head")


def add_humanoid_side(rig):
    """Shoulder, hip, and arm sway so the chase camera (from behind) sees a wide stride."""
    for bone, probe, which in (
        ("spine", "shoulder.L", "head"),
        ("chest", "shoulder.L", "head"),
        ("hips", "thigh.L", "head"),
        ("neck", "head", "head"),
        ("head", "head", "tail"),
        ("upper_arm.L", "hand.L", "head"),
        ("upper_arm.R", "hand.R", "head"),
        ("thigh.L", "foot.L", "head"),
        ("thigh.R", "foot.R", "head"),
        ("shin.L", "foot.L", "head"),
        ("shin.R", "foot.R", "head"),
    ):
        rig.calibrate_side(bone, probe, which)


def _stride(phase, style):
    """In-place gait. Hips bob on Y only — no root travel.

    The chase camera sits 4–7 m behind, so the readable motion is vertical
    bounce, knee lift, heel kick, arms held out from the torso, and a lean.
    """
    s = math.sin(phase * math.tau)
    bob = style["bob"] * (0.5 - 0.5 * math.cos(phase * math.tau * 2.0))

    def bend(sign_s):
        fwd = max(0.0, sign_s)
        back = max(0.0, -sign_s)
        return style["knee"] * (fwd ** 1.15) + style["kick"] * (back ** 1.2)

    lean = style["lean"]
    return {
        # Side component kicks the knee out so the stride reads from behind.
        "thigh.L": {"forward": style["thigh"] * s, "side": style["leg_out"] * s},
        "thigh.R": {"forward": -style["thigh"] * s, "side": style["leg_out"] * s},
        "shin.L": {"up": style["shin_base"] + bend(s)},
        "shin.R": {"up": style["shin_base"] + bend(-s)},
        "foot.L": {"forward": -style["ankle"] * s},
        "foot.R": {"forward": style["ankle"] * s},
        "upper_arm.L": {"forward": -style["arm"] * s, "side": style["arm_out"] * (0.25 + 0.75 * max(0.0, -s))},
        "upper_arm.R": {"forward": style["arm_r"] * s, "side": -style["arm_out"] * (0.25 + 0.75 * max(0.0, s))},
        "lower_arm.L": {"up": style["elbow"] * (0.4 + 0.6 * max(0.0, s))},
        "lower_arm.R": {"up": style["elbow_r"] * (0.4 + 0.6 * max(0.0, -s))},
        "spine": {"forward": lean + style["spine"] * s, "side": style["twist"] * s},
        "chest": {"forward": lean * 0.85 + style["chest"] * s, "side": -style["twist"] * 1.15 * s},
        "neck": {"forward": style["neck"] + style["neck_osc"] * s},
        "head": {"forward": style["head_lean"] + style["head"] * s, "side": style["head_sway"] * s},
        # Bob is a vertical location on the hips. Do not rotate that bone:
        # a tilted local axis would walk the pelvis off the spot.
        "hips": {"loc": bob},
    }


def _gait(power, **over):
    # power 1 is a long readable walk. power 2 is the athletic run.
    base = dict(
        thigh=0.62 + 0.22 * power,
        knee=0.55 + 0.38 * power,
        kick=0.28 + 0.38 * power,
        shin_base=0.08 + 0.04 * power,
        arm=0.48 + 0.28 * power,
        arm_r=0.48 + 0.28 * power,
        arm_out=0.22 + 0.16 * power,
        elbow=0.32 + 0.22 * power,
        elbow_r=0.32 + 0.22 * power,
        spine=0.04 + 0.03 * power,
        chest=0.035 + 0.03 * power,
        bob=0.03 + 0.035 * power,
        lean=0.12 + 0.16 * power,
        twist=0.12 + 0.1 * power,
        hip_sway=0.08 + 0.08 * power,
        head_lean=0.02 * power,
        head=0.04 + 0.03 * power,
        head_sway=0.05 + 0.04 * power,
        leg_out=0.18 + 0.2 * power,
        ankle=0.18 + 0.14 * power,
        neck=0.04 + 0.05 * power,
        neck_osc=0.03 + 0.03 * power,
        power=power,
    )
    base.update(over)
    return base


def humanoid_poses(extra_fn=None, walk_style=None, run_style=None):
    def idle(phase):
        breath = math.sin(phase * math.tau)
        sway = math.sin(phase * math.tau * 2.0)
        spec = {
            "spine": {"forward": 0.045 * breath},
            "chest": {"forward": 0.03 * breath},
            "head": {"forward": 0.04 * math.sin(phase * math.tau + 0.6)},
            "upper_arm.L": {"forward": 0.06 * sway},
            "upper_arm.R": {"forward": -0.05 * sway},
            "hips": {"loc": 0.012 * breath},
        }
        if extra_fn:
            extra_fn("idle", phase, spec)
        return spec

    walking = walk_style or _gait(1.0)
    running = run_style or _gait(2.0)

    def walk(phase):
        spec = _stride(phase, walking)
        if extra_fn:
            extra_fn("cycle", phase, spec, walking)
        return spec

    def run(phase):
        spec = _stride(phase, running)
        if extra_fn:
            extra_fn("cycle", phase, spec, running)
        return spec

    def attack(phase):
        if phase < 0.18:
            swing = -0.55 * (phase / 0.18)
        elif phase < 0.48:
            u = (phase - 0.18) / 0.30
            swing = -0.55 + 2.15 * u
        else:
            u = (phase - 0.48) / 0.52
            swing = 1.6 * (1.0 - u)
        spec = {
            "upper_arm.R": {"forward": swing},
            "lower_arm.R": {"forward": max(0.0, swing) * 0.65},
            "hand.R": {"forward": max(0.0, swing) * 0.45},
            "upper_arm.L": {"forward": -0.25 * max(0.0, swing)},
            "chest": {"forward": swing * 0.28},
            "spine": {"forward": swing * 0.18},
            "head": {"forward": swing * 0.08},
        }
        if extra_fn:
            extra_fn("attack", phase, spec, swing)
        return spec

    def hit(phase):
        if phase < 0.28:
            k = math.sin((phase / 0.28) * math.pi * 0.5)
        else:
            k = max(0.0, 1.0 - (phase - 0.28) / 0.72)
        spec = {
            "spine": {"down": 0.55 * k},
            "chest": {"down": 0.35 * k},
            "head": {"down": 0.65 * k},
            "upper_arm.L": {"up": 0.7 * k},
            "upper_arm.R": {"up": 0.7 * k},
            "hips": {"loc": -0.02 * k},
        }
        if extra_fn:
            extra_fn("hit", phase, spec, k)
        return spec

    return {"idle": idle, "walk": walk, "run": run, "attack": attack, "hit": hit}


def finish_character(name, arm, parts, rig, bob_bone, foot_bones, poses, frames):
    mesh = join_parts(parts)
    bind(mesh, arm)
    actions = []
    for clip in ("idle", "walk", "run", "attack", "hit"):
        actions.append(make_action(clip, frames[clip], poses[clip], rig))
    push_nla(arm, actions)
    for clip in ("walk", "run"):
        action = next(a for a in actions if a.name == clip)
        assert_inplace(arm, action, bob_bone, foot_bones)
    # Also sample idle/attack/hit once so a broken fcurve fails here.
    for clip in ("idle", "attack", "hit"):
        action = next(a for a in actions if a.name == clip)
        assert_inplace(arm, action, bob_bone, foot_bones=["root"] if False else foot_bones[:1])
    blend_path = os.path.join(BLEND_DIR, f"{name}.blend")
    glb_path = os.path.join(MODEL_DIR, f"{name}.glb")
    save_blend(blend_path)
    export_glb(arm, mesh, glb_path)
    inspect_glb(glb_path)
    log(f"finished {name}")


# The in-place assert for non-locomotion clips still checks drift, but the
# foot-travel requirement is only for walk/run. Passing a real foot is fine
# because travel is not asserted for those names. The dummy branch above is
# confusing; keep real feet.


def build_outrunner():
    log("Outrunner")
    reset_scene()
    p = dict(
        hip_z=1.04, spine_z=1.18, chest_z=1.42, neck_z=1.68, head_z=1.80, head_top=2.10,
        shoulder_x=0.20, shoulder_z=1.60, elbow_z=1.08, hand_z=0.62,
        hip_x=0.11, knee_z=0.52, ankle_z=0.07,
        torso_r=0.16, neck_r=0.055, head_r=0.125, arm_r=0.045, thigh_r=0.075, shin_r=0.055,
        head_scale=(0.78, 1.05, 1.15),
    )
    bones = humanoid_bones(p)
    bones.append(dict(
        name="spear",
        head=(0.12, 0.16, 0.95),
        tail=(-0.22, 0.26, 2.22),
        parent="chest",
    ))
    arm = build_armature(bones)
    mat = make_material("outrunner", {
        "skin": (0.56, 0.36, 0.24),
        "leather": (0.36, 0.20, 0.12),
        "bone": (0.88, 0.80, 0.62),
        "cloth": (0.62, 0.30, 0.16),
        "wood": (0.45, 0.28, 0.14),
        "dark": (0.10, 0.07, 0.06),
        "hide": (0.48, 0.26, 0.14),
        "metal": (0.72, 0.66, 0.52),
        "horn": (0.30, 0.18, 0.12),
        "quill": (0.22, 0.14, 0.10),
        "scale": (0.40, 0.30, 0.18),
        "belly": (0.70, 0.54, 0.36),
    })
    parts = []
    add_humanoid_body(arm, p, mat, parts, "skin", "leather")
    # Spear on the back, tip rising past the head.
    tube_bone(arm, "spear", 0.025, 0.018, "wood", mat, parts, segs=5)
    tip, _tail = bone_pair(arm, "spear")
    head, tail = bone_pair(arm, "spear")
    direction = tail - head
    parts.append(add_cone("spear_tip", tail - direction.normalized() * 0.02, direction, 0.045, 0.22, "spear", "bone", mat, segs=5))
    # Bone charms and a strap.
    parts.append(add_sphere("charm", (0.0, -0.08, p["neck_z"] - 0.02), 0.045, "neck", "bone", mat, u=6, v=4))
    parts.append(add_box("strap", (0.0, -0.1, p["chest_z"] + 0.06), (0.34, 0.04, 0.05), "chest", "hide", mat))
    for side, sx in (("L", 1), ("R", -1)):
        sh, _ = bone_pair(arm, f"shoulder.{side}")
        parts.append(add_cone(
            f"spike_{side}",
            (sh.x, sh.y - 0.02, sh.z),
            (sx * 0.25, -0.15, 0.85),
            0.04,
            0.22,
            f"shoulder.{side}",
            "bone",
            mat,
            segs=5,
        ))
    parts.append(add_box(
        "kilt",
        (0, -0.04, p["hip_z"] - 0.08),
        (0.28, 0.16, 0.22),
        "hips",
        "cloth",
        mat,
    ))
    rig = RigAnim(arm)
    calibrate_humanoid(rig, extras=(("spear", "spear", "tail"),))
    add_humanoid_side(rig)

    def extra(kind, phase, spec, *rest):
        if kind == "idle":
            spec["spear"] = {"forward": 0.03 * math.sin(phase * math.tau)}
        elif kind == "cycle":
            spec["spear"] = {"forward": 0.08 * math.sin(phase * math.tau * 2)}
        elif kind == "attack":
            spec["spear"] = {"forward": 0.12 * rest[0]}

    # Deep lean, long opposite stride, arms clear of the torso.
    poses = humanoid_poses(
        extra,
        walk_style=_gait(1.0, lean=0.2, thigh=0.78, knee=0.9, kick=0.55, arm=0.72, arm_r=0.72, arm_out=0.38, bob=0.05, twist=0.22),
        run_style=_gait(
            2.0,
            lean=0.62, thigh=1.18, knee=1.45, kick=1.25, shin_base=0.18,
            arm=1.2, arm_r=1.2, arm_out=0.62, elbow=1.0, elbow_r=1.0,
            bob=0.12, twist=0.42, hip_sway=0.24, head_lean=-0.18, neck=0.22, ankle=0.55,
        ),
    )
    finish_character(
        "outrunner",
        arm,
        parts,
        rig,
        "hips",
        ["foot.L", "foot.R"],
        poses,
        {"idle": 48, "walk": 32, "run": 18, "attack": 18, "hit": 12},
    )


def build_plainswalker():
    log("Plainswalker")
    reset_scene()
    p = dict(
        hip_z=1.12, spine_z=1.28, chest_z=1.55, neck_z=1.82, head_z=1.94, head_top=2.24,
        shoulder_x=0.40, shoulder_z=1.72, elbow_z=1.22, hand_z=0.82,
        hip_x=0.18, knee_z=0.58, ankle_z=0.08,
        torso_r=0.28, neck_r=0.09, head_r=0.16, arm_r=0.08, thigh_r=0.12, shin_r=0.09,
        head_scale=(1.15, 0.95, 1.05),
    )
    bones = humanoid_bones(p)
    bones += [
        dict(name="horn.L", head=(0.1, 0.02, p["head_z"] + 0.02), tail=(0.42, 0.06, p["head_top"] + 0.22), parent="head"),
        dict(name="horn.R", head=(-0.1, 0.02, p["head_z"] + 0.02), tail=(-0.42, 0.06, p["head_top"] + 0.22), parent="head"),
        dict(name="cloak", head=(0.0, 0.16, p["neck_z"] - 0.04), tail=(0.0, 0.38, p["hip_z"] - 0.35), parent="chest"),
    ]
    arm = build_armature(bones)
    mat = make_material("plainswalker", {
        "skin": (0.62, 0.46, 0.32),
        "leather": (0.42, 0.24, 0.14),
        "bone": (0.84, 0.76, 0.58),
        "cloth": (0.55, 0.32, 0.16),
        "wood": (0.40, 0.24, 0.12),
        "dark": (0.16, 0.10, 0.08),
        "hide": (0.66, 0.42, 0.18),
        "horn": (0.28, 0.16, 0.10),
        "metal": (0.50, 0.42, 0.30),
        "quill": (0.24, 0.14, 0.10),
        "scale": (0.48, 0.36, 0.22),
        "belly": (0.74, 0.60, 0.42),
    })
    parts = []
    add_humanoid_body(arm, p, mat, parts, "skin", "leather")
    # Heavy shoulder caps.
    for side, sx in (("L", 1.0), ("R", -1.0)):
        parts.append(add_sphere(
            f"pad_{side}",
            (sx * p["shoulder_x"], 0.0, p["shoulder_z"]),
            0.18,
            f"shoulder.{side}",
            "hide",
            mat,
            scale=(1.3, 0.8, 0.7),
            u=7,
            v=5,
        ))
        # Curved horn: spheres along an arc, rigid on the horn bone.
        for i in range(5):
            t = i / 4.0
            ang = 0.2 + t * 1.15
            x = sx * (0.08 + math.sin(ang) * 0.34)
            z = p["head_z"] + 0.04 + t * 0.34
            y = 0.02 + t * 0.05
            rad = 0.055 * (1.0 - t * 0.62)
            parts.append(add_sphere(f"horn_{side}_{i}", (x, y, z), rad, f"horn.{side}", "horn", mat, u=6, v=4))
    # Hide cloak, a bent sheet weighted to the cloak bone.
    bm = bmesh.new()
    xs, zs = 6, 8
    verts = []
    top = p["neck_z"] - 0.02
    for j in range(zs):
        v = j / (zs - 1)
        for i in range(xs):
            u = i / (xs - 1)
            x = (u - 0.5) * (0.85 + v * 0.45)
            y = 0.18 + v * 0.28
            z = top - v * 1.25
            y += (z - top) ** 2 * 0.02
            verts.append(bm.verts.new((x, y, z)))
    for j in range(zs - 1):
        for i in range(xs - 1):
            a = verts[j * xs + i]
            b = verts[j * xs + i + 1]
            c = verts[(j + 1) * xs + i + 1]
            d = verts[(j + 1) * xs + i]
            bm.faces.new((a, b, c, d))
    parts.append(new_object("cloak", bm, "cloak", "hide", mat))
    parts.append(add_box(
        "hide_skirt",
        (0, 0.02, p["hip_z"] - 0.02),
        (0.55, 0.32, 0.28),
        "hips",
        "hide",
        mat,
    ))
    rig = RigAnim(arm)
    calibrate_humanoid(rig, extras=(("cloak", "cloak", "tail"), ("horn.L", "horn.L", "tail"), ("horn.R", "horn.R", "tail")))
    add_humanoid_side(rig)
    rig.calibrate_side("cloak", "cloak", "tail")

    def extra(kind, phase, spec, *rest):
        wave = math.sin(phase * math.tau)
        if kind == "idle":
            spec["cloak"] = {"forward": 0.12 * wave, "side": 0.08 * wave}
        elif kind == "cycle":
            power = rest[0].get("power", 1.0) if rest and isinstance(rest[0], dict) else 1.0
            spec["cloak"] = {"forward": 0.28 * power * wave, "side": 0.42 * power * wave}
            spec["horn.L"] = {"side": 0.06 * power * wave}
            spec["horn.R"] = {"side": -0.06 * power * wave}
        elif kind == "attack":
            spec["cloak"] = {"forward": 0.35 * rest[0]}
        elif kind == "hit":
            spec["cloak"] = {"forward": 0.4 * rest[0]}

    # Heavy bound: broad shoulders, horns driving, cloak swinging.
    poses = humanoid_poses(
        extra,
        walk_style=_gait(1.0, lean=0.22, thigh=0.7, knee=0.95, arm_out=0.48, twist=0.32, hip_sway=0.22, head_lean=0.12, bob=0.055),
        run_style=_gait(
            2.0,
            lean=0.4, thigh=1.05, knee=1.5, kick=0.95, shin_base=0.22,
            arm=1.15, arm_r=1.15, arm_out=0.78, elbow=0.8, elbow_r=0.8,
            bob=0.14, twist=0.58, hip_sway=0.36, head_lean=0.34, head=0.2, head_sway=0.22,
            neck=0.24, neck_osc=0.14, ankle=0.4,
        ),
    )
    finish_character(
        "plainswalker",
        arm,
        parts,
        rig,
        "hips",
        ["foot.L", "foot.R"],
        poses,
        {"idle": 48, "walk": 36, "run": 22, "attack": 20, "hit": 14},
    )


def build_bristle():
    log("Bristle")
    reset_scene()
    p = dict(
        hip_z=0.58, spine_z=0.70, chest_z=0.86, neck_z=1.00, head_z=1.06, head_top=1.30,
        shoulder_x=0.24, shoulder_z=0.94, elbow_z=0.68, hand_z=0.46,
        hip_x=0.13, knee_z=0.30, ankle_z=0.06,
        torso_r=0.22, neck_r=0.07, head_r=0.145, arm_r=0.06, thigh_r=0.09, shin_r=0.07,
        head_scale=(1.2, 0.95, 0.95),
    )
    bones = humanoid_bones(p)
    bones.append(dict(
        name="quill",
        head=(0.0, 0.12, p["chest_z"]),
        tail=(0.0, 0.42, p["head_z"] + 0.05),
        parent="spine",
    ))
    arm = build_armature(bones)
    mat = make_material("bristle", {
        "skin": (0.64, 0.48, 0.40),
        "leather": (0.48, 0.30, 0.20),
        "bone": (0.82, 0.74, 0.58),
        "cloth": (0.50, 0.28, 0.18),
        "wood": (0.46, 0.30, 0.16),
        "dark": (0.14, 0.09, 0.08),
        "hide": (0.55, 0.34, 0.20),
        "horn": (0.32, 0.20, 0.14),
        "quill": (0.18, 0.11, 0.09),
        "metal": (0.45, 0.38, 0.28),
        "scale": (0.50, 0.36, 0.28),
        "belly": (0.72, 0.58, 0.46),
    })
    parts = []
    add_humanoid_body(arm, p, mat, parts, "skin", "leather")
    # Quill ridge.
    for i in range(8):
        t = i / 7.0
        origin = (0.0, 0.10 + t * 0.08, p["hip_z"] + 0.08 + t * (p["head_z"] - p["hip_z"]))
        direction = (0.0, 0.55, 0.85 - t * 0.3)
        length = 0.18 + (0.16 if 2 <= i <= 5 else 0.0)
        parts.append(add_cone(f"quill_{i}", origin, direction, 0.035, length, "quill", "quill", mat, segs=5))
    # Club held in the right hand, weighted to that hand so the swing carries it.
    hand_head, hand_tail = bone_pair(arm, "hand.R")
    club_dir = Vector((0.05, -1.0, -0.25)).normalized()
    handle_end = hand_tail + club_dir * 0.48
    parts.append(add_tube("club_handle", hand_tail, handle_end, 0.035, 0.04, "hand.R", "wood", mat, segs=5))
    parts.append(add_sphere("club_head", handle_end + club_dir * 0.08, 0.09, "hand.R", "wood", mat, scale=(1.0, 1.15, 1.0), u=7, v=5))
    rig = RigAnim(arm)
    calibrate_humanoid(rig, extras=(("quill", "quill", "tail"),))
    add_humanoid_side(rig)
    rig.calibrate_side("quill", "quill", "tail")

    def extra(kind, phase, spec, *rest):
        if kind == "idle":
            spec["quill"] = {"forward": 0.05 * math.sin(phase * math.tau)}
        elif kind == "cycle":
            wave = math.sin(phase * math.tau * 2.0)
            spec["quill"] = {"forward": 0.16 * wave, "side": 0.22 * math.sin(phase * math.tau)}
        elif kind == "attack":
            spec["hand.R"] = {"forward": rest[0] * 0.9}
            spec["quill"] = {"up": 0.2 * max(0.0, rest[0])}
        elif kind == "hit":
            spec["quill"] = {"down": 0.45 * rest[0]}

    # Hunched charge. The club arm (right) swings wider than the empty hand.
    poses = humanoid_poses(
        extra,
        walk_style=_gait(1.0, lean=0.38, thigh=0.72, knee=0.85, arm_r=0.9, arm_out=0.42, head_lean=0.18, bob=0.05),
        run_style=_gait(
            2.0,
            lean=0.78, thigh=1.02, knee=1.25, kick=1.1, shin_base=0.16,
            arm=0.85, arm_r=1.5, arm_out=0.72, elbow=0.55, elbow_r=1.15,
            bob=0.1, twist=0.32, hip_sway=0.22, head_lean=0.42, head_sway=0.18,
            neck=0.3, neck_osc=0.12, ankle=0.4,
        ),
    )
    finish_character(
        "bristle",
        arm,
        parts,
        rig,
        "hips",
        ["foot.L", "foot.R"],
        poses,
        {"idle": 40, "walk": 26, "run": 14, "attack": 16, "hit": 12},
    )


def build_strider():
    log("Strider")
    reset_scene()
    bones = [
        dict(name="root", head=(0, 0, 0), tail=(0, 0, 0.12), parent=None),
        dict(name="pelvis", head=(0, 0.08, 1.10), tail=(0, -0.25, 1.20), parent="root"),
        dict(name="chest", head=(0, -0.25, 1.20), tail=(0, -0.62, 1.32), parent="pelvis"),
        dict(name="neck", head=(0, -0.62, 1.32), tail=(0, -0.95, 1.72), parent="chest"),
        dict(name="head", head=(0, -0.95, 1.72), tail=(0, -1.22, 1.80), parent="neck"),
        dict(name="beak", head=(0, -1.18, 1.70), tail=(0, -1.62, 1.60), parent="head", roll=(0, 0, 1)),
        dict(name="tail", head=(0, 0.22, 1.08), tail=(0, 0.75, 0.92), parent="pelvis"),
        dict(name="tail2", head=(0, 0.75, 0.92), tail=(0, 1.25, 0.68), parent="tail"),
    ]
    for side, sx in (("L", 1.0), ("R", -1.0)):
        bones += [
            dict(name=f"thigh.{side}", head=(sx * 0.18, -0.02, 1.02), tail=(sx * 0.20, -0.04, 0.50), parent="pelvis"),
            dict(name=f"shin.{side}", head=(sx * 0.20, -0.04, 0.50), tail=(sx * 0.16, 0.02, 0.08), parent=f"thigh.{side}"),
            dict(
                name=f"foot.{side}",
                head=(sx * 0.16, 0.02, 0.08),
                tail=(sx * 0.16, -0.28, 0.045),
                parent=f"shin.{side}",
                roll=(0, 0, 1),
            ),
            dict(name=f"wing.{side}", head=(sx * 0.12, -0.32, 1.26), tail=(sx * 0.48, -0.48, 1.16), parent="chest"),
        ]
    bones += [
        dict(name="rider_hips", head=(0, 0.12, 1.46), tail=(0, 0.12, 1.60), parent="pelvis"),
        dict(name="rider_spine", head=(0, 0.10, 1.60), tail=(0, 0.08, 1.82), parent="rider_hips"),
        dict(name="rider_head", head=(0, 0.06, 1.82), tail=(0, 0.04, 2.02), parent="rider_spine"),
    ]
    for side, sx in (("L", 1.0), ("R", -1.0)):
        bones += [
            dict(name=f"rider_arm.{side}", head=(sx * 0.12, 0.08, 1.74), tail=(sx * 0.16, -0.22, 1.52), parent="rider_spine"),
            dict(name=f"rider_thigh.{side}", head=(sx * 0.10, 0.12, 1.46), tail=(sx * 0.14, -0.18, 1.32), parent="rider_hips"),
            dict(name=f"rider_shin.{side}", head=(sx * 0.14, -0.18, 1.32), tail=(sx * 0.14, -0.12, 1.12), parent=f"rider_thigh.{side}"),
        ]
    arm = build_armature(bones)
    mat = make_material("strider", {
        "skin": (0.48, 0.32, 0.22),
        "leather": (0.40, 0.22, 0.12),
        "bone": (0.86, 0.78, 0.60),
        "cloth": (0.55, 0.20, 0.14),
        "wood": (0.42, 0.26, 0.14),
        "dark": (0.12, 0.10, 0.08),
        "hide": (0.58, 0.36, 0.18),
        "horn": (0.70, 0.58, 0.36),
        "quill": (0.30, 0.28, 0.16),
        "scale": (0.40, 0.44, 0.26),
        "belly": (0.74, 0.62, 0.40),
        "metal": (0.62, 0.54, 0.36),
    })
    parts = []
    parts.append(add_sphere("body", (0, -0.12, 1.18), 0.46, "pelvis", "scale", mat, scale=(0.72, 1.45, 0.78), u=10, v=7))
    parts.append(add_sphere("belly", (0, -0.12, 1.02), 0.28, "pelvis", "belly", mat, scale=(0.7, 1.2, 0.55), u=8, v=5))
    tube_bone(arm, "chest", 0.22, 0.16, "scale", mat, parts, segs=7)
    tube_bone(arm, "neck", 0.11, 0.08, "scale", mat, parts, segs=6)
    tube_bone(arm, "head", 0.11, 0.09, "scale", mat, parts, segs=6)
    parts.append(add_sphere("crest_base", (0, -1.05, 1.84), 0.08, "head", "bone", mat, u=6, v=4))
    parts.append(add_cone("crest", (0, -1.02, 1.86), (0, -0.2, 1.0), 0.05, 0.28, "head", "bone", mat, segs=4))
    head, tail = bone_pair(arm, "beak")
    parts.append(add_cone("beak_mesh", head, tail - head, 0.07, (tail - head).length, "beak", "horn", mat, segs=5))
    # Eyes on the sides of the head.
    for sx in (-1, 1):
        parts.append(add_sphere(f"meye_{sx}", (sx * 0.09, -1.08, 1.78), 0.035, "head", "dark", mat, u=6, v=4))
    tube_bone(arm, "tail", 0.09, 0.06, "scale", mat, parts, segs=6)
    tube_bone(arm, "tail2", 0.055, 0.025, "scale", mat, parts, segs=5)
    for side in ("L", "R"):
        tube_bone(arm, f"thigh.{side}", 0.09, 0.07, "scale", mat, parts)
        tube_bone(arm, f"shin.{side}", 0.055, 0.04, "scale", mat, parts)
        a, b = bone_pair(arm, f"foot.{side}")
        parts.append(add_box(
            f"foot_{side}",
            ((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - 0.02, 0.04),
            (0.08, 0.30, 0.05),
            f"foot.{side}",
            "horn",
            mat,
        ))
        # Two claws.
        parts.append(add_cone(
            f"claw_{side}",
            (a.x, b.y, 0.04),
            (0, -1, 0),
            0.02,
            0.1,
            f"foot.{side}",
            "bone",
            mat,
            segs=4,
        ))
        wa, wb = bone_pair(arm, f"wing.{side}")
        parts.append(add_box(
            f"wing_{side}",
            ((wa.x + wb.x) * 0.5, (wa.y + wb.y) * 0.5, (wa.z + wb.z) * 0.5),
            (abs(wb.x - wa.x) + 0.08, 0.08, 0.28),
            f"wing.{side}",
            "scale",
            mat,
        ))
    # Rider, seated. The mount pelvis is the parent, so the rider rides.
    parts.append(add_box("saddle", (0, 0.08, 1.40), (0.28, 0.32, 0.08), "pelvis", "leather", mat))
    tube_bone(arm, "rider_hips", 0.07, 0.07, "cloth", mat, parts, segs=5)
    tube_bone(arm, "rider_spine", 0.07, 0.06, "cloth", mat, parts, segs=5)
    parts.append(add_sphere("rider_head", (0, 0.05, 1.92), 0.09, "rider_head", "skin", mat, u=7, v=5))
    parts.append(add_sphere("rider_eye_l", (0.035, -0.02, 1.94), 0.016, "rider_head", "dark", mat, u=5, v=4))
    parts.append(add_sphere("rider_eye_r", (-0.035, -0.02, 1.94), 0.016, "rider_head", "dark", mat, u=5, v=4))
    for side in ("L", "R"):
        tube_bone(arm, f"rider_arm.{side}", 0.035, 0.028, "skin", mat, parts, segs=5)
        tube_bone(arm, f"rider_thigh.{side}", 0.045, 0.04, "cloth", mat, parts, segs=5)
        tube_bone(arm, f"rider_shin.{side}", 0.035, 0.03, "skin", mat, parts, segs=5)
    rig = RigAnim(arm)
    for bone, probe, which in (
        ("pelvis", "chest", "head"),
        ("chest", "neck", "head"),
        ("neck", "beak", "head"),
        ("head", "beak", "tail"),
        ("beak", "beak", "tail"),
        ("tail", "tail2", "tail"),
        ("tail2", "tail2", "tail"),
        ("thigh.L", "foot.L", "head"),
        ("thigh.R", "foot.R", "head"),
        ("shin.L", "foot.L", "head"),
        ("shin.R", "foot.R", "head"),
        ("rider_spine", "rider_head", "head"),
        ("rider_head", "rider_head", "tail"),
        ("rider_arm.L", "rider_arm.L", "tail"),
        ("rider_arm.R", "rider_arm.R", "tail"),
        ("foot.L", "foot.L", "tail"),
        ("foot.R", "foot.R", "tail"),
        ("wing.L", "wing.L", "tail"),
        ("wing.R", "wing.R", "tail"),
    ):
        rig.calibrate(bone, probe, which)
    rig.calibrate_loc("pelvis", "pelvis", "head")
    for bone, probe, which in (
        ("pelvis", "thigh.L", "head"),
        ("thigh.L", "foot.L", "head"),
        ("thigh.R", "foot.R", "head"),
        ("chest", "wing.L", "tail"),
        ("neck", "head", "head"),
        ("head", "beak", "tail"),
        ("tail", "tail2", "head"),
        ("tail2", "tail2", "tail"),
        ("rider_spine", "rider_head", "head"),
    ):
        rig.calibrate_side(bone, probe, which)

    def idle(phase):
        breath = math.sin(phase * math.tau)
        return {
            "chest": {"forward": 0.04 * breath},
            "neck": {"forward": 0.06 * math.sin(phase * math.tau + 0.4)},
            "head": {"forward": 0.04 * math.sin(phase * math.tau + 1.0)},
            "tail": {"forward": 0.12 * math.sin(phase * math.tau)},
            "tail2": {"forward": 0.1 * math.sin(phase * math.tau + 0.4)},
            "pelvis": {"loc": 0.015 * breath},
            "rider_spine": {"forward": 0.04 * breath},
            "wing.L": {"up": 0.05 * breath},
            "wing.R": {"up": 0.05 * breath},
        }

    def cycle(phase, amp):
        s = math.sin(phase * math.tau)
        bob = amp["bob"] * (0.5 - 0.5 * math.cos(phase * math.tau * 2.0))

        def bend(sign_s):
            fwd = max(0.0, sign_s)
            back = max(0.0, -sign_s)
            return amp["knee"] * (fwd ** 1.1) + amp["kick"] * (back ** 1.25)

        return {
            "thigh.L": {"forward": amp["thigh"] * s, "side": amp["leg_out"] * s},
            "thigh.R": {"forward": -amp["thigh"] * s, "side": amp["leg_out"] * s},
            "shin.L": {"up": 0.18 + bend(s)},
            "shin.R": {"up": 0.18 + bend(-s)},
            "foot.L": {"forward": -amp["ankle"] * s, "up": amp["ankle"] * 0.65 * max(0.0, -s)},
            "foot.R": {"forward": amp["ankle"] * s, "up": amp["ankle"] * 0.65 * max(0.0, s)},
            "pelvis": {"loc": bob},
            "chest": {"forward": amp["lean"], "side": -amp["twist"] * s},
            "neck": {"forward": amp["neck"] + amp["thrust"] * s, "side": amp["neck_side"] * s},
            "head": {"forward": amp["head"] + 0.28 * s, "side": 0.12 * s},
            "beak": {"forward": 0.12 * s},
            "tail": {"forward": -amp["tail"] * s, "side": amp["tail_side"] * s},
            "tail2": {"forward": -amp["tail2"] * s, "side": amp["tail_side"] * 1.35 * s},
            "rider_spine": {"forward": amp["rider"] + 0.14 * s},
            "rider_head": {"forward": amp["rider"] * 0.45},
            "rider_arm.L": {"forward": -0.4 * s},
            "rider_arm.R": {"forward": 0.4 * s},
            "wing.L": {"up": 0.28 * max(0.0, s)},
            "wing.R": {"up": 0.28 * max(0.0, -s)},
        }

    def walk(phase):
        return cycle(phase, dict(
            thigh=0.78, knee=0.85, kick=0.55, ankle=0.35, leg_out=0.28, bob=0.05,
            lean=0.16, hip=0.1, twist=0.14, neck=0.08, thrust=0.16, neck_side=0.08,
            head=0.04, tail=0.28, tail2=0.18, tail_side=0.32, rider=0.16,
        ))

    def run(phase):
        # Avian sprint: big alternating strides, neck thrust, tail counter-wave, rider leaned in.
        return cycle(phase, dict(
            thigh=1.28, knee=1.45, kick=1.3, ankle=0.75, leg_out=0.55, bob=0.16,
            lean=0.42, hip=0.22, twist=0.36, neck=0.12, thrust=0.5, neck_side=0.22,
            head=0.08, tail=0.62, tail2=0.45, tail_side=0.7, rider=0.5,
        ))

    def attack(phase):
        if phase < 0.2:
            pck = phase / 0.2
        elif phase < 0.5:
            pck = 1.0
        else:
            pck = max(0.0, 1.0 - (phase - 0.5) / 0.5)
        return {
            "neck": {"down": 0.95 * pck},
            "head": {"down": 0.75 * pck},
            "beak": {"down": 0.35 * pck},
            "thigh.R": {"up": 0.55 * pck},
            "shin.R": {"up": 0.35 * pck},
            "rider_spine": {"forward": 0.3 * pck},
            "tail": {"up": 0.25 * pck},
            "wing.L": {"up": 0.4 * pck},
            "wing.R": {"up": 0.4 * pck},
        }

    def hit(phase):
        if phase < 0.3:
            k = math.sin((phase / 0.3) * math.pi * 0.5)
        else:
            k = max(0.0, 1.0 - (phase - 0.3) / 0.7)
        return {
            "neck": {"down": 0.4 * k},
            "head": {"up": 0.45 * k},
            "chest": {"down": 0.25 * k},
            "pelvis": {"loc": -0.03 * k},
            "tail": {"up": 0.5 * k},
            "rider_spine": {"down": 0.35 * k},
        }

    poses = {"idle": idle, "walk": walk, "run": run, "attack": attack, "hit": hit}
    finish_character(
        "strider",
        arm,
        parts,
        rig,
        "pelvis",
        ["foot.L", "foot.R"],
        poses,
        {"idle": 48, "walk": 32, "run": 16, "attack": 18, "hit": 12},
    )


def main():
    os.makedirs(MODEL_DIR, exist_ok=True)
    os.makedirs(BLEND_DIR, exist_ok=True)
    build_outrunner()
    build_plainswalker()
    build_bristle()
    build_strider()
    log("all four characters exported")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        traceback.print_exc()
        sys.exit(1)
