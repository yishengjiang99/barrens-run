# Dryreach

A standalone 3D multiplayer savanna game. Four original low-poly characters were modeled, rigged, and animated in Blender, then exported to glTF. The page is a static Vite + TypeScript + Three.js build with no accounts and no database.

Live site (after the GitHub Pages workflow runs on `main`): <https://yishengjiang99.github.io/barrens-run/>

## Play

- **W / ArrowUp** runs forward along the direction the body is facing. **S / ArrowDown** runs back. Holding **both mouse buttons** does the same run, and releasing either one stops it.
- **A / ArrowLeft** turns left. **D / ArrowRight** turns right. The camera and the body yaw together, the way BrowserCraft (mc4) does.
- **Q** strafes left. **E** strafes right.
- **Drag** with either mouse button looks and turns the camera and the body together. Vertical drag pitches the camera. Look motion is damped, so flicks settle instead of snapping. The chase camera sits centered behind the body.
- **Pointer lock (optional):** the menu's **Mouse look** setting can switch to pointer lock. The mouse then steers the body directly, clicks act at the crosshair, and **Esc** drops the lock and opens the menu; clicking back into the world re-locks. **Sensitivity** (0.4×–2.2×) sits beside it. Both persist between visits.
- **Left click** raycasts and selects a traveler, a grazer, a plains bird, or a camp object. A ring sits on the ground under it and the name shows in the HUD. A click on empty ground clears the selection.
- **Right click** uses a chest, banner, drum, or water sack when it is within 4 m. Otherwise it swings, turning to face the selection when there is one. **F** still uses whatever is within 2.5 m, including Sella, Oren, and Vessa when you stand beside them.
- The **wheel** zooms the camera between 2.5 m and 16 m. **Shift** sprints the same `run` clip. **Ctrl** sneaks at a slower pace. **Space** is a short hop (no double jump).
- The savanna keeps a day and night clock. Oren at Bristle Camp sets a short errand: dig red rock, trade with Sella at the crossing, gather sunstone shards, face Vessa Thorn, then the Cairn Warden on Bone Flats. The quest line stays in the HUD. Dusk skitters scatter, and thornbacks charge.
- The ground around you is diggable savanna blocks laid over Dryreach's heightfield. Hold **left click** to break the targeted block. **Right click** places the hotbar block, or opens a crafting table. **1–9** select the hotbar. **I** opens the pack and 2×2 crafting. **G** toggles Creative. In Creative, **F** or a double-tap of **Space** toggles flight; **Space** rises and **X** descends.
- **V** or the **Mic** button shares your microphone with people standing near you. The button is at least 44×44 px. Music mute does not silence voice.
- **Esc** clears a selection, or opens the menu when nothing is selected. **M** or the speaker button mutes the music only. Footsteps and other effects keep playing.
- Touch, including iPad: the left thumb steers a stick that appears under the finger. Push up to walk the way the camera faces, sideways to strafe, and down to step back. Pushing to the outer rim (or the **Run** button) sprints, and the ring lights. The right thumb drags anywhere on the open ground to look and turn, the way Minecraft does, with no mode switch. **Jump** sits at the bottom-right corner, with **Strike** above it and **Use** beside it. **Dig** holds to break the aimed block, **Place** sets the hotbar block, and **Pack** opens crafting. A short tap selects a target. A two-finger pinch zooms between 2.5 m and 16 m. Small rises underfoot are stepped up instead of snagging. **Enter the grass** starts play on that tap and unlocks audio.
- Phones play in landscape. After **Enter the grass**, the page asks for fullscreen and a landscape lock where the browser allows it (Android Chrome). iOS Safari cannot lock orientation. A phone held upright shows **Rotate your phone** instead of a squashed HUD. Layout uses safe-area insets and the visual viewport so an in-app browser that crops the page still keeps the stick, hotbar, and action buttons on screen.
- Keys are tracked by `event.code` and cleared when the window blurs. The frame step is capped at 0.05 s.

**Enter the grass** starts the music. The cursor stays free unless pointer lock is chosen in the menu.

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

Rooms hold up to 6 travelers. There are no accounts. Each person picks a character (two people may pick the same rig) and a name. The name defaults to `Walker 1`, can be edited in the menu, and is stored in `localStorage`.

Opening the page with no `#room=` hash joins the shared savanna. **Enter the grass** tries `PUB1` first. If nobody is hosting it, you claim `PUB1`. If it is already up, you connect and ask to join. The menu and the HUD show the room as `PUB1 · 2/6`.

When the host already has 6 players it answers `full`. The joiner drops that socket and tries `PUB2`, then `PUB3`, and so on (after `PUB9` the codes stay four letters: `PU10`, `PU11`, …). The first room with an open slot is the one you stay in. You do not have to type a code to end up with everyone else.

Private rooms still work:

