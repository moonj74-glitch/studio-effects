#pragma once
#include "wav_min.h"
#include "output_limiter.h"
#include <map>
#include <iomanip>
#include <sstream>
#include <cstdlib>

namespace se {
using Settings = std::map<std::string, double>;
// Match the JS CLI: decimal, optional exponent, surrounding ASCII whitespace.
inline bool parseSetting(const std::string& raw, double& value) {
  constexpr const char* ws = " \t\n\r\f\v";
  const auto begin = raw.find_first_not_of(ws);
  if (begin == std::string::npos) return false;
  const auto text = raw.substr(begin, raw.find_last_not_of(ws) - begin + 1);
  if (text.find_first_not_of("0123456789eE+-.") != std::string::npos) return false;
  char* end = nullptr;
  value = std::strtod(text.c_str(), &end);
  return end != text.c_str() && *end == 0 && std::isfinite(value);
}
// "safety=off" leaves out the limiter that comes after every effect. It is not a setting of any effect.
inline bool safetyArgument(const std::string& arg, bool& safety) {
  if (arg != "safety=off" && arg != "safety=on") return false;
  safety = arg == "safety=on";
  return true;
}
inline double samplePeak(const WavData& wav) {
  double result = 0;
  for (const auto* channel : {&wav.left, &wav.right})
    for (float v : *channel) result = std::max(result, std::abs(double(v)));
  return result;
}
inline std::string quote(const std::string& value) {
  std::ostringstream s;
  s << '"';
  for (unsigned char c : value) {
    if (c < 32) s << "\\u" << std::hex << std::setfill('0') << std::setw(4) << unsigned(c);
    else { if (c == '"' || c == '\\') s << '\\'; s << c; }
  }
  return s.str() + '"';
}
inline std::string object(const Settings& values) {
  std::ostringstream s;
  s << std::setprecision(17) << '{';
  bool first = true;
  for (const auto& item : values) {
    if (!first) s << ',';
    first = false;
    s << quote(item.first) << ':' << item.second;
  }
  return s.str() + '}';
}
inline void report(const std::string& effect, const std::string& title,
                   const std::string& path, const WavData& wav, size_t frames,
                   double inputPeak, const Settings& applied, const Settings& cutoffs,
                   bool safety, double mostReducedDb) {
  const auto tail = wav.left.size() - frames;
  const bool capped = (effect == "delay" && tail == 10 * wav.sampleRate) ||
                      (effect == "reverb" && tail == 8 * wav.sampleRate);
  std::ostringstream s;
  s << std::setprecision(17) << "{\"effect\":" << quote(effect)
    << ",\"displayName\":" << quote(title) << ",\"params\":" << object(applied)
    << ",\"effectiveCutoffsHz\":" << object(cutoffs)
    << ",\"sampleRate\":" << wav.sampleRate << ",\"inputFrames\":" << frames
    << ",\"outputFrames\":" << wav.left.size() << ",\"tailFrames\":" << tail
    << ",\"tailLimitReached\":" << (capped ? "true" : "false")
    << ",\"peakUnit\":\"linear sample peak\",\"inputPeak\":" << inputPeak
    << ",\"outputPeak\":" << samplePeak(wav)
    << ",\"safetyLimiter\":{\"on\":" << (safety ? "true" : "false")
    << ",\"ceilingDbTruePeak\":" << OutputLimiter::kCeilingDb << ",\"mostReducedDb\":" << mostReducedDb
    << "},\"output\":" << quote(path) << '}';
  std::puts(s.str().c_str());
}
} // namespace se
