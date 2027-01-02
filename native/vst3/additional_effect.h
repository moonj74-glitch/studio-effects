#pragma once
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "../src/effect_registry.h"
#include <cstring>
#include <limits>
#include <atomic>
#include <mutex>

namespace se::fx {
using namespace Steinberg;
using namespace Steinberg::Vst;

class AdditionalEffect : public SingleComponentEffect {
 public:
  explicit AdditionalEffect(EffectId id) : id_(id) {}
  template <EffectId Id>
  static FUnknown* create(void*) {
    return static_cast<IAudioProcessor*>(new AdditionalEffect(Id));
  }

  tresult PLUGIN_API initialize(FUnknown* context) SMTG_OVERRIDE {
    const auto result = SingleComponentEffect::initialize(context);
    if (result != kResultOk) return result;
    addAudioInput(USTRING("Stereo In"), SpeakerArr::kStereo);
    addAudioOutput(USTRING("Stereo Out"), SpeakerArr::kStereo);
    try {
      const auto metadata = makeCore(id_, 44100);
      specs_ = metadata->parameters();
      if (specs_.empty() || specs_.size() > kMaxParameters) return kResultFalse;
      for (std::size_t i = 0; i < specs_.size(); ++i) {
        const auto& spec = specs_[i];
        String128 name{}, unit{};
        UString(name, 128).fromAscii(spec.name);
        UString(unit, 128).fromAscii(spec.unit);
        auto* parameter = new RangeParameter(name, static_cast<ParamID>(1000 + i), unit,
                                              spec.min, spec.max, spec.initial);
        parameters.addParameter(parameter);
        range_.push_back(parameter);
        desired_[i].store(spec.initial, std::memory_order_relaxed);
        applied_[i] = spec.initial;
      }
    } catch (...) { return kResultFalse; }
    return kResultOk;
  }

  tresult PLUGIN_API terminate() SMTG_OVERRIDE {
    core_.reset();
    range_.clear();
    specs_.clear();
    return SingleComponentEffect::terminate();
  }

  tresult PLUGIN_API setupProcessing(ProcessSetup& setup) SMTG_OVERRIDE {
    if (setup.symbolicSampleSize != kSample32 || setup.maxSamplesPerBlock <= 0) return kResultFalse;
    try {
      auto next = makeGuarded(id_, setup.sampleRate);
      for (std::size_t i = 0; i < specs_.size(); ++i) {
        const double value = desired_[i].load(std::memory_order_acquire);
        if (!next->set(i, value)) return kResultFalse;
        applied_[i] = value;
      }
      const auto result = SingleComponentEffect::setupProcessing(setup);
      if (result != kResultOk) return result;
      core_ = std::move(next);
      maxBlock_ = setup.maxSamplesPerBlock;
      publishTail();
      return kResultOk;
    } catch (...) { return kResultFalse; }
  }

  tresult PLUGIN_API setActive(TBool active) SMTG_OVERRIDE {
    if (active && !core_) return kResultFalse;
    if (active) { core_->reset(); applyControlSnapshot(); publishTail(); }
    return SingleComponentEffect::setActive(active);
  }

  tresult PLUGIN_API setProcessing(TBool state) SMTG_OVERRIDE {
    if (state && core_) core_->reset();  // a new start never plays what was left from the last one
    return kResultOk;
  }

  tresult PLUGIN_API setBusArrangements(SpeakerArrangement* inputs, int32 numIns,
                                        SpeakerArrangement* outputs, int32 numOuts) SMTG_OVERRIDE {
    if (!inputs || !outputs || numIns != 1 || numOuts != 1 || inputs[0] != outputs[0]) return kResultFalse;
    if (inputs[0] != SpeakerArr::kMono && inputs[0] != SpeakerArr::kStereo) return kResultFalse;
    return SingleComponentEffect::setBusArrangements(inputs, numIns, outputs, numOuts);
  }
  tresult PLUGIN_API canProcessSampleSize(int32 symbolic) SMTG_OVERRIDE {
    return symbolic == kSample32 ? kResultOk : kResultFalse;
  }

  // The safety limiter looks ahead. The host plays the other tracks later by the same amount.
  uint32 PLUGIN_API getLatencySamples() SMTG_OVERRIDE {
    return core_ ? static_cast<uint32>(core_->latencySamples()) : 0;
  }

  uint32 PLUGIN_API getTailSamples() SMTG_OVERRIDE {
    return tail_.load(std::memory_order_acquire);
  }

