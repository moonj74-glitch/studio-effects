# studio-effects

Wrapper-independent traditional-DSP audio effect cores plus a standalone offline
WAV harness. Built for section E of Jason Moon's 2026-12-18 assignment: one audio
engine, several wrappers (Sound Forge VST3 first, then Fairlight VST3, Pi LV2,
standalone). **Status: DSP cores + standalone harness DONE and tested. No plug-in
of any format has been built or hosted yet — see "Blocked: VST3" below.**

— Vibe Computer Code

## Effect list (15 cores, all original code, no AI/ML)

| Family | id | What it does | Parameters |
|---|---|---|---|
| one-knob | `sonic-maximizer` | Phase-aligned band split + definition shelf + soft-clip protection (BBE-Sonic-Sweet style, original code) | `amount` |
| one-knob | `loudness-maximizer` | Envelope-follower upward compression + makeup, soft-clip ceiling | `amount` |
| one-knob | `harmonic-maximizer` | Band-split harmonic exciter (odd harmonics) mixed back under dry | `amount` |
| one-knob | `bass-enhancer` | Low-band boost + sub-octave generation below ~150 Hz | `amount` |
| modulation | `chorus` | 3-voice modulated delay, stereo spread | `rate depth mix` |
| modulation | `flanger` | 0.5–5 ms modulated delay + feedback comb | `rate depth feedback mix` |
| modulation | `phaser` | 4-stage allpass cascade, LFO-swept | `rate depth feedback mix` |
| modulation | `tremolo` | Sine amplitude modulation | `rate depth` |
| modulation | `vibrato` | 100% wet pitch modulation via fractional delay | `rate depth` |
| time-space | `delay` | Stereo feedback delay, loop lowpass, optional ping-pong | `timeMs feedback mix toneHz pingPong` |
| time-space | `reverb` | Freeverb-style 8-comb + 4-allpass per channel, predelay | `roomSize damping wet dry predelayMs` |
| dynamics-eq | `compressor` | Stereo-linked feed-forward compressor with GR metering | `thresholdDb ratio attackMs releaseMs makeupDb` |
| dynamics-eq | `gate` | Gate/expander with hold and range | `thresholdDb rangeDb attackMs releaseMs holdMs` |
| dynamics-eq | `eq` | 3-band: low shelf / peaking mid / high shelf (RBJ biquads) | `lowFreqHz lowGainDb midFreqHz midQ midGainDb highFreqHz highGainDb` |
| dynamics-eq | `drive` | Biased-tanh overdrive (even + odd harmonics), tone, level | `driveDb toneHz levelDb` |

## Architecture

- `src/core/<id>.js` — each core implements the contract in
  `src/core/CONTRACT.md`: `create(sampleRate)` → `{ parameters, setParameter,
  getParameter, process(left, right), reset(), tailSamples }`. `process` works
  in place on `Float32Array` blocks; `right` may be `null` (mono).
- `src/core/dsp-util.js` — shared helpers (biquads, delay lines, LFOs,
  envelope followers, soft clip). Cores use **pure JS math + typed arrays
  only**: no Node APIs, no imports besides dsp-util, no per-sample allocation.
  They are the reference implementation a native wrapper must match.
- `src/core/index.js` — registry (`listEffects()`, `getEffect(id)`).
- `src/wav.js` — RIFF/WAVE read (PCM 16/24/32, float32, mono/stereo) and
  float32 write. **Writes always refuse to overwrite existing files.**
- `src/standalone.js` — offline CLI harness (below).

## Standalone usage

```
node src/standalone.js <input.wav> <output.wav> <effectId> [param=value ...]
node src/standalone.js in.wav out.wav reverb wet=0.4 roomSize=0.7
node src/standalone.js in.wav out.wav sonic-maximizer amount=0.8
```

Processes in 4096-frame blocks, flushes `tailSamples` of silence so delay/reverb
tails render, writes a **new** float32 WAV (never overwrites input or output),
and prints a JSON summary (peaks, frames, applied parameters).

## Tests

```
node --test tests/        # 117 tests, all passing (Node >= 20)
```

