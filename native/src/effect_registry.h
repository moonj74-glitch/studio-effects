#pragma once
#include "effects_tone.h"
#include "effects_modulation.h"
#include "effects_time_space.h"
#include "effects_dynamics.h"
#include "output_limiter.h"
#include <string_view>

namespace se::fx {
enum class EffectId { Sonic=0, Loudness=1, Harmonic=2, Bass=3, Chorus=4, Flanger=5, Phaser=6, Vibrato=7, Delay=8, Reverb=9, Compressor=10, Gate=11, Eq=12, Drive=13 };
struct Entry { EffectId id; const char* key; const char* title; };
inline constexpr Entry catalog[] = {
  {EffectId::Sonic,"sonic-maximizer","SE Sonic Maximizer"}, {EffectId::Loudness,"loudness-maximizer","SE Loudness Maximizer"},
  {EffectId::Harmonic,"harmonic-maximizer","SE Harmonic Maximizer"}, {EffectId::Bass,"bass-enhancer","SE Bass Enhancer"},
  {EffectId::Chorus,"chorus","SE Chorus"}, {EffectId::Flanger,"flanger","SE Flanger"},
  {EffectId::Phaser,"phaser","SE Phaser"}, {EffectId::Vibrato,"vibrato","SE Vibrato"},
  {EffectId::Delay,"delay","SE Delay"}, {EffectId::Reverb,"reverb","SE Reverb"},
  {EffectId::Compressor,"compressor","SE Compressor"}, {EffectId::Gate,"gate","SE Gate"},
  {EffectId::Eq,"eq","SE EQ"}, {EffectId::Drive,"drive","SE Drive"}
};
inline std::unique_ptr<Core> makeCore(EffectId id,double sr) {
  if (!std::isfinite(sr) || sr < 8000 || sr > 384000) throw std::invalid_argument("unsupported native sample rate");
  switch(id){
    case EffectId::Sonic: return std::make_unique<SonicMaximizer>(sr);
    case EffectId::Loudness: return std::make_unique<LoudnessMaximizer>(sr);
    case EffectId::Harmonic: return std::make_unique<HarmonicMaximizer>(sr);
    case EffectId::Bass: return std::make_unique<BassEnhancer>(sr);
    case EffectId::Chorus: return std::make_unique<Chorus>(sr);
    case EffectId::Flanger: return std::make_unique<Flanger>(sr);
    case EffectId::Phaser: return std::make_unique<Phaser>(sr);
    case EffectId::Vibrato: return std::make_unique<Vibrato>(sr);
    case EffectId::Delay: return std::make_unique<Delay>(sr);
    case EffectId::Reverb: return std::make_unique<Reverb>(sr);
    case EffectId::Compressor: return std::make_unique<Compressor>(sr);
    case EffectId::Gate: return std::make_unique<Gate>(sr);
    case EffectId::Eq: return std::make_unique<Eq>(sr);
    case EffectId::Drive: return std::make_unique<Drive>(sr);
  }
  throw std::invalid_argument("unknown native effect");
}
inline std::unique_ptr<Core> makeCore(std::string_view key,double sr) {
  for(const auto& item:catalog) if(key==item.key) return makeCore(item.id,sr);
  throw std::invalid_argument("unknown native effect");
}

// An effect with the safety limiter behind it, for the plug-ins. Same settings, later by latencySamples().
class Guarded final : public Core {
 public:
  explicit Guarded(std::unique_ptr<Core> effect)
      : Core(effect->sampleRate(), effect->parameters()), effect_(std::move(effect)), limiter_(sr_) {}
  void process(float* left, float* right, std::size_t n) override {
    effect_->process(left, right, n);
    limiter_.process(left, right, n);
  }
  void reset() override { effect_->reset(); limiter_.reset(); }
  std::size_t tailSamples() const override { return effect_->tailSamples(); }
  std::size_t latencySamples() const override { return limiter_.latency(); }
 protected:
  void changed(std::size_t i) override { effect_->set(i, p(i)); }
 private:
  std::unique_ptr<Core> effect_;
  OutputLimiter limiter_;
};
inline std::unique_ptr<Core> makeGuarded(EffectId id, double sr) { return std::make_unique<Guarded>(makeCore(id, sr)); }
inline std::unique_ptr<Core> makeGuarded(std::string_view key, double sr) { return std::make_unique<Guarded>(makeCore(key, sr)); }
}  // namespace se::fx
