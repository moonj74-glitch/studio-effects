// Native standalone offline harness — mirrors node src/standalone.js.
// Usage: se-standalone <input.wav> <output.wav> <effectId> [param=value ...] [safety=off]
// Exit codes match the JS CLI observably: 2 = usage/unknown effect/malformed
// param arg/same file, 1 = runtime failures (unknown parameter name mirrors the
// JS exception path; refusing to overwrite an existing output; unreadable WAV),
// 0 = success (JSON summary on stdout). The output is always a NEW 32-bit
// float WAV; inputs and existing outputs are never overwritten.
//
// Both offline CLIs refuse non-finite parameters.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <string>
#include <vector>

#include "dsp_engine.h"
#include "offline_report.h"

namespace {

constexpr std::size_t kBlock = 4096; // same block size as src/standalone.js


int mainImpl(int argc, char** argv) {
  if (argc < 4) {
    std::fprintf(stderr, "usage: se-standalone <input.wav> <output.wav> <effectId> [param=value ...] [safety=off]\n");
    return 2;
  }
  const std::string input = argv[1];
  const std::string output = argv[2];
  const std::string effectId = argv[3];
  // Same-file refusal mirrors the JS CLI's path.resolve comparison, so
  // alternate spellings of the same file (./in.wav vs in.wav) are caught too.
  std::error_code ecA, ecB;
  const auto absA = std::filesystem::absolute(input, ecA).lexically_normal();
  const auto absB = std::filesystem::absolute(output, ecB).lexically_normal();
  if (!ecA && !ecB && absA == absB) {
    std::fprintf(stderr, "refusing to overwrite the input file\n");
    return 2;
  }
  if (effectId != "tremolo") {
    std::fprintf(stderr, "unknown effect id: %s\n", effectId.c_str());
    return 2;
  }

  se::WavData wav;
  try {
    wav = se::readWav(input);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "standalone: %s\n", e.what());
    return 1;
  }

  se::TremoloEngine fx(static_cast<double>(wav.sampleRate));
  se::Settings applied;
  bool safety = true;
  for (int i = 4; i < argc; ++i) {
    const std::string arg = argv[i];
    if (se::safetyArgument(arg, safety)) continue;
    const size_t eq = arg.find('=');
    if (eq == std::string::npos || eq == 0) {
      std::fprintf(stderr, "bad parameter argument: %s\n", arg.c_str());
      return 2;
    }
    const std::string name = arg.substr(0, eq);
    const std::string valueStr = arg.substr(eq + 1);
    double value;
    if (!se::parseSetting(valueStr, value)) {
      std::fprintf(stderr, "bad parameter argument: %s\n", arg.c_str());
      return 2;
    }
    std::string err;
    if (!fx.setParameter(name, value, &err)) {
      // JS mirrors this as an exception inside main() -> outer catch -> exit 1
      // with "standalone: <message>" on stderr. Match that observably.
      std::fprintf(stderr, "standalone: %s\n", err.c_str());
      return 1;
    }
    applied[name] = fx.getParameter(name);
  }
  const double inPeak = se::samplePeak(wav);
  const std::size_t frames = wav.left.size();
  float* rptr = wav.stereo() ? wav.right.data() : nullptr;
  for (std::size_t pos = 0; pos < frames; pos += kBlock) {
    se::checkpoint();
    const std::size_t n = (frames - pos < kBlock) ? (frames - pos) : kBlock;
    fx.process(wav.left.data() + pos, rptr ? rptr + pos : nullptr, n);
  }
  // tremolo tailSamples = 0: no silence flush needed (mirrors the JS CLI).
  const double reduced = safety ? se::limitWhole(wav.sampleRate, wav.left, wav.right, wav.stereo()) : 0;

  try {
    se::writeWav(output, wav.sampleRate, wav.left, wav.right, wav.stereo());
  } catch (const std::exception& e) {
    std::fprintf(stderr, "standalone: %s\n", e.what());
    return 1;
  }
  se::report(effectId, "Tremolo", output, wav, frames, inPeak, applied, {}, safety, reduced);
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  se::watchStop();
  try {
    const int result = mainImpl(argc, argv);
    return result && se::stopped ? 130 : result;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "standalone: %s\n", e.what());
    return se::stopped ? 130 : 1;
  }
}
