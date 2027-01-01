#pragma once
#include "../src/effect_registry.h"
#include <cstdint>
#include <string>
#include <vector>

namespace se::lv2 {
using fx::Core;
using fx::Parameter;

class TremoloCore final : public Core {
 public:
  explicit TremoloCore(double sr)
      : Core(sr, {{"rate",0.1,20,5,"Hz"},{"depth",0,1,.5,""}}), engine_(sr) {}
  void process(float* left, float* right, std::size_t count) override {
    engine_.process(left,right,count);
  }
  void reset() override { engine_.reset(); }
 protected:
  void changed(std::size_t index) override {
    engine_.setParameter(index==0 ? rateName_ : depthName_,p(index),nullptr);
  }
 private:
  const std::string rateName_ = "rate", depthName_ = "depth";
  TremoloEngine engine_;
};

struct Plugin {
  std::string key, title, uri;
  bool stereo;
  uint32_t controlStart() const { return stereo ? 4 : 2; }
};

inline const std::vector<Plugin>& plugins() {
  static const std::vector<Plugin> result = [] {
    std::vector<Plugin> list;
    auto add = [&](const std::string& key,const std::string& title) {
      for(bool stereo : {false,true}) {
        list.push_back({key, title + (stereo ? " (Stereo)" : " (Mono)"),
                        "https://jasonmoon.org/studio-effects/lv2/" + key + (stereo ? "/stereo" : "/mono"), stereo});
      }
    };
    add("tremolo","SE Tremolo");
    for (const auto& entry : fx::catalog) add(entry.key,entry.title);
    return list;
  }();
  return result;
}

inline std::unique_ptr<Core> makePluginCore(const Plugin& plugin,double sr) {
  if (!std::isfinite(sr) || sr < 8000 || sr > 384000)
    throw std::invalid_argument("unsupported sample rate");
  // Tremolo only ever turns the sound down, so it needs no limiter and adds no delay.
  if (plugin.key == "tremolo") return std::make_unique<TremoloCore>(sr);
  return fx::makeGuarded(plugin.key,sr);
}
}  // namespace se::lv2
