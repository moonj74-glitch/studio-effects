#pragma once
#include "effect_core.h"

namespace se::fx {

class Compressor : public Core {
 public:
  explicit Compressor(double sampleRate)
      : Core(sampleRate, {
            {"thresholdDb", -60, 0, -18, "dB"},
            {"ratio", 1, 20, 4, ""},
            {"attackMs", 0.1, 100, 10, "ms"},
            {"releaseMs", 10, 500, 120, "ms"},
            {"makeupDb", 0, 24, 0, "dB"},
        }),
        follower_(sampleRate, p(kAttackMs), p(kReleaseMs)),
        protectRelease_(std::exp(-1.0 / (sampleRate * kProtectReleaseMs / 1000.0))) {}

  // Output protection mirrors src/core/compressor.js exactly: a stereo-linked
  // sample-peak protector after the compressor stage (instant attack, no
  // lookahead, smooth release, ceiling 1.0). Exactly unity (legacy-identical
  // output) while the compressor-stage output stays within full scale.
  // Sample peak only; inter-sample (true) peak is not bounded.
  void process(float* left, float* right, std::size_t n) override {
    const bool hasRight = right != nullptr;
    const double threshold = p(kThresholdDb);
    const double slope = 1.0 - 1.0 / p(kRatio);
    const double makeupDb = p(kMakeupDb);
    const double release = protectRelease_;

    for (std::size_t i = 0; i < n; ++i) {
      const double l = left[i];
      const double r = hasRight ? right[i] : 0.0;
      const double al = l < 0.0 ? -l : l;
      const double ar = r < 0.0 ? -r : r;
      const double env = follower_.process(al > ar ? al : ar);
      const double envDb = linToDb(env);

      double reductionDb = 0.0;
      if (envDb > threshold) {
        reductionDb = (envDb - threshold) * slope;
      }
      gainReductionDb_ = reductionDb;

      const double gain = dbToLin(makeupDb - reductionDb);

      // --- linked sample-peak output protection ---
      double pg = protectGain_;
      if (pg < 1.0) {
        pg = 1.0 - (1.0 - pg) * release;
        if (1.0 - pg < kProtectSnap) {
          pg = 1.0;
        }
      }
      const double pk = (al > ar ? al : ar) * gain;
      if (pk > kProtectCeiling) {
        const double target = kProtectCeiling / pk;
        if (target < pg) {
          pg = target;
        }
      }
      protectGain_ = pg;
      const double g = gain * pg;

      double yl = l * g;
      if (yl > kProtectCeiling) {
        yl = kProtectCeiling;  // rounding guard only
      } else if (yl < -kProtectCeiling) {
        yl = -kProtectCeiling;
      }
      left[i] = static_cast<float>(yl);
      if (hasRight) {
        double yr = r * g;
        if (yr > kProtectCeiling) {
          yr = kProtectCeiling;
        } else if (yr < -kProtectCeiling) {
          yr = -kProtectCeiling;
        }
        right[i] = static_cast<float>(yr);
      }
    }
  }

  void reset() override {
    follower_.reset();
    gainReductionDb_ = 0.0;
    protectGain_ = 1.0;
  }

  // Compressor-stage gain reduction only (does not include output protection).
  double getGainReductionDb() const {
    return gainReductionDb_;
  }

  // Output-protection attenuation in dB (positive = attenuation, 0 = idle).
  double getOutputProtectionDb() const {
    return protectGain_ < 1.0 ? -linToDb(protectGain_) : 0.0;
  }

  std::size_t tailSamples() const override {
    if (p(kRatio) == 1 && p(kMakeupDb) == 0) return 0;
    return static_cast<std::size_t>(std::ceil((p(kReleaseMs) / 1000.0) * sr_));
  }

 protected:
  void changed(std::size_t index) override {
    if (index == kAttackMs || index == kReleaseMs) {
      follower_.setTimes(p(kAttackMs), p(kReleaseMs), sr_);
    }
  }

 private:
  enum : std::size_t {
    kThresholdDb,
    kRatio,
    kAttackMs,
    kReleaseMs,
    kMakeupDb,
  };

  static constexpr double kProtectCeiling = 1.0;
  static constexpr double kProtectReleaseMs = 150.0;
  static constexpr double kProtectSnap = 1e-9;

  EnvelopeFollower follower_;
  double gainReductionDb_ = 0.0;
  double protectRelease_ = 0.0;
  double protectGain_ = 1.0;
};

class Gate : public Core {
 public:
  explicit Gate(double sampleRate)
      : Core(sampleRate, {
            {"thresholdDb", -80, 0, -50, "dB"},
            {"rangeDb", 0, 60, 40, "dB"},
            {"attackMs", 0.1, 50, 1, "ms"},
            {"releaseMs", 10, 500, 80, "ms"},
            {"holdMs", 0, 500, 30, "ms"},
        }),
        detector_(sampleRate, 0.5, 10.0) {
    updateCoefficients();
    reset();
  }

