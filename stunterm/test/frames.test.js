'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { KIND, encode, FrameDecoder } = require('../src/main/frames.js');

test('round trip', () => {
  const [f] = new FrameDecoder().push(encode(7, KIND.DATA, Buffer.from('hi')));
  assert.deepEqual([f.channel, f.kind, f.payload.toString()], [7, 0, 'hi']);
});
test('header layout', () => {
  assert.deepEqual([...encode(2, KIND.CLOSE)], [2,0,0,0, 2, 0,0,0,0]);
});
test('byte by byte and two at once', () => {
  const two = Buffer.concat([encode(1, 0, Buffer.from('مرحبا')), encode(3, 2)]);
  const d = new FrameDecoder(), one = [];
  for (const b of two) one.push(...d.push(Buffer.from([b])));
  assert.equal(one.length, 2);
  assert.equal(one[0].payload.toString(), 'مرحبا');
  assert.equal(new FrameDecoder().push(two).length, 2);
});
test('an oversized length is an error', () => {
  const h = Buffer.alloc(9); h.writeUInt32LE(16 * 1024 * 1024 + 1, 5);
  assert.throws(() => new FrameDecoder().push(h), /frame too large/);
});