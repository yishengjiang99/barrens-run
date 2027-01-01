#!/usr/bin/env python3
"""Rebuild walk and run on the existing Dryreach armatures, in pose mode.

The old cycles were one sine. The hips rose when the feet were farthest
apart and sank when the legs passed, so the body had no weight, the run
never left the ground, and the feet could not stay planted at the speed
the game actually moves (walk 3.5 m/s, run 7.5 m/s).

This keys every frame from a four-pose cycle (contact, down, passing, up),
solved with a two-bone IK so the stance foot travels backward at the game
speed. The cycle starts on the passing pose so it blends out of idle.
Pose bones are evaluated in pose mode; the exporter is left on POSE so it
does not sample the rest pose.

Run:
  blender --background blender/outrunner.blend --python scripts/blender/rebuild_gaits.py -- outrunner
  blender --background blender/outrunner.blend --python scripts/blender/rebuild_gaits.py -- outrunner --render
"""

from __future__ import annotations

import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_characters as bc

FPS = 30
ROOT = bc.ROOT
MODEL_DIR = bc.MODEL_DIR
ART = os.environ.get("GAIT_ART", "/opt/cursor/artifacts/gait")

WALK_SPEED = 3.5
RUN_SPEED = 7.5


def log(msg):
    print(msg, flush=True)


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def wrap_phase(p):
    return p % 1.0


def smoothstep(u):
    u = clamp(u, 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def aim_bone(pb, head, target, twist_hint):
    direction = target - head
    if direction.length < 1e-6:
        return
    y_axis = direction.normalized()
    x_axis = twist_hint.cross(y_axis)
    if x_axis.length < 1e-6:
        x_axis = Vector((0.0, 0.0, 1.0)).cross(y_axis)
    if x_axis.length < 1e-6:
        x_axis = Vector((1.0, 0.0, 0.0))
    x_axis.normalize()
    z_axis = x_axis.cross(y_axis).normalized()
    x_axis = y_axis.cross(z_axis).normalized()
    rot = Matrix((x_axis, y_axis, z_axis)).transposed().to_4x4()
    pb.matrix = Matrix.Translation(head) @ rot


def solve_two_bone(hip, ankle, l1, l2, pole):
    delta = ankle - hip
    dist = delta.length
    if dist < 1e-6:
        delta = Vector((0.0, -1.0, 0.0))
        dist = 1.0
    maxd = max(l1, l2) + min(l1, l2) - 0.008
    mind = abs(l1 - l2) + 0.008
    dist = clamp(dist, mind, maxd)
    ankle = hip + delta.normalized() * dist
    d = (ankle - hip).normalized()
    cos_a = clamp((l1 * l1 + dist * dist - l2 * l2) / (2.0 * l1 * dist), -1.0, 1.0)
    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))
    to_pole = pole - hip
    proj = to_pole - d * to_pole.dot(d)
    if proj.length < 1e-6:
        fallback = Vector((0.0, -1.0, 0.2))
        proj = fallback - d * fallback.dot(d)
    bend = proj.normalized()
    knee = hip + d * (l1 * cos_a) + bend * (l1 * sin_a)
    return knee, ankle


def unwrap_euler(prev, cur):
    out = []
    for a, b in zip(prev, cur):
        while b - a > math.pi:
            b -= math.tau
        while a - b > math.pi:
            b += math.tau
        out.append(b)
    return tuple(out)


def clear_action(action):
    curves = bc._channelbag(action, create=False)
    if curves is not None:
        for fc in list(curves):
            curves.remove(fc)


def bone_len(arm, name):
    return arm.data.bones[name].length


def probe_location(arm, bone, goal):
    pb = arm.pose.bones[bone]
    pb.location = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()
    base = pb.head.copy()
    best = None
    for axis in range(3):
        for sign in (1.0, -1.0):
            loc = [0.0, 0.0, 0.0]
            loc[axis] = sign * 0.1
            pb.location = loc
            bpy.context.view_layer.update()
            score = (pb.head - base).dot(goal)
            if best is None or score > best[0]:
                best = (score, axis, sign)
    pb.location = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()
    if best is None or best[0] < 0.02:
        return None
    return (best[1], best[2])


