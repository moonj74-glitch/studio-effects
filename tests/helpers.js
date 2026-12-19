'use strict';
// Shared test helpers: synthetic signal generation and block processing.

function sine(sampleRate, freq, seconds, amp = 0.5, phase0 = 0) {
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin(2 * Math.PI * freq * i / sampleRate + phase0);
  }
  return out;
}

function silence(n) { return new Float32Array(n); }

function noise(n, seed = 12345) {
  // deterministic xorshift noise, -1..1
  const out = new Float32Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    out[i] = (s / 0xffffffff) * 2 - 1;
  }
  return out;
}

function peak(arr) {
  let p = 0;
  for (let i = 0; i < arr.length; i++) { const a = Math.abs(arr[i]); if (a > p) p = a; }
  return p;
}

function rms(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
  return Math.sqrt(s / arr.length);
}

// Process a whole signal through an effect in fixed blocks (like a host would).
function render(fx, left, right = null, blockSize = 512) {
  const l = Float32Array.from(left);
  const r = right ? Float32Array.from(right) : null;
  for (let pos = 0; pos < l.length; pos += blockSize) {
    const n = Math.min(blockSize, l.length - pos);
    fx.process(l.subarray(pos, pos + n), r ? r.subarray(pos, pos + n) : null);
  }
  return { left: l, right: r };
}

// Crude single-bin magnitude at freq via Goertzel, for spectral assertions.
function goertzelMagnitude(arr, sampleRate, freq) {
  const w = 2 * Math.PI * freq / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s0 = 0, s1 = 0, s2 = 0;
  for (let i = 0; i < arr.length; i++) {
    s0 = arr[i] + coeff * s1 - s2;
    s2 = s1; s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.sqrt(Math.max(power, 0)) / arr.length;
}

module.exports = { sine, silence, noise, peak, rms, render, goertzelMagnitude };
