import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FIRST_PUBLIC_ROOM,
  ROOM_CAPACITY,
  clientRoomAfterFull,
  hostAcceptsJoin,
  nextPublicRoom,
  publicRoomCode,
} from '../src/rooms.ts';

test('PUB1 at 6 players rolls a public joiner to PUB2', () => {
  assert.equal(ROOM_CAPACITY, 6);
  assert.equal(FIRST_PUBLIC_ROOM, 'PUB1');
  assert.equal(hostAcceptsJoin(5), true);
  assert.equal(hostAcceptsJoin(6), false);
  assert.equal(hostAcceptsJoin(7), false);

  const stayed = clientRoomAfterFull('PUB1', false, 5);
  assert.equal(stayed.advanced, false);
  assert.equal(stayed.code, 'PUB1');

  const rolled = clientRoomAfterFull('PUB1', false, 6);
  assert.equal(rolled.advanced, true);
  assert.equal(rolled.code, 'PUB2');
});

test('an explicit room code does not overflow when it is full', () => {
  const privateRoom = clientRoomAfterFull('K7QH', true, 6);
  assert.equal(privateRoom.advanced, false);
  assert.equal(privateRoom.code, 'K7QH');

  const pinnedPublic = clientRoomAfterFull('PUB1', true, ROOM_CAPACITY);
  assert.equal(pinnedPublic.advanced, false);
  assert.equal(pinnedPublic.code, 'PUB1');
});

test('the public chain keeps a 4-letter code', () => {
  assert.equal(publicRoomCode(1), 'PUB1');
  assert.equal(publicRoomCode(2), 'PUB2');
  assert.equal(publicRoomCode(3), 'PUB3');
  assert.equal(nextPublicRoom('PUB1'), 'PUB2');
  assert.equal(nextPublicRoom('PUB9'), 'PU10');
  assert.equal(nextPublicRoom('PU10'), 'PU11');
  assert.equal(clientRoomAfterFull('PUB2', false, 6).code, 'PUB3');
});