class RigMeasure:
    def __init__(self, arm, kind):
        self.arm = arm
        self.kind = kind
        self.hip_name = "pelvis" if kind == "bird" else "hips"
        bpy.context.view_layer.update()
        hip = arm.pose.bones[self.hip_name]
        thigh = arm.pose.bones["thigh.L"]
        foot = arm.pose.bones["foot.L"]
        self.hip_rest = hip.head.copy()
        self.thigh_x = thigh.head.x
        self.plant_z = foot.head.z
        self.foot_len = max(0.12, (foot.tail - foot.head).length)
        self.l1 = bone_len(arm, "thigh.L")
        self.l2 = bone_len(arm, "shin.L")
        self.loc_side = probe_location(arm, self.hip_name, Vector((1.0, 0.0, 0.0)))
        self.leg = self.l1 + self.l2
        self.hip_z = thigh.head.z
        # How far the foot can sit from the hip joint, horizontally, at a given drop.
        log(
            f"  measure hip_z={self.hip_z:.3f} plant={self.plant_z:.3f} "
            f"L={self.leg:.3f} foot={self.foot_len:.3f}"
        )

    def max_travel(self, drop):
        """Front-to-back distance the ankle can cover while the hip stays put."""
        vert = (self.hip_z - drop) - self.plant_z
        vert = max(0.05, vert)
        half = math.sqrt(max(0.0, (self.leg * 0.98) ** 2 - vert * vert))
        return half * 2.0


def plan(meas, speed, duty, prefer_frames, drop):
    """Pick a frame count whose stance travel fits the leg."""
    chosen = prefer_frames
    travel = speed * duty * (prefer_frames / FPS)
    limit = meas.max_travel(drop)
    while travel > limit * 0.9 and chosen > 10:
        chosen -= 1
        travel = speed * duty * (chosen / FPS)
    return chosen, travel


def foot_target(phase, contact, duty, travel, lift, plant_z, foot_x, heel):
    """Ankle target and a toe-pitch hint in [-1, 1]. Positive pitches the toe up."""
    t = wrap_phase(phase - contact)
    y_front = -travel * 0.5
    y_back = travel * 0.5
    if t <= duty:
        u = t / duty
        y = y_front + (y_back - y_front) * u
        if u < 0.18:
            pitch = 1.0 - u / 0.18
            z = plant_z
        elif u < 0.62:
            pitch = 0.0
            z = plant_z
        else:
            k = (u - 0.62) / 0.38
            pitch = -k
            z = plant_z + heel * (k ** 1.15)
        return Vector((foot_x, y, z)), pitch, True
    u = (t - duty) / (1.0 - duty)
    # Mid-swing (the passing pose) puts the foot under the hip, knee ahead of it.
    y = y_back + (y_front - y_back) * smoothstep(u)
    if u < 0.4:
        k = math.sin(math.pi * u / 0.4 * 0.5)
    else:
        k = math.cos(math.pi * (u - 0.4) / 0.6 * 0.5)
    z = plant_z + lift * max(k, 0.35)
    pitch = 0.85 * k
    return Vector((foot_x, y, z)), pitch, False


def apply_ik_leg(arm, side, ankle, pole, meas):
    thigh = arm.pose.bones[f"thigh.{side}"]
    shin = arm.pose.bones[f"shin.{side}"]
    foot = arm.pose.bones[f"foot.{side}"]
    bpy.context.view_layer.update()
    hip = thigh.head.copy()
    knee, ankle = solve_two_bone(hip, ankle, meas.l1, meas.l2, pole)
    parent = thigh.parent.matrix.to_3x3() if thigh.parent else Matrix.Identity(3)
    twist = parent @ thigh.bone.matrix_local.to_3x3().col[0].xyz
    aim_bone(thigh, hip, knee, twist)
    bpy.context.view_layer.update()
    knee_now = thigh.tail.copy()
    twist_s = thigh.matrix.to_3x3() @ shin.bone.matrix_local.to_3x3().col[0].xyz
    aim_bone(shin, knee_now, ankle, twist_s)
    bpy.context.view_layer.update()
    return foot.head.copy()


def apply_foot(arm, side, pitch, foot_len):
    foot = arm.pose.bones[f"foot.{side}"]
    bpy.context.view_layer.update()
    head = foot.head.copy()
    # Rest feet point mostly along -Y. Pitch lifts or drops the toe.
    toe = head + Vector((0.0, -foot_len, foot_len * 0.22 * pitch + 0.01))
    twist = foot.matrix.to_3x3() @ foot.bone.matrix_local.to_3x3().col[0].xyz
    aim_bone(foot, head, toe, twist)