  tresult PLUGIN_API setParamNormalized(ParamID tag, ParamValue value) SMTG_OVERRIDE {
    if (!validTag(tag) || !validNormalized(value)) return kResultFalse;
    const std::lock_guard<std::mutex> lock(controlMutex_);
    const auto result = SingleComponentEffect::setParamNormalized(tag, value);
    if (result != kResultOk) return result;
    const auto index = static_cast<std::size_t>(tag - 1000);
    desired_[index].store(toPlain(index, value), std::memory_order_release);
    return kResultOk;
  }

  ParamValue PLUGIN_API getParamNormalized(ParamID tag) SMTG_OVERRIDE {
    if (!validTag(tag)) return 0;
    const auto i = static_cast<std::size_t>(tag - 1000);
    return (desired_[i].load(std::memory_order_acquire) - specs_[i].min) / (specs_[i].max - specs_[i].min);
  }

  tresult PLUGIN_API process(ProcessData& data) SMTG_OVERRIDE {
    if (data.symbolicSampleSize != kSample32 || data.numSamples < 0 ||
        data.numSamples > maxBlock_) return kInvalidArgument;
    // Parameter-only flushes are valid even before a host has configured audio.
    if (data.numSamples == 0) {
      applyControlSnapshot();
      if (data.inputParameterChanges) {
        const auto count = data.inputParameterChanges->getParameterCount();
        for (int32 i = 0; i < count; ++i) {
          auto* queue = data.inputParameterChanges->getParameterData(i);
          if (!queue || !validTag(queue->getParameterId())) continue;
          for (int32 j = queue->getPointCount() - 1; j >= 0; --j) {
            int32 offset = 0; ParamValue value = 0;
            if (queue->getPoint(j, offset, value) == kResultOk && validNormalized(value)) {
              applyAutomation(queue->getParameterId(), value);
              break;
            }
          }
        }
      }
      publishTail();
      return kResultOk;
    }
    if (!core_ || !data.inputs || !data.outputs || data.numInputs != 1 || data.numOutputs != 1) return kInvalidArgument;
    auto& in = data.inputs[0];
    auto& out = data.outputs[0];
    if (in.numChannels != out.numChannels || in.numChannels < 1 || in.numChannels > 2 ||
        !in.channelBuffers32 || !out.channelBuffers32) return kInvalidArgument;
    for (int32 ch = 0; ch < in.numChannels; ++ch)
      if (!in.channelBuffers32[ch] || !out.channelBuffers32[ch]) return kInvalidArgument;
    for (int32 ch = 0; ch < in.numChannels; ++ch)
      if (in.channelBuffers32[ch] != out.channelBuffers32[ch])
        std::memcpy(out.channelBuffers32[ch], in.channelBuffers32[ch], sizeof(float) * data.numSamples);

    applyControlSnapshot();
    // Fixed cursor storage: apply each automation point at its sample offset,
    // rendering the span between points. No controller mutation or allocation here.
    std::array<AutomationCursor, kMaxParameters> cursors{};
    if (data.inputParameterChanges) {
      const auto count = data.inputParameterChanges->getParameterCount();
      for (int32 i = 0; i < count; ++i) {
        auto* queue = data.inputParameterChanges->getParameterData(i);
        if (!queue || !validTag(queue->getParameterId())) continue;
        auto& cursor = cursors[queue->getParameterId() - 1000];
        cursor.queue = queue;
        cursor.index = 0;
        cursor.advance(data.numSamples);
      }
    }
    int32 position = 0;
    while (position < data.numSamples) {
      int32 next = data.numSamples;
      for (auto& cursor : cursors) if (cursor.ready) next = std::min(next, cursor.offset);
      if (next > position) {
        core_->process(out.channelBuffers32[0] + position,
                       out.numChannels == 2 ? out.channelBuffers32[1] + position : nullptr,
                       static_cast<std::size_t>(next - position));
        position = next;
      }
      for (auto& cursor : cursors) {
        while (cursor.ready && cursor.offset <= position) {
          applyAutomation(cursor.queue->getParameterId(), cursor.value);
          cursor.advance(data.numSamples);
        }
      }
    }
    publishTail();
    out.silenceFlags = 0;
    return kResultOk;
  }

  tresult PLUGIN_API getState(IBStream* stream) SMTG_OVERRIDE {
    if (!stream) return kInvalidArgument;
    uint32 magic = 0x53454631;
    uint32 kind = static_cast<uint32>(id_);
    const std::lock_guard<std::mutex> lock(controlMutex_);
    uint32 count = static_cast<uint32>(specs_.size());
    if (!write(stream, magic) || !write(stream, kind) || !write(stream, count)) return kResultFalse;
    for (std::size_t i = 0; i < count; ++i)
      if (!write(stream, desired_[i].load(std::memory_order_acquire))) return kResultFalse;
    return kResultOk;
  }

