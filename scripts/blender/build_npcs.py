"""Build Dryreach NPCs: trader, quest giver, rival, scavenger, thornback, and the Cairn Warden.

Run:
  blender --background --python scripts/blender/build_npcs.py
  blender --background --python scripts/blender/build_npcs.py -- sella

Each figure is a skinned mesh with a packed atlas and idle, walk, run, attack, and hit clips.
"""

from __future__ import annotations

import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(__file__))
import rebuild_cast as rc

SPECS = {
    "sella": dict(hip=0.96, spine=1.10, chest=1.32, neck=1.54, head=1.66, top=1.92, shoulder_x=0.18, shoulder_z=1.48, elbow=1.10, wrist=0.76, hip_x=0.10, knee=0.50, ankle=0.08, torso=0.14, neck_r=0.048, head_r=0.122, arm=0.046, thigh=0.074, shin=0.052, bulk=0.96),
    "oren": dict(hip=1.00, spine=1.14, chest=1.38, neck=1.60, head=1.72, top=1.98, shoulder_x=0.22, shoulder_z=1.54, elbow=1.14, wrist=0.78, hip_x=0.11, knee=0.52, ankle=0.08, torso=0.16, neck_r=0.052, head_r=0.128, arm=0.050, thigh=0.080, shin=0.056, bulk=1.05),
    "vessa": dict(hip=1.04, spine=1.18, chest=1.42, neck=1.66, head=1.78, top=2.04, shoulder_x=0.19, shoulder_z=1.58, elbow=1.16, wrist=0.80, hip_x=0.10, knee=0.54, ankle=0.08, torso=0.135, neck_r=0.046, head_r=0.118, arm=0.044, thigh=0.072, shin=0.050, bulk=0.90),
    "skitter": dict(hip=0.42, spine=0.50, chest=0.60, neck=0.70, head=0.78, top=0.96, shoulder_x=0.12, shoulder_z=0.66, elbow=0.50, wrist=0.38, hip_x=0.07, knee=0.22, ankle=0.05, torso=0.10, neck_r=0.04, head_r=0.09, arm=0.032, thigh=0.05, shin=0.038, bulk=1.05),
    "thornback": dict(hip=0.62, spine=0.74, chest=0.90, neck=1.02, head=1.10, top=1.28, shoulder_x=0.28, shoulder_z=0.98, elbow=0.74, wrist=0.52, hip_x=0.16, knee=0.32, ankle=0.07, torso=0.22, neck_r=0.07, head_r=0.14, arm=0.07, thigh=0.10, shin=0.08, bulk=1.35),
    "warden": dict(hip=1.28, spine=1.48, chest=1.78, neck=2.08, head=2.24, top=2.62, shoulder_x=0.38, shoulder_z=1.98, elbow=1.48, wrist=1.02, hip_x=0.18, knee=0.66, ankle=0.10, torso=0.28, neck_r=0.09, head_r=0.18, arm=0.09, thigh=0.13, shin=0.10, bulk=1.28),
}

PALS = {
    "sella": dict(skin=(0.66, 0.44, 0.28), leather=(0.42, 0.26, 0.12), bone=(0.90, 0.82, 0.62), cloth=(0.18, 0.38, 0.42), wood=(0.40, 0.24, 0.12), metal=(0.78, 0.62, 0.28), hide=(0.50, 0.32, 0.16), dark=(0.10, 0.07, 0.05), eye=(0.08, 0.05, 0.03)),
    "oren": dict(skin=(0.50, 0.34, 0.22), leather=(0.28, 0.18, 0.12), bone=(0.86, 0.78, 0.58), cloth=(0.46, 0.28, 0.14), wood=(0.36, 0.22, 0.12), metal=(0.62, 0.52, 0.32), hide=(0.40, 0.28, 0.16), dark=(0.09, 0.06, 0.05), eye=(0.08, 0.05, 0.03)),
    "vessa": dict(skin=(0.58, 0.36, 0.24), leather=(0.22, 0.12, 0.10), bone=(0.84, 0.74, 0.54), cloth=(0.42, 0.10, 0.12), wood=(0.34, 0.20, 0.10), metal=(0.70, 0.58, 0.36), hide=(0.36, 0.22, 0.14), dark=(0.08, 0.05, 0.04), eye=(0.12, 0.06, 0.04)),
    "skitter": dict(skin=(0.62, 0.46, 0.28), leather=(0.48, 0.34, 0.18), bone=(0.88, 0.80, 0.60), cloth=(0.55, 0.40, 0.22), wood=(0.40, 0.26, 0.14), metal=(0.60, 0.50, 0.30), hide=(0.58, 0.42, 0.24), dark=(0.10, 0.07, 0.05), eye=(0.06, 0.04, 0.03)),
    "thornback": dict(skin=(0.40, 0.28, 0.16), leather=(0.32, 0.22, 0.12), bone=(0.78, 0.68, 0.46), cloth=(0.36, 0.24, 0.12), wood=(0.34, 0.22, 0.12), metal=(0.55, 0.42, 0.26), hide=(0.46, 0.32, 0.16), dark=(0.08, 0.05, 0.04), eye=(0.16, 0.08, 0.03)),
    "warden": dict(skin=(0.46, 0.40, 0.34), leather=(0.34, 0.30, 0.26), bone=(0.72, 0.66, 0.52), cloth=(0.28, 0.32, 0.30), wood=(0.32, 0.24, 0.16), metal=(0.58, 0.52, 0.40), hide=(0.38, 0.34, 0.28), dark=(0.08, 0.07, 0.06), eye=(0.55, 0.28, 0.08)),
}