def upper_spec(kind, phase, style, gear):
    """Body, arms, and gear. Legs are solved afterwards."""
    w = math.tau * phase
    # +1 on the up pose, -1 on the down pose.
    wave = math.cos(4.0 * math.pi * (phase - 0.125))
    # loc_up raises the bone, so the value is negative when the body drops.
    drop = style["base_drop"] - wave * style["bob"]
    bob_loc = -drop
    # Hips over the planted leg. Positive X is the character's left.
    sway = style["sway"] * math.cos(math.tau * (phase - 0.375))
    twist = style["twist"] * math.sin(math.tau * (phase - 0.125))
    # Arms widest opposite the loaded leg, together on the passing pose.
    arm = -math.cos(math.tau * (phase - 0.375))
    # Run flexes on the landing and opens in the air.
    flex = style["flex"] * math.cos(4.0 * math.pi * (phase - 0.125))
    lean = style["lean"] + flex
    head_lag = -math.cos(math.tau * (phase - 0.375 - 0.06))
    spec = {
        "spine": {"forward": lean * 0.55, "side": twist * 0.35},
        "chest": {"forward": lean * 0.85, "side": -twist * 0.85},
        "neck": {"forward": style["neck"] - lean * 0.25, "side": -twist * 0.4},
        "head": {"forward": style["head"] + head_lag * style["head_sway"], "side": -twist * 0.25},
    }
    if kind == "bird":
        spec["pelvis"] = {"loc": bob_loc, "side": sway * 0.3}
        spec["neck"]["forward"] = style["neck"] + style["thrust"] * math.sin(w) - lean * 0.2
        spec["head"]["forward"] = style["head"] + 0.35 * math.sin(w - 0.4)
        spec["beak"] = {"forward": 0.08 * math.sin(w - 0.5)}
        spec["tail"] = {"forward": -style["tail"] * math.sin(w), "side": style["tail_side"] * math.sin(w)}
        spec["tail2"] = {"forward": -style["tail2"] * math.sin(w - 0.35), "side": style["tail_side"] * 1.2 * math.sin(w - 0.35)}
        spec["rider_spine"] = {"forward": style["rider"] + 0.12 * math.sin(w + 0.6)}
        spec["rider_head"] = {"forward": style["rider"] * 0.4}
        spec["rider_arm.L"] = {"forward": -0.45 * arm}
        spec["rider_arm.R"] = {"forward": 0.45 * arm}
        spec["wing.L"] = {"up": style["wing"] * max(0.0, math.sin(w))}
        spec["wing.R"] = {"up": style["wing"] * max(0.0, -math.sin(w))}
    else:
        spec["hips"] = {"loc": bob_loc, "side": sway * 0.35}
    if "spear" in gear:
        spec["spear"] = {"forward": 0.06 * math.sin(w - 0.7)}
    if "cloak" in gear:
        # The cloak is placed afterwards. Leaving it on the chest makes the
        # chest roll swing the hide around to the front, through the legs.
        spec["horn.L"] = {"side": 0.03 * math.sin(w - 0.4)}
        spec["horn.R"] = {"side": -0.03 * math.sin(w - 0.4)}
    if "quill" in gear:
        spec["quill"] = {"forward": 0.14 * math.sin(2 * w - 0.4), "side": 0.18 * math.sin(w - 0.25)}
    return spec


def styles_for(kind):
    human_walk = dict(
        bob=0.07, sway=0.4, twist=0.22, lean=0.0, flex=0.0,
        spine_lean=0.08, chest_lean=0.14, neck_lean=0.04,
        hand_reach=0.22, arm_drop=0.64,
        neck=0.0, head=0.0, head_sway=0.04, base_drop=0.18,
        lift=0.22, heel=0.16, duty=0.50, frames=20,
    )
    human_run = dict(
        bob=0.09, sway=0.16, twist=0.2, lean=0.0, flex=-0.14,
        spine_lean=0.16, chest_lean=0.26, neck_lean=0.08,
        hand_reach=0.32, arm_drop=0.48,
        neck=-0.04, head=-0.06, head_sway=0.04, base_drop=0.2,
        lift=0.48, heel=0.2, duty=0.30, frames=14,
    )
    if kind == "bird":
        walk = dict(
            bob=0.05, sway=0.35, twist=0.18, lean=0.22, flex=0.0,
            arm=0.2, arm_r=0.2, arm_out=0.0, elbow=0.2, elbow_r=0.2,
            neck=0.08, head=0.02, head_sway=0.06, base_drop=0.06,
            lift=0.32, heel=0.08, duty=0.46, frames=16,
            thrust=0.22, tail=0.32, tail2=0.22, tail_side=0.28, rider=0.12, wing=0.08,
        )
        run = dict(
            bob=0.08, sway=0.22, twist=0.28, lean=0.38, flex=-0.16,
            arm=0.2, arm_r=0.2, arm_out=0.0, elbow=0.2, elbow_r=0.2,
            neck=0.06, head=0.0, head_sway=0.08, base_drop=0.1,
            lift=0.48, heel=0.12, duty=0.32, frames=12,
            thrust=0.48, tail=0.62, tail2=0.4, tail_side=0.55, rider=0.28, wing=0.22,
        )
        return walk, run
    if kind == "heavy":
        human_walk = dict(human_walk, spine_lean=0.06, chest_lean=0.1, neck_lean=0.03, bob=0.06, hand_reach=0.18, arm_drop=0.7)
        human_run = dict(human_run, spine_lean=0.14, chest_lean=0.22, neck_lean=0.06, hand_reach=0.26, arm_drop=0.52)
    if kind == "short":
        human_walk = dict(human_walk, spine_lean=0.06, chest_lean=0.1, neck_lean=0.02, bob=0.045, base_drop=0.1, frames=16, hand_reach=0.14, arm_drop=0.48)
        human_run = dict(human_run, spine_lean=0.12, chest_lean=0.2, neck_lean=0.05, base_drop=0.12, frames=12, lift=0.32, hand_reach=0.2, arm_drop=0.36)
    return human_walk, human_run


