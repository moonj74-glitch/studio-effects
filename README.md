# studio-effects

Wrapper-independent traditional-DSP audio effect cores plus a standalone offline
WAV harness. Built for section E of Jason Moon's 2026-12-18 assignment: one audio
engine, several wrappers (Sound Forge VST3 first, then Fairlight VST3, Pi LV2,
standalone). **Status: DSP cores + standalone harness done and tested. VST3 and
LV2 plug-ins exist as source and have been built and tested without a host since
December 19, 2026. None of them has been loaded in Sound Forge, Ardour or any
other host yet.**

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
| dynamics-eq | `compressor` | Stereo-linked feed-forward compressor with GR metering and linked sample-peak output protection | `thresholdDb ratio attackMs releaseMs makeupDb` |
| dynamics-eq | `gate` | Gate/expander with hold and range | `thresholdDb rangeDb attackMs releaseMs holdMs` |
| dynamics-eq | `eq` | 3-band: low shelf / peaking mid / high shelf (RBJ biquads) | `lowFreqHz lowGainDb midFreqHz midQ midGainDb highFreqHz highGainDb` |
| dynamics-eq | `drive` | Biased-tanh overdrive (even + odd harmonics), tone, level | `driveDb toneHz levelDb` |

## The safety limiter

After every effect comes one shared last stage, `src/core/output-limiter.js`
(`native/src/output_limiter.h` in C++). It holds the true peak, the curve a player
or an MP3 encoder rebuilds between the samples, at or under -1 dB.

- Sound that stays under -1.1 dB comes out unchanged, bit for bit. It aims at -1.1 so that -1 is kept.
- The limit of the promise: sound with a lot of energy at the very top, above about 0.47 of the sample rate
  (20.7 kHz at 44.1 kHz), can come out higher. The worst case measured: white noise through the EQ with every gain at +18 came to
  +0.5 dB on an exact meter, which is over full scale between the samples (Claude Code PC seat, January 1, 2027).
  That is noise, not music; FFmpeg's own meter never read over -0.5 dB.
- It turns both sides down together, and starts at least 1.5 ms before the peak arrives (48 samples
  before it at sample rates under 32 kHz, which is up to 6 ms at 8 kHz).
- The report of each run says how far it had to turn down (`mostReducedDb`). A large
  number means the effect is set too high. The limiter keeps that safe, not pretty.
- `safety=off` leaves it out, for measuring an effect by itself.
- It holds the level of a finished sound. It is not a loudness tool and not an effect.
- The VST3 and LV2 plug-ins have it too, always on. It makes their sound about 2 ms late (90 samples at
  44.1 kHz) and they tell the host, so a mix stays in time. Tremolo is left alone: it only turns sound down.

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
- Changing settings while it plays (2027-01-01): an EQ change is spread over 5 ms and cannot make the EQ run away; a new
  echo time fades in over 10 ms; when the right side goes away, what it still held is wiped. With settings that stay
  where they are, every effect gives the same bytes as before. A render never publishes or deletes a file that is not
  its own, and an empty recording stays empty.
- `src/wav.js` — RIFF/WAVE read (PCM 16/24/32, float32, mono/stereo) and
  float32 write. **Writes always refuse to overwrite existing files.**
- `src/standalone.js` — offline CLI harness (below). Effect ids resolve only
  through the registry's `getEffect` (15 ids); ids are never mapped to file
  paths (see `tests/standalone-registry.test.js`).

## Standalone usage

```
node src/standalone.js <input.wav> <output.wav> <effectId> [param=value ...]
node src/standalone.js list                 # the effects
node src/standalone.js list reverb          # one effect's settings
node src/standalone.js in.wav out.wav reverb wet=0.4 roomSize=0.7
node src/standalone.js in.wav out.wav sonic-maximizer amount=0.8
node src/standalone.js in.wav out.wav eq midGainDb=6 safety=off   # without the safety limiter
```

