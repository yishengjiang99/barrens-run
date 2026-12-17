# Dryreach

A standalone 3D multiplayer savanna game. Four original low-poly characters were modeled, rigged, and animated in Blender, then exported to glTF. The page is a static Vite + TypeScript + Three.js build with no accounts and no database.

Live site (after the GitHub Pages workflow runs on `main`): <https://yishengjiang99.github.io/barrens-run/>

## Play

- **W / ArrowUp** moves along the camera’s forward. **S / ArrowDown** moves back.
- **A / ArrowLeft** strafes left on screen. **D / ArrowRight** strafes right on screen. These are strafes, not a tank turn.
- **Mouse X** yaws the chase camera. **Mouse Y** pitches it, clamped so the camera cannot flip over.
- The body turns smoothly toward the move direction. Hold the **right mouse button** to look around without turning the body.
- **Left mouse** attacks. **Shift** runs. **Space** is a short hop (no double jump).
- **F** uses a camp object or chest within 2.5 m: the camp banner, the hide drum, the water sack, and three chests. A prompt shows the object’s name when you are close enough.
- **Esc** releases the mouse and opens the menu. **M** or the speaker button mutes the music only. Footsteps and other effects keep playing.
- Touch: the left stick moves, a drag on the right looks, and the Jump / Use / Strike buttons are at least 44×44 px.
- Keys are tracked by `event.code` and cleared when the window blurs. The frame step is capped at 0.05 s.

Click the scene (or **Enter the grass**) to lock the pointer and start the music.

## Run locally

```bash
npm ci
npm run dev
```

Production build, served from `dist/`:

```bash
npm ci
npm run build
npm run preview
```

`vite.config.ts` sets `base: './'`, so the same `dist/` works in `vite preview`, any static folder, and GitHub Pages at `/barrens-run/`. The build does not commit `node_modules` or `dist/`.

## Multiplayer

Rooms hold 2 to 6 travelers. There are no accounts. Each person picks a character (two people may pick the same rig) and a name. The name defaults to `Walker 1`, can be edited in the menu, and is stored in `localStorage`.

1. **Create room** makes a 4-letter code such as `K7QH` and puts it in the URL hash: `#room=K7QH`.
2. **Join room**, or open a shared link, fills that code. **Enter the grass** connects.
3. Solo play needs no code. If you are alone in a room, the world still runs.

Signaling uses the public PeerJS broker (`0.peerjs.com`, TLS, port 443).

- The host peer id is deterministic: `drh` + the room code (`drhK7QH`). The first peer to claim that id is the host.
- If the id is taken, the joiner opens a random id `drm` + room + 6 characters and connects to the host.
- The host relays a roster (`hello` carries id, character, and name). The joiner then dials every other peer, so the room becomes a full WebRTC mesh. Snapshots are sent on those data channels, not through the broker.
- Your own body is client-authoritative. About 15 times a second you send `id`, `characterId`, `name`, `position`, `yaw`, `anim`, `animTime`, and `attacking`.
- Everyone else is drawn by interpolating the last two snapshots. Their `AnimationMixer` is driven only by `anim` and `animTime` from those snapshots.
- A closed link is retried a few times. A peer who stops sending is removed within 3 seconds. Refreshing one page does not tear down the others; the old id drops out and the new page joins again.

## Characters

Blender files (saved by `scripts/blender/build_characters.py`):

| File | Character |
| --- | --- |
| `blender/outrunner.blend` | Outrunner — tall, long arms, leather and bone, spear on the back |
| `blender/plainswalker.blend` | Plainswalker — heavy shoulders, curved horns, hide cloak |
| `blender/bristle.blend` | Bristle — short, quilled back, club in hand |
| `blender/strider.blend` | Strider — rider on a two-legged bird-lizard; the mount walks, runs, and attacks |

Runtime files: `public/models/outrunner.glb`, `plainswalker.glb`, `bristle.glb`, `strider.glb`.

Each `.glb` is one skinned mesh, one armature, one packed procedural texture, and five clips named exactly `idle`, `walk`, `run`, `attack`, and `hit`. `walk` and `run` are in-place (no root travel). Rebuild with Blender 4.2 LTS:

```bash
blender --background --python scripts/blender/build_characters.py
```

Exact glTF export call:

```python
bpy.ops.export_scene.gltf(
    filepath=path,
    export_format="GLB",              # glTF Binary
    use_selection=True,
    export_yup=True,                   # Y-up
    export_apply=True,                 # apply modifiers; scale is already applied in meters
    export_draco_mesh_compression_enable=False,  # Draco off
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
    export_image_format="AUTO",       # textures packed into the .glb
    export_texcoords=True,
    export_normals=True,
    export_anim_slide_to_zero=False,
    export_bake_animation=False,
)
```

Scene rate is 30 fps. Each clip is also pushed to an NLA track of the same name. In the game, `THREE.AnimationMixer` crossfades `idle` → `walk` → `run` from speed. Left click plays `attack` and blends back. A remote mixer never reads the local keyboard.

## The place

Dryreach is a seeded 400×400 m savanna: the same height for every client. North and east are red mesas you cannot walk through. The center is a packed-earth junction with four wooden signs (Redmesa Watch, Dustspire, Salt Cistern, Thorn Hollow), a stone ring, and a dry well. West is a bristle camp (huts, drying racks, a crackling fire, banner, drum, water sack). South is a cracked riverbed and a watering hole. Eighty twisted flat-topped trees, boulders, sun-bleached bones, termite mounds, a wrecked cart, and three chests are scattered on the grass. Grass cards sway in the vertex shader. Eight ambient creatures follow baked closed paths. A north-up minimap sits in the corner.

Late-afternoon sun, long shadows, drifting dust, a warm sky, and reddish-ochre fog. Trees, rocks, grass, bones, and mounds are instanced so a frame stays under 80 draw calls.

## Music

The score is synthesized in the Web Audio API (nothing is sampled from a recording): a ~90 second loop in 6/8 with a hand drum, a low plucked string, a breathy flute, and a soft shaker. Inside the west camp, a second layer a fifth higher fades in. The audio context starts on **Enter the grass**. Wind and a bird call sit on the effects bus, so muting music leaves footsteps, the attack slap, and the camp sounds.

## Pages

`.github/workflows/deploy.yml` runs `npm ci` and `npm run build` on a push to `main`, then deploys `dist/` with `actions/configure-pages`, `actions/upload-pages-artifact`, and `actions/deploy-pages`.