PROFILES = {
    "outrunner": dict(kind="human", gear=("spear",), pole_y=-1.0),
    "plainswalker": dict(kind="heavy", gear=("cloak",), pole_y=-1.0),
    "bristle": dict(kind="short", gear=("quill",), pole_y=-1.0),
    "strider": dict(kind="bird", gear=(), pole_y=1.0),
}


def bake_character(name):
    profile = PROFILES[name]
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    mesh = bpy.data.objects["Body"]
    if "cloak" in profile["gear"]:
        ensure_cloak_hem(arm, mesh)
    bc.set_mode(arm, "POSE")
    arm.data.pose_position = "POSE"
    for pb in arm.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()

    rig = bc.RigAnim(arm)
    if profile["kind"] == "bird":
        bc_strider_calibrate(rig)
    else:
        extras = []
        if "spear" in profile["gear"]:
            extras.append(("spear", "spear", "tail"))
        if "cloak" in profile["gear"]:
            extras += [("cloak", "cloak", "tail"), ("horn.L", "horn.L", "tail"), ("horn.R", "horn.R", "tail")]
        if "quill" in profile["gear"]:
            extras.append(("quill", "quill", "tail"))
        bc.calibrate_humanoid(rig, extras=tuple(extras))
        bc.add_humanoid_side(rig)
        if "cloak" in profile["gear"]:
            rig.calibrate_side("cloak", "cloak", "tail")
        if "quill" in profile["gear"]:
            rig.calibrate_side("quill", "quill", "tail")

    for pb in arm.pose.bones:
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()
    meas = RigMeasure(arm, profile["kind"])
    walk_s, run_s = styles_for(profile["kind"])

    reports = {}
    for clip, style, speed in (("walk", walk_s, WALK_SPEED), ("run", run_s, RUN_SPEED)):
        frames = style["frames"]
        report = None
        for _ in range(5):
            frames, travel = plan(meas, speed, style["duty"], frames, style["base_drop"])
            style = dict(style, frames=frames)
            report = bake_clip(arm, rig, meas, profile, clip, style, speed, travel)
            log(
                f"  {clip}: {frames} frames ({frames / FPS:.3f}s) travel={travel:.3f}m "
                f"speed={speed:.2f} stance_v={report['stance_v']:.2f}"
            )
            if speed <= 0 or abs(report["stance_v"] - speed) / speed < 0.08:
                break
            # The leg could not cover that much ground, so take quicker steps.
            frames = max(8, int(round(frames * report["stance_v"] / speed)))
        reports[clip] = report
    if "cloak" in profile["gear"]:
        sway_idle_hem(arm)
        report_cloak_clearance(arm, mesh)
    # Put the pose back so the file opens on the passing pose of the walk.
    if arm.animation_data:
        walk = bpy.data.actions.get("walk")
        if walk:
            bc.bind_action(arm, walk)
    bpy.context.scene.frame_set(1)
    blend_path = os.path.join(bc.BLEND_DIR, f"{name}.blend")
    glb_path = os.path.join(MODEL_DIR, f"{name}.glb")
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    bc.export_glb(arm, mesh, glb_path)
    bc.inspect_glb(glb_path)
    return reports


def bc_strider_calibrate(rig):
    probes = [
        ("pelvis", "chest", "head"),
        ("chest", "neck", "head"),
        ("neck", "head", "head"),
        ("head", "beak", "tail"),
        ("beak", "beak", "tail"),
        ("tail", "tail2", "head"),
        ("tail2", "tail2", "tail"),
        ("thigh.L", "foot.L", "head"),
        ("thigh.R", "foot.R", "head"),
        ("shin.L", "foot.L", "head"),
        ("shin.R", "foot.R", "head"),
        ("foot.L", "foot.L", "tail"),
        ("foot.R", "foot.R", "tail"),
        ("rider_spine", "rider_head", "head"),
        ("rider_head", "rider_head", "tail"),
        ("rider_arm.L", "rider_arm.L", "tail"),
        ("rider_arm.R", "rider_arm.R", "tail"),
        ("wing.L", "wing.L", "tail"),
        ("wing.R", "wing.R", "tail"),
    ]
    for bone, probe, which in probes:
        if bone in rig.arm.pose.bones and probe in rig.arm.pose.bones:
            rig.calibrate(bone, probe, which)
    rig.calibrate_loc("pelvis", "pelvis", "head")
    for bone, probe, which in (
        ("pelvis", "thigh.L", "head"),
        ("chest", "wing.L", "tail"),
        ("neck", "head", "head"),
        ("tail", "tail2", "head"),
    ):
        if bone in rig.arm.pose.bones:
            rig.calibrate_side(bone, probe, which)


