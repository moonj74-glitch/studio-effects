// Safety limiter: the last stage after every effect. The same code as src/core/output-limiter.js; read the notes there.
// Claude (claude-opus-5-6), 2027-01-01. No allocation in process().
#pragma once
#include "dsp_engine.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

namespace se {

class OutputLimiter {
 public:
  static constexpr double kCeilingDb = -1;
  explicit OutputLimiter(double sampleRate)
      : span_(static_cast<std::size_t>(std::max(48.0, std::round(sampleRate * 0.0015))) + 1),
        latency_(kHalf + span_ - 1), size_(latency_ + 2 * kHalf + 1),
        target_(std::pow(10.0, -1.1 / 20)), release_(1 - std::exp(-1 / (sampleRate * 0.08))),
        need_(span_, 1), ease_(span_, 1) {
    for (auto& held : held_) held.assign(size_, 0);
    double overshoot = 0;
    for (std::size_t p = 1; p < kPhases; ++p) {
      auto& row = weights_[p - 1];
      double sum = 0, loud = 0;
      for (std::size_t k = 0; k < 2 * kHalf; ++k) {
        const double x = double(k) - double(kHalf - 1) - double(p) / kPhases;
        const double u = x / (kHalf + 1);
        const double w = bessel(kShape * std::sqrt(1 - u * u)) / bessel(kShape);
        row[k] = std::sin(kPi * x) / (kPi * x) * w;
        sum += row[k];
      }
      for (auto& v : row) { v /= sum; loud += std::abs(v); }
      overshoot = std::max(overshoot, loud);
    }
    quiet_ = target_ / overshoot;
    reset();
  }

  std::size_t latency() const { return latency_; }
  double mostReducedDb() const { return 20 * std::log10(lowest_); }

  void reset() {
    for (auto& held : held_) std::fill(held.begin(), held.end(), 0.0);
    std::fill(need_.begin(), need_.end(), 1.0);
    std::fill(ease_.begin(), ease_.end(), 1.0);
    at_ = mark_ = 0;
    stereo_ = false;
    between_ = 0;
    envelope_ = lowest_ = 1;
    sinceLoud_ = sinceNeed_ = sinceEase_ = size_;
  }

  void process(float* left, float* right, std::size_t frames) {
    const std::size_t channels = right ? 2 : 1;
    if (stereo_ && !right) std::fill(held_[1].begin(), held_[1].end(), 0.0);
    stereo_ = right != nullptr;
    for (std::size_t n = 0; n < frames; ++n) {
      double loud = 0;
      for (std::size_t ch = 0; ch < channels; ++ch) {
        const double v = ch ? right[n] : left[n];
        held_[ch][at_] = std::isfinite(v) ? v : 0;
        loud = std::max(loud, std::abs(held_[ch][at_]));
      }
      count(sinceLoud_, loud > quiet_);
      const double before = between_;
      between_ = sinceLoud_ < 2 * kHalf ? highest(channels) : 0;
      const auto c = (at_ + size_ - kHalf) % size_;
      double level = std::max({before, between_, std::abs(held_[0][c])});
      if (channels == 2) level = std::max(level, std::abs(held_[1][c]));

      const double wanted = level > target_ ? target_ / level : 1;
      need_[mark_] = wanted;
      count(sinceNeed_, wanted < 1);
      double hold = 1;
      if (sinceNeed_ < span_) for (const double v : need_) hold = std::min(hold, v);
      envelope_ += (1 - envelope_) * release_;
      if (envelope_ > 0.999999) envelope_ = 1;
      if (hold < envelope_) envelope_ = hold;
      ease_[mark_] = envelope_;
      if (++mark_ == span_) mark_ = 0;
      count(sinceEase_, envelope_ < 1);
      double gain = 1;
      if (sinceEase_ < span_) {
        gain = 0;
        for (const double v : ease_) gain += v;
        gain /= double(span_);
      }
      lowest_ = std::min(lowest_, gain);
      const auto o = (at_ + size_ - latency_) % size_;
      left[n] = static_cast<float>(held_[0][o] * gain);
      if (right) right[n] = static_cast<float>(held_[1][o] * gain);
      if (++at_ == size_) at_ = 0;
    }
  }

 private:
  static constexpr std::size_t kHalf = 24, kPhases = 16;
  static constexpr double kShape = 4;

  static double bessel(double x) {
    double sum = 1, term = 1;
    for (int k = 1; k < 30; ++k) { term *= (x / 2 / k) * (x / 2 / k); sum += term; }
    return sum;
  }

  void count(std::size_t& since, bool now) { since = now ? 0 : std::min(since + 1, size_); }

  double highest(std::size_t channels) const {
    double top = 0;
    const auto first = (at_ + 1 + size_ - 2 * kHalf) % size_;
    for (std::size_t ch = 0; ch < channels; ++ch)
      for (const auto& row : weights_) {
        double sum = 0;
        auto i = first;
        for (const double w : row) { sum += w * held_[ch][i]; if (++i == size_) i = 0; }
        top = std::max(top, std::abs(sum));
      }
    return top;
  }

  std::size_t span_, latency_, size_;
  double target_, release_, quiet_ = 0;
  std::array<std::array<double, 2 * kHalf>, kPhases - 1> weights_{};
  std::array<std::vector<double>, 2> held_;
  std::vector<double> need_, ease_;
  std::size_t at_ = 0, mark_ = 0, sinceLoud_ = 0, sinceNeed_ = 0, sinceEase_ = 0;
  bool stereo_ = false;
  double between_ = 0, envelope_ = 1, lowest_ = 1;
};

// A whole finished sound, in place and without the delay. Returns the most it was turned down, in dB.
inline double limitWhole(double sampleRate, std::vector<float>& left, std::vector<float>& right, bool stereo) {
  OutputLimiter limiter(sampleRate);
  const auto wait = limiter.latency();
  left.resize(left.size() + wait, 0);
  if (stereo) right.resize(right.size() + wait, 0);
  limiter.process(left.data(), stereo ? right.data() : nullptr, left.size());
  left.erase(left.begin(), left.begin() + static_cast<std::ptrdiff_t>(wait));
  if (stereo) right.erase(right.begin(), right.begin() + static_cast<std::ptrdiff_t>(wait));
  return limiter.mostReducedDb();
}

}  // namespace se
