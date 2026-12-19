// Shared native DSP engine — studio-effects vertical slice (tremolo).
// Mirrors src/core/tremolo.js + the LFO in src/core/dsp-util.js EXACTLY:
// same parameter ranges/defaults, same clamping, same LFO phase convention
// (phase advances BEFORE the sine is evaluated), same per-sample gain math in
// double precision with float32 sample storage. One engine, many wrappers:
// this header is consumed by the standalone CLI and (next) the VST3 wrapper.
#pragma once

#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <string>

namespace se {

constexpr double kPi = 3.141592653589793; // same double as JS Math.PI

inline double clampValue(double x, double lo, double hi) {
  return x < lo ? lo : (x > hi ? hi : x); // same branch order as JS clamp()
}

// Same convention as dsp-util.js LFO: inc = rateHz / sampleRate; each process()
// advances phase first, wraps once at >= 1, then returns sin(2*pi*phase).
class Lfo {
 public:
  Lfo(double sampleRate, double rateHz, double phase0 = 0.0)
      : sr_(sampleRate), phase_(phase0) {
    setRate(rateHz);
  }
  void setRate(double rateHz) { inc_ = rateHz / sr_; }
  double process() {
    phase_ += inc_;
    if (phase_ >= 1.0) phase_ -= 1.0;
    return std::sin(2.0 * kPi * phase_);
  }
  void reset(double phase0 = 0.0) { phase_ = phase0; }

 private:
  double sr_;
  double inc_ = 0.0;
  double phase_ = 0.0;
};

// Tremolo: sine amplitude modulation, same gain on both channels (mono
// compatible). gain = 1 - depth/2 * (1 - lfo). depth = 0 is unity passthrough.
class TremoloEngine {
 public:
  explicit TremoloEngine(double sampleRate) : sr_(sampleRate), lfo_(sampleRate, 5.0, 0.0) {}

  // Returns false and sets *err for unknown parameter names (JS throws).
  bool setParameter(const std::string& name, double value, std::string* err) {
    if (name == "rate") {
      rate_ = clampValue(value, 0.1, 20.0);
      lfo_.setRate(rate_);
      return true;
    }
    if (name == "depth") {
      depth_ = clampValue(value, 0.0, 1.0);
      return true;
    }
    if (err) *err = "tremolo: unknown parameter \"" + name + "\"";
    return false;
  }

  // Throws std::invalid_argument for unknown names (JS throws).
  double getParameter(const std::string& name) const {
    if (name == "rate") return rate_;
    if (name == "depth") return depth_;
    throw std::invalid_argument("tremolo: unknown parameter \"" + name + "\"");
  }

  // In-place block processing. right may be nullptr (mono). No per-sample
  // allocation. Deterministic for a given input and parameter state.
  void process(float* left, float* right, std::size_t n) {
    for (std::size_t i = 0; i < n; ++i) {
      const double gain = 1.0 - depth_ * 0.5 * (1.0 - lfo_.process());
      left[i] = static_cast<float>(static_cast<double>(left[i]) * gain);
      if (right != nullptr) {
        right[i] = static_cast<float>(static_cast<double>(right[i]) * gain);
      }
    }
  }

  void reset() { lfo_.reset(0.0); }

  static constexpr int tailSamples = 0;
  double sampleRate() const { return sr_; }
  double rate() const { return rate_; }
  double depth() const { return depth_; }

 private:
  double sr_;
  double rate_ = 5.0;
  double depth_ = 0.5;
  Lfo lfo_;
};

}  // namespace se