def bake_clip(arm, rig, meas, profile, clip, style, speed, travel):
    action = bpy.data.actions[clip]
    clear_action(action)
    if arm.animation_data is None:
        arm.animation_data_create()
    bc.bind_action(arm, action)
    frames = style["frames"]
    prev = {pb.name: (0.0, 0.0, 0.0) for pb in arm.pose.bones}
    samples = []
    for i in range(frames + 1):
        phase = (i % frames) / frames
        pose_frame(arm, rig, meas, profile, style, phase, travel)
        bpy.context.view_layer.update()
        frame = 1 + i
        for pb in arm.pose.bones:
            pb.rotation_mode = "XYZ"
            euler = unwrap_euler(prev[pb.name], tuple(pb.rotation_euler))
            pb.rotation_euler = euler
            prev[pb.name] = euler
            pb.keyframe_insert("rotation_euler", frame=frame)
            if pb.name in ("hips", "pelvis", "root", "cloak", "cloak2"):
                pb.keyframe_insert("location", frame=frame)
        foot_l = arm.pose.bones["foot.L"].head.copy()
        foot_r = arm.pose.bones["foot.R"].head.copy()
        samples.append((foot_l, foot_r))
    for fc in bc.iter_fcurves(action):
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"
        fc.update()
    ad = arm.animation_data
    if ad:
        for track in ad.nla_tracks:
            for strip in track.strips:
                if strip.action and strip.action.name == clip:
                    strip.action_frame_start = 1
                    strip.action_frame_end = 1 + frames
    return score_plant(samples, frames, style["duty"], speed)


def tilt_upright(pb, lean):
    """Tip an upright bone forward without flipping its roll. Positive lean moves the top toward -Y."""
    bpy.context.view_layer.update()
    head = pb.head.copy()
    rest = pb.bone.tail_local - pb.bone.head_local
    c, s = math.cos(lean), math.sin(lean)
    direction = Vector((rest.x, rest.y * c - rest.z * s, rest.y * s + rest.z * c))
    parent = pb.parent.matrix.to_3x3() if pb.parent else Matrix.Identity(3)
    twist = parent @ pb.bone.matrix_local.to_3x3().col[0].xyz
    aim_bone(pb, head, head + direction, twist)


def apply_arms(arm, phase, style):
    """Bent arms swinging in the sagittal plane, opposite the legs."""
    swing = -math.cos(math.tau * (phase - 0.375))
    reach = style["hand_reach"]
    drop = style["arm_drop"]
    for side, sign in (("L", 1.0), ("R", -1.0)):
        upper = arm.pose.bones[f"upper_arm.{side}"]
        lower = arm.pose.bones[f"lower_arm.{side}"]
        hand = arm.pose.bones[f"hand.{side}"]
        bpy.context.view_layer.update()
        shoulder = upper.head.copy()
        arm_swing = swing if side == "L" else -swing
        target = Vector((
            shoulder.x + sign * 0.05,
            shoulder.y - reach * arm_swing,
            shoulder.z - drop,
        ))
        pole = Vector((shoulder.x + sign * 0.5, shoulder.y + 0.02, shoulder.z - 0.2))
        elbow, target = solve_two_bone(shoulder, target, upper.bone.length, lower.bone.length, pole)
        aim_bone(upper, shoulder, elbow, Vector((sign, 0.0, 0.0)))
        bpy.context.view_layer.update()
        aim_bone(lower, upper.tail.copy(), target, Vector((sign, 0.0, 0.0)))
        bpy.context.view_layer.update()
        wrist = lower.tail.copy()
        aim_bone(hand, wrist, wrist + Vector((sign * 0.02, -0.06, -0.05)), Vector((sign, 0.0, 0.0)))