  void process(float* left, float* right, std::size_t n) override {
    const bool hasRight = right != nullptr;
    const double threshold = p(kThresholdDb);
    if (!n) return;
    if (!started_ || p(kRangeDb) == 0) gain_ = closedGain_;
    started_ = true;

    for (std::size_t i = 0; i < n; ++i) {
      const double l = left[i];
      const double r = hasRight ? right[i] : 0.0;
      const double al = l < 0.0 ? -l : l;
      const double ar = r < 0.0 ? -r : r;
      const double env = detector_.process(al > ar ? al : ar);

      double target;
      if (linToDb(env) >= threshold) {
        holdCount_ = 0.0;
        target = 1.0;
      } else {
        ++holdCount_;
        target = holdCount_ > holdSamples_ ? closedGain_ : 1.0;
      }

      const double coef = target > gain_ ? attackCoef_ : releaseCoef_;
      gain_ = coef * gain_ + (1.0 - coef) * target;
      left[i] = static_cast<float>(l * gain_);
      if (hasRight) {
        right[i] = static_cast<float>(r * gain_);
      }
    }
  }

  void reset() override {
    detector_.reset();
    started_ = false;
    gain_ = closedGain_;
    holdCount_ = holdSamples_ + 1.0;
  }

  std::size_t tailSamples() const override {
    if (p(kRangeDb) == 0) return 0;
    return static_cast<std::size_t>(
        std::ceil(((p(kHoldMs) + p(kReleaseMs)) / 1000.0) * sr_));
  }

 protected:
  void changed(std::size_t) override {
    updateCoefficients();
  }

 private:
  enum : std::size_t {
    kThresholdDb,
    kRangeDb,
    kAttackMs,
    kReleaseMs,
    kHoldMs,
  };

  void updateCoefficients() {
    attackCoef_ = std::exp(-1.0 / (sr_ * std::max(p(kAttackMs), 0.01) / 1000.0));
    releaseCoef_ = std::exp(-1.0 / (sr_ * std::max(p(kReleaseMs), 0.01) / 1000.0));
    const bool expired = holdCount_ > holdSamples_;  // a longer hold must not wake one that has run out
    holdSamples_ = std::round((p(kHoldMs) / 1000.0) * sr_);
    closedGain_ = dbToLin(-p(kRangeDb));
    if (expired || holdCount_ > holdSamples_ + 1.0) {
      holdCount_ = holdSamples_ + 1.0;
    }
  }

  EnvelopeFollower detector_;
  double gain_ = 1.0;
  double holdCount_ = 0.0;
  double attackCoef_ = 0.0;
  double releaseCoef_ = 0.0;
  double holdSamples_ = 0.0;
  double closedGain_ = 1.0;
  bool started_ = false;
};

class Eq : public Core {
 public:
  std::size_t tailSamples() const override {
    return p(kLowGainDb) || p(kMidGainDb) || p(kHighGainDb) ? static_cast<size_t>(std::ceil(sr_ * 0.5)) : 0;
  }
  explicit Eq(double sampleRate)
      : Core(sampleRate, {
            {"lowFreqHz", 20, 500, 120, "Hz"},
            {"lowGainDb", -18, 18, 0, "dB"},
            {"midFreqHz", 200, 5000, 1000, "Hz"},
            {"midQ", 0.3, 10, 1, ""},
            {"midGainDb", -18, 18, 0, "dB"},
            {"highFreqHz", 1000, 16000, 6000, "Hz"},
            {"highGainDb", -18, 18, 0, "dB"},
        }) {}

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    if (dirty_) {
      updateCoefficients();
    }

    const bool hasRight = right != nullptr;
    for (std::size_t i = 0; i < n; ++i) {
      left[i] = static_cast<float>(channels_[0].process(left[i]));
      if (hasRight) {
        right[i] = static_cast<float>(channels_[1].process(right[i]));
      }
    }
  }

  void reset() override {
    for (auto& channel : channels_) channel.reset();
    dirty_ = true;
  }

 protected:
  void changed(std::size_t) override {
    dirty_ = true;
  }
  void resetRight() override {
    channels_[1].reset();
    dirty_ = true;
  }

 private:
  enum : std::size_t {
    kLowFreqHz,
    kLowGainDb,
    kMidFreqHz,
    kMidQ,
    kMidGainDb,
    kHighFreqHz,
    kHighGainDb,
  };

  struct Channel {
    EqBand low{EqBand::Kind::LowShelf};
    EqBand mid{EqBand::Kind::Peaking};
    EqBand high{EqBand::Kind::HighShelf};

    void reset() {
      low.reset();
      mid.reset();
      high.reset();
    }

    double process(double x) {
      x = low.process(x);
      x = mid.process(x);
      return high.process(x);
    }
  };

  double safeFreq(double hz) const {
    return std::min(std::max(hz, 1.0), sr_ * 0.45);
  }

  void updateCoefficients() {
    constexpr double shelfQ = 0.7071067811865476;
    const double lowFreq = safeFreq(p(kLowFreqHz));
    const double midFreq = safeFreq(p(kMidFreqHz));
    const double highFreq = safeFreq(p(kHighFreqHz));

    for (auto& channel : channels_) {
      channel.low.set(sr_, lowFreq, shelfQ, p(kLowGainDb));
      channel.mid.set(sr_, midFreq, p(kMidQ), p(kMidGainDb));
      channel.high.set(sr_, highFreq, shelfQ, p(kHighGainDb));
    }
    dirty_ = false;
  }

  std::array<Channel, 2> channels_{};
  bool dirty_ = true;
};

}  // namespace se::fx