def gear_sella(arm, p, pal, mat, parts):
    cz = (p["head"] + p["top"]) * 0.5
    rc.sphere("hat", (0.0, 0.02, p["top"] - 0.02), p["head_r"] * 1.15, "head", "cloth", pal["cloth"], mat, parts, scale=(1.35, 1.15, 0.28), u=12, v=6)
    rc.sphere("crown", (0.0, 0.0, p["top"] + 0.06), p["head_r"] * 0.72, "head", "cloth", pal["cloth"], mat, parts, scale=(1.0, 0.9, 0.7), u=10, v=6)
    rc.sphere("satchel", (0.22, 0.10, p["hip"] + 0.02), 0.11, "hips", "leather", pal["leather"], mat, parts, scale=(0.7, 1.1, 1.2), u=8, v=6)
    rc.band("sash", p["hip"] + 0.04, p["hip_x"] * 2.1, p["torso"] * 1.05, "hips", "cloth", pal["cloth"], mat, parts, thick=0.03)
    for i, x in enumerate((-0.04, 0.0, 0.04)):
        rc.sphere(f"bead_{i}", (x, -0.08, p["neck"] - 0.04), 0.018, "neck", "metal", pal["metal"], mat, parts, u=6, v=4)
    _ = cz


def gear_oren(arm, p, pal, mat, parts):
    rc.sphere("hood", (0.0, 0.06, (p["head"] + p["top"]) * 0.5 + 0.04), p["head_r"] * 1.28, "head", "cloth", pal["cloth"], mat, parts, scale=(1.22, 1.18, 1.12), u=12, v=8)
    rc.sphere("beard", (0.0, -0.10, p["head"] - 0.06), p["head_r"] * 0.62, "head", "bone", pal["bone"], mat, parts, scale=(0.95, 0.55, 1.15), u=8, v=6)
    grip = Vector((-p["shoulder_x"] - 0.08, -0.06, p["wrist"] - 0.02))
    rc.loft(
        "staff",
        [grip + Vector((0.0, 0.0, 0.72)), grip, grip + Vector((0.02, 0.0, -0.78))],
        [(0.022, 0.022), (0.028, 0.028), (0.018, 0.018)],
        "hand.R",
        "wood",
        pal["wood"],
        mat,
        parts,
        segs=7,
        rigid=True,
    )
    rc.sphere("staff_knot", grip + Vector((0.0, 0.0, 0.76)), 0.055, "hand.R", "bone", pal["bone"], mat, parts, u=7, v=5)


def gear_vessa(arm, p, pal, mat, parts):
    rc.sphere("wrap", (0.0, 0.0, (p["head"] + p["top"]) * 0.5), p["head_r"] * 1.05, "head", "cloth", pal["cloth"], mat, parts, scale=(1.05, 0.95, 0.85), u=12, v=8)
    rc.band("belt", p["hip"] + 0.02, p["hip_x"] * 2.0, p["torso"], "hips", "leather", pal["leather"], mat, parts, thick=0.024)
    hand = Vector((-p["shoulder_x"] - 0.04, -0.08, p["wrist"] - 0.04))
    direction = Vector((-0.05, -0.15, -0.98)).normalized()
    rc.loft(
        "hook",
        [hand, hand + direction * 0.28, hand + direction * 0.52, hand + direction * 0.62 + Vector((-0.10, -0.02, 0.04))],
        [(0.028, 0.020), (0.032, 0.022), (0.038, 0.018), (0.014, 0.010)],
        "hand.R",
        "metal",
        pal["metal"],
        mat,
        parts,
        segs=6,
        rigid=True,
    )
    rc.sphere("pauldron", rc.bone_segment(arm, "shoulder.L")[1] + Vector((0.04, 0.0, 0.02)), 0.08, "shoulder.L", "leather", pal["leather"], mat, parts, scale=(1.2, 0.8, 0.7), u=8, v=6)


