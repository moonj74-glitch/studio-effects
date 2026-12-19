// Native standalone offline harness — mirrors node src/standalone.js.
// Usage: se-standalone <input.wav> <output.wav> <effectId> [param=value ...]
// Exit codes match the JS CLI observably: 2 = usage/unknown effect/malformed
// param arg/same file, 1 = runtime failures (unknown parameter name mirrors the
// JS exception path; refusing to overwrite an existing output; unreadable WAV),
// 0 = success (JSON summary on stdout). The output is always a NEW 32-bit
// float WAV; inputs and existing outputs are never overwritten.
//
// Deliberate hardening vs the JS CLI (documented in README): non-finite
// parameter values (NaN/Infinity) are refused with exit 2 instead of being
// clamped into the engine, where JS clamp() would pass NaN through silently.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <string>
#include <vector>

#include "dsp_engine.h"
#include "wav_min.h"

namespace {

constexpr std::size_t kBlock = 4096; // same block size as src/standalone.js

double peak(const std::vector<float>& a) {
  double p = 0.0;
  for (float v : a) {
    const double av = v < 0 ? -(double)v : (double)v;
    if (av > p) p = av;
  }
  return p;
}

// JSON-string escaping for the summary (JS uses JSON.stringify, which escapes
// backslashes and quotes; a raw Windows path would otherwise break the JSON).
std::string jsonEscape(const std::string& s) {
  std::string out;
  for (char c : s) {
    switch (c) {
      case '\\': out += "\\\\"; break;
      case '"': out += "\\\""; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default: out += c;
    }
  }
  return out;
}

int mainImpl(int argc, char** argv) {
  if (argc < 4) {
    std::fprintf(stderr, "usage: se-standalone <input.wav> <output.wav> <effectId> [param=value ...]\n");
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
  std::string appliedJson;
  for (int i = 4; i < argc; ++i) {
    const std::string arg = argv[i];
    const size_t eq = arg.find('=');
    if (eq == std::string::npos || eq == 0) {
      std::fprintf(stderr, "bad parameter argument: %s\n", arg.c_str());
      return 2;
    }
    const std::string name = arg.substr(0, eq);
    const std::string valueStr = arg.substr(eq + 1);
    char* end = nullptr;
    const double value = std::strtod(valueStr.c_str(), &end);
    if (end == valueStr.c_str() || *end != '\0' || !std::isfinite(value)) {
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
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.17g", fx.getParameter(name));
    if (!appliedJson.empty()) appliedJson += ",";
    appliedJson += "\"" + name + "\":" + buf;
  }

  const double inPeak = wav.stereo() ? (peak(wav.left) > peak(wav.right) ? peak(wav.left) : peak(wav.right))
                                     : peak(wav.left);
  const std::size_t frames = wav.left.size();
  float* rptr = wav.stereo() ? wav.right.data() : nullptr;
  for (std::size_t pos = 0; pos < frames; pos += kBlock) {
    const std::size_t n = (frames - pos < kBlock) ? (frames - pos) : kBlock;
    fx.process(wav.left.data() + pos, rptr ? rptr + pos : nullptr, n);
  }
  // tremolo tailSamples = 0: no silence flush needed (mirrors the JS CLI).

  try {
    se::writeWav(output, wav.sampleRate, wav.left, wav.right);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "standalone: %s\n", e.what());
    return 1;
  }
  const double outPeak = wav.stereo() ? (peak(wav.left) > peak(wav.right) ? peak(wav.left) : peak(wav.right))
                                      : peak(wav.left);
  std::printf("{\n  \"effect\": \"%s\",\n  \"displayName\": \"Tremolo\",\n  \"params\": {%s},\n"
              "  \"sampleRate\": %u,\n  \"inputFrames\": %zu,\n  \"outputFrames\": %zu,\n"
              "  \"inputPeak\": %.17g,\n  \"outputPeak\": %.17g,\n  \"output\": \"%s\"\n}\n",
              jsonEscape(effectId).c_str(), appliedJson.c_str(), wav.sampleRate, frames, wav.left.size(),
              inPeak, outPeak, jsonEscape(output).c_str());
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    return mainImpl(argc, argv);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "standalone: %s\n", e.what());
    return 1;
  }
}
