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

  std::size_t tailSamples() const override { return tailSamples_; }

 protected:
  void changed(std::size_t) override {
    const double shelfDb = p(0) * 12;
    for (auto& channel : channels_) {
      channel.shelf.highshelf(sr_, kShelfHz, kQ, shelfDb);
    }
  }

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

  std::size_t tailSamples() const override { return 512; }

 protected:
  void changed(std::size_t) override {
    const double drive = 1 + p(0) * (8 - 1);
    for (auto& channel : channels_) channel.shaper.drive = drive;
  }

 private:
  static constexpr double kQ = 0.7071067811865475244;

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
      const double headroom = 1 - std::abs(x);
      double add = 0;
      if (headroom > 1e-9) {
        add = headroom * outClip.process((amount * 0.9 * harmonic) / headroom);
      }
      return x + add;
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

  std::size_t tailSamples() const override { return 512; }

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
        glide_(1 - std::exp(-1000.0 / (kGlideMs * sampleRate))) {}

  void process(float* left, float* right, std::size_t n) override {
    if (dirty_) updateCoefficients();
    if (n == 0) return;
    if (gain_ == 0) gain_ = driveGain_;
    double gain = gain_;
    const double out = outGain_;
    double rest = std::tanh(gain * kBias);  // what silence gives; left in, it pops at the start
    for (std::size_t i = 0; i < n; ++i) {
      if (gain != driveGain_) {
        gain += (driveGain_ - gain) * glide_;
        if (std::fabs(driveGain_ - gain) < 1e-5) gain = driveGain_;
        rest = std::tanh(gain * kBias);
      }
      left[i] = static_cast<float>(channels_[0].process(left[i], gain, rest, out));
      if (right) {
        right[i] = static_cast<float>(channels_[1].process(right[i], gain, rest, out));
      }
    }
    gain_ = gain;
  }

  void reset() override {
    for (auto& channel : channels_) channel.reset();
    gain_ = 0;
  }

 protected:
  void changed(std::size_t) override { dirty_ = true; }

 private:
  static constexpr double kQ = 0.7071067811865475244;
  static constexpr double kBias = 0.05;
  static constexpr double kGlideMs = 50;  // a change of drive moves the resting level too, and a jump there is a click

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
  double gain_ = 0;  // the gain in use; 0 means start at driveGain_
};

}  // namespace se::fx
