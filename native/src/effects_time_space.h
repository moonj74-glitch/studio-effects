#pragma once
#include "effect_core.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

namespace se::fx {

class Delay : public Core {
 public:
  explicit Delay(double sampleRate)
      : Core(sampleRate,
             {
                 {"timeMs", 1, 2000, 375, "ms"},
                 {"feedback", 0, 0.95, 0.35, ""},
                 {"mix", 0, 1, 0.3, ""},
                 {"toneHz", 500, 20000, 6000, "Hz"},
                 {"pingPong", 0, 1, 0, ""},
             }),
        lineL_(std::ceil((kMaxTimeMs / 1000.0) * sampleRate) + 4),
        lineR_(std::ceil((kMaxTimeMs / 1000.0) * sampleRate) + 4),
        lpL_(sampleRate, 6000),
        lpR_(sampleRate, 6000) {
    changed(0);
    changed(3);
  }

  void process(float* left, float* right, std::size_t n) override {
    sides(right);
    if (!played_) newPos_ = readPos_;
    played_ = played_ || n > 0;
    for (std::size_t from = 0; from < n;) {
      if (!fade_ && newPos_ != readPos_) { oldPos_ = newPos_; newPos_ = readPos_; fade_ = fadeLength_; }
      const std::size_t to = fade_ ? std::min(n, from + fade_) : n;
      run(left, right, from, to);
      from = to;
    }
  }

  void reset() override {
    lineL_.reset();
    lineR_.reset();
    lpL_.reset();
    lpR_.reset();
    fade_ = 0;
    played_ = false;
  }

  std::size_t tailSamples() const override {
    return p(2) == 0 ? 0 : tail_ + (fade_ || (newPos_ != readPos_ && played_) ? 2 * fadeLength_ : 0);
  }

 protected:
  void changed(std::size_t index) override {
    if (index == 0 || index == 1) {
      updateDerived();
    } else if (index == 3) {
      lpL_.setCutoff(p(3), sr_);
      lpR_.setCutoff(p(3), sr_);
      updateDerived();
    }
  }
  void resetRight() override { lineR_.reset(); lpR_.reset(); }

 private:
  // While a new time fades in, both places are heard, together always at full strength.
  double read(const DelayLine& line) const {
    if (!fade_) return line.read(newPos_);
    const double part = static_cast<double>(fade_) / static_cast<double>(fadeLength_ + 1);
    return part * line.read(oldPos_) + (1 - part) * line.read(newPos_);
  }

  void run(float* left, float* right, std::size_t from, std::size_t to) {
    const double mix = p(2);
    const double dry = 1 - mix;
    const double fb = p(1);
    const bool pp = p(4) >= 0.5;
    for (std::size_t i = from; i < to; ++i) {
      const double inL = left[i];
      const double dL = read(lineL_);
      const double fL = lpL_.process(dL);
      if (right) {
        const double inR = right[i];
        const double dR = read(lineR_);
        const double fR = lpR_.process(dR);
        lineL_.write(inL + fb * (pp ? fR : fL));
        lineR_.write(inR + fb * (pp ? fL : fR));
        right[i] = static_cast<float>(inR * dry + mix * dR);
      } else {
        lineL_.write(inL + fb * fL);
      }
      left[i] = static_cast<float>(inL * dry + mix * dL);
      if (fade_) --fade_;
    }
  }

  static constexpr double kMaxTimeMs = 2000.0;
  static constexpr double kTailCapSec = 10.0;
  static constexpr double kTailTargetDb = -60.0;

  void updateDerived() {
    const double d = (p(0) / 1000.0) * sr_;
    readPos_ = std::max(d - 1, 0.0);
    const double fb = p(1);
    double repeats;
    if (fb <= 0) {
      repeats = 1;
    } else {
      repeats = std::ceil(std::log(std::pow(10.0, (kTailTargetDb - 20) / 20.0) * (1 - fb)) / std::log(fb));
    }
    const double lag = fb > 0 ? 1 + 2 * sr_ / (2 * kPi * p(3)) : 0;
    double tail = std::ceil((repeats + 1) * (d + lag));
    const double cap = std::round(kTailCapSec * sr_);
    if (tail > cap) tail = cap;
    if (tail < 1) tail = 1;
    tail_ = static_cast<std::size_t>(tail);
  }

  DelayLine lineL_;
  DelayLine lineR_;
  OnePoleLowpass lpL_;
  OnePoleLowpass lpR_;
  double readPos_ = 0;
  // A new time fades in over the old one for 10 ms, or the jump would click.
  double oldPos_ = 0, newPos_ = 0;
  std::size_t fadeLength_ = static_cast<std::size_t>(std::max(1.0, std::round(0.01 * sr_)));
  std::size_t fade_ = 0;
  bool played_ = false;
  std::size_t tail_ = 1;
};

class Reverb : public Core {
 public:
  explicit Reverb(double sampleRate)
      : Core(sampleRate,
             {
                 {"roomSize", 0, 1, 0.5, ""},
                 {"damping", 0, 1, 0.4, ""},
                 {"wet", 0, 1, 0.3, ""},
                 {"dry", 0, 1, 0.7, ""},
                 {"predelayMs", 0, 100, 0, "ms"},
             }),
        predelay_(std::ceil(0.1 * sampleRate) + 2),
        dc_(sampleRate, kDcBlockHz),
        softL_(1),
        softR_(1) {
    static const int kCombBase[kNumCombs] = {1129, 1201, 1283, 1367,
                                             1439, 1511, 1583, 1649};
    static const int kApBase[kNumAllpass] = {557, 449, 347, 231};
    const double scale = sampleRate / 44100.0;
    for (int i = 0; i < kNumCombs; ++i) {
      combsL_[i].init(mkLen(kCombBase[i], scale));
      combsR_[i].init(mkLen(kCombBase[i] + kSpread, scale));
    }
    for (int i = 0; i < kNumAllpass; ++i) {
      apsL_[i].init(mkLen(kApBase[i], scale));
      apsR_[i].init(mkLen(kApBase[i] + kSpread, scale));
    }
    updateDerived();
  }