def pose_frame(arm, rig, meas, profile, style, phase, travel):
    for pb in arm.pose.bones:
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
    spec = upper_spec(profile["kind"], phase, style, profile["gear"])
    eulers, locs = rig.pose_from(spec)
    for bone, euler in eulers.items():
        if bone.startswith("thigh") or bone.startswith("shin") or bone.startswith("foot"):
            continue
        pb = arm.pose.bones.get(bone)
        if pb:
            pb.rotation_euler = euler
    for bone, loc in locs.items():
        pb = arm.pose.bones.get(bone)
        if pb:
            pb.location = loc
    # Shift the pelvis toward the planted foot so the front view traces a figure-8.
    shift = 0.075 * math.cos(math.tau * (phase - 0.375))
    side = meas.loc_side
    hip = arm.pose.bones.get(meas.hip_name)
    if hip and side:
        loc = list(hip.location)
        loc[side[0]] += side[1] * shift
        hip.location = loc
    bpy.context.view_layer.update()
    if profile["kind"] != "bird":
        wave = math.cos(4.0 * math.pi * (phase - 0.125))
        flex = style["flex"] * wave
        tilt_upright(arm.pose.bones["spine"], style["spine_lean"] + flex * 0.4)
        bpy.context.view_layer.update()
        tilt_upright(arm.pose.bones["chest"], style["chest_lean"] + flex)
        bpy.context.view_layer.update()
        tilt_upright(arm.pose.bones["neck"], style["neck_lean"] + flex * 0.25)
        bpy.context.view_layer.update()
        tilt_upright(arm.pose.bones["head"], style["neck_lean"] * 0.35)
        bpy.context.view_layer.update()
        apply_arms(arm, phase, style)
    pole_y = profile["pole_y"]
    for side, sign in (("L", 1.0), ("R", -1.0)):
        # Right leg is half a cycle later.
        foot_phase = phase if side == "L" else phase + 0.5
        contact = 0.25
        ankle, pitch, planted = foot_target(
            foot_phase, contact, style["duty"], travel, style["lift"],
            meas.plant_z, sign * meas.thigh_x, style["heel"],
        )
        # Stance keeps a soft knee. Swing throws the knee forward so the foot can pass.
        if planted:
            pole = Vector((sign * meas.thigh_x, pole_y * 0.25, meas.plant_z + 0.15))
        else:
            pole = Vector((sign * meas.thigh_x, pole_y * 1.1, meas.hip_z * 0.72))
        apply_ik_leg(arm, side, ankle, pole, meas)
        apply_foot(arm, side, pitch, meas.foot_len)
    if "cloak" in profile["gear"]:
        hang_cloak(arm, phase)


def ensure_cloak_hem(arm, mesh):
    """Split the lower hide onto its own bone and give the hem a soft rest drape.

    One bone can only tip the whole sheet. A second bone lets the hem lag
    while the shoulders stay close to the back.
    """
    if "cloak" not in arm.data.bones:
        return
    if "cloak2" not in arm.data.bones:
        bc.set_mode(arm, "EDIT")
        bones = arm.data.edit_bones
        eb = bones.new("cloak2")
        eb.head = (0.0, 0.30, 1.18)
        eb.tail = (0.0, 0.48, 0.50)
        eb.parent = bones["cloak"]
        eb.use_connect = False
        eb.use_deform = True
        try:
            eb.align_roll(Vector((0.0, -1.0, 0.0)))
        except Exception:
            pass
        bc.set_mode(arm, "OBJECT")
        log("  added cloak2")
    cloak = mesh.vertex_groups.get("cloak")
    cloak2 = mesh.vertex_groups.get("cloak2")
    if cloak is None:
        return
    if cloak2 is None:
        cloak2 = mesh.vertex_groups.new(name="cloak2")
    if not mesh.get("cloak_split"):
        stored = []
        for v in mesh.data.vertices:
            weight = 0.0
            for g in v.groups:
                if g.group == cloak.index:
                    weight = g.weight
                    break
            stored.append(weight)
        for index, weight in enumerate(stored):
            if weight < 0.02:
                continue
            z = mesh.data.vertices[index].co.z
            # 0 at the shoulders, 1 at the hem.
            t = clamp((1.28 - z) / 0.46, 0.0, 1.0)
            t = t * t * (3.0 - 2.0 * t)
            cloak.add([index], weight * (1.0 - t), "REPLACE")
            cloak2.add([index], weight * t, "REPLACE")
        mesh["cloak_split"] = 1
        log("  split cloak weights onto cloak2")
    if not mesh.get("cloak_curve"):
        # A few degrees of rest bend, so the hide is not a flat triangle
        # even before the hem starts to swing.
        pivot = Vector((0.0, 0.30, 1.18))
        moved = 0
        for v in mesh.data.vertices:
            if v.co.z > 1.32:
                continue
            weight = 0.0
            for g in v.groups:
                if g.group == cloak.index or g.group == cloak2.index:
                    weight += g.weight
            if weight < 0.2:
                continue
            rel = v.co - pivot
            amount = clamp((1.22 - v.co.z) / 0.75, 0.0, 1.0) * 0.14
            c, s = math.cos(amount), math.sin(amount)
            y = rel.y * c - rel.z * s
            z = rel.y * s + rel.z * c
            v.co = pivot + Vector((rel.x, y, z))
            moved += 1
        mesh["cloak_curve"] = 1
        mesh.data.update()
        log(f"  curved {moved} cloak verts")
    if not mesh.get("cloak_setback"):
        # The side edges of the sheet pass through the hips. Shift the
        # hanging part straight back so it stays vertical and clears them.
        moved = 0
        for v in mesh.data.vertices:
            weight = 0.0
            for g in v.groups:
                if g.group == cloak.index or g.group == cloak2.index:
                    weight += g.weight
            if weight < 0.2 or v.co.z > 1.48:
                continue
            t = clamp((1.48 - v.co.z) / 0.22, 0.0, 1.0)
            v.co.y += 0.14 * t
            moved += 1
        mesh["cloak_setback"] = 1
        mesh.data.update()
        log(f"  set cloak back on {moved} verts")