  tresult PLUGIN_API setState(IBStream* stream) SMTG_OVERRIDE {
    if (!stream) return kInvalidArgument;
    uint32 magic = 0, kind = 0, count = 0;
    if (!read(stream, magic) || !read(stream, kind) || !read(stream, count) ||
        magic != 0x53454631 || kind != static_cast<uint32>(id_) || count != specs_.size()) return kResultFalse;
    std::vector<double> next(count);
    for (std::size_t i = 0; i < next.size(); ++i) {
      if (!read(stream, next[i]) || !std::isfinite(next[i]) || next[i] < specs_[i].min || next[i] > specs_[i].max)
        return kResultFalse;
    }
    const std::lock_guard<std::mutex> lock(controlMutex_);
    stateEpoch_.fetch_add(1, std::memory_order_acq_rel); // odd: a complete preset is being published
    for (std::size_t i = 0; i < next.size(); ++i) {
      desired_[i].store(next[i], std::memory_order_release);
      range_[i]->setNormalized(range_[i]->toNormalized(next[i]));
    }
    stateEpoch_.fetch_add(1, std::memory_order_release);
    return kResultOk;
  }

  OBJ_METHODS(AdditionalEffect, SingleComponentEffect)
  REFCOUNT_METHODS(SingleComponentEffect)
 private:
  template<typename T> static bool read(IBStream* stream, T& value) {
    int32 bytes = 0;
    return stream->read(&value, sizeof(T), &bytes) == kResultOk && bytes == sizeof(T);
  }
  template<typename T> static bool write(IBStream* stream, T value) {
    int32 bytes = 0;
    return stream->write(&value, sizeof(T), &bytes) == kResultOk && bytes == sizeof(T);
  }
  static constexpr std::size_t kMaxParameters = 16;
  static_assert(std::atomic<double>::is_always_lock_free, "audio path requires lock-free parameter storage");
  static bool validNormalized(double value) { return std::isfinite(value) && value >= 0 && value <= 1; }
  bool validTag(ParamID tag) const { return tag >= 1000 && static_cast<std::size_t>(tag - 1000) < specs_.size(); }
  double toPlain(std::size_t i,double normalized) const {
    return specs_[i].min + (specs_[i].max - specs_[i].min) * normalized;
  }
  void applyControlSnapshot() {
    std::array<double,kMaxParameters> next{};
    const auto epoch = stateEpoch_.load(std::memory_order_acquire);
    if (epoch & 1) return;
    for (std::size_t i = 0; i < specs_.size(); ++i) next[i] = desired_[i].load(std::memory_order_acquire);
    if (stateEpoch_.load(std::memory_order_acquire) != epoch) return;
    for (std::size_t i = 0; i < specs_.size(); ++i) {
      // Before the first playing there is no sound to change, but the newest value still counts.
      if (next[i] != applied_[i] && (!core_ || core_->set(i, next[i]))) applied_[i] = next[i];
    }
  }
  void applyAutomation(ParamID tag,double normalized) {
    const auto i = static_cast<std::size_t>(tag - 1000);
    const double value = toPlain(i, normalized);
    double previous = applied_[i];
    if (value != previous && (!core_ || core_->set(i, value))) applied_[i] = value;
    // Do not clobber a newer control/preset change that arrived mid-block.
    if (!(stateEpoch_.load(std::memory_order_acquire) & 1))
      desired_[i].compare_exchange_strong(previous, value, std::memory_order_acq_rel);
  }
  void publishTail() {
    tail_.store(core_ ? static_cast<uint32>(std::min<std::size_t>(core_->tailSamples(),
               (std::numeric_limits<uint32>::max)() - 1)) : 0, std::memory_order_release);
  }
  struct AutomationCursor {
    IParamValueQueue* queue = nullptr;
    int32 index = 0, offset = 0;
    ParamValue value = 0;
    bool ready = false;
    void advance(int32 frames) {
      ready = false;
      if (!queue) return;
      while (index < queue->getPointCount()) {
        if (queue->getPoint(index++, offset, value) == kResultOk && offset >= 0 && offset < frames &&
            validNormalized(value)) { ready = true; return; }
      }
    }
  };

  EffectId id_;
  std::unique_ptr<Core> core_;
  std::vector<Parameter> specs_;
  std::vector<RangeParameter*> range_;
  std::array<std::atomic<double>,kMaxParameters> desired_{};
  std::array<double,kMaxParameters> applied_{};
  std::atomic<uint64> stateEpoch_{0};
  std::atomic<uint32> tail_{0};
  std::mutex controlMutex_; // never acquired by process()
  int32 maxBlock_ = 0;
};
}  // namespace se::fx
