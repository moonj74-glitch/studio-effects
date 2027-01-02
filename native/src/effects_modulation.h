#pragma once
#include "effect_core.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <memory>

namespace se::fx {

namespace detail {

// Round a double through float storage, mirroring Float32Array state in JS.
inline double f32(double x) { return static_cast<double>(static_cast<float>(x)); }

// Allpass coefficient putting the stage's -90 degree point at frequency f.
inline double phaserCoeffForFreq(double f, double sr) {
  const double fc = std::min(f, 0.45 * sr);
  const double t = std::tan(kPi * fc / sr);
  return (t - 1.0) / (t + 1.0);
}

}  // namespace detail

// ---------------------------------------------------------------------------
// Chorus
// ---------------------------------------------------------------------------
class Chorus : public Core {
 public:
  explicit Chorus(double sampleRate)
      : Core(sampleRate,
             {
                 {"rate", 0.01, 10.0, 0.8, "Hz"},
                 {"depth", 0.0, 1.0, 0.5, ""},
                 {"mix", 0.0, 1.0, 0.5, ""},
             }),
        baseSamples_((kBaseDelayMs / 1000.0) * sampleRate),
        lineL_(std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sampleRate) + 4.0),
        lineR_(std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sampleRate) + 4.0),
        lfoL_{{Lfo(sampleRate, 0.8, 0.0 / kVoices),
               Lfo(sampleRate, 0.8, 1.0 / kVoices),
               Lfo(sampleRate, 0.8, 2.0 / kVoices)}},
        lfoR_{{Lfo(sampleRate, 0.8, 0.0 / kVoices + kRightPhaseOffset),
               Lfo(sampleRate, 0.8, 1.0 / kVoices + kRightPhaseOffset),
               Lfo(sampleRate, 0.8, 2.0 / kVoices + kRightPhaseOffset)}} {
    applyRate();
  }

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double mix = p(2);
    const double dry = 1.0 - mix;
    const double wetGain = mix / static_cast<double>(kVoices);
    const double devSamples = (kDevDelayMs / 1000.0) * p(1) * sr_;
    if (right == nullptr) {
      for (std::size_t i = 0; i < n; ++i) {
        const double x = left[i];
        lineL_.write(x);
        double wet = 0.0;
        for (int v = 0; v < kVoices; ++v) {
          wet += lineL_.read(baseSamples_ + devSamples * lfoL_[v].process());
        }
        left[i] = static_cast<float>(dry * x + wetGain * wet);
      }
      return;
    }
    for (std::size_t i = 0; i < n; ++i) {
      const double x = left[i];
      const double y = right[i];
      lineL_.write(x);
      lineR_.write(y);
      double wetL = 0.0;
      double wetR = 0.0;
      for (int v = 0; v < kVoices; ++v) {
        wetL += lineL_.read(baseSamples_ + devSamples * lfoL_[v].process());
        wetR += lineR_.read(baseSamples_ + devSamples * lfoR_[v].process());
      }
      left[i] = static_cast<float>(dry * x + wetGain * wetL);
      right[i] = static_cast<float>(dry * y + wetGain * wetR);
    }
  }

  void reset() override {
    lineL_.reset();
    lineR_.reset();
    for (int v = 0; v < kVoices; ++v) {
      lfoL_[v].reset(static_cast<double>(v) / kVoices);
      lfoR_[v].reset(static_cast<double>(v) / kVoices + kRightPhaseOffset);
    }
  }

  std::size_t tailSamples() const override {
    if (p(2) == 0) return 0;
    return static_cast<std::size_t>(
        std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sr_));
  }

 protected:
  void changed(std::size_t i) override {
    if (i == 0) applyRate();
  }

  void resetRight() override { lineR_.reset(); }

 private:
  static constexpr int kVoices = 3;
  static constexpr double kBaseDelayMs = 20.0;
  static constexpr double kDevDelayMs = 5.0;
  static constexpr double kRightPhaseOffset = 0.25;

  void applyRate() {
    for (int v = 0; v < kVoices; ++v) {
      lfoL_[v].setRate(p(0));
      lfoR_[v].setRate(p(0));
    }
  }

  double baseSamples_;
  DelayLine lineL_;
  DelayLine lineR_;
  std::array<Lfo, kVoices> lfoL_;
  std::array<Lfo, kVoices> lfoR_;
};