Processes in 4096-frame blocks, flushes `tailSamples` of silence so delay/reverb
tails render, writes a **new** float32 WAV (never overwrites input or output),
and prints a JSON summary. Both native runners also emit JSON. `inputPeak` and
`outputPeak` are maximum absolute linear sample values over both channels;
output includes the tail. They are not true peak, RMS or loudness. `params`
contains final range-clamped arguments (decimal numbers, optional exponent),
`effectiveCutoffsHz` gives actual EQ
and drive cutoffs including defaults. `tailLimitReached` flags the 10 s delay
or 8 s reverb limit; the finite tail is an estimate, not guaranteed silence.

Offline WAV support: 8–384 kHz, complete frames, finite samples, standard
RIFF sizes and padding. The writer verifies a private sibling staging file
and hard-links it to a new destination. A filesystem without hard links fails
closed. SIGINT/SIGTERM before commit cancel cooperatively (exit 130); after
commit the complete file wins. Uncatchable termination or power loss may
leave an uncommitted stage. No existing destination is replaced.

## Tests

```
npm test        # Node >= 20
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
  closed gain change −40.0 dB (40 dB attenuation); compressor GR 8.3 dB on a
  −6 dBFS tone at threshold −18 / ratio 4. Evidence in scratch
  `effects-e2e/` (2026-12-18) and `sectionE-final-verify-1797690986398/`
  (2026-12-19 re-verification: input/output WAVs, verify-log.json).

## Historical: VST3 was blocked (SUPERSEDED 2026-12-19 — see "Native wrappers" below)

> Supersession note (2026-12-19): Jason authorized the one-time C++ build tools and Steinberg VST3 SDK;
> GPT installed and verified them (MSVC Build Tools + SDK 3cdf9ca5). The vertical slice below now exists.
> The original blocked inventory is retained unchanged below as history.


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
  peak ≤ 1 only for |input| ≤ 1 — except harmonic maximizer, whose active
  path (amount > 0) bounds output *sample* peak to ≤ 1 for any finite input
  via a C1 dry knee from 0.95 (amount = 0 stays bit-exact bypass, so
  over-range input passes through unchanged there). True (inter-sample) peak
  is not bounded. See `tests/harmonic-overrange.test.js`. Compressor: after
  the compressor stage, a stereo-linked output protector (one shared gain,
  instant attack, no lookahead/latency, 150 ms one-pole release, ceiling 1.0)
  bounds output *sample* peak to ≤ 1 for finite input at all supported
  parameters (fixes STUDIO-04: makeup 24 dB + 100 ms attack reached
  ≈ +27.5 dBFS). Protection is exactly unity, and output bit-identical to the
  previous design, while the compressor-stage output stays within full scale.
  Without lookahead, the first over-range samples are caught by an
  instantaneous gain drop (clip-like on those samples). True peak is not
  bounded. `getGainReductionDb()` still reports the compressor stage only;
  protection is reported separately by `getOutputProtectionDb()` (no new UI).
  See `tests/compressor-output-protection.test.js`. Delay has no output softclip (host
  gain-staging responsibility); reverb wet path softclips by design. Drive:
  the biased tanh stage is the intentional distortion and is unchanged, but
  rest-offset removal, DC-block/tone-filter overshoot and up to +12 dB
  `levelDb` previously let output exceed 0 dBFS (1.12 at defaults on the
  2026-12-19 synthetic input; STUDIO-04 above +6.5 dBFS when active). After
  `levelDb`, the same kind of stereo-linked sample-peak protector as the
  compressor (one shared gain, instant attack, no lookahead/latency, 150 ms
  one-pole release, ceiling 1.0) now bounds output *sample* peak to ≤ 1 for
  finite input at all supported parameters; exactly unity (bit-identical to
  the previous design) while the unprotected output stays within full scale.
  True peak is not bounded. Read-only `getOutputProtectionDb()` meter, no new
  UI. See `tests/drive-output-protection.test.js`. Drive v2 (2026-12-27): the
  drive protector adds a 50 ms peak hold before its release (re-armed while
  protected output is within 0.99 of the ceiling), so a steady tone gets a
  constant gain; previously the per-period gain ripple put intermodulation
  products on harmonics after the tone filter and defeated `toneHz` (2420 Hz
  cut 1.93 dB instead of > 10 dB). See `tests/drive-tone-protection.test.js`.
  The compressor protector is unchanged.
- Harmonic maximizer and drive generate odd harmonics (drive also even, via
  intentional bias); harmonic maximizer's 2f does not rise (odd-symmetric
  shaper) — documented, not a defect.

## Native wrappers (vertical slice: tremolo, 2026-12-19)

One shared C++ DSP engine, several wrappers — the design from the Muse Effects
conversation, first slice built and verified on this PC.

- `native/src/dsp_engine.h` — the shared engine (`se::TremoloEngine` + `se::Lfo`),
  mirroring `src/core/tremolo.js` and the `LFO` in `src/core/dsp-util.js` exactly:
  same parameter ranges/defaults/clamping, same LFO phase convention (phase
  advances before the sine is evaluated), same double-precision gain math with
  float32 sample storage.
- `native/src/standalone_main.cpp` + `native/src/wav_min.h` — native standalone
  CLI mirroring `node src/standalone.js` (same usage, same exit codes
  observably, same float32 WAV I/O, never overwrites input or existing output).
- `native/vst3/` — a real VST3 plugin (`SeTremoloEffect`, SingleComponentEffect,
  stereo/mono, 32-bit float only, no custom GUI) built against the official
  Steinberg VST3 SDK 3.8.1 at the GPT-verified toolchain path; fixed class UID
  b8b794a9-11e4-45e9-9a8a-12aae51a96b5; exports GetPluginFactory.

Build (MSVC Build Tools + CMake 4.5.0, both present on this PC):
- `native\build-native.bat` — standalone CLI only.
- `native\build-vst3.bat` — standalone + VST3 + smoke exe (passes
  -DSE_VST3_SDK internally; set SE_VST3_SDK or supply the SDK directory as an argument).

Verification (all re-runnable via `npm test`):
- `tests/native-parity.test.js` (7 tests): the native CLI reproduces the JS
  reference CLI sample-for-sample — measured max abs diff 0 (bit-identical,
  88,200/88,200 samples at rate=7.5 depth=0.8); depth=0 is bit-exact unity
  passthrough in both; clamping matches (rate=100→20, depth=-5→0); refusal
  paths fail closed with matching exit codes and untouched files; mono path
  matches. Two real bugs were caught by these tests and fixed (JSON escaping
  of Windows paths in the summary; unknown-parameter exit code now mirrors the
  JS exception path, exit 1).
- `tests/native-vst3-smoke.test.js` (3 tests): the built .vst3 passes a no-host
  smoke test — LoadLibrary, GetPluginFactory export, one class registered as
  kVstAudioEffectClass, instance created, IComponent / IAudioProcessor /
  IEditController present, 2 parameters with normalized round-trips, and real
  audio modulated through process() (0.5 input → 0.25–0.27 output sweep at
  depth=1). The corrected factory class ID matches the intended 128-bit UID; zero-frame automation flush, finite normalized parameters, exact state round trip, rejection of truncated or nonfinite state, and invalid audio buffer guards are verified. The Windows VST3 bundle contains the exact smoke-tested DLL.

Deliberate differences from the JS CLI (documented, tested):
- Non-finite parameter values (NaN/Infinity) are refused with exit 2; JS
  clamp() would pass NaN through silently.
- Unknown parameter names exit 1 with the same stderr message as the JS
  exception path (mirrored, not "improved").

Honest limits:
- Host loading is NOT claimed: the plugin has not been loaded in SOUND FORGE
  Audio Studio 17 or Fairlight; no host observation has occurred. The smoke
  test is binary-level only (no host).
- 32-bit float processing only; no custom GUI (host generic editor); stereo
  and mono buses only.
- LV2 (Pi/PiPedal) not started: no LV2 headers found on this PC.
- Only tremolo is ported; the other 14 cores remain JS-only.
- The VST3 state save/load layout (two doubles) is version-1 and unverified
  in a host.

## Additional native wrappers (December 19, 2026)

The separate native bundle se-effects-vst3.vst3 registers fourteen classes with
stable independent class IDs: Sonic Maximizer, Loudness Maximizer, Harmonic
Maximizer, Bass Enhancer, Chorus, Flanger, Phaser, Vibrato, Delay, Reverb,
Compressor, Gate, EQ and Drive. The established SE Tremolo bundle, identifier and
state format remain available. All names identify independently usable effects.

The additional ports use native/src/effect_core.h and the registry shared by
the new VST3 bundle and the offline se-effects-standalone runner. A local render
takes input WAV, a new output WAV, an effect ID and optional parameter=value
arguments. Native output preserves the input and includes the reference
effect's bounded tail. Parameters and presets follow the existing JavaScript
reference ranges. VST3 states have a version marker, effect ID, parameter count
and little-endian plain values on the supported Windows target. State and class
IDs are fixed for this first candidate. A native wrapper uses the DAW generic
editor, 32-bit float audio and matched mono or stereo buses. Parameter points
are applied at their sample offsets using piecewise constant segments.
Controller changes are handed off through lock-free parameter values; the DSP
core is mutated only during its processing lifecycle. Host-level concurrency,
continuous automation curves, all hardware and actual host scanning still need
testing.

Build with the existing approved SDK and CMake/MSVC using native/build-vst3.bat.
The second bundle is created under native/build/vst3/package/Release/
se-effects-vst3.vst3, and the original Tremolo bundle remains beside it.
The synthetic native-additional-parity tests compare all fourteen ports to the
existing JavaScript reference using stereo defaults and mono changed parameters.
The se-vst3-additional-smoke executable loads the isolated DLL, enumerates all
fourteen class IDs, compares wrapper output to the shared core, checks state,
zero-frame/offset automation, mono routing, malformed values and buffers.

Both are local test builds. The Sound Forge Audio Studio 17 and DaVinci
Fairlight host acceptance, physical listening, Pi LV2 and PiPedal integration
are separate remaining work. No plugin is installed or host-verified by these
binary tests.

## LV2 stage-box candidate (December 19, 2026)

The LV2 adapter packages the same fifteen shared native effects in one bundle,
with a distinct stable URI for each mono and stereo configuration (30
descriptors). The generator writes the manifest and generic audio/control port
metadata from the shared registry. A valid finite control is clamped to its
range; a disconnected or nonfinite control uses its registry default. Processing
uses fixed scratch buffers and supports in-place input/output, variable-sized
blocks and zero-frame control updates. Mono calls the established mono DSP path.

Use a C++17 compiler, CMake and the official LV2 headers (tested with v1.18.10):

    cmake -S native -B native/build-lv2 -DSE_BUILD_LV2=ON -DSE_LV2_INCLUDE_DIR=/path/to/lv2/include
    cmake --build native/build-lv2 --config Release --target se-lv2-smoke

The bundle is under native/build-lv2/lv2/package/CONFIG/se-effects.lv2
(CONFIG is Release with the invocation above on a multi-configuration build).
Run the se-lv2-smoke executable with the bundle's binary path followed by the
bundle directory. It validates all 30 descriptor URIs, all metadata port
ranges, 90 descriptor/sample-rate exercises at 44.1, 48 and 96 kHz, in-place
processing, canaries, changed controls, invalid controls and reconnection.
The Windows x64 DLL was built and actually loaded in that smoke executable.
The Pi/Linux shared object, real LV2 host discovery, PiPedal integration, live
latency, hardware and listening remain independent acceptance steps. No package
has been installed on a host or Pi. The VST3 targets remain separate.
