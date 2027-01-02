#pragma once
#include "effect_core.h"

namespace se::fx {

class SonicMaximizer : public Core {
 public:
  explicit SonicMaximizer(double sampleRate)
      : Core(sampleRate, {{"amount", 0, 1, 0.5, ""}}),
        alignSamples_(sampleRate / (2 * kPi * kSplitHz * kQ)),
        tailSamples_(static_cast<std::size_t>(std::ceil(alignSamples_)) + 8),
        channels_{Channel(sampleRate, tailSamples_), Channel(sampleRate, tailSamples_)} {
    changed(0);
  }

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double amount = p(0);
    for (std::size_t i = 0; i < n; ++i) {
      left[i] = static_cast<float>(channels_[0].process(left[i], amount, alignSamples_));
      if (right) {
        right[i] = static_cast<float>(channels_[1].process(right[i], amount, alignSamples_));
      }
    }
  }

  void reset() override {
    for (auto& channel : channels_) channel.reset();
  }

  std::size_t tailSamples() const override { return p(0) == 0 ? 0 : static_cast<size_t>(std::ceil(sr_ * 0.01)); }

 protected:
  void changed(std::size_t) override {
    const double shelfDb = p(0) * 12;
    for (auto& channel : channels_) {
      channel.shelf.highshelf(sr_, kShelfHz, kQ, shelfDb);
    }
  }

  void resetRight() override { channels_[1].reset(); }

 private:
  static constexpr double kSplitHz = 1000;
  static constexpr double kShelfHz = 3000;
  static constexpr double kQ = 0.7071067811865475244;

  struct Channel {
    Channel(double sr, std::size_t delayCapacity)
        : delay(static_cast<double>(delayCapacity)) {
      lp.lowpass(sr, kSplitHz, kQ);
      shelf.highshelf(sr, kShelfHz, kQ, 0);
    }

    double process(double x, double amount, double alignSamples) {
      const double low = lp.process(x);
      const double high = x - low;
      delay.write(high);
      const double aligned = delay.read(alignSamples);
      const double wet = low + shelf.process(aligned);
      const double limited = outClip.process(wet);
      return (1 - amount) * x + amount * limited;
    }

    void reset() {
      lp.reset();
      shelf.reset();
      delay.reset();
    }

    Biquad lp;
    Biquad shelf;
    DelayLine delay;
    SoftClip outClip{1};
  };

  double alignSamples_;
  std::size_t tailSamples_;
  std::array<Channel, 2> channels_;
};

class LoudnessMaximizer : public Core {
 public:
  explicit LoudnessMaximizer(double sampleRate)
      : Core(sampleRate, {{"amount", 0, 1, 0.5, ""}}),
        maxBoost_(dbToLin(24)),
        channels_{Channel(sampleRate), Channel(sampleRate)} {}

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double amount = p(0);
    const double makeup = dbToLin(amount * 6);
    for (std::size_t i = 0; i < n; ++i) {
      left[i] = static_cast<float>(channels_[0].process(left[i], amount, makeup, maxBoost_));
      if (right) {
        right[i] = static_cast<float>(channels_[1].process(right[i], amount, makeup, maxBoost_));
      }
    }
  }

  void reset() override {
    for (auto& channel : channels_) channel.env.reset();
  }

 protected:
  void resetRight() override { channels_[1].env.reset(); }

 private:
  struct Channel {
    explicit Channel(double sr) : env(sr, 10, 200) {}

    double process(double x, double amount, double makeup, double maxBoost) {
      const double e = env.process(x);
      const double ratio = clamp(0.18 / std::max(e, 1e-4), 1, maxBoost);
      const double gain = std::pow(ratio, amount) * makeup;
      const double wet = outClip.process(x * gain);
      return (1 - amount) * x + amount * wet;
    }

    EnvelopeFollower env;
    SoftClip outClip{1};
  };

  double maxBoost_;
  std::array<Channel, 2> channels_;
};

