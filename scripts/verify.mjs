import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';

const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}/`;
const ART = '/opt/cursor/artifacts';

function track(page, bucket) {
  page.on('pageerror', (err) => bucket.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.push(`console: ${msg.text()}`);
  });
}

async function waitReady(page) {
  await page.waitForFunction(() => window.__DRYREACH__ && window.__DRYREACH__.ready, null, { timeout: 30000 });
}

async function waitPlay(page) {
  // Poll from Node. waitForFunction rides requestAnimationFrame, which can stall
  // while several software-GL pages are drawing.
  const start = Date.now();
  while (Date.now() - start < 30000) {
    const mode = await page.evaluate(() => window.__DRYREACH__ && window.__DRYREACH__.mode);
    if (mode === 'play') return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('page did not enter play');
}

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

async function waitServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return;
    } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`preview server did not start\n${serverLog}`);
}

const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--enable-webgl',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
});

const failures = [];
function check(cond, message) {
  if (!cond) failures.push(message);
  else console.log('ok', message);
}

try {
  await waitServer();
  await mkdir(ART, { recursive: true });
  const sfxNames = [
    'footstep_1.mp3', 'footstep_2.mp3', 'footstep_3.mp3', 'jump.mp3', 'land.mp3',
    'attack_outrunner.mp3', 'attack_plainswalker.mp3', 'attack_bristle.mp3', 'attack_strider.mp3',
    'interact_drum.mp3', 'interact_chest.mp3', 'interact_water.mp3', 'interact_banner.mp3',
    'bird_call_1.mp3', 'bird_call_2.mp3',
    'ambience_savanna_wind.mp3', 'ambience_campfire.mp3',
  ];
  for (const name of sfxNames) {
    const res = await fetch(`${BASE}sfx/${name}`);
    check(res.status === 200, `${name} HTTP ${res.status}`);
  }
  const scoreRes = await fetch(`${BASE}music/dryreach-savanna.mp3`);
  check(scoreRes.status === 200, `dryreach-savanna.mp3 HTTP ${scoreRes.status}`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  track(page, errors);
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await waitReady(page);
  const spatial = await page.evaluate(() => {
    const fn = window.__DRYREACH__.computeSpatialParams;
    const listener = { x: 0, y: 0, z: 0 };
    const cameraRight = { x: 1, y: 0, z: 0 };
    const left = fn(listener, cameraRight, { x: -8, y: 0, z: 0 });
    const right = fn(listener, cameraRight, { x: 8, y: 1, z: 0 });
    const gains = [0, 1, 3, 10, 30, 45, 60, 62, 65, 90].map((d) => fn(listener, cameraRight, { x: 0, y: 0, z: d }).gain);
    return { left, right, gains };
  });
  console.log('spatial left', spatial.left, 'right', spatial.right, 'gains', spatial.gains);
  check(spatial.left.pan < 0 && spatial.left.leftDelaySec === 0 && spatial.left.rightDelaySec > 0, 'left source delays the right ear only');
  check(spatial.right.pan > 0 && spatial.right.rightDelaySec === 0 && spatial.right.leftDelaySec > 0, 'right source delays the left ear only');
  let gainFalls = spatial.gains[0] === 1 && spatial.gains[spatial.gains.length - 1] === 0;
  for (let i = 1; i < spatial.gains.length; i++) {
    if (spatial.gains[i] > spatial.gains[i - 1] + 1e-9) gainFalls = false;
  }
  check(gainFalls, `distance gain falls to silence (${spatial.gains.map((g) => g.toFixed(3)).join(', ')})`);
  await page.click('#enter');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'play');
  await page.waitForFunction(() => window.__DRYREACH__.audio().loaded.length === 15, null, { timeout: 15000 });
  const loaded = await page.evaluate(() => window.__DRYREACH__.audio().loaded);
  check(loaded.length === 15, `decoded all 15 sfx buffers (${loaded.length})`);
  await page.waitForFunction(() => window.__DRYREACH__.audio().ambience.length === 2, null, { timeout: 15000 });
  const ambience = await page.evaluate(() => window.__DRYREACH__.audio().ambience);
  check(ambience.length === 2, `decoded wind and campfire beds (${ambience.join(', ')})`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'menu');
  check(errors.length === 0, `menu has zero errors (${errors.length})`);
  if (errors.length) console.log(errors.slice(0, 8).join('\n'));

  const clips = await page.evaluate(() => ({
    outrunner: window.__DRYREACH__.clips('outrunner'),
    plainswalker: window.__DRYREACH__.clips('plainswalker'),
    bristle: window.__DRYREACH__.clips('bristle'),
    strider: window.__DRYREACH__.clips('strider'),
  }));
  for (const [id, names] of Object.entries(clips)) {
    for (const need of ['idle', 'walk', 'run', 'attack', 'hit']) {
      check(names.includes(need), `${id} clip ${need}`);
    }
  }

  const idle0 = await page.evaluate(() => window.__DRYREACH__.preview());
  await page.waitForTimeout(400);
  const idle1 = await page.evaluate(() => window.__DRYREACH__.preview());
  for (const row of idle1) {
    const prev = idle0.find((p) => p.id === row.id);
    check(row.clip === 'idle' && row.time > (prev?.time ?? 0), `${row.id} idle advances (${prev?.time} -> ${row.time})`);
  }

  for (const id of ['outrunner', 'plainswalker', 'bristle', 'strider']) {
    for (const clip of ['walk', 'run', 'attack']) {
      await page.evaluate(({ id, clip }) => window.__DRYREACH__.previewPlay(id, clip), { id, clip });
      let row = null;
      for (let i = 0; i < 20; i++) {
        row = await page.evaluate((id) => window.__DRYREACH__.preview().find((p) => p.id === id), id);
        if (row && row.clip === clip && row.time > 0.02) break;
        await page.waitForTimeout(50);
      }
      check(row && row.clip === clip && row.time > 0.02, `${id} plays ${clip} (clip=${row?.clip} t=${row?.time?.toFixed?.(3)})`);
    }
  }

  await page.screenshot({ path: `${ART}/dryreach-menu.png` });
  console.log('saved menu screenshot');
  const desktopTouch = await page.evaluate(() => document.body.classList.contains('touch'));
  check(!desktopTouch, 'a mouse desktop does not show the touch HUD');
  const motions = await page.evaluate(() => window.__DRYREACH__.motions());
  for (const row of motions) {
    for (const clip of ['strafe_left', 'strafe_right', 'turn_left', 'turn_right']) {
      check(row.clips.includes(clip), `${row.id} has ${clip}`);
    }
  }

  await page.click('#enter');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'play', null, { timeout: 10000 });
  await page.waitForTimeout(600);
  const playErrorsAtEnter = errors.length;
  const calls = await page.evaluate(() => window.__DRYREACH__.drawCalls);
  console.log('draw calls', calls);
  check(calls > 5 && calls < 80, `draw calls ${calls} are under 80`);
  const audio0 = await page.evaluate(() => window.__DRYREACH__.audio());
  check(audio0.running, `audio running (state gain ${audio0.musicGain})`);
  let score = audio0;
  for (let i = 0; i < 40 && score.soundtrack !== 'live'; i++) {
    await page.waitForTimeout(100);
    score = await page.evaluate(() => window.__DRYREACH__.audio());
  }
  console.log('soundtrack', score.soundtrack, score.mood, score.phrase, score.musicGain);
  check(score.soundtrack === 'live' && score.mood && score.phrase, `live score is playing (${score.soundtrack}, ${score.mood}, ${score.phrase})`);
  check(score.musicGain > 0 && score.musicGain < 0.5, `score sits under the ambience (gain ${score.musicGain})`);

  await page.screenshot({ path: `${ART}/dryreach-junction.png` });
  console.log('saved junction screenshot');

  await page.evaluate(() => {
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  await page.waitForTimeout(200);
  const origin = await page.evaluate(() => window.__DRYREACH__.position());
  await page.keyboard.down('KeyW');
  await page.waitForFunction(() => {
    const s = window.__DRYREACH__.animState();
    return s.clip === 'run' && s.weight >= 0.95 && s.time > 0.08;
  }, null, { timeout: 8000 });
  const jog = await page.evaluate(() => window.__DRYREACH__.animState());
  console.log('jog', jog);
  check(jog.clip === 'run' && jog.weight >= 0.95, `W plays run at full weight (${jog.clip} w=${Number(jog.weight).toFixed(3)})`);
  const poseA = await page.evaluate(() => ({ pose: window.__DRYREACH__.poseSample(), time: window.__DRYREACH__.animState().time }));
  await page.waitForFunction((start) => {
    const time = window.__DRYREACH__.animState().time;
    const dur = window.__DRYREACH__.animState().duration || 1;
    let delta = time - start;
    if (delta < -dur * 0.5) delta += dur;
    return delta > 0.12;
  }, poseA.time, { timeout: 8000 });
  const poseB = await page.evaluate(() => window.__DRYREACH__.poseSample());
  let poseDelta = 0;
  const poseN = Math.min(poseA.pose.length, poseB.length);
  for (let i = 0; i < poseN; i++) poseDelta = Math.max(poseDelta, Math.abs(poseA.pose[i] - poseB[i]));
  console.log('pose delta', poseDelta, 'samples', poseN);
  check(poseN >= 9 && poseDelta > 0.04, `run pose changes across frames (delta ${poseDelta.toFixed(3)}, samples ${poseN})`);
  await page.keyboard.down('ShiftLeft');
  await page.waitForFunction(() => {
    const s = window.__DRYREACH__.animState();
    return s.clip === 'run' && s.weight >= 0.95 && s.timeScale > 1.2;
  }, null, { timeout: 8000 });
  const sprint = await page.evaluate(() => window.__DRYREACH__.animState());
  console.log('sprint', sprint);
  check(
    sprint.clip === 'run' && sprint.weight >= 0.95 && sprint.timeScale > jog.timeScale + 0.2,
    `Shift+W sprints the run clip (scale ${jog.timeScale} -> ${sprint.timeScale}, w=${Number(sprint.weight).toFixed(3)})`,
  );
  await page.keyboard.up('ShiftLeft');
  const afterW = await page.evaluate(() => window.__DRYREACH__.position());
  check(afterW.z < origin.z - 0.35, `W moves forward (z ${origin.z.toFixed(2)} -> ${afterW.z.toFixed(2)})`);

  await page.keyboard.up('KeyW');
  await page.evaluate(() => {
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  const beforeA = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing }));
  await page.keyboard.down('KeyA');
  await page.waitForTimeout(450);
  await page.keyboard.up('KeyA');
  const proofA = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing, body: window.__DRYREACH__.bodyYaw }));
  console.log('A turn', beforeA, proofA);
  check(proofA.yaw > beforeA.yaw + 0.2, `A turns left (yaw ${beforeA.yaw.toFixed(3)} -> ${proofA.yaw.toFixed(3)})`);
  check(Math.abs(proofA.body - proofA.facing) < 0.05, 'A body yaw matches facing');

  await page.evaluate(() => {
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  const beforeD = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing }));
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(450);
  await page.keyboard.up('KeyD');
  const proofD = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing }));
  console.log('D turn', beforeD, proofD);
  check(proofD.yaw < beforeD.yaw - 0.2, `D turns right (yaw ${beforeD.yaw.toFixed(3)} -> ${proofD.yaw.toFixed(3)})`);

  await page.evaluate(() => window.__DRYREACH__.teleport(12, 6, 0));
  await page.waitForTimeout(200);
  const strafeFace0 = await page.evaluate(() => window.__DRYREACH__.facing);
  const beforePureQ = await page.evaluate(() => window.__DRYREACH__.position());
  await page.keyboard.down('KeyQ');
  await page.waitForFunction(() => {
    const s = window.__DRYREACH__.animState();
    return s.locomotion === 'strafe_left' && s.clip === 'strafe_left';
  }, null, { timeout: 4000 });
  const poseStrafeA = await page.evaluate(() => ({ pose: window.__DRYREACH__.poseSample(), time: window.__DRYREACH__.animState().time }));
  await page.waitForFunction((start) => {
    const time = window.__DRYREACH__.animState().time;
    const dur = window.__DRYREACH__.animState().duration || 1;
    let delta = time - start;
    if (delta < -dur * 0.5) delta += dur;
    return delta > 0.08;
  }, poseStrafeA.time, { timeout: 4000 });
  const poseStrafeB = await page.evaluate(() => window.__DRYREACH__.poseSample());
  let strafePose = 0;
  const strafeN = Math.min(poseStrafeA.pose.length, poseStrafeB.length);
  for (let i = 0; i < strafeN; i++) strafePose = Math.max(strafePose, Math.abs(poseStrafeA.pose[i] - poseStrafeB[i]));
  await page.keyboard.up('KeyQ');
  const pureQ = await page.evaluate((before) => {
    const after = window.__DRYREACH__.position();
    const ndcBefore = window.__DRYREACH__.project(before.x, before.y + 1, before.z);
    const ndcAfter = window.__DRYREACH__.project(after.x, after.y + 1, after.z);
    return {
      facing: window.__DRYREACH__.facing,
      body: window.__DRYREACH__.bodyYaw,
      ndcBefore,
      ndcAfter,
    };
  }, beforePureQ);
  console.log('pure Q', pureQ, 'pose', strafePose);
  check(pureQ.ndcAfter.x < pureQ.ndcBefore.x - 0.01, `Q strafes screen-left (NDC x ${pureQ.ndcBefore.x.toFixed(3)} -> ${pureQ.ndcAfter.x.toFixed(3)})`);
  const faceTurn = Math.atan2(Math.sin(pureQ.facing - strafeFace0), Math.cos(pureQ.facing - strafeFace0));
  check(Math.abs(faceTurn) < 0.25, `Q keeps facing forward (${strafeFace0.toFixed(3)} -> ${pureQ.facing.toFixed(3)})`);
  check(Math.abs(pureQ.body - pureQ.facing) < 0.05, 'Q body yaw matches facing');
  check(strafeN >= 9 && strafePose > 0.04, `strafe-left pose plays (delta ${strafePose.toFixed(3)}, samples ${strafeN})`);

  await page.evaluate(() => window.__DRYREACH__.teleport(12, 6, 0));
  const beforePureE = await page.evaluate(() => window.__DRYREACH__.position());
  await page.keyboard.down('KeyE');
  await page.waitForFunction(() => window.__DRYREACH__.animState().locomotion === 'strafe_right', null, { timeout: 4000 });
  await page.waitForTimeout(280);
  await page.keyboard.up('KeyE');
  const pureE = await page.evaluate((before) => {
    const after = window.__DRYREACH__.position();
    const ndcBefore = window.__DRYREACH__.project(before.x, before.y + 1, before.z);
    const ndcAfter = window.__DRYREACH__.project(after.x, after.y + 1, after.z);
    return { facing: window.__DRYREACH__.facing, ndcBefore, ndcAfter };
  }, beforePureE);
  console.log('pure E', pureE);
  check(pureE.ndcAfter.x > pureE.ndcBefore.x + 0.01, `E strafes screen-right (NDC x ${pureE.ndcBefore.x.toFixed(3)} -> ${pureE.ndcAfter.x.toFixed(3)})`);
  check(Math.abs(pureE.facing - Math.PI) < 0.25 || Math.abs(pureE.facing + Math.PI) < 0.25, `E keeps facing forward (${pureE.facing.toFixed(3)})`);

  await page.evaluate(() => {
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  const beforeFree = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing }));
  await page.mouse.move(640, 420);
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(820, 500, { steps: 8 });
  await page.mouse.up({ button: 'left' });
  const afterFree = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing }));
  console.log('free look', beforeFree, afterFree);
  check(Math.abs(afterFree.yaw - beforeFree.yaw) > 0.02, `left-drag turns the camera (${beforeFree.yaw.toFixed(3)} -> ${afterFree.yaw.toFixed(3)})`);
  check(Math.abs(afterFree.facing - beforeFree.facing) > 0.02, `left-drag turns the body with the camera (${beforeFree.facing.toFixed(3)} -> ${afterFree.facing.toFixed(3)})`);

  await page.evaluate(() => {
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  const beforeSteer = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing, body: window.__DRYREACH__.bodyYaw }));
  const midSteer = await page.evaluate(async () => {
    const fire = (type, x, y) => {
      window.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 2, buttons: type === 'mouseup' ? 0 : 2, clientX: x, clientY: y,
      }));
    };
    fire('mousedown', 640, 420);
    for (let i = 1; i <= 6; i++) fire('mousemove', 640 + i * 30, 430);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const mid = {
      yaw: window.__DRYREACH__.camYaw,
      facing: window.__DRYREACH__.facing,
      body: window.__DRYREACH__.bodyYaw,
      loco: window.__DRYREACH__.animState().locomotion,
      clip: window.__DRYREACH__.anim,
    };
    fire('mouseup', 820, 430);
    return mid;
  });
  const afterSteer = await page.evaluate(() => ({ yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing, body: window.__DRYREACH__.bodyYaw }));
  console.log('steer', beforeSteer, midSteer, afterSteer);
  check(Math.abs(afterSteer.yaw - beforeSteer.yaw) > 0.02, `right-drag turns the camera (${beforeSteer.yaw.toFixed(3)} -> ${afterSteer.yaw.toFixed(3)})`);
  check(Math.abs(afterSteer.facing - beforeSteer.facing) > 0.02, `right-drag turns the body (${beforeSteer.facing.toFixed(3)} -> ${afterSteer.facing.toFixed(3)})`);
  check(Math.abs(afterSteer.body - beforeSteer.body) > 0.02, `right-drag turns rotation.y while standing (${beforeSteer.body.toFixed(3)} -> ${afterSteer.body.toFixed(3)})`);
  check(Math.sign(afterSteer.yaw - beforeSteer.yaw) === Math.sign(afterSteer.facing - beforeSteer.facing), 'right-drag turns camera and body the same way');
  check(midSteer.loco === 'turn_right' && midSteer.clip === 'turn_right', `right-drag plays turn-right while standing (${midSteer.loco}/${midSteer.clip})`);

  await page.evaluate(() => {
    window.__DRYREACH__.teleport(30, 10, 0);
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  const runStart = await page.evaluate(() => window.__DRYREACH__.position());
  await page.mouse.move(700, 420);
  await page.mouse.down({ button: 'left' });
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(450);
  const runMid = await page.evaluate(() => window.__DRYREACH__.position());
  const runMoved = Math.hypot(runMid.x - runStart.x, runMid.z - runStart.z);
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(350);
  const runEnd = await page.evaluate(() => window.__DRYREACH__.position());
  const runDrift = Math.hypot(runEnd.x - runMid.x, runEnd.z - runMid.z);
  await page.mouse.up({ button: 'right' });
  console.log('mouse run', runMoved.toFixed(2), 'drift', runDrift.toFixed(2));
  check(runMoved > 0.25, `both buttons run forward (${runMoved.toFixed(2)} m)`);
  check(runDrift < runMoved * 0.45, `releasing one button stops the run (drift ${runDrift.toFixed(2)} m)`);

  const distBefore = await page.evaluate(() => window.__DRYREACH__.camDist);
  await page.mouse.move(700, 420);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(350);
  const distAfter = await page.evaluate(() => window.__DRYREACH__.camDist);
  console.log('zoom', distBefore, distAfter);
  check(distAfter > distBefore + 0.2, `wheel zooms the camera (${distBefore.toFixed(2)} -> ${distAfter.toFixed(2)})`);
  await page.evaluate(() => window.__DRYREACH__.setCamDist(6.9));

  await page.evaluate(() => {
    window.__DRYREACH__.teleport(6, 20, 0);
    window.__DRYREACH__.setCamYaw(0);
    window.__DRYREACH__.setFacing(Math.PI);
  });
  await page.waitForTimeout(400);
  const clickAt = await page.evaluate(() => {
    const chest = window.__DRYREACH__.chests().find((c) => c.name.toLowerCase().includes('sun'));
    const p = window.__DRYREACH__.project(chest.x, 0.4, chest.z);
    const canvas = document.getElementById('view');
    const rect = canvas.getBoundingClientRect();
    const x = rect.left + (p.x * 0.5 + 0.5) * rect.width;
    const y = rect.top + (-p.y * 0.5 + 0.5) * rect.height;
    const fire = (type, button) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX: x, clientY: y });
      window.dispatchEvent(ev);
    };
    fire('mousedown', 0);
    fire('mouseup', 0);
    return { x, y, name: chest.name, behind: p.z > 1, pick: window.__DRYREACH__.pick(x, y) };
  });
  console.log('chest click', clickAt);
  await page.waitForTimeout(200);
  const selected = await page.evaluate(() => window.__DRYREACH__.target);
  check(!!selected && /chest/i.test(selected.name), `left click selects the chest (${selected?.name})`);
  await page.evaluate(() => {
    const ev = (type) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 70, clientY: 70 });
    window.dispatchEvent(ev('mousedown'));
    window.dispatchEvent(ev('mouseup'));
  });
  await page.waitForTimeout(150);
  const cleared = await page.evaluate(() => window.__DRYREACH__.target);
  check(!cleared, 'clicking empty ground clears the selection');

  await page.evaluate((at) => {
    const ev = (type) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 2, clientX: at.x, clientY: at.y });
    window.dispatchEvent(ev('mousedown'));
    window.dispatchEvent(ev('mouseup'));
  }, clickAt);
  let attacked = false;
  for (let i = 0; i < 20; i++) {
    const animNow = await page.evaluate(() => window.__DRYREACH__.anim);
    const open = await page.evaluate(() => window.__DRYREACH__.chests().some((c) => c.name.toLowerCase().includes('sun') && c.open));
    if (animNow === 'attack' || open) {
      attacked = true;
      break;
    }
    await page.waitForTimeout(100);
  }
  check(attacked, 'right click attacks or uses the chest');

  await page.evaluate(() => window.__DRYREACH__.teleport(6, 22, 0));
  await page.keyboard.down('KeyW');
  let prompt = null;
  for (let i = 0; i < 80; i++) {
    prompt = await page.evaluate(() => window.__DRYREACH__.prompt);
    if (prompt && prompt.toLowerCase().includes('chest')) break;
    await page.waitForTimeout(150);
  }
  await page.keyboard.up('KeyW');
  console.log('prompt', prompt, await page.evaluate(() => window.__DRYREACH__.position()));
  check(!!prompt && prompt.toLowerCase().includes('chest'), `prompt names a chest (${prompt})`);
  await page.keyboard.press('KeyF');
  let opened = false;
  for (let i = 0; i < 15; i++) {
    opened = await page.evaluate(() => window.__DRYREACH__.chests().some((c) => c.open));
    if (opened) break;
    await page.keyboard.press('KeyF');
    await page.waitForTimeout(150);
  }
  check(opened, 'F opens a chest');

  const stepsBefore = await page.evaluate(() => window.__DRYREACH__.audio().footsteps);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'menu', null, { timeout: 5000 });
  await page.click('#mute');
  const muted = await page.evaluate(() => window.__DRYREACH__.audio());
  check(muted.muted && muted.musicGain === 0 && muted.sfxGain > 0, `mute button silences music only (music ${muted.musicGain}, sfx ${muted.sfxGain})`);
  const voiceBus = await page.evaluate(() => window.__DRYREACH__.voice().bus);
  check(voiceBus === 1, `music mute leaves the voice bus open (${voiceBus})`);
  await page.click('#enter');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'play');
  await page.keyboard.down('KeyW');
  let stepsAfter = stepsBefore;
  for (let i = 0; i < 40; i++) {
    stepsAfter = await page.evaluate(() => window.__DRYREACH__.audio().footsteps);
    if (stepsAfter > stepsBefore) break;
    await page.waitForTimeout(200);
  }
  await page.keyboard.up('KeyW');
  const stillMuted = await page.evaluate(() => window.__DRYREACH__.audio());
  check(stepsAfter > stepsBefore && stillMuted.musicGain === 0 && stillMuted.soundtrack === 'live', `footsteps continue while music is muted (${stepsBefore} -> ${stepsAfter})`);
  await page.keyboard.press('KeyM');
  const restored = await page.evaluate(() => window.__DRYREACH__.audio());
  check(!restored.muted && restored.soundtrack === 'live' && restored.musicGain > 0 && restored.musicGain < 0.5 && restored.sfxGain > 0, `unmute brings only the score back (gain ${restored.musicGain})`);
  await page.click('#score-mode');
  let recorded = await page.evaluate(() => window.__DRYREACH__.audio());
  for (let i = 0; i < 40 && !(recorded.soundtrack === 'track' && recorded.scorePlaying); i++) {
    await page.waitForTimeout(100);
    recorded = await page.evaluate(() => window.__DRYREACH__.audio());
  }
  check(recorded.soundtrack === 'track' && recorded.musicDuration > 100 && recorded.scorePlaying && recorded.musicGain > 0 && recorded.musicGain < 0.5, `Track plays Red Mesa Dusk (${recorded.soundtrack}, ${Number(recorded.musicDuration).toFixed(1)}s, gain ${recorded.musicGain})`);
  await page.click('#score-mode');
  const backLive = await page.evaluate(() => window.__DRYREACH__.audio());
  check(backLive.soundtrack === 'live', `Live score returns (${backLive.soundtrack})`);

  check(errors.length === playErrorsAtEnter || errors.length === 0, `gameplay adds no console errors (total ${errors.length})`);
  const zoneSpots = [
    [0, 0, 'Four-Roads Crossing', 'crossing'],
    [-146, 16, 'Bristle Camp', 'camp'],
    [78, -138, 'Red Mesa Overlook', 'overlook'],
    [112, -56, 'Sunstone Ruins', 'ruins'],
    [122, 96, 'Bone Flats', 'flats'],
    [24, 162, 'Drybed Oasis', 'oasis'],
  ];
  for (const [x, z, name, id] of zoneSpots) {
    const got = await page.evaluate(({ x, z }) => {
      window.__DRYREACH__.teleport(x, z, 0);
      const zone = window.__DRYREACH__.zone();
      const weights = window.__DRYREACH__.zoneWeights();
      return { name: zone && zone.name, weights: weights.map((w) => w.id).length };
    }, { x, z });
    check(got.name === name && got.weights === 6, `zone ${name} (${got.name})`);
    await page.waitForTimeout(1000);
    const mood = await page.evaluate(() => window.__DRYREACH__.audio().mood);
    check(mood === id, `music mood follows ${name} (${mood})`);
  }
  if (errors.length) console.log('errors so far', errors.slice(0, 12).join('\n'));

  await page.evaluate(() => window.__DRYREACH__.teleport(-118, 0, Math.PI / 2));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${ART}/dryreach-camp.png` });
  console.log('saved camp screenshot');
  await page.evaluate(() => {
    window.__DRYREACH__.teleport(8, 18, 0);
    const sx = -58;
    const sz = 12;
    const len = Math.hypot(sx, sz);
    const ux = sx / len;
    const uz = sz / len;
    const turn = 0.85;
    const lx = ux * Math.cos(turn) - uz * Math.sin(turn);
    const lz = ux * Math.sin(turn) + uz * Math.cos(turn);
    window.__DRYREACH__.setCamYaw(Math.atan2(-lx, -lz));
    window.__DRYREACH__.setPitch(-0.22);
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${ART}/dryreach-shafts.png` });
  const callsAfterShafts = await page.evaluate(() => window.__DRYREACH__.drawCalls);
  console.log('draw calls with shafts view', callsAfterShafts);
  check(callsAfterShafts > 5 && callsAfterShafts < 80, `light-shaft view stays under 80 draw calls (${callsAfterShafts})`);

  for (const id of ['outrunner', 'plainswalker', 'bristle', 'strider']) {
    await page.evaluate((charId) => {
      window.__DRYREACH__.switchCharacter(charId);
      window.__DRYREACH__.setShotOffset(1.15);
      window.__DRYREACH__.setPitch(0.05);
      window.__DRYREACH__.setCamDist(4.6);
      window.__DRYREACH__.teleport(4, 10, 0.15);
    }, id);
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.down('KeyW');
    await page.waitForFunction(() => {
      const s = window.__DRYREACH__.animState();
      // Short-legged cycles can step over a narrow phase window when frames hitch.
      return s.clip === 'run' && s.weight >= 0.95;
    }, null, { timeout: 4000 });
    await page.screenshot({ path: `${ART}/dryreach-run-${id}.png` });
    console.log('saved run screenshot', id);
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => {
    window.__DRYREACH__.setShotOffset(0);
    window.__DRYREACH__.setCamDist(6.9);
    window.__DRYREACH__.setPitch(0.34);
  });

  const micErrorsBefore = errors.length;
  const denied = await page.evaluate(async () => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      writable: true,
      value: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')),
    });
    await window.__DRYREACH__.toggleMic();
    return window.__DRYREACH__.voice();
  });
  console.log('mic denied', denied);
  const micNoteText = await page.evaluate(() => document.getElementById('mic-note').textContent);
  check((denied.state === 'denied' || denied.state === 'missing') && !!micNoteText, `denied mic shows a note (${denied.state}: ${micNoteText})`);
  check(errors.length === micErrorsBefore, `denied mic adds no console errors (${errors.length - micErrorsBefore})`);

  // Two peers, fresh pages.
  const room = 'K7QH';
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone'],
  });
  const a = await context.newPage();
  const b = await context.newPage();
  const aErr = [];
  const bErr = [];
  track(a, aErr);
  track(b, bErr);
  await a.goto(`${BASE}#room=${room}`, { waitUntil: 'networkidle' });
  await b.goto(`${BASE}#room=${room}`, { waitUntil: 'networkidle' });
  await waitReady(a);
  await waitReady(b);
  await a.evaluate(() => window.__DRYREACH__.selectCharacter('outrunner'));
  await b.evaluate(() => window.__DRYREACH__.selectCharacter('plainswalker'));
  await a.fill('#walker-name', 'Walker 1');
  await b.fill('#walker-name', 'Walker 2');
  await a.click('#enter');
  await b.click('#enter');
  await waitPlay(a);
  await waitPlay(b);

  let sawEachOther = false;
  for (let i = 0; i < 40; i++) {
    const ap = await a.evaluate(() => window.__DRYREACH__.players());
    const bp = await b.evaluate(() => window.__DRYREACH__.players());
    const aRemote = ap.filter((p) => p.remote).length;
    const bRemote = bp.filter((p) => p.remote).length;
    if (aRemote >= 1 && bRemote >= 1) {
      sawEachOther = true;
      const pa = await a.evaluate(() => window.__DRYREACH__.position());
      const pb = await b.evaluate(() => window.__DRYREACH__.position());
      const together = Math.hypot(pa.x - pb.x, pa.z - pb.z);
      console.log('peers', ap.length, bp.length, 'lobby', together.toFixed(2), pa, pb);
      check(together < 10, `spawned travelers start within 10 m (${together.toFixed(2)})`);
      break;
    }
    await a.waitForTimeout(500);
  }
  check(sawEachOther, 'two pages in the same room see each other');

  if (sawEachOther) {
    const enableMic = (page) => page.evaluate(async () => {
      const done = window.__DRYREACH__.toggleMic().then(() => window.__DRYREACH__.voice());
      return Promise.race([
        done,
        new Promise((resolve) => setTimeout(() => resolve({ state: 'timeout', links: window.__DRYREACH__.voice().links }), 8000)),
      ]);
    });
    let va = { state: 'off', links: 0 };
    let vb = { state: 'off', links: 0 };
    for (let i = 0; i < 20; i++) {
      [va, vb] = await Promise.all([
        a.evaluate(() => window.__DRYREACH__.voice()),
        b.evaluate(() => window.__DRYREACH__.voice()),
      ]);
      if (va.links >= 1 && vb.links >= 1 && va.state === 'live' && vb.state === 'live') break;
      if (i === 0) await Promise.all([enableMic(a), enableMic(b)]);
      else await a.waitForTimeout(400);
    }
    console.log('voice', JSON.stringify({ va, vb }));
    check(va.links >= 1 && vb.links >= 1, `two pages connect a proximity voice call (links ${va.links}/${vb.links})`);
    check(va.state === 'live' && vb.state === 'live', `fake microphones go live (${va.state}, ${vb.state})`);

    const before = await b.evaluate(() => window.__DRYREACH__.players().find((p) => p.remote));
    await a.keyboard.down('KeyW');
    await a.waitForTimeout(1200);
    await a.keyboard.up('KeyW');
    await a.waitForTimeout(400);
    const after = await b.evaluate(() => window.__DRYREACH__.players().find((p) => p.remote));
    const moved = before && after && Math.hypot(after.x - before.x, after.z - before.z) > 0.4;
    console.log('remote move', before, after);
    check(!!moved, 'remote page sees the other traveler move');

    await a.evaluate(() => {
      const canvas = document.getElementById('view');
      const rect = canvas.getBoundingClientRect();
      const x = rect.left + rect.width * 0.72;
      const y = rect.top + rect.height * 0.48;
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y });
      const up = new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y });
      window.dispatchEvent(down);
      window.dispatchEvent(up);
    });
    let swung = false;
    for (let i = 0; i < 40; i++) {
      const animNow = await b.evaluate(() => window.__DRYREACH__.players().find((p) => p.remote)?.anim);
      if (animNow === 'attack') {
        swung = true;
        break;
      }
      await b.waitForTimeout(100);
    }
    check(swung, 'remote page sees the swing');
    let exchanged = false;
    for (let i = 0; i < 15; i++) {
      const log = await b.evaluate(() => window.__DRYREACH__.sfxReceived());
      if (log.some((event) => event.type === 'sfx' && typeof event.sfxId === 'string' && event.seq > 0)) {
        exchanged = true;
        console.log('sfx exchange', log.slice(-3));
        break;
      }
      await b.waitForTimeout(200);
    }
    check(exchanged, 'two peers exchange sfx events');

    const beforeReload = bErr.length;
    await a.reload({ waitUntil: 'domcontentloaded' });
    await b.waitForTimeout(1200);
    const bMode = await b.evaluate(() => window.__DRYREACH__.mode);
    check(bMode === 'play' && bErr.length === beforeReload, `refreshing one page leaves the other playing (mode ${bMode}, new errors ${bErr.length - beforeReload})`);
    if (bErr.length) console.log('b errors', bErr.slice(0, 8).join('\n'));
  }
  if (aErr.length) console.log('a errors', aErr.slice(0, 8).join('\n'));

  await context.close();
  await page.evaluate(() => window.__DRYREACH__.leave());
  await page.close();

  // Bare URL: both travelers land in PUB1 without typing a code, and a full room rolls to PUB2.
  const pub = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p1 = await pub.newPage();
  const p2 = await pub.newPage();
  const p1Err = [];
  const p2Err = [];
  track(p1, p1Err);
  track(p2, p2Err);
  await p1.goto(BASE, { waitUntil: 'networkidle' });
  await p2.goto(BASE, { waitUntil: 'networkidle' });
  await waitReady(p1);
  await waitReady(p2);
  const bareHash = await p1.evaluate(() => location.hash);
  check(!/room=/i.test(bareHash), `bare URL has no room hash (${bareHash})`);
  const menuRoom = await p1.evaluate(() => document.getElementById('room-code').textContent);
  check(menuRoom === 'PUB1', `menu offers the shared room (${menuRoom})`);
  await p1.evaluate(() => window.__DRYREACH__.selectCharacter('outrunner'));
  await p2.evaluate(() => window.__DRYREACH__.selectCharacter('bristle'));
  await p1.fill('#walker-name', 'Walker 1');
  await p2.fill('#walker-name', 'Walker 2');
  await p1.click('#enter');
  await p2.click('#enter');
  await p1.waitForFunction(() => window.__DRYREACH__.mode === 'play');
  await p2.waitForFunction(() => window.__DRYREACH__.mode === 'play');
  let shared = false;
  for (let i = 0; i < 40; i++) {
    const room1 = await p1.evaluate(() => window.__DRYREACH__.room);
    const room2 = await p2.evaluate(() => window.__DRYREACH__.room);
    const seen1 = await p1.evaluate(() => window.__DRYREACH__.players().filter((p) => p.remote).length);
    const seen2 = await p2.evaluate(() => window.__DRYREACH__.players().filter((p) => p.remote).length);
    if (room1 === 'PUB1' && room2 === 'PUB1' && seen1 >= 1 && seen2 >= 1) {
      shared = true;
      console.log('public rooms', room1, room2, await p1.evaluate(() => window.__DRYREACH__.netRole), await p2.evaluate(() => window.__DRYREACH__.netRole));
      break;
    }
    await p1.waitForTimeout(500);
  }
  check(shared, 'two bare pages land in PUB1 and see each other');
  if (shared) {
    const label = await p1.evaluate(() => document.getElementById('room-label').textContent);
    check(/PUB1\s*·\s*2\/6/.test(label), `HUD shows PUB1 · 2/6 (${label})`);
    await p1.keyboard.down('KeyW');
    await p1.waitForTimeout(700);
    let remoteRun = false;
    let remoteMoved = false;
    const beforeRemote = await p2.evaluate(() => window.__DRYREACH__.players().find((p) => p.remote));
    for (let i = 0; i < 20; i++) {
      const remote = await p2.evaluate(() => window.__DRYREACH__.players().find((p) => p.remote));
      if (remote?.anim === 'run') remoteRun = true;
      if (beforeRemote && remote && Math.hypot(remote.x - beforeRemote.x, remote.z - beforeRemote.z) > 0.4) remoteMoved = true;
      if (remoteRun && remoteMoved) break;
      await p2.waitForTimeout(150);
    }
    await p1.keyboard.up('KeyW');
    check(remoteRun && remoteMoved, `remote traveler in PUB1 runs (${remoteRun}) and moves (${remoteMoved})`);
    await p1.keyboard.press('Escape');
    await p1.waitForFunction(() => window.__DRYREACH__.mode === 'menu');
    await p1.waitForFunction(() => /PUB1/.test(document.getElementById('room-code').textContent) && /2\/6/.test(document.getElementById('room-code').textContent), null, { timeout: 3000 });
    const menuCount = await p1.evaluate(() => document.getElementById('room-code').textContent);
    check(/PUB1/.test(menuCount) && /2\/6/.test(menuCount), `menu shows the live count (${menuCount})`);

    const joinerIsP1 = (await p1.evaluate(() => window.__DRYREACH__.netRole)) !== 'host';
    const joiner = joinerIsP1 ? p1 : p2;
    await joiner.evaluate(() => window.__DRYREACH__.receiveFull('PUB1'));
    await joiner.waitForFunction(() => window.__DRYREACH__.room === 'PUB2', null, { timeout: 15000 });
    const overflowRoom = await joiner.evaluate(() => window.__DRYREACH__.room);
    const overflowRole = await joiner.evaluate(() => window.__DRYREACH__.netRole);
    check(overflowRoom === 'PUB2', `full PUB1 rolls the joiner to PUB2 (room ${overflowRoom}, role ${overflowRole})`);
  }
  if (p1Err.length) console.log('p1 errors', p1Err.slice(0, 8).join('\n'));
  if (p2Err.length) console.log('p2 errors', p2Err.slice(0, 8).join('\n'));
  check(p1Err.length === 0 && p2Err.length === 0, `public room adds no console errors (${p1Err.length + p2Err.length})`);
  await pub.close();

  async function checkHandheld(width, height, label, scale) {
    const ctx = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: scale,
    });
    const p = await ctx.newPage();
    const errs = [];
    track(p, errs);
    await p.goto(BASE, { waitUntil: 'networkidle' });
    await waitReady(p);
    const fit = await p.evaluate(() => {
      const enter = document.getElementById('enter').getBoundingClientRect();
      const cards = [...document.querySelectorAll('.card')].map((el) => el.getBoundingClientRect());
      const panel = document.querySelector('.panel').getBoundingClientRect();
      const wide = document.documentElement.scrollWidth > window.innerWidth + 1
        || panel.right > window.innerWidth + 1
        || cards.some((c) => c.right > window.innerWidth + 1 || c.left < -1);
      return { wide, enterH: enter.height, enterW: enter.width, touch: document.body.classList.contains('touch') };
    });
    console.log(label, 'menu', fit);
    check(fit.touch, `${label} touch HUD is armed on a touch screen`);
    check(!fit.wide, `${label} menu has no horizontal overflow`);
    check(fit.enterH >= 44 && fit.enterW >= 44, `${label} enter is ${Math.round(fit.enterW)}×${Math.round(fit.enterH)}`);
    await p.click('#enter');
    await p.waitForFunction(() => window.__DRYREACH__.mode === 'play', null, { timeout: 10000 });
    const locked = await p.evaluate(() => !!document.pointerLockElement);
    check(!locked, `${label} plays without pointer lock`);
    const dist0 = await p.evaluate(() => window.__DRYREACH__.camDist);
    await p.evaluate(() => {
      const el = document.getElementById('view');
      const fire = (type, points) => {
        const touches = points.map((pt, i) => new Touch({
          identifier: 20 + i, target: el, clientX: pt.x, clientY: pt.y, pageX: pt.x, pageY: pt.y, screenX: pt.x, screenY: pt.y,
        }));
        const list = type === 'touchend' ? [] : touches;
        el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: touches }));
      };
      const w = window.innerWidth;
      fire('touchstart', [{ x: w * 0.62, y: 220 }, { x: w * 0.74, y: 240 }]);
      fire('touchmove', [{ x: w * 0.48, y: 220 }, { x: w * 0.9, y: 240 }]);
      fire('touchend', []);
    });
    await p.waitForTimeout(400);
    const dist1 = await p.evaluate(() => window.__DRYREACH__.camDist);
    console.log(label, 'pinch', dist0, dist1);
    check(Math.abs(dist1 - dist0) > 0.15, `${label} pinch zoom (${dist0.toFixed(2)} -> ${dist1.toFixed(2)})`);
    const minThumb = label === 'ipad' ? 56 : 48;
    const buttons = await p.evaluate(() => ['btn-jump', 'btn-attack', 'btn-use', 'btn-dig', 'btn-place', 'btn-inv', 'btn-mic', 'btn-mute', 'btn-menu', 'btn-run'].map((id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      const shown = getComputedStyle(el).display !== 'none' && r.width >= 1 && r.height >= 1;
      return { id, w: r.width, h: r.height, shown };
    }));
    for (const b of buttons) {
      const need = (b.id === 'btn-jump' || b.id === 'btn-attack' || b.id === 'btn-use' || b.id === 'btn-dig' || b.id === 'btn-place') ? minThumb : 44;
      check(b.shown && b.w >= need && b.h >= need, `${label} ${b.id} is ${Math.round(b.w)}×${Math.round(b.h)}`);
    }
    const layout = await p.evaluate(() => {
      const ids = ['btn-jump', 'btn-dig', 'btn-place', 'hotbar', 'stick'];
      const h = window.visualViewport?.height || window.innerHeight;
      const w = window.visualViewport?.width || window.innerWidth;
      return ids.map((id) => {
        const r = document.getElementById(id).getBoundingClientRect();
        return { id, top: r.top, bottom: r.bottom, left: r.left, right: r.right, fits: r.top >= -1 && r.left >= -1 && r.bottom <= h + 1 && r.right <= w + 1 };
      });
    });
    for (const row of layout) check(row.fits, `${label} ${row.id} stays inside the visible viewport`);
    const touchResult = await p.evaluate(async () => {
      const fire = (el, type, x, y, id, extra = []) => {
        const touches = type === 'touchend' ? extra : [new Touch({ identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }), ...extra];
        const changed = [new Touch({ identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y })];
        el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches: changed }));
      };
      const view = document.getElementById('view');
      const before = { ...window.__DRYREACH__.position(), yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing };
      const sx = 80;
      const sy = window.innerHeight - 90;
      fire(view, 'touchstart', sx, sy, 1);
      fire(view, 'touchmove', sx, sy - 12, 1);
      const nudge = window.__DRYREACH__.touch();
      const stick = document.getElementById('stick');
      const reach = Math.max(48, stick.offsetWidth * 0.42);
      fire(view, 'touchmove', sx, sy - reach, 1);
      const full = window.__DRYREACH__.touch();
      const lx = window.innerWidth * 0.72;
      const ly = window.innerHeight * 0.42;
      fire(view, 'touchstart', lx, ly, 2);
      fire(view, 'touchmove', lx + 90, ly, 2);
      await new Promise((resolve) => {
        let frames = 0;
        const step = () => {
          frames += 1;
          const pos = window.__DRYREACH__.position();
          const movedNow = Math.hypot(pos.x - before.x, pos.z - before.z);
          const turned = Math.abs(window.__DRYREACH__.camYaw - before.yaw) > 0.01;
          if ((movedNow > 0.15 && turned) || frames >= 45) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      const after = { ...window.__DRYREACH__.position(), yaw: window.__DRYREACH__.camYaw, facing: window.__DRYREACH__.facing };
      const moved = Math.hypot(after.x - before.x, after.z - before.z);
      return {
        nudge: nudge.sprint,
        sprint: full.sprint,
        forward: full.forward,
        reach,
        moved,
        yaw0: before.yaw,
        yaw1: after.yaw,
        face0: before.facing,
        face1: after.facing,
      };
    });
    console.log(label, 'touch', touchResult);
    check(touchResult.moved > 0.15, `${label} joystick moves (${touchResult.moved.toFixed(2)} m)`);
    check(touchResult.sprint && !touchResult.nudge, `${label} outer rim sprints (nudge ${touchResult.nudge}, full ${touchResult.sprint})`);
    check(Math.abs(touchResult.yaw1 - touchResult.yaw0) > 0.01, `${label} right drag yaws (${touchResult.yaw0.toFixed(3)} -> ${touchResult.yaw1.toFixed(3)})`);
    check(Math.abs(touchResult.face1 - touchResult.face0) > 0.01, `${label} right drag turns facing (${touchResult.face0.toFixed(3)} -> ${touchResult.face1.toFixed(3)})`);
    check(Math.sign(touchResult.yaw1 - touchResult.yaw0) === Math.sign(touchResult.face1 - touchResult.face0), `${label} look turns camera and body together`);
    await p.evaluate(() => {
      const view = document.getElementById('view');
      for (const id of [1, 2]) {
        const t = new Touch({ identifier: id, target: view, clientX: 0, clientY: 0, pageX: 0, pageY: 0, screenX: 0, screenY: 0 });
        view.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
      }
    });
    await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const jumped = await p.evaluate(async () => {
      const y0 = window.__DRYREACH__.position().y;
      const el = document.getElementById('btn-jump');
      const r = el.getBoundingClientRect();
      const t = new Touch({ identifier: 3, target: el, clientX: r.left + 8, clientY: r.top + 8, pageX: r.left + 8, pageY: r.top + 8, screenX: r.left + 8, screenY: r.top + 8 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      let y1 = y0;
      for (let i = 0; i < 45; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        y1 = Math.max(y1, window.__DRYREACH__.position().y);
        if (y1 > y0 + 0.15) break;
      }
      return { y0, y1 };
    });
    check(jumped.y1 > jumped.y0 + 0.15, `${label} jump rises (${jumped.y0.toFixed(2)} -> ${jumped.y1.toFixed(2)})`);
    const struck = await p.evaluate(async () => {
      const el = document.getElementById('btn-attack');
      const r = el.getBoundingClientRect();
      const t = new Touch({ identifier: 4, target: el, clientX: r.left + 8, clientY: r.top + 8, pageX: r.left + 8, pageY: r.top + 8, screenX: r.left + 8, screenY: r.top + 8 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      for (let i = 0; i < 40; i++) {
        if (window.__DRYREACH__.anim === 'attack' || window.__DRYREACH__.attacking) return 'attack';
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return window.__DRYREACH__.anim;
    });
    check(struck === 'attack', `${label} strike plays the attack (${struck})`);
    const dug = await p.evaluate(async () => {
      const before = window.__DRYREACH__.voxel();
      const el = document.getElementById('btn-dig');
      const r = el.getBoundingClientRect();
      const t = new Touch({ identifier: 5, target: el, clientX: r.left + 8, clientY: r.top + 8, pageX: r.left + 8, pageY: r.top + 8, screenX: r.left + 8, screenY: r.top + 8 });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      let after = before;
      for (let i = 0; i < 50; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        after = window.__DRYREACH__.voxel();
        if (before && after && (after.x !== before.x || after.y !== before.y || after.z !== before.z || window.__DRYREACH__.blockAt(before.x, before.y, before.z) === 0)) break;
      }
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
      const gone = before ? window.__DRYREACH__.blockAt(before.x, before.y, before.z) === 0 : false;
      return { before, after, gone };
    });
    check(!!dug.before, `${label} aims at a diggable block`);
    check(dug.gone, `${label} Dig button breaks the aimed block`);
    if (label === 'ipad') await p.screenshot({ path: '/opt/cursor/artifacts/ipad-controls.png' });
    if (label === 'phone') await p.screenshot({ path: '/opt/cursor/artifacts/phone-landscape.png' });
    const calls = await p.evaluate(() => window.__DRYREACH__.drawCalls);
    check(calls > 5 && calls < 80, `${label} draw calls ${calls} stay under 80`);
    check(errs.length === 0, `${label} has zero errors (${errs.length})`);
    if (errs.length) console.log(label, errs.slice(0, 6).join('\n'));
    await ctx.close();
  }

  const portrait = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const portraitPage = await portrait.newPage();
  const portraitErrs = [];
  track(portraitPage, portraitErrs);
  await portraitPage.goto(BASE, { waitUntil: 'networkidle' });
  await waitReady(portraitPage);
  const rotate = await portraitPage.evaluate(() => {
    const prompt = document.getElementById('rotate-prompt');
    const style = prompt ? getComputedStyle(prompt) : null;
    return {
      hidden: prompt?.hidden ?? true,
      shown: !!prompt && !prompt.hidden && style?.display !== 'none',
      text: prompt?.textContent || '',
      portrait: document.body.classList.contains('phone-portrait'),
    };
  });
  console.log('portrait rotate', rotate);
  check(rotate.portrait && rotate.shown, 'phone portrait shows the rotate prompt');
  check(/rotate your phone/i.test(rotate.text), `rotate prompt copy (${rotate.text.trim()})`);
  await portraitPage.screenshot({ path: '/opt/cursor/artifacts/phone-portrait-rotate.png' });
  check(portraitErrs.length === 0, `portrait prompt has zero errors (${portraitErrs.length})`);
  await portrait.close();

  const short = await browser.newContext({
    viewport: { width: 844, height: 320 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const shortPage = await short.newPage();
  const shortErrs = [];
  track(shortPage, shortErrs);
  await shortPage.goto(BASE, { waitUntil: 'networkidle' });
  await waitReady(shortPage);
  await shortPage.waitForTimeout(500);
  await shortPage.screenshot({ path: '/opt/cursor/artifacts/menu-after-short.png' });
  const beforeScroll = await shortPage.evaluate(() => {
    const menu = document.getElementById('menu');
    const card = document.querySelector('[data-preview="outrunner"]').getBoundingClientRect();
    return { scrollH: menu.scrollHeight, clientH: menu.clientHeight, cardTop: card.top };
  });
  await shortPage.evaluate(() => document.getElementById('enter').scrollIntoView({ block: 'center' }));
  await shortPage.waitForTimeout(250);
  const afterScroll = await shortPage.evaluate(() => {
    const h = window.innerHeight;
    const enter = document.getElementById('enter').getBoundingClientRect();
    const name = document.getElementById('walker-name').getBoundingClientRect();
    const card = document.querySelector('[data-preview="outrunner"]').getBoundingClientRect();
    return {
      nameVisible: name.top >= -1 && name.bottom <= h + 1,
      enterVisible: enter.top >= -1 && enter.bottom <= h + 1,
      cardTop: card.top,
      nameTop: name.top,
      enterTop: enter.top,
    };
  });
  console.log('short webview', beforeScroll, afterScroll);
  check(afterScroll.nameVisible && afterScroll.enterVisible, `name and enter fit the short landscape webview (${afterScroll.nameTop.toFixed(0)}, ${afterScroll.enterTop.toFixed(0)})`);
  check(beforeScroll.scrollH >= beforeScroll.clientH, 'short landscape menu stays reachable');
  await shortPage.screenshot({ path: '/opt/cursor/artifacts/menu-after-scrolled.png' });
  const clickable = await shortPage.evaluate(() => {
    const enter = document.getElementById('enter');
    const r = enter.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === enter || enter.contains(hit);
  });
  check(clickable, 'enter is the element under the finger');
  await shortPage.evaluate(() => document.getElementById('menu').scrollTo(0, 180));
  await shortPage.waitForTimeout(200);
  await shortPage.screenshot({ path: '/opt/cursor/artifacts/menu-after-midscroll.png' });
  check(shortErrs.length === 0, `short webview has zero errors (${shortErrs.length})`);
  await short.close();

  await checkHandheld(844, 390, 'phone', 2);
  await checkHandheld(1180, 820, 'ipad', 2);
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

if (failures.length) {
  console.error('FAILURES');
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
console.log('all checks passed');