1. **Create room** makes a 4-letter code such as `K7QH` and puts it in the URL hash: `#room=K7QH`.
2. **Join room**, or open a shared link, fills that code. **Enter the grass** connects, and a full private room does not roll into the public chain.
3. An explicit `#room=PUB1` stays on `PUB1` even when it is full. Only the no-code visit walks the public chain.

Signaling uses the public PeerJS broker (`0.peerjs.com`, TLS, port 443).

- The host peer id is deterministic: `drh` + the room code (`drhK7QH`). The first peer to claim that id is the host.
- If the id is taken, the joiner opens a random id `drm` + room + 6 characters and connects to the host.
- The host relays a roster (`hello` carries id, character, and name). The joiner then dials every other peer, so the room becomes a full WebRTC mesh. Snapshots are sent on those data channels, not through the broker.
- Your own body is client-authoritative. About 15 times a second you send `id`, `characterId`, `name`, `position`, `yaw`, `anim`, `animTime`, and `attacking`.
- The same mesh carries proximity voice. The peer with the lower id calls the other with `peer.call`. Until you turn the mic on, that call is answered with a silent stream, so you can already hear anyone nearby. Enabling the mic replaces the outgoing track. A closed peer drops the call and its audio nodes.

## Proximity voice

Voice is off until you ask for it. **V** or **Mic** calls `getUserMedia` with echo cancellation, noise suppression, and auto gain. Joining the grass never opens a permission prompt, and someone without a microphone can still hear the people next to them. Turning the mic off sets `track.enabled` to false. A denied or missing microphone shows a short note and does not throw.

Each remote voice goes through its own graph, not the music mute: distance lowpass, then a left and a right delay and gain, then a stereo merger. The mix is `computeVoiceSpatialParams`. You are at full volume within 4 m. Level falls off through 38 m and is silent past 45 m. A speaker on your left delays the right ear (and the other way around), and the far ear is a little quieter. The level is eased with `setTargetAtTime` so walking past someone does not click. A small mark lights on your mic button and beside a nameplate while that voice is actually making sound.

Chromium only feeds a `MediaStream` into WebAudio if the stream is also attached to an `<audio>` element. Those elements are muted, so you hear the spatialized bus and not a second dry copy.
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

