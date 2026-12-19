# DSP core contract (wrapper-independent)

Every effect lives in `src/core/<id>.js` as a CommonJS module:

```js
module.exports = {
  id: 'chorus',            // stable kebab-case identifier, matches filename
  displayName: 'Chorus',
  family: 'modulation',    // 'one-knob' | 'modulation' | 'time-space' | 'dynamics-eq'
  create(sampleRate, options = {}) -> effect
};
```

`create` returns an object with exactly this surface:

- `parameters`: array of `{ name, min, max, default, unit? }`. One-knob family
  effects expose exactly one parameter named `amount` (0..1, default 0.5).
- `setParameter(name, value)`: clamps to [min, max]; unknown names throw.
- `getParameter(name)`: returns the current value.
- `process(left, right)`: in-place block processing. `left` and `right` are
  `Float32Array` of equal length. `right` may be `null` for mono. Must not
  allocate per sample (small fixed allocations per block are acceptable).
  Must be deterministic for a given input and parameter state.
- `reset()`: clears all internal state (delay lines, filters, LFOs, envelopes).
- `tailSamples`: non-negative integer; extra samples an offline renderer should
  feed with silence to flush the effect tail (0 for most effects).

Rules:

- Dependency-free: only pure JS math and typed arrays. No imports from other
  effect modules except `src/core/dsp-util.js` (shared helpers).
- Traditional DSP only (filters, delay lines, LFOs, waveshapers, envelope
  followers). No AI/ML, no network, no Node APIs inside core modules — cores
  must be portable to a native wrapper later.
- No clipping by design where avoidable; one-knob effects must include output
  protection (soft clip or makeup-gain compensation) so `amount = 1` does not
  produce harsh digital clipping on a 0 dBFS sine.
- All state must be resettable via `reset()`; tests rely on determinism after
  reset.

Shared helpers in `src/core/dsp-util.js` (already provided): `clamp`,
`dbToLin`, `linToDb`, `SoftClip`, `OnePoleLowpass`, `OnePoleHighpass`,
`Biquad` (RBJ cookbook), `DelayLine` (with fractional read), `LFO` (sine),
`EnvelopeFollower`.