// ---------------------------------------------------------------------------
// Flanger
// ---------------------------------------------------------------------------
class Flanger : public Core {
 public:
  explicit Flanger(double sampleRate)
      : Core(sampleRate,
             {
                 {"rate", 0.01, 10.0, 0.5, "Hz"},
                 {"depth", 0.0, 1.0, 0.7, ""},
                 {"feedback", -0.95, 0.95, 0.5, ""},
                 {"mix", 0.0, 1.0, 0.5, ""},
             }),
        baseSamples_((kBaseDelayMs / 1000.0) * sampleRate),
        lineL_(std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sampleRate) + 4.0),
        lineR_(std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sampleRate) + 4.0),
        hpL_(sampleRate, kFeedbackHpHz),
        hpR_(sampleRate, kFeedbackHpHz),
        lfoL_(sampleRate, 0.5, 0.0),
        lfoR_(sampleRate, 0.5, 0.25) {}

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double mix = p(3);
    const double dry = 1.0 - mix;
    const double fb = p(2);
    const double devSamples = (kDevDelayMs / 1000.0) * p(1) * sr_;
    if (right == nullptr) {
      for (std::size_t i = 0; i < n; ++i) {
        const double x = left[i];
        double dSamples = baseSamples_ + devSamples * lfoL_.process();
        if (dSamples < 1.0) dSamples = 1.0;
        const double d = lineL_.read(dSamples - 1.0);
        lineL_.write(x + fb * hpL_.process(d));
        left[i] = static_cast<float>(dry * x + mix * 0.5 * (x + d));
      }
      return;
    }
    for (std::size_t i = 0; i < n; ++i) {
      const double x = left[i];
      const double y = right[i];
      double dL = baseSamples_ + devSamples * lfoL_.process();
      double dR = baseSamples_ + devSamples * lfoR_.process();
      if (dL < 1.0) dL = 1.0;
      if (dR < 1.0) dR = 1.0;
      const double dl = lineL_.read(dL - 1.0);
      const double dr = lineR_.read(dR - 1.0);
      lineL_.write(x + fb * hpL_.process(dl));
      lineR_.write(y + fb * hpR_.process(dr));
      left[i] = static_cast<float>(dry * x + mix * 0.5 * (x + dl));
      right[i] = static_cast<float>(dry * y + mix * 0.5 * (y + dr));
    }
  }

  void reset() override {
    lineL_.reset();
    lineR_.reset();
    hpL_.reset();
    hpR_.reset();
    lfoL_.reset(0.0);
    lfoR_.reset(0.25);
  }

  std::size_t tailSamples() const override {  // until the loudest build-up the feedback allows, 1 / (1 - g), has rung down to -60 dB
    const double g = std::fabs(p(2));
    if (p(3) == 0) return 0;
    const double repeats = g > 0 ? std::log(0.001 * (1 - g)) / std::log(g) : 0;
    const double filter = g > 0 ? std::log(1000.0) / (2 * kPi * kFeedbackHpHz) : 0;  // what the feedback filter still holds
    return static_cast<std::size_t>(
        std::ceil(((repeats + 1) * ((kBaseDelayMs + kDevDelayMs) / 1000.0) + filter) * sr_));
  }

 protected:
  void changed(std::size_t i) override {
    if (i == 0) {
      lfoL_.setRate(p(0));
      lfoR_.setRate(p(0));
    }
  }

  void resetRight() override { lineR_.reset(); hpR_.reset(); }

 private:
  static constexpr double kBaseDelayMs = 2.75;
  static constexpr double kDevDelayMs = 2.25;
  static constexpr double kFeedbackHpHz = 30.0;

  double baseSamples_;
  DelayLine lineL_;
  DelayLine lineR_;
  OnePoleHighpass hpL_;
  OnePoleHighpass hpR_;
  Lfo lfoL_;
  Lfo lfoR_;
};

