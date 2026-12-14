'use strict';

const KIND = { DATA: 0, CREDIT: 1, CLOSE: 2, RESIZE: 3, FOCUS: 4 };
const HEADER_SIZE = 9; // channel u32 LE, kind u8, len u32 LE
const MAX_PAYLOAD = 16 * 1024 * 1024;

function encode(channel, kind, payload = Buffer.alloc(0)) {
  const buf = Buffer.alloc(HEADER_SIZE + payload.length);
  buf.writeUInt32LE(channel, 0);
  buf.writeUInt8(kind, 4);
  buf.writeUInt32LE(payload.length, 5);
  payload.copy(buf, HEADER_SIZE);
  return buf;
}

class FrameDecoder {
  constructor() {
    this.buffer = Buffer.alloc(0);
  }

  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames = [];
    while (this.buffer.length >= HEADER_SIZE) {
      const kind = this.buffer.readUInt8(4);
      const len = this.buffer.readUInt32LE(5);
      if (len > MAX_PAYLOAD) {
        throw new Error('frame too large: ' + len + ' bytes (max ' + MAX_PAYLOAD + ')');
      }
      if (this.buffer.length < HEADER_SIZE + len) break;
      frames.push({
        channel: this.buffer.readUInt32LE(0),
        kind,
        payload: Buffer.from(this.buffer.subarray(HEADER_SIZE, HEADER_SIZE + len)),
      });
      this.buffer = this.buffer.subarray(HEADER_SIZE + len);
    }
    return frames;
  }
}

module.exports = { KIND, encode, FrameDecoder, MAX_PAYLOAD };