def gear_skitter(arm, p, pal, mat, parts):
    for side, sx in (("L", 1.0), ("R", -1.0)):
        rc.loft(
            f"ear_{side}",
            [(sx * 0.04, 0.0, p["top"] - 0.06), (sx * 0.08, 0.02, p["top"] + 0.16)],
            [(0.025, 0.012), (0.012, 0.006)],
            "head",
            "hide",
            pal["hide"],
            mat,
            parts,
            segs=6,
        )
    rc.sphere("tail", (0.0, 0.16, p["hip"] - 0.02), 0.05, "hips", "hide", pal["hide"], mat, parts, scale=(0.6, 1.8, 0.6), u=8, v=6)
    rc.sphere("snout", (0.0, -0.12, p["head"]), 0.045, "head", "skin", pal["skin"], mat, parts, scale=(0.7, 1.3, 0.6), u=8, v=6)


def gear_thornback(arm, p, pal, mat, parts):
    rc.sphere("shell", (0.0, 0.12, p["chest"] + 0.02), 0.34, "chest", "leather", pal["leather"], mat, parts, scale=(1.45, 1.25, 0.85), u=12, v=8)
    rc.loft(
        "horn",
        [(0.0, -0.10, p["head"] + 0.02), (0.0, -0.28, p["head"] + 0.08), (0.0, -0.46, p["head"] + 0.02)],
        [(0.06, 0.05), (0.04, 0.032), (0.01, 0.008)],
        "head",
        "bone",
        pal["bone"],
        mat,
        parts,
        segs=7,
    )
    for i, z in enumerate((p["spine"], p["chest"], p["neck"])):
        rc.sphere(f"plate_{i}", (0.0, 0.16, z), 0.07, "chest", "bone", pal["bone"], mat, parts, scale=(1.4, 0.45, 0.7), u=7, v=5)
    rc.sphere("snout", (0.0, -0.16, p["head"] - 0.02), 0.07, "head", "skin", pal["skin"], mat, parts, scale=(0.8, 1.2, 0.6), u=8, v=6)


def gear_warden(arm, p, pal, mat, parts):
    rc.sphere("helm", (0.0, 0.0, (p["head"] + p["top"]) * 0.5 + 0.02), p["head_r"] * 1.18, "head", "bone", pal["bone"], mat, parts, scale=(1.12, 1.05, 1.08), u=12, v=8)
    rc.sphere("crest", (0.0, 0.02, p["top"] + 0.10), 0.10, "head", "metal", pal["metal"], mat, parts, scale=(0.35, 0.7, 1.8), u=8, v=6)
    for side, sx in (("L", 1.0), ("R", -1.0)):
        shoulder = rc.bone_segment(arm, f"shoulder.{side}")[1]
        rc.sphere(f"stone_{side}", shoulder + Vector((sx * 0.06, 0.02, 0.04)), 0.14, f"shoulder.{side}", "hide", pal["hide"], mat, parts, scale=(1.3, 0.9, 0.8), u=8, v=6)
    rc.band("belt", p["hip"] + 0.04, p["hip_x"] * 2.2, p["torso"] * 1.1, "hips", "bone", pal["bone"], mat, parts, thick=0.04)
    rc.sphere("core", (0.0, -0.16, p["chest"]), 0.07, "chest", "metal", pal["metal"], mat, parts, u=8, v=6)


GEAR = {
    "sella": gear_sella,
    "oren": gear_oren,
    "vessa": gear_vessa,
    "skitter": gear_skitter,
    "thornback": gear_thornback,
    "warden": gear_warden,
}


def build_one(name):
    p = SPECS[name]
    pal = PALS[name]
    rc.reset()
    arm = rc.build_armature(rc.humanoid_bones(p))
    mat = rc.make_material(name)
    parts = []
    rc.add_body(arm, p, pal, mat, parts, bulk=p["bulk"])
    GEAR[name](arm, p, pal, mat, parts)
    for part in parts:
        rc.skin_part(part, arm)
    body = rc.join_parts(parts)
    rc.bind(body, arm)
    rc.finish_image()
    clips = rc.animate_human(arm, p, name)
    rc.push_nla(arm, clips)
    if arm.animation_data:
        arm.animation_data.action = None
        for track in arm.animation_data.nla_tracks:
            track.mute = False
    blend = os.path.join(rc.BLEND_DIR, f"{name}.blend")
    glb = os.path.join(rc.MODEL_DIR, f"{name}.glb")
    bpy.ops.wm.save_as_mainfile(filepath=blend)
    rc.export_glb(arm, body, glb)
    rc.inspect(glb)
    rc.log("built", name, os.path.getsize(glb))


def main():
    os.makedirs(rc.BLEND_DIR, exist_ok=True)
    os.makedirs(rc.MODEL_DIR, exist_ok=True)
    wanted = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    names = wanted or list(SPECS)
    for name in names:
        rc.log("build", name)
        build_one(name)
    rc.log("npcs built")


if __name__ == "__main__":
    main()
