// Built in memory by limiter-round2.js. No plug-in SDK or host required.
#include "effect_registry.h"
#include <iostream>
using namespace se::fx;

// Exercise the actual stop/start method in isolation, not a simulated host.
// The JS driver substitutes the method verbatim from additional_effect.h.
struct Transport {
  using TBool = bool;
  using tresult = int;
  static constexpr int kResultOk = 0;
  std::unique_ptr<Core> core_ = makeGuarded("eq", 48000);
  #define PLUGIN_API
  #define SMTG_OVERRIDE
  // INSERT_PROCESSING_METHOD
};

int main() {
  float ghost = 0;
  for (const std::size_t gap : {1, 16, 64, 199}) {  // the gaps GPT tried
    se::OutputLimiter limiter(48000);
    float left = 0, right = 4;
    limiter.process(&left, &right, 1);
    float mono[199]{}, l[256]{}, r[256]{};
    limiter.process(mono, nullptr, gap);
    limiter.process(l, r, 256);
    ghost = std::max(ghost, *std::max_element(r, r + 256));
  }
  std::cout << ghost << ' ';

  Transport t;
  t.setProcessing(true);
  float end = 0.75f;
  t.core_->process(&end, nullptr, 1);
  t.setProcessing(false);
  t.setProcessing(true);
  float silent[128]{};
  t.core_->process(silent, nullptr, 128);
  std::cout << *std::max_element(silent, silent + 128) << ' ';

  // Explicit reactivation path: compare the first new audio to a fresh instance.
  for (const auto& entry : catalog) {
    auto used = makeGuarded(entry.id, 48000), fresh = makeGuarded(entry.id, 48000);
    std::vector<float> hot(512, 6), other(512, -3);
    used->process(hot.data(), other.data(), hot.size());
    used->reset();
    fresh->reset();
    std::vector<float> a(2048), b(2048);
    a[0] = 0.125f;
    auto c = a, d = b;
    used->process(a.data(), b.data(), a.size());
    fresh->process(c.data(), d.data(), c.size());
    if (a != c || b != d) std::cout << entry.key << ' ';
  }
}
