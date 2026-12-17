import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VOICE_FAR_DIST,
  VOICE_NEAR_DIST,
  VOICE_SILENT_DIST,
  computeVoiceSpatialParams,
  voiceDistanceGain,
} from '../src/spatial.ts';

const listener = { x: 0, y: 0, z: 0 };
const cameraRight = { x: 1, y: 0, z: 0 };

test('voice is full beside you and silent past 45 m', () => {
  assert.equal(VOICE_NEAR_DIST, 4);
  assert.equal(VOICE_FAR_DIST, 38);
  assert.equal(VOICE_SILENT_DIST, 45);
  assert.equal(voiceDistanceGain(0), 1);
  assert.equal(voiceDistanceGain(3), 1);
  assert.equal(voiceDistanceGain(4), 1);
  const at38 = voiceDistanceGain(38);
  assert.ok(at38 > 0 && at38 < 0.2, `38 m is a quiet edge (${at38})`);
  assert.equal(voiceDistanceGain(45), 0);
  assert.equal(voiceDistanceGain(80), 0);

  const distances = [0, 2, 4, 8, 16, 30, 38, 42, 45, 70];
  const gains = distances.map((d) => voiceDistanceGain(d));
  for (let i = 3; i < gains.length; i++) {
    assert.ok(gains[i] <= gains[i - 1] + 1e-9, `gain rose from ${distances[i - 1]} to ${distances[i]}`);
  }
});

test('voice ITD delays the far ear and softens it', () => {
  const left = computeVoiceSpatialParams(listener, cameraRight, { x: -8, y: 1, z: 1 });
  const right = computeVoiceSpatialParams(listener, cameraRight, { x: 8, y: 1, z: 1 });
  assert.ok(left.pan < 0);
  assert.equal(left.leftDelaySec, 0);
  assert.ok(left.rightDelaySec > 0);
  assert.ok(left.rightGain < left.leftGain);
  assert.ok(left.gain > 0 && left.gain < 1);

  assert.ok(right.pan > 0);
  assert.equal(right.rightDelaySec, 0);
  assert.ok(right.leftDelaySec > 0);
  assert.ok(right.leftGain < right.rightGain);

  const gone = computeVoiceSpatialParams(listener, cameraRight, { x: 0, y: 0, z: 60 });
  assert.equal(gone.gain, 0);
  assert.equal(gone.leftGain, 0);
  assert.equal(gone.rightGain, 0);
});