class HarmonicMaximizer : public Core {
 public:
  explicit HarmonicMaximizer(double sampleRate)
      : Core(sampleRate, {{"amount", 0, 1, 0.5, ""}}),
        channels_{Channel(sampleRate), Channel(sampleRate)} {
    changed(0);
  }

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double amount = p(0);
    for (std::size_t i = 0; i < n; ++i) {
      left[i] = static_cast<float>(channels_[0].process(left[i], amount));
      if (right) {
        right[i] = static_cast<float>(channels_[1].process(right[i], amount));
      }
    }
  }

  void reset() override {
    for (auto& channel : channels_) channel.reset();
  }

  std::size_t tailSamples() const override { return p(0) == 0 ? 0 : std::max<size_t>(512, static_cast<size_t>(std::ceil(sr_ * 0.01))); }

 protected:
  void changed(std::size_t) override {
    const double drive = 1 + p(0) * (8 - 1);
    for (auto& channel : channels_) channel.shaper.drive = drive;
  }

  void resetRight() override { channels_[1].reset(); }

 private:
  static constexpr double kQ = 0.7071067811865475244;
  static constexpr double kDryKnee = 0.95;  // over-range dry protection knee (~ -0.45 dBFS)

  struct Channel {
    explicit Channel(double sr) {
      lp.lowpass(sr, 300, kQ);
      hp1.highpass(sr, 900, kQ);
      hp2.highpass(sr, 900, kQ);
    }

    double process(double x, double amount) {
      const double low = lp.process(x);
      const double high = x - low;
      const double shaped = shaper.process(high);
      const double harmonic = hp2.process(hp1.process(shaped));
      if (amount == 0) return x;  // bit-exact bypass; filter state already advanced
      // Bounded dry term (mirrors protectDry in harmonic-maximizer.js), then the
      // headroom-limited add keeps |out| <= 1 for every finite x (sample peak only).
      const double dry = protectDry(x);
      const double headroom = 1 - std::abs(dry);
      double add = 0;
      if (headroom > 1e-9) {
        add = headroom * outClip.process((amount * 0.9 * harmonic) / headroom);
      }
      return dry + add;
    }

    // Identity for |x| <= kDryKnee; above it a C1, monotonic approach to +/-1:
    // d = 1 - W / (1 + (|x| - kDryKnee) / W), W = 1 - kDryKnee.
    static double protectDry(double x) {
      const double ax = std::abs(x);
      if (!(ax > kDryKnee)) return x;
      const double w = 1 - kDryKnee;
      const double d = 1 - w / (1 + (ax - kDryKnee) / w);
      return x < 0 ? -d : d;
    }

    void reset() {
      lp.reset();
      hp1.reset();
      hp2.reset();
    }

    Biquad lp;
    Biquad hp1;
    Biquad hp2;
    SoftClip shaper{1};
    SoftClip outClip{1};
  };

  std::array<Channel, 2> channels_;
};