Coverage: per-effect contract shape, parameter clamping, determinism after
`reset()`, no NaN/Infinity, near-unity bypass where applicable, and measured
effect-specific behavior (Goertzel spectral assertions, impulse-repeat timing,
decay curves, gain-reduction metering). `tests/standalone.test.js` covers the
CLI end-to-end including all refusal paths and tail flushing.

## Independent verification (2026-12-18, synthetic signals only)

- Full suite: **113/113 pass** at commit bdfe1fa; re-verified 2026-12-19:
  **117/117 pass** (116 at HEAD 5267c5d, plus the bundle-overwrite refusal
  regression test added in this fix).
- All 15 effects rendered end-to-end through the standalone CLI (exit 0);
  same-path, existing-output and unknown-id refusals all fail closed.
  Re-verified 2026-12-19: 15/15 renders exit 0 (all outputs finite, tails
  flushed where tailSamples > 0), 4/4 refusal paths fail closed (same-path,
  existing-output, unknown-id, bad-param) with files left unchanged.
- ffmpeg `astats` / SoX `stat` cross-checks agreed with the unit tests, e.g.:
  loudness maximizer on a −40 dBFS tone: RMS −43.0 → −13.2 dB (**+29.8 dB**,
  SoX agreed); delay impulse repeats at exactly 200/400/600 ms with geometric
  decay (−6.9/−19.7/−31.8 dB peaks); reverb tail RMS −40 dB → −186 dB;
  tremolo depth=1 windowed RMS −10.6/−21.5/−10.6 dB (5 Hz AM); drive HF
  (>2 kHz) energy +21.6 dB; bass enhancer LF +4.9 dB with HF unchanged within
  0.02 dB; EQ mid +12 dB @1 kHz measured **+12.0 dB** in the 1 kHz band; gate
  closed attenuation exactly −40.0 dB (= `rangeDb`); compressor GR −8.3 dB on a
  −6 dBFS tone at threshold −18 / ratio 4. Evidence in scratch
  `effects-e2e/` (2026-12-18) and `sectionE-final-verify-1797690986398/`
  (2026-12-19 re-verification: input/output WAVs, verify-log.json).

## Blocked: VST3 (Sound Forge first) — DO NOT KNOW

Read-only inventory of this PC found **no C++ compiler** (MSVC/clang/gcc/MinGW
absent) and **no VST3 SDK / JUCE / iPlug2 / LV2 headers**; Rust exists but its
cargo registry is empty. CMake 4.5.0 and Windows SDK 10.0.28000.0 are present.
The installed host is **SOUND FORGE Audio Studio 17** (17.0.2 build 109, x64,
VST3 scan servers present) — not a product named "Sound Forge Pro 17"; actual
third-party VST3 hosting is unverified.

**Parked question for Jason:** authorize a one-time network install of a C++
compiler + Steinberg VST3 SDK, and confirm Audio Studio 17 is the intended host.
Until then the wrapper work is blocked; the JS cores above are the reference
implementation a native wrapper (C++ port or embedded JS engine — decision
parked with the toolchain question) must match. Fairlight VST3 and Pi LV2
(PiPedal foundation) wrappers are likewise not started.

## DO NOT KNOW / limits

- No listening tests; musical accuracy is unjudged. All verification is
  synthetic and measured.
- Real-time performance/latency untested (offline rendering only); cores are
  allocation-free per sample but no real-time host has run them.
- Most measurements at 44.1 kHz (some at 48 kHz); other sample rates untested.
- Behavior for inputs above 0 dBFS unverified; one-knob cores guarantee
  peak ≤ 1 only for |input| ≤ 1. Delay has no output softclip (host
  gain-staging responsibility); reverb wet path softclips by design. Drive at
  default settings (driveDb=12, levelDb=0) can also exceed 0 dBFS — measured
  output peak 1.12 on the 2026-12-19 synthetic input (input peak 0.55): tanh
  saturation plus DC-block/tone-filter overshoot, no output limiter; use
  `levelDb` to compensate (host gain-staging responsibility).
- Harmonic maximizer and drive generate odd harmonics (drive also even, via
  intentional bias); harmonic maximizer's 2f does not rise (odd-symmetric
  shaper) — documented, not a defect.
