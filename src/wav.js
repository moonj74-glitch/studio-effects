'use strict';
// Minimal RIFF/WAVE reader/writer for the standalone harness and tests.
// Supports PCM 16/24/32-bit integer and 32-bit IEEE float, mono or stereo.
// Never overwrites an existing output file.

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const WINDOWS = process.platform === 'win32';
// Windows can hold a file: while it is open nobody else can open, rename, delete or replace it (EXLOCK), and it loses
// its unfinished name by itself when it is closed (TEMPORARY). libuv knows both flags, Node only gives them no name.
const HELD = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | 0x40 | 0x10000000;

// TEMPORARY also marks the file itself as temporary, and Dropbox passes such files over. Node cannot take that mark off.
function notTemporary(file) {
  execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '[IO.File]::SetAttributes($env:SE_FILE, "Archive")'],
    { env: { ...process.env, SE_FILE: path.resolve(file) }, windowsHide: true, stdio: 'pipe' });
}

function readWav(filePath, checkpoint = () => {}) {
  if (fs.statSync(filePath).size > 0xffffffff) throw new Error('WAV too large');
  const buf = fs.readFileSync(filePath);
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file: ' + filePath);
  }
  if (buf.readUInt32LE(4) !== buf.length - 8) throw new Error('RIFF size mismatch');
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (size + (size & 1) > buf.length - body) throw new Error('truncated WAV chunk');
    if (id === 'fmt ') {
      if (size < 16 || fmt) throw new Error('invalid fmt chunk');
      fmt = {
        align: buf.readUInt16LE(body + 12),
        rate: buf.readUInt32LE(body + 8),
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      };
    } else if (id === 'data') {
      if (data) throw new Error('duplicate data chunk');
      data = buf.subarray(body, body + size);
    }
    pos = body + size + (size % 2);
  }
  if (pos !== buf.length || !fmt || !data) throw new Error('incomplete WAV: ' + filePath);
  const { format, channels, sampleRate, bitsPerSample } = fmt;
  if (channels < 1 || channels > 2) throw new Error('only mono/stereo supported');
  const bytesPerSample = bitsPerSample / 8;
  checkRate(sampleRate);
  if (!(format === 3 && bitsPerSample === 32) &&
      !(format === 1 && [16, 24, 32].includes(bitsPerSample))) throw new Error('unsupported WAV format');
  if (fmt.align !== channels * bytesPerSample || fmt.rate !== sampleRate * fmt.align ||
      data.length % fmt.align) throw new Error('invalid WAV frame layout');
  const frames = data.length / fmt.align;
  checkSize(frames, channels);
  const left = new Float32Array(frames);
  const right = channels === 2 ? new Float32Array(frames) : null;
  for (let i = 0; i < frames; i++) {
    if ((i & 4095) === 0) checkpoint();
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
      if (!Number.isFinite(v)) throw new Error('nonfinite WAV sample at frame ' + i);
      if (ch === 0) left[i] = v; else right[i] = v;
    }
  }
  return { sampleRate, left, right };
}

function checkRate(sr) {
  if (!Number.isInteger(sr) || sr < 8000 || sr > 384000) throw new Error('unsupported sample rate');
}
function checkSize(frames, channels) {
  if (!Number.isSafeInteger(frames) || frames < 0 || (channels !== 1 && channels !== 2) ||
      frames > Math.floor((0xffffffff - 44) / (channels * 4))) throw new Error('WAV too large');
}

// Writes 32-bit float WAV. Refuses to overwrite an existing file.
function writeWav(filePath, sampleRate, left, right, checkpoint = () => {}) {
  if (fs.existsSync(filePath)) {
    throw new Error('refusing to overwrite existing file: ' + filePath);
  }
  const channels = right ? 2 : 1;
  const frames = left.length;
  checkRate(sampleRate);
  checkSize(frames, channels);
  if (right && right.length !== frames) throw new Error('unequal channel lengths');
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
    if ((i & 4095) === 0) checkpoint();
    if (!Number.isFinite(Math.fround(left[i])) || (right && !Number.isFinite(Math.fround(right[i]))))
      throw new Error('nonfinite output at frame ' + i);
    buf.writeFloatLE(left[i], 44 + i * channels * 4);
    if (right) buf.writeFloatLE(right[i], 44 + (i * 2 + 1) * 4);
  }
  checkpoint();
  const staged = path.join(path.dirname(filePath), '.se-' + randomUUID() + '.part');
  // Ownership starts only after exclusive open. Never clean up the destination.
  const fd = fs.openSync(staged, WINDOWS ? HELD : 'wx+', 0o600);
  // Off Windows a file cannot be held, so it is looked at before and after every step.
  // The file stays open to the end, so its number cannot go to another file. A name alone proves nothing: someone
  // may have put another recording there meanwhile, and that one is neither published nor deleted.
  let me;
  try { me = fs.fstatSync(fd, { bigint: true }); } catch (err) { fs.closeSync(fd); throw err; }
  const look = name => fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
  const same = (a, b) => !!a && !!b && a.ino === b.ino && a.dev === b.dev;
  const mine = name => same(look(name), me);
  // Taken out of everyone's way first and looked at there: what is thrown away is this file, whatever lay under its name.
  const discard = () => {
    const away = staged + '.' + randomUUID();
    fs.renameSync(staged, away);
    if (mine(away)) fs.unlinkSync(away);
    else if (!look(staged)) fs.renameSync(away, staged);
  };
  try {
    for (let i = 0; i < buf.length;) {
      checkpoint();
      const n = fs.writeSync(fd, buf, i, Math.min(65536, buf.length - i), i);
      if (!n) throw new Error('short WAV write');
      i += n;
    }
    fs.fsyncSync(fd);
    if (fs.fstatSync(fd).size !== buf.length) throw new Error('incorrect staged length');
    const block = Buffer.alloc(65536);
    for (let i = 0; i < buf.length; i += block.length) {
      checkpoint();
      const n = Math.min(block.length, buf.length - i);
      if (fs.readSync(fd, block, 0, n, i) !== n ||
          !block.subarray(0, n).equals(buf.subarray(i, i + n))) throw new Error('WAV verification failed');
    }
    if (WINDOWS) notTemporary(staged);
    checkpoint(true);
    if (!mine(staged)) throw new Error('the unfinished file was replaced by another one; nothing was saved');
    // A hard link publishes the complete file without replacing a racing writer.
    try { fs.linkSync(staged, filePath); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      throw new Error('another window saved this name first; refusing to overwrite it: ' + filePath);
    }
    if (!mine(filePath)) {
      // The strange file loses the name it got here, but only while it still has its other one.
      const strange = look(filePath);
      if (strange && strange.nlink > 1n && same(strange, look(staged))) fs.unlinkSync(filePath);
      throw new Error('another file took the place of the finished one; nothing was saved: ' + filePath);
    }
  } finally {
    try {
      if (!WINDOWS && mine(staged)) discard();
    } finally { fs.closeSync(fd); }
  }
}

module.exports = { readWav, writeWav, checkSize };
