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
  await page.waitForTimeout(800);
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
  await page.waitForTimeout(200);
  let anim = await page.evaluate(() => window.__DRYREACH__.anim);
  if (anim !== 'attack') {
    await page.evaluate(() => {
      document.getElementById('view').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    });
    await page.waitForTimeout(200);
    anim = await page.evaluate(() => window.__DRYREACH__.anim);
  }
  check(anim === 'attack', `left click attacks (anim=${anim})`);

  await page.evaluate(() => window.__DRYREACH__.setCamYaw(0));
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
  await page.waitForTimeout(250);
  const opened = await page.evaluate(() => window.__DRYREACH__.chests().some((c) => c.open));
  check(opened, 'F opens a chest');

  const stepsBefore = await page.evaluate(() => window.__DRYREACH__.audio().footsteps);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'menu', null, { timeout: 5000 });
  await page.click('#mute');
  const muted = await page.evaluate(() => window.__DRYREACH__.audio());
  check(muted.muted && muted.musicGain === 0 && muted.sfxGain > 0, `mute button silences music only (music ${muted.musicGain}, sfx ${muted.sfxGain})`);
  await page.click('#enter');
  await page.waitForFunction(() => window.__DRYREACH__.mode === 'play');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(900);
  await page.keyboard.up('KeyW');
  const stepsAfter = await page.evaluate(() => window.__DRYREACH__.audio().footsteps);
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

  // Two peers, fresh pages.
  const room = 'K7QH';
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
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
      console.log('peers', ap.length, bp.length, await a.evaluate(() => window.__DRYREACH__.netRole), await b.evaluate(() => window.__DRYREACH__.netRole));
      break;
    }
    await a.waitForTimeout(500);
  }
  check(sawEachOther, 'two pages in the same room see each other');

  if (sawEachOther) {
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
    for (let i = 0; i < 24; i++) {
      const animNow = await b.evaluate(() => window.__DRYREACH__.players().find((p) => p.remote)?.anim);
      if (animNow === 'attack') {
        swung = true;
        break;
      }
      await b.waitForTimeout(80);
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
  await page.close();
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