Each `.glb` is one skinned mesh, one armature, one packed procedural texture, and five clips named exactly `idle`, `walk`, `run`, `attack`, and `hit`. `walk` and `run` are in-place (no root travel). The run is built for the chase camera, which sits about 4–7 m behind the body: a deep lean, high knee and heel kick, arms clear of the torso, and a crisp vertical bounce. Outrunner leans into a long athletic stride, Plainswalker bounds with a swinging cloak, Bristle hunches and pumps the club arm, and Strider sprints on two avian legs with the neck, tail, and rider all in the cycle. Rebuild with Blender 4.2 LTS:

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
# The armature stays in pose mode during that call. REST mode makes the
# exporter write the bind pose on every frame, so walk and run never move.
```

Scene rate is 30 fps. Each clip is also pushed to an NLA track of the same name. In the game, `THREE.AnimationMixer` crossfades `idle`, `walk`, and `run`. Holding **W** plays `run` at full weight (a brisk jog). **Shift** keeps `run` at full weight and raises its time scale for the sprint. A remote mixer never reads the local keyboard; it plays the `anim` and `animTime` from that peer’s snapshots, including `run`.

## The place

Dryreach is a seeded 400×400 m savanna: the same height for every client. Six named reaches — Four-Roads Crossing, Bristle Camp, Red Mesa Overlook, Sunstone Ruins, Bone Flats, and Drybed Oasis — are described in `src/zones.ts`. `zoneWeights(x, z)` returns a blend weight for each reach so a music stem can follow the player. Crossing into a reach raises a serif banner. North and east are red mesas. A switchback climbs the north mesa onto Red Mesa Overlook; the other mesa faces stay sheer. The center is a packed-earth junction with four wooden signs (Redmesa Watch, Dustspire, Salt Cistern, Thorn Hollow), a stone ring, and a dry well. Everyone appears on a 4.5 m ring around that crossroads, between 3.5 m and 6.5 m from the hub and facing inward, so a full room is already standing together when you arrive. West is Bristle Camp: hide tents, drying racks, a crackling fire with rising embers, a banner, a drum, a water sack, and a cook-pot. North, a switchback climbs onto Red Mesa Overlook, with a timber lookout and a signal brazier. Northeast are the Sunstone Ruins (arch, broken pillars, sun-dial, chime-stone). Southeast, Bone Flats holds a ribcage arch and a giant skull. South, Drybed Oasis has a rippling pool, reeds, palms, stepping stones, and a timber footbridge. The north-up minimap draws the roads, the riverbed, the mesa plateau, and a marker for each reach. Eighty twisted flat-topped trees, boulders, sun-bleached bones, termite mounds, a wrecked cart, and three chests are scattered on the grass. Grass cards sway in the vertex shader. Birds and vultures circle on closed paths.

Late-afternoon sun, ACES filmic grading, soft shadows, drifting dust, and reddish-ochre fog. The sky dome carries a soft sun halo. One cloud sheet drifts across that sky with amber rims, and one volumetric shaft mesh drops god rays along the sun. Both are a single draw each, so the frame stays under 80 draw calls. Clouds crossing the sun dim the shafts and the sun together. Trees, rocks, grass, bones, and mounds are instanced.

## Music

**Enter the grass** starts a live generative score. It reads `zoneWeights` from `src/zones.ts` and crossfades the harmony, the drone, and which instruments speak as you walk. Four-Roads Crossing and the open grass stay in D Dorian: a low contrabass drone, sparse plucks, and a breathy flute between D4 and B4. Bristle Camp brings a frame-drum and conga pulse with a G/D fifth. Red Mesa Overlook and high ground open into slow horn swells and a wider plains reverb. Drybed Oasis leans D Mixolydian with softer plucks. Sunstone Ruins darkens to a Phrygian color, stone chimes, and a cello sigh. Bone Flats keeps a lonely pedal and short flute fragments. Phrases are question, breath, and answer, with a rest between them, so the line does not sit on a fixed loop. Running adds a little pulse. Standing still lets the drone and a soft pad take over.

The **Live / Track** button next to the speaker switches to **Red Mesa Dusk** (`public/music/dryreach-savanna.mp3`, 2:10, D Dorian, 68 BPM, -16.5 LUFS). That recording fades in on its own bus and crossfades each loop. The speaker button, and **M**, mute only the music bus. Wind, campfire, footsteps, and proximity voice stay up. If the mp3 cannot be fetched, Track falls back to the older synthesized loop.

## Sound effects

`public/sfx/` holds 15 trimmed, loudnorm-normalized mono MP3s made with the ElevenLabs Sound Effects API:

| File | Moment |
| --- | --- |
| `footstep_1.mp3`, `footstep_2.mp3`, `footstep_3.mp3` | Dry savanna steps |
| `jump.mp3`, `land.mp3` | Hop and dusty landing |
| `attack_outrunner.mp3` | Spear thrust, bone rattle |
| `attack_plainswalker.mp3` | Horn and shoulder sweep |
| `attack_bristle.mp3` | Club swing and thwack |
| `attack_strider.mp3` | Mount screech and lunge |
| `interact_drum.mp3` | Hide drum |
| `interact_chest.mp3` | Chest latch and creak |
| `interact_water.mp3` | Water sack |
| `interact_banner.mp3` | Banner in the wind |
| `bird_call_1.mp3`, `bird_call_2.mp3` | Hawks over the grass |

`ambience_savanna_wind.mp3` is a 16-second stereo bed of late-afternoon wind, dry grass, and faint cicadas. Two copies overlap and crossfade so the loop has no click. `ambience_campfire.mp3` is a 10-second mono crackle looped the same way and fed through the ITD spatializer at the west camp fire, so it pans and delays as you walk around the pit. Both stay on the effects bus, so muting music leaves them audible.

They are fetched from `import.meta.env.BASE_URL + 'sfx/…'` and decoded with `AudioContext.decodeAudioData`. If a file fails to decode, that one cue falls back to a short synthesized burst. Wind stays synthesized. Bird calls use the same clips, placed on the circling hawk paths.

Footsteps, jumps, landings, attacks, and `F` interactions are also sent on the mesh as `{ type: 'sfx', sfxId, x, y, z, characterId, seq }`. Each peer plays them at that world position. The listener is the local camera.

`computeSpatialParams(listenerPos, cameraRight, sourcePos)` in `src/spatial.ts` returns the mix:

- Distance gain is full inside 3 m, falls as inverse distance through 60 m, and is silent past 65 m.
- A lowpass drops from about 18 kHz nearby to about 1.6 kHz at the far edge.
- Horizontal pan is the source direction dotted with the camera's right axis. `MAX_ITD_SEC` is 0.8 ms. A source on the left delays the right ear only (`leftDelaySec === 0`, `rightDelaySec > 0`), so the left stream arrives first. A source on the right delays the left ear only. The far ear is also a little quieter (`1 - 0.35 * |pan|`).

The graph is `AudioBufferSource` → distance lowpass → left and right `DelayNode` → ear `GainNode` → `ChannelMerger(2)` → the effects bus. That bus is not behind the music mute.

## Pages

`.github/workflows/deploy.yml` runs `npm ci` and `npm run build` on a push to `main`, then deploys `dist/` with `actions/configure-pages`, `actions/upload-pages-artifact`, and `actions/deploy-pages`.