class BassEnhancer : public Core {
 public:
  explicit BassEnhancer(double sampleRate)
      : Core(sampleRate, {{"amount", 0, 1, 0.5, ""}}),
        channels_{Channel(sampleRate), Channel(sampleRate)} {}

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    const double amount = p(0);
    for (std::size_t i = 0; i < n; ++i) {
      left[i] = static_cast<float>(channels_[0].process(left[i], amount));
      if (right) {
        right[i] = static_cast<float>(channels_[1].process(right[i], amount));
      }
    }
  }

  void reset() override {
    for (auto& channel : channels_) channel.reset();
  }

  std::size_t tailSamples() const override { return p(0) == 0 ? 0 : static_cast<size_t>(std::ceil(sr_ * 2.5)); }

 protected:
  void resetRight() override { channels_[1].reset(); }

 private:
  static constexpr double kQ = 0.7071067811865475244;

  struct Channel {
    explicit Channel(double sr)
        : subHp(sr, 20), env(sr, 20, 250), peakDecay(std::exp(-1 / (sr * 0.03))) {
      lp1.lowpass(sr, 150, kQ);
      lp2.lowpass(sr, 150, kQ);
      subLp.lowpass(sr, 100, kQ);
    }

    double process(double x, double amount) {
      const double low = lp2.process(lp1.process(x));
      const int sign = low >= 0 ? 1 : -1;
      if (sign != prevSign) {
        prevSign = sign;
        divToggle = -divToggle;
        if (divToggle > 0) subFlip = -subFlip;
      }

      const double e = env.process(low);
      const double sub = subHp.process(subLp.process(subFlip * e)) * 0.7;
      const double bassWet = low * 3 + sub;
      peakEnv = std::max(std::abs(x), peakEnv * peakDecay);
      const double headroom = 1 - peakEnv;
      double add = 0;
      if (headroom > 1e-9) {
        add = headroom * outClip.process((amount * bassWet) / headroom);
      }
      return x + add;
    }

    void reset() {
      lp1.reset();
      lp2.reset();
      subLp.reset();
      subHp.reset();
      env.reset();
      peakEnv = 0;
      subFlip = 1;
      divToggle = 1;
      prevSign = 1;
    }

    Biquad lp1;
    Biquad lp2;
    Biquad subLp;
    OnePoleHighpass subHp;
    EnvelopeFollower env;
    SoftClip outClip{1};
    double peakDecay;
    double peakEnv = 0;
    int subFlip = 1;
    int divToggle = 1;
    int prevSign = 1;
  };

  std::array<Channel, 2> channels_;
};

class Drive : public Core {
 public:
  explicit Drive(double sampleRate)
      : Core(sampleRate, {{"driveDb", 0, 40, 12, "dB"},
                          {"toneHz", 500, 20000, 8000, "Hz"},
                          {"levelDb", -24, 12, 0, "dB"}}),
        channels_{Channel(sampleRate), Channel(sampleRate)},
        glide_(1 - std::exp(-1000.0 / (kGlideMs * sampleRate))),
        protectRelease_(std::exp(-1.0 / (sampleRate * kProtectReleaseMs / 1000.0))),
        protectHoldSamples_(static_cast<long>(std::lround(sampleRate * kProtectHoldMs / 1000.0))) {}

  std::size_t tailSamples() const override { return static_cast<size_t>(std::ceil(sr_ * 0.1)); }