def _unrolled_chest(chest):
    """Chest aim rolls 180 degrees. Rebuild a frame that keeps the lean and faces +X left."""
    y_axis = chest.matrix.to_3x3().col[1].xyz.normalized()
    x_axis = Vector((1.0, 0.0, 0.0)) - y_axis * y_axis.x
    if x_axis.length < 1e-5:
        x_axis = Vector((0.0, 1.0, 0.0))
    x_axis.normalize()
    z_axis = x_axis.cross(y_axis).normalized()
    return Matrix((x_axis, y_axis, z_axis)).transposed()


def _pitch_back(rest, bend, sway):
    """Pitch a bind orientation further behind (+Y) and a little to the side."""
    c, s = math.cos(bend), math.sin(bend)
    pitch = Matrix(((1.0, 0.0, 0.0), (0.0, c, -s), (0.0, s, c)))
    c2, s2 = math.cos(sway), math.sin(sway)
    yaw = Matrix(((c2, -s2, 0.0), (s2, c2, 0.0), (0.0, 0.0, 1.0)))
    return yaw @ pitch @ rest


def hang_cloak(arm, phase):
    """Drape the hide down the back, with the hem lagging the hips.

    The chest roll would swing the sheet around to the front. This puts it
    back on the shoulders, nearly vertical, and bends only the lower bone.
    The hem trails a little and arrives late. It does not stick out as a board.
    """
    cloak = arm.pose.bones.get("cloak")
    chest = arm.pose.bones.get("chest")
    if cloak is None or chest is None:
        return
    bpy.context.view_layer.update()
    frame = _unrolled_chest(chest)
    # Rest attachment on the unrolled chest: close to the shoulders, just behind them.
    head = chest.head + frame @ Vector((0.0, 0.22, -0.14))
    lead = math.sin(math.tau * phase - 0.35)
    tilt = 0.03 + 0.035 * lead
    cloak.matrix = Matrix.Translation(head) @ _pitch_back(cloak.bone.matrix_local.to_3x3(), tilt, 0.02 * lead).to_4x4()
    hem = arm.pose.bones.get("cloak2")
    if hem is None:
        return
    bpy.context.view_layer.update()
    lag = math.sin(math.tau * phase - 1.15)
    side = math.sin(math.tau * phase - 1.55)
    # The hem folds. The shoulders do not. A small range still looks like a board.
    bend = 0.06 + 0.28 * lag
    hem_head = hem.head.copy()
    hem.matrix = Matrix.Translation(hem_head) @ _pitch_back(hem.bone.matrix_local.to_3x3(), bend, 0.18 * side).to_4x4()


def sway_idle_hem(arm):
    """A slow hem sway on the standing clip. The upper hide keeps its own idle keys."""
    action = bpy.data.actions.get("idle")
    hem = arm.pose.bones.get("cloak2")
    if action is None or hem is None:
        return
    curves = bc._channelbag(action, create=False)
    if curves is not None:
        for fc in list(curves):
            if "cloak2" in fc.data_path:
                curves.remove(fc)
    bc.bind_action(arm, action)
    start = int(action.frame_range[0])
    end = int(action.frame_range[1])
    span = max(1, end - start)
    prev = (0.0, 0.0, 0.0)
    for frame in range(start, end + 1):
        phase = ((frame - start) % span) / float(span)
        # Local +X swings the hem forward, into the calves. Keep the sway behind.
        bend = -0.10 + 0.05 * math.sin(math.tau * phase)
        side = 0.045 * math.sin(math.tau * phase - 0.7)
        euler = unwrap_euler(prev, (bend, 0.0, side))
        prev = euler
        bpy.context.scene.frame_set(frame)
        hem.rotation_mode = "XYZ"
        hem.rotation_euler = euler
        hem.location = (0.0, 0.0, 0.0)
        hem.keyframe_insert("rotation_euler", frame=frame)
        hem.keyframe_insert("location", frame=frame)
    for fc in bc.iter_fcurves(action):
        if "cloak2" not in fc.data_path:
            continue
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"
        fc.update()
    log("  idle hem sway")