  void process(float* left, float* right, std::size_t n) override {
    const double wet = p(2);
    const double dry = p(3);
    const double fb = combFeedback_;
    const double d1 = damp1_;
    const double pd = pdSamples_;
    const bool mono = (right == nullptr);
    for (std::size_t i = 0; i < n; ++i) {
      const double inL = left[i];
      const double inR = mono ? inL : static_cast<double>(right[i]);
      double x = 0.5 * (inL + inR);
      predelay_.write(x);
      x = dc_.process(predelay_.read(pd)) * kInputGain;
      double accL = 0;
      double accR = 0;
      for (int c = 0; c < kNumCombs; ++c) {
        accL += combsL_[c].process(x, fb, d1);
        accR += combsR_[c].process(x, fb, d1);
      }
      for (int a = 0; a < kNumAllpass; ++a) {
        accL = apsL_[a].process(accL);
        accR = apsR_[a].process(accR);
      }
      const double wL = softL_.process(accL * kWetTrim);
      const double wR = softR_.process(accR * kWetTrim);
      left[i] = static_cast<float>(inL * dry + wL * wet);
      if (!mono) right[i] = static_cast<float>(inR * dry + wR * wet);
    }
  }

  void reset() override {
    for (int i = 0; i < kNumCombs; ++i) {
      combsL_[i].reset();
      combsR_[i].reset();
    }
    for (int i = 0; i < kNumAllpass; ++i) {
      apsL_[i].reset();
      apsR_[i].reset();
    }
    predelay_.reset();
    dc_.reset();
  }

  std::size_t tailSamples() const override { return p(2) == 0 ? 0 : tail_; }

 protected:
  void changed(std::size_t index) override {
    if (index == 0 || index == 1 || index == 4) updateDerived();
  }

 private:
  static constexpr int kNumCombs = 8;
  static constexpr int kNumAllpass = 4;
  static constexpr int kSpread = 23;
  static constexpr double kInputGain = 0.06;
  static constexpr double kDcBlockHz = 20;  // the combs would make a small constant offset about 40 times larger
  static constexpr double kWetTrim = 16.0 / 9.0;
  static constexpr double kTailCapSec = 8.0;
  static constexpr double kTailTargetDb = -60.0;

  static std::size_t mkLen(int base, double scale) {
    const double v = std::round(base * scale);
    return static_cast<std::size_t>(std::max(1.0, v));
  }

  class Comb {
   public:
    void init(std::size_t len) {
      buf_.assign(len, 0.0f);
      idx_ = 0;
      store_ = 0;
    }
    double process(double x, double feedback, double damp1) {
      const double y = buf_[idx_];
      store_ = y * (1 - damp1) + store_ * damp1;
      buf_[idx_] = static_cast<float>(x + store_ * feedback);
      idx_ = (idx_ + 1 == buf_.size()) ? 0 : idx_ + 1;
      return y;
    }
    void reset() {
      std::fill(buf_.begin(), buf_.end(), 0.0f);
      idx_ = 0;
      store_ = 0;
    }
    std::size_t length() const { return buf_.size(); }

   private:
    std::vector<float> buf_;
    std::size_t idx_ = 0;
    double store_ = 0;
  };

  class Allpass {
   public:
    void init(std::size_t len) {
      buf_.assign(len, 0.0f);
      idx_ = 0;
    }
    double process(double x) {
      const double b = buf_[idx_];
      const double y = b - 0.5 * x;
      buf_[idx_] = static_cast<float>(x + 0.5 * y);
      idx_ = (idx_ + 1 == buf_.size()) ? 0 : idx_ + 1;
      return y;
    }
    void reset() {
      std::fill(buf_.begin(), buf_.end(), 0.0f);
      idx_ = 0;
    }

   private:
    std::vector<float> buf_;
    std::size_t idx_ = 0;
  };

  void updateDerived() {
    combFeedback_ = 0.7 + 0.28 * p(0);
    damp1_ = 0.5 * p(1);
    pdSamples_ = (p(4) / 1000.0) * sr_;
    std::size_t maxCombLen = 1;
    for (int i = 0; i < kNumCombs; ++i) {
      maxCombLen = std::max(maxCombLen, combsL_[i].length());
      maxCombLen = std::max(maxCombLen, combsR_[i].length());
    }
    const double g = combFeedback_;
    const double reps =
        std::log(std::pow(10.0, kTailTargetDb / 20.0)) / std::log(g);
    double tail = std::ceil(reps * static_cast<double>(maxCombLen) +
                            pdSamples_ + static_cast<double>(maxCombLen) +
                            sr_ * std::log(1000.0) / (2 * kPi * kDcBlockHz));
    const double cap = std::round(kTailCapSec * sr_);
    if (tail > cap) tail = cap;
    const double floorV = std::round(0.05 * sr_);
    if (tail < floorV) tail = floorV;
    tail_ = static_cast<std::size_t>(tail);
  }

  std::array<Comb, kNumCombs> combsL_;
  std::array<Comb, kNumCombs> combsR_;
  std::array<Allpass, kNumAllpass> apsL_;
  std::array<Allpass, kNumAllpass> apsR_;
  DelayLine predelay_;
  OnePoleHighpass dc_;
  SoftClip softL_;
  SoftClip softR_;
  double combFeedback_ = 0.84;
  double damp1_ = 0.2;
  double pdSamples_ = 0;
  std::size_t tail_ = 1;
};

}  // namespace se::fx