  // Output protection mirrors src/core/drive.js exactly: after the output
  // level, a stereo-linked sample-peak protector (instant attack, no
  // lookahead, smooth release, ceiling 1.0, one gain for both channels).
  // Exactly unity (legacy-identical output) while the unprotected output stays
  // within full scale; never feeds back into filter state.
  // Sample peak only; inter-sample (true) peak is not bounded.
  // Peak hold (v2, mirrors drive.js): release is withheld for kProtectHoldMs
  // after any sample whose protected output still reaches kProtectHoldRearm of
  // the ceiling, so a steady tone gets a constant (non-modulating) gain and the
  // tone lowpass attenuation is not refilled by gain-modulation sidebands.
  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    if (dirty_) updateCoefficients();
    if (n == 0) return;
    if (gain_ == 0) gain_ = driveGain_;
    const bool hasRight = right != nullptr;
    double gain = gain_;
    const double out = outGain_;
    const double release = protectRelease_;
    double pg = protectGain_;
    long hold = protectHold_;
    const long holdSamples = protectHoldSamples_;
    double rest = std::tanh(gain * kBias);  // what silence gives; left in, it pops at the start
    for (std::size_t i = 0; i < n; ++i) {
      if (gain != driveGain_) {
        gain += (driveGain_ - gain) * glide_;
        if (std::fabs(driveGain_ - gain) < 1e-5) gain = driveGain_;
        rest = std::tanh(gain * kBias);
      }
      double yl = channels_[0].process(static_cast<double>(left[i]), gain, rest, out);
      double yr = 0.0;
      if (hasRight) {
        yr = channels_[1].process(static_cast<double>(right[i]), gain, rest, out);
      }

      // --- linked sample-peak output protection ---
      if (pg < 1.0) {
        if (hold > 0) {
          --hold;
        } else {
          pg = 1.0 - (1.0 - pg) * release;
          if (1.0 - pg < kProtectSnap) {
            pg = 1.0;
          }
        }
      }
      const double al = yl < 0.0 ? -yl : yl;
      const double ar = yr < 0.0 ? -yr : yr;
      const double pk = al > ar ? al : ar;
      if (pk > kProtectCeiling) {
        const double target = kProtectCeiling / pk;
        if (target < pg) {
          pg = target;
        }
      }
      if (pg < 1.0 && pk * pg >= kProtectCeiling * kProtectHoldRearm) {
        hold = holdSamples;
      }
      yl *= pg;  // pg == 1 -> unchanged (legacy-identical)
      if (yl > kProtectCeiling) {
        yl = kProtectCeiling;  // rounding guard only
      } else if (yl < -kProtectCeiling) {
        yl = -kProtectCeiling;
      }
      left[i] = static_cast<float>(yl);
      if (hasRight) {
        yr *= pg;
        if (yr > kProtectCeiling) {
          yr = kProtectCeiling;
        } else if (yr < -kProtectCeiling) {
          yr = -kProtectCeiling;
        }
        right[i] = static_cast<float>(yr);
      }
    }
    gain_ = gain;
    protectGain_ = pg;
    protectHold_ = hold;
  }

  void reset() override {
    for (auto& channel : channels_) channel.reset();
    gain_ = 0;
    protectGain_ = 1.0;
    protectHold_ = 0;
  }

  // Output-protection attenuation in dB (positive = attenuation, 0 = idle).
  // Read-only meter; not a control.
  double getOutputProtectionDb() const {
    return protectGain_ < 1.0 ? -linToDb(protectGain_) : 0.0;
  }

 protected:
  void changed(std::size_t) override { dirty_ = true; }

  void resetRight() override { channels_[1].reset(); }

 private:
  static constexpr double kQ = 0.7071067811865475244;
  static constexpr double kBias = 0.05;
  static constexpr double kGlideMs = 50;  // a change of drive moves the resting level too, and a jump there is a click
  static constexpr double kProtectCeiling = 1.0;
  static constexpr double kProtectReleaseMs = 150.0;
  static constexpr double kProtectSnap = 1e-9;
  static constexpr double kProtectHoldMs = 50.0;
  static constexpr double kProtectHoldRearm = 0.99;

  struct Channel {
    explicit Channel(double sr) : dc(sr, 20) {}

    double process(double x, double gain, double rest, double out) {
      double y = std::tanh(gain * (x + kBias)) - rest;
      y = dc.process(y);
      y = tone.process(y);
      return y * out;
    }

    void reset() {
      tone.reset();
      dc.reset();
    }

    Biquad tone;
    OnePoleHighpass dc;
  };

  void updateCoefficients() {
    const double tone = std::min(std::max(p(1), 1.0), sr_ * 0.45);
    for (auto& channel : channels_) channel.tone.lowpass(sr_, tone, kQ);
    driveGain_ = dbToLin(p(0));
    outGain_ = dbToLin(p(2));
    dirty_ = false;
  }

  std::array<Channel, 2> channels_;
  bool dirty_ = true;
  double driveGain_ = 1;
  double outGain_ = 1;
  double glide_;
  double protectRelease_ = 0.0;
  long protectHoldSamples_ = 0;
  double gain_ = 0;  // the gain in use; 0 means start at driveGain_
  double protectGain_ = 1.0;
  long protectHold_ = 0;  // samples of hold remaining
};

}  // namespace se::fx