// ---------------------------------------------------------------------------
// Phaser
// ---------------------------------------------------------------------------
class Phaser : public Core {
 public:
  std::size_t tailSamples() const override { return p(3) == 0 ? 0 : static_cast<size_t>(std::ceil(sr_ * 0.6)); }
  explicit Phaser(double sampleRate)
      : Core(sampleRate,
             {
                 {"rate", 0.01, 10.0, 0.4, "Hz"},
                 {"depth", 0.0, 1.0, 0.5, ""},
                 {"feedback", -0.9, 0.9, 0.3, ""},
                 {"mix", 0.0, 1.0, 0.5, ""},
             }),
        hpL_(sampleRate, kFeedbackHpHz),
        hpR_(sampleRate, kFeedbackHpHz),
        lfoL_(sampleRate, 0.4, 0.0),
        lfoR_(sampleRate, 0.4, 0.25) {
    const double aLow = detail::phaserCoeffForFreq(kFMinHz, sampleRate);
    const double aHigh = detail::phaserCoeffForFreq(kFMaxHz, sampleRate);
    aMid_ = 0.5 * (aLow + aHigh);
    aDev_ = 0.5 * (aHigh - aLow);
    clearState();
  }

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double mix = p(3);
    const double dry = 1.0 - mix;
    const double fb = p(2);
    const double depth = p(1);
    if (right == nullptr) {
      for (std::size_t i = 0; i < n; ++i) {
        const double x = left[i];
        const double a =
            clamp(aMid_ + depth * aDev_ * lfoL_.process(), -kALimit, kALimit);
        double s = x + fb * hpL_.process(fbL_);
        for (int st = 0; st < kStages; ++st) {
          const double y = a * s + x1L_[st] - a * y1L_[st];
          x1L_[st] = static_cast<float>(s);
          y1L_[st] = static_cast<float>(y);
          s = y;
        }
        fbL_ = s;
        left[i] = static_cast<float>(dry * x + mix * 0.5 * (x + s));
      }
      return;
    }
    for (std::size_t i = 0; i < n; ++i) {
      const double x = left[i];
      const double y = right[i];
      const double aL =
          clamp(aMid_ + depth * aDev_ * lfoL_.process(), -kALimit, kALimit);
      const double aR =
          clamp(aMid_ + depth * aDev_ * lfoR_.process(), -kALimit, kALimit);
      double sL = x + fb * hpL_.process(fbL_);
      double sR = y + fb * hpR_.process(fbR_);
      for (int st = 0; st < kStages; ++st) {
        const double tL = aL * sL + x1L_[st] - aL * y1L_[st];
        x1L_[st] = static_cast<float>(sL);
        y1L_[st] = static_cast<float>(tL);
        sL = tL;
        const double tR = aR * sR + x1R_[st] - aR * y1R_[st];
        x1R_[st] = static_cast<float>(sR);
        y1R_[st] = static_cast<float>(tR);
        sR = tR;
      }
      fbL_ = sL;
      fbR_ = sR;
      left[i] = static_cast<float>(dry * x + mix * 0.5 * (x + sL));
      right[i] = static_cast<float>(dry * y + mix * 0.5 * (y + sR));
    }
  }

  void reset() override {
    clearState();
    hpL_.reset();
    hpR_.reset();
    lfoL_.reset(0.0);
    lfoR_.reset(0.25);
  }

 protected:
  void changed(std::size_t i) override {
    if (i == 0) {
      lfoL_.setRate(p(0));
      lfoR_.setRate(p(0));
    }
  }

  void resetRight() override { x1R_.fill(0); y1R_.fill(0); fbR_ = 0; hpR_.reset(); }

 private:
  static constexpr int kStages = 4;
  static constexpr double kFMinHz = 200.0;
  static constexpr double kFMaxHz = 5000.0;
  static constexpr double kFeedbackHpHz = 30.0;
  static constexpr double kALimit = 0.98;

  void clearState() {
    x1L_.fill(0.0f);
    y1L_.fill(0.0f);
    x1R_.fill(0.0f);
    y1R_.fill(0.0f);
    fbL_ = 0.0;
    fbR_ = 0.0;
  }

  double aMid_ = 0.0;
  double aDev_ = 0.0;
  std::array<float, kStages> x1L_{};
  std::array<float, kStages> y1L_{};
  std::array<float, kStages> x1R_{};
  std::array<float, kStages> y1R_{};
  double fbL_ = 0.0;
  double fbR_ = 0.0;
  OnePoleHighpass hpL_;
  OnePoleHighpass hpR_;
  Lfo lfoL_;
  Lfo lfoR_;
};

// ---------------------------------------------------------------------------
// Vibrato
// ---------------------------------------------------------------------------
class Vibrato : public Core {
 public:
  explicit Vibrato(double sampleRate)
      : Core(sampleRate,
             {
                 {"rate", 0.1, 15.0, 5.0, "Hz"},
                 {"depth", 0.0, 1.0, 0.3, ""},
             }),
        baseSamples_((kBaseDelayMs / 1000.0) * sampleRate),
        lineL_(std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sampleRate) + 4.0),
        lineR_(std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sampleRate) + 4.0),
        lfo_(sampleRate, 5.0, 0.0) {}

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double devSamples = (kDevDelayMs / 1000.0) * p(1) * sr_;
    for (std::size_t i = 0; i < n; ++i) {
      const double dSamples = baseSamples_ + devSamples * lfo_.process();
      lineL_.write(left[i]);
      left[i] = static_cast<float>(lineL_.read(dSamples));
      if (right != nullptr) {
        lineR_.write(right[i]);
        right[i] = static_cast<float>(lineR_.read(dSamples));
      }
    }
  }

  void reset() override {
    lineL_.reset();
    lineR_.reset();
    lfo_.reset(0.0);
  }

  std::size_t tailSamples() const override {
    return static_cast<std::size_t>(
        std::ceil(((kBaseDelayMs + kDevDelayMs) / 1000.0) * sr_));
  }

 protected:
  void changed(std::size_t i) override {
    if (i == 0) lfo_.setRate(p(0));
  }

  void resetRight() override { lineR_.reset(); }

 private:
  static constexpr double kBaseDelayMs = 5.0;
  static constexpr double kDevDelayMs = 3.0;

  double baseSamples_;
  DelayLine lineL_;
  DelayLine lineR_;
  Lfo lfo_;
};

}  // namespace se::fx