def report_cloak_clearance(arm, mesh):
    cloak_ids = []
    leg_ids = []
    arm_ids = []
    cloak_groups = set()
    leg_groups = set()
    arm_groups = set()
    for group in mesh.vertex_groups:
        if group.name in ("cloak", "cloak2"):
            cloak_groups.add(group.index)
        elif group.name.startswith(("thigh", "shin", "foot")):
            leg_groups.add(group.index)
        elif "arm" in group.name or group.name.startswith(("hand", "shoulder")):
            arm_groups.add(group.index)

    def dominant(v):
        if not v.groups:
            return None
        return max(v.groups, key=lambda g: g.weight).group

    for v in mesh.data.vertices:
        g = dominant(v)
        if g in cloak_groups:
            cloak_ids.append(v.index)
        elif g in leg_groups:
            leg_ids.append(v.index)
        elif g in arm_groups:
            arm_ids.append(v.index)

    def coords(ids):
        deps = bpy.context.evaluated_depsgraph_get()
        ev = mesh.evaluated_get(deps)
        mw = ev.matrix_world
        me = ev.to_mesh()
        out = [mw @ me.vertices[i].co for i in ids]
        ev.to_mesh_clear()
        return out

    def minsep(a, b):
        best = 1e9
        for p in a:
            for q in b:
                d = (p - q).length
                if d < best:
                    best = d
        return best

    for clip in ("walk", "run", "idle"):
        action = bpy.data.actions.get(clip)
        if action is None:
            continue
        bc.bind_action(arm, action)
        start, end = int(action.frame_range[0]), int(action.frame_range[1])
        worst_leg = 1e9
        worst_arm = 1e9
        for frame in range(start, end):
            bpy.context.scene.frame_set(frame)
            bpy.context.view_layer.update()
            cloak = coords(cloak_ids)
            worst_leg = min(worst_leg, minsep(cloak, coords(leg_ids)))
            worst_arm = min(worst_arm, minsep(cloak, coords(arm_ids)))
        log(f"  clearance {clip}: legs {worst_leg:.3f} arms {worst_arm:.3f}")


def score_plant(samples, frames, duty, speed):
    """Stance foot should move backward (+Y) at the game speed."""
    speeds = []
    # Left foot stance is phases 0.25 .. 0.25+duty. Frame i is phase i/frames.
    start = int(round(0.25 * frames))
    count = max(2, int(round(duty * frames)))
    for k in range(count - 1):
        i0 = (start + k) % frames
        i1 = (start + k + 1) % frames
        dy = samples[i1][0].y - samples[i0][0].y
        speeds.append(dy * FPS)
    if not speeds:
        return {"stance_v": 0.0}
    mean = sum(speeds) / len(speeds)
    return {"stance_v": mean, "target": speed, "err": mean - speed}


def render_sheets(name):
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 400
    scene.render.resolution_y = 300
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    world = scene.world or bpy.data.worlds.new("GaitWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.72, 0.62, 0.46, 1.0)
        bg.inputs[1].default_value = 1.1
    if "GaitSun" not in bpy.data.objects:
        sun = bpy.data.lights.new("GaitSun", "SUN")
        sun.energy = 4.0
        sun_ob = bpy.data.objects.new("GaitSun", sun)
        scene.collection.objects.link(sun_ob)
        sun_ob.rotation_euler = (0.85, 0.15, 0.4)

    if "GaitGround" not in bpy.data.objects:
        bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 0, 0))
        ground = bpy.context.active_object
        ground.name = "GaitGround"
        mat = bpy.data.materials.new("GaitSand")
        mat.diffuse_color = (0.62, 0.5, 0.34, 1.0)
        ground.data.materials.append(mat)
    cam_data = bpy.data.cameras.new("GaitCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 3.4 if name != "bristle" else 2.4
    cam = bpy.data.objects.new("GaitCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    views = {
        "side": Vector((4.2, 0.15, 1.15 if name != "bristle" else 0.75)),
        "threeq": Vector((2.5, -3.1, 1.35 if name != "bristle" else 0.95)),
    }
    target_z = 1.0 if name != "bristle" else 0.62
    out_root = os.path.join(ART, name)
    os.makedirs(out_root, exist_ok=True)
    for clip, speed in (("walk", WALK_SPEED), ("run", RUN_SPEED)):
        action = bpy.data.actions[clip]
        bc.bind_action(arm, action)
        start = int(action.frame_range[0])
        end = int(action.frame_range[1])
        # Last frame duplicates the first. Render the unique frames.
        unique = list(range(start, end))
        for view, loc in views.items():
            folder = os.path.join(out_root, f"{clip}_{view}")
            os.makedirs(folder, exist_ok=True)
            cam.location = loc
            direction = Vector((0.0, 0.0, target_z)) - loc
            cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
            for n, frame in enumerate(unique):
                # In place, so each frame of the sheet is the pose, not the travel.
                arm.location = (0.0, 0.0, 0.0)
                scene.frame_set(frame)
                scene.render.filepath = os.path.join(folder, f"{n:02d}.png")
                bpy.ops.render.render(write_still=True)
        arm.location = (0.0, 0.0, 0.0)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    render = "--render" in argv
    names = [a for a in argv if not a.startswith("--")]
    if not names:
        raise SystemExit("pass a character name")
    for name in names:
        log(f"rebuild {name}")
        bake_character(name)
        if render:
            log(f"render {name}")
            render_sheets(name)
    log("gait rebuild done")


if __name__ == "__main__":
    main()
