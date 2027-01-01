import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPhonePortrait, viewportSize } from '../src/landscape.ts';

test('a phone held upright asks to rotate', () => {
  assert.equal(isPhonePortrait({ width: 390, height: 844, coarse: true }), true);
  assert.equal(isPhonePortrait({ width: 844, height: 390, coarse: true }), false);
});

test('desktop and iPad keep playing in portrait', () => {
  assert.equal(isPhonePortrait({ width: 390, height: 844, coarse: false }), false);
  assert.equal(isPhonePortrait({ width: 820, height: 1180, coarse: true }), false);
});

test('visual viewport wins when an in-app browser cuts the page', () => {
  const size = viewportSize({
    innerWidth: 844,
    innerHeight: 390,
    visualWidth: 844,
    visualHeight: 320,
  });
  assert.equal(size.width, 844);
  assert.equal(size.height, 320);
});
