'use strict';
// Minimal RIFF/WAVE reader/writer for the standalone harness and tests.
// Supports PCM 16/24/32-bit integer and 32-bit IEEE float, mono or stereo.
// Never overwrites an existing output file unless force is explicit.

const fs = require('fs');
const path = require('path');

function readWav(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file: ' + filePath);
  }
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      data = buf.subarray(body, body + size);
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('missing fmt or data chunk: ' + filePath);
  const { format, channels, sampleRate, bitsPerSample } = fmt;
  if (channels < 1 || channels > 2) throw new Error('only mono/stereo supported');
  const bytesPerSample = bitsPerSample / 8;
  const frames = Math.floor(data.length / (bytesPerSample * channels));
  const left = new Float32Array(frames);
  const right = channels === 2 ? new Float32Array(frames) : null;
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels; ch++) {
      const off = (i * channels + ch) * bytesPerSample;
      let v;
      if (format === 3 && bitsPerSample === 32) v = data.readFloatLE(off);
      else if (format === 1 && bitsPerSample === 16) v = data.readInt16LE(off) / 32768;
      else if (format === 1 && bitsPerSample === 24) {
        let n = data[off] | (data[off + 1] << 8) | (data[off + 2] << 16);
        if (n & 0x800000) n |= ~0xffffff;
        v = n / 8388608;
      } else if (format === 1 && bitsPerSample === 32) v = data.readInt32LE(off) / 2147483648;
      else throw new Error(`unsupported WAV format=${format} bits=${bitsPerSample}`);
      if (ch === 0) left[i] = v; else right[i] = v;
    }
  }
  return { sampleRate, left, right };
}

// Writes 32-bit float WAV. Refuses to overwrite an existing file.
function writeWav(filePath, sampleRate, left, right) {
  if (fs.existsSync(filePath)) {
    throw new Error('refusing to overwrite existing file: ' + filePath);
  }
  const channels = right ? 2 : 1;
  const frames = left.length;
  const dataSize = frames * channels * 4;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20); // IEEE float
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 4, 28);
  buf.writeUInt16LE(channels * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < frames; i++) {
    buf.writeFloatLE(left[i], 44 + i * channels * 4);
    if (right) buf.writeFloatLE(right[i], 44 + (i * 2 + 1) * 4);
  }
  fs.writeFileSync(filePath, buf, { flag: 'wx' });
}

module.exports = { readWav, writeWav };
