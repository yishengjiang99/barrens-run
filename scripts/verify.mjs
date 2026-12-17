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

  await page.click('#enter');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'play', null, { timeout: 10000 });
  await page.waitForTimeout(600);
  const playErrorsAtEnter = errors.length;
  const calls = await page.evaluate(() => window.__DRYREACH__.drawCalls);
  console.log('draw calls', calls);
  check(calls > 5 && calls < 80, `draw calls ${calls} are under 80`);
  const audio0 = await page.evaluate(() => window.__DRYREACH__.audio());
  check(audio0.running, `audio running (state gain ${audio0.musicGain})`);

  await page.screenshot({ path: `${ART}/dryreach-junction.png` });
  console.log('saved junction screenshot');

  await page.evaluate(() => window.__DRYREACH__.setCamYaw(0));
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

  const beforeA = await page.evaluate(() => window.__DRYREACH__.position());
  await page.keyboard.down('KeyA');
  await page.waitForTimeout(450);
  await page.keyboard.up('KeyA');
  const proofA = await page.evaluate((before) => {
    const after = window.__DRYREACH__.position();
    const ndcBefore = window.__DRYREACH__.project(before.x, before.y + 1, before.z);
    const ndcAfter = window.__DRYREACH__.project(after.x, after.y + 1, after.z);
    return { before, after, ndcBefore, ndcAfter, delta: ndcAfter.x - ndcBefore.x };
  }, beforeA);
  console.log('A NDC proof', JSON.stringify(proofA));
  check(proofA.ndcAfter.x < proofA.ndcBefore.x - 0.01, `A strafes left on screen (NDC x ${proofA.ndcBefore.x.toFixed(3)} -> ${proofA.ndcAfter.x.toFixed(3)})`);

  const beforeD = await page.evaluate(() => window.__DRYREACH__.position());
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(450);
  await page.keyboard.up('KeyD');
  const proofD = await page.evaluate((before) => {
    const after = window.__DRYREACH__.position();
    const ndcBefore = window.__DRYREACH__.project(before.x, before.y + 1, before.z);
    const ndcAfter = window.__DRYREACH__.project(after.x, after.y + 1, after.z);
    return { before, after, ndcBefore, ndcAfter, delta: ndcAfter.x - ndcBefore.x };
  }, beforeD);
  console.log('D NDC proof', JSON.stringify(proofD));
  check(proofD.ndcAfter.x > proofD.ndcBefore.x + 0.01, `D strafes right on screen (NDC x ${proofD.ndcBefore.x.toFixed(3)} -> ${proofD.ndcAfter.x.toFixed(3)})`);
  await page.keyboard.up('KeyW');

  const yaw0 = await page.evaluate(() => window.__DRYREACH__.camYaw);
  await page.mouse.move(500, 400);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(620, 460, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  let yaw1 = await page.evaluate(() => window.__DRYREACH__.camYaw);
  if (Math.abs(yaw1 - yaw0) < 0.01) {
    await page.evaluate(() => {
      const canvas = document.getElementById('view');
      const ev = new MouseEvent('mousemove', { bubbles: true, movementX: 90, movementY: 12 });
      Object.defineProperty(ev, 'movementX', { get: () => 90 });
      Object.defineProperty(ev, 'movementY', { get: () => 12 });
      canvas.dispatchEvent(ev);
      document.dispatchEvent(ev);
      window.dispatchEvent(ev);
    });
    yaw1 = await page.evaluate(() => window.__DRYREACH__.camYaw);
  }
  console.log('yaw', yaw0, yaw1);
  check(Math.abs(yaw1 - yaw0) > 0.01, `mouse look changes camera yaw (${yaw0.toFixed(3)} -> ${yaw1.toFixed(3)})`);
  await page.evaluate(() => window.__DRYREACH__.setCamYaw(0));

  await page.mouse.click(720, 500);
  await page.evaluate(() => {
    document.getElementById('view').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  });
  let anim = 'idle';
  try {
    await page.waitForFunction(() => window.__DRYREACH__.anim === 'attack', null, { timeout: 3000 });
    anim = 'attack';
  } catch {
    anim = await page.evaluate(() => window.__DRYREACH__.anim);
  }
  check(anim === 'attack', `left click attacks (anim=${anim})`);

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
  check(stepsAfter > stepsBefore && stillMuted.musicGain === 0, `footsteps continue while music is muted (${stepsBefore} -> ${stepsAfter})`);

  check(errors.length === playErrorsAtEnter || errors.length === 0, `gameplay adds no console errors (total ${errors.length})`);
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
      const dur = s.duration || 1;
      const frac = (s.time % dur) / dur;
      return s.clip === 'run' && s.weight >= 0.95 && frac > 0.2 && frac < 0.32;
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
  await a.waitForFunction(() => window.__DRYREACH__.mode === 'play');
  await b.waitForFunction(() => window.__DRYREACH__.mode === 'play');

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
      check(together < 10 && together > 0.4, `spawned travelers start within 10 m (${together.toFixed(2)})`);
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
      document.getElementById('view').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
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

  async function checkHandheld(width, height, label) {
    const ctx = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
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
    check(!fit.wide, `${label} menu has no horizontal overflow`);
    check(fit.enterH >= 44 && fit.enterW >= 44, `${label} enter is ${Math.round(fit.enterW)}×${Math.round(fit.enterH)}`);
    await p.click('#enter');
    await p.waitForFunction(() => window.__DRYREACH__.mode === 'play', null, { timeout: 10000 });
    const locked = await p.evaluate(() => !!document.pointerLockElement);
    check(!locked, `${label} plays without pointer lock`);
    const buttons = await p.evaluate(() => ['btn-jump', 'btn-attack', 'btn-use', 'btn-mic', 'btn-mute', 'btn-menu', 'btn-run'].map((id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      const shown = getComputedStyle(el).display !== 'none' && r.width >= 1 && r.height >= 1;
      return { id, w: r.width, h: r.height, shown };
    }));
    for (const b of buttons) {
      check(b.shown && b.w >= 44 && b.h >= 44, `${label} ${b.id} is ${Math.round(b.w)}×${Math.round(b.h)}`);
    }
    const before = await p.evaluate(() => ({ ...window.__DRYREACH__.position(), yaw: window.__DRYREACH__.camYaw }));
    const touchResult = await p.evaluate(() => {
      const fire = (el, type, x, y, id) => {
        const touch = new Touch({ identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y });
        const list = type === 'touchend' ? [] : [touch];
        el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: [touch] }));
      };
      const stick = document.getElementById('stick');
      const look = document.getElementById('lookpad');
      const sr = stick.getBoundingClientRect();
      const lr = look.getBoundingClientRect();
      fire(stick, 'touchstart', sr.left + sr.width / 2, sr.top + sr.height / 2, 1);
      fire(stick, 'touchmove', sr.left + sr.width / 2, sr.top + sr.height / 2 - 50, 1);
      fire(look, 'touchstart', lr.left + 30, lr.top + 40, 2);
      fire(look, 'touchmove', lr.left + 110, lr.top + 40, 2);
      return { stickTop: sr.top, lookW: lr.width };
    });
    console.log(label, 'touch', touchResult);
    await p.waitForTimeout(600);
    const after = await p.evaluate(() => ({ ...window.__DRYREACH__.position(), yaw: window.__DRYREACH__.camYaw }));
    const moved = Math.hypot(after.x - before.x, after.z - before.z);
    check(moved > 0.15, `${label} joystick moves (${moved.toFixed(2)} m)`);
    check(Math.abs(after.yaw - before.yaw) > 0.01, `${label} look drag yaws (${before.yaw.toFixed(3)} -> ${after.yaw.toFixed(3)})`);
    check(errs.length === 0, `${label} has zero errors (${errs.length})`);
    if (errs.length) console.log(label, errs.slice(0, 6).join('\n'));
    await ctx.close();
  }

  await checkHandheld(390, 844, 'phone');
  await checkHandheld(820, 1180, 'ipad');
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
