import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HUB, LOBBY_RADIUS, LOBBY_SLOTS, WELL, lobbySlot, lobbySpawn } from '../src/terrain.ts';

test('lobby seats ring the crossroads and face inward', () => {
  assert.equal(LOBBY_RADIUS, 4.5);
  assert.equal(LOBBY_SLOTS, 6);
  const seats = [];
  for (let i = 0; i < LOBBY_SLOTS; i++) {
    const seat = lobbySpawn(i);
    const hub = Math.hypot(seat.x - HUB.x, seat.z - HUB.z);
    const well = Math.hypot(seat.x - WELL.x, seat.z - WELL.z);
    assert.ok(hub >= 3.5 && hub <= 6.5, `seat ${i} is ${hub.toFixed(2)} m from the hub`);
    assert.ok(well >= 2.2, `seat ${i} is clear of the well (${well.toFixed(2)} m)`);
    const lookX = -Math.sin(seat.camYaw);
    const lookZ = -Math.cos(seat.camYaw);
    const toward = lookX * (HUB.x - seat.x) + lookZ * (HUB.z - seat.z);
    assert.ok(toward > 0, `seat ${i} faces the hub`);
    seats.push(seat);
  }
  for (let i = 0; i < seats.length; i++) {
    for (let j = i + 1; j < seats.length; j++) {
      const d = Math.hypot(seats[i].x - seats[j].x, seats[i].z - seats[j].z);
      assert.ok(d < 10, `seats ${i} and ${j} are ${d.toFixed(2)} m apart`);
      assert.ok(d > 2, `seats ${i} and ${j} are not stacked`);
    }
  }
});

test('lobby slots are stable and cover the ring', () => {
  assert.equal(lobbySlot('drhPUB1'), lobbySlot('drhPUB1'));
  const seen = new Set<number>();
  for (const id of ['drhPUB1', 'drmPUB1aaaaaa', 'drmPUB1bbbbbb', 'drmPUB1cccccc', 'walker', 'guest']) {
    const slot = lobbySlot(id);
    assert.ok(slot >= 0 && slot < LOBBY_SLOTS);
    seen.add(slot);
  }
  assert.ok(seen.size >= 2);
});
