// VST3 wrapper implementation — adapts the host interface to the shared
// se::TremoloEngine (native/src/dsp_engine.h). See tremolo_effect.h for scope.
#include "tremolo_effect.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "pluginterfaces/base/fstrdefs.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"

namespace se {

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {
// Plain<->normalized mapping is owned by the RangeParameter objects; these
// constants only define the plain ranges (mirrors the JS core exactly).
constexpr double kRateMin = 0.1;
constexpr double kRateMax = 20.0;
constexpr double kRateDefault = 5.0;
constexpr double kDepthMin = 0.0;
constexpr double kDepthMax = 1.0;
constexpr double kDepthDefault = 0.5;
}  // namespace

//------------------------------------------------------------------------
SeTremoloEffect::SeTremoloEffect() = default;

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::initialize(FUnknown* context) {
  const tresult result = SingleComponentEffect::initialize(context);
  if (result != kResultOk) return result;

  addAudioInput(USTRING("Stereo In"), SpeakerArr::kStereo);
  addAudioOutput(USTRING("Stereo Out"), SpeakerArr::kStereo);

  rateParam_ = new RangeParameter(USTRING("Rate"), kParamRate, USTRING("Hz"), kRateMin, kRateMax,
                                  kRateDefault);
  depthParam_ = new RangeParameter(USTRING("Depth"), kParamDepth, nullptr, kDepthMin, kDepthMax,
                                   kDepthDefault);
  parameters.addParameter(rateParam_);
  parameters.addParameter(depthParam_);
  return kResultOk;
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::terminate() {
  engine_.reset();
  return SingleComponentEffect::terminate();
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::setActive(TBool state) {
  if (state) {
    ensureEngine();
    if (engine_) engine_->reset(); // same reset() semantics as the JS core
  }
  return kResultOk;
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::setBusArrangements(SpeakerArrangement* inputs, int32 numIns,
                                                        SpeakerArrangement* outputs,
                                                        int32 numOuts) {
  // Accept stereo->stereo and mono->mono only; anything else is refused.
  if (numIns != 1 || numOuts != 1) return kResultFalse;
  const SpeakerArrangement in = inputs[0];
  const SpeakerArrangement out = outputs[0];
  const bool stereoPair = (in == SpeakerArr::kStereo && out == SpeakerArr::kStereo);
  const bool monoPair = (in == SpeakerArr::kMono && out == SpeakerArr::kMono);
  if (!stereoPair && !monoPair) return kResultFalse;
  return SingleComponentEffect::setBusArrangements(inputs, numIns, outputs, numOuts);
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::canProcessSampleSize(int32 symbolicSampleSize) {
  // 32-bit float only in this vertical slice (documented in README).
  return symbolicSampleSize == kSample32 ? kResultOk : kResultFalse;
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::setupProcessing(ProcessSetup& newSetup) {
  if (newSetup.symbolicSampleSize != kSample32 || !std::isfinite(newSetup.sampleRate) || newSetup.sampleRate <= 0.0) return kResultFalse;
  const tresult configured = SingleComponentEffect::setupProcessing(newSetup);
  if (configured != kResultOk) return configured;
  sampleRate_ = newSetup.sampleRate;
  ensureEngine();
  return kResultOk;
}

//------------------------------------------------------------------------
void SeTremoloEffect::ensureEngine() {
  if (sampleRate_ <= 0.0) return; // host has not configured processing yet
  if (!engine_ || engine_->sampleRate() != sampleRate_) {
    engine_.reset(new TremoloEngine(sampleRate_));
    applyParamToEngine(kParamRate);
    applyParamToEngine(kParamDepth);
  }
}

//------------------------------------------------------------------------
void SeTremoloEffect::applyParamToEngine(ParamID tag) {
  if (!engine_) return;
  std::string err;
  if (tag == kParamRate) engine_->setParameter("rate", rateHz_, &err);
  else if (tag == kParamDepth) engine_->setParameter("depth", depth_, &err);
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::setParamNormalized(ParamID tag, ParamValue value) {
  // Let the base class update the Parameter object (host-visible state),
  // then push the plain value into the shared engine.
  if (!std::isfinite(value) || value < 0.0 || value > 1.0) return kResultFalse;
  const tresult result = SingleComponentEffect::setParamNormalized(tag, value);
  if (result != kResultTrue && result != kResultOk) return result;
  if (tag == kParamRate && rateParam_) rateHz_ = rateParam_->toPlain(value);
  else if (tag == kParamDepth && depthParam_) depth_ = depthParam_->toPlain(value);
  else return kResultFalse;
  applyParamToEngine(tag);
  return kResultOk;
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::process(ProcessData& data) {
  if (data.symbolicSampleSize != kSample32) return kInternalError;
  if (data.numSamples < 0) return kInvalidArgument;

  // Every change counts from its own sample on. Without sound to play, only the last value of each setting matters.
  IParameterChanges* changes = data.inputParameterChanges;
  const int32 queues = changes ? changes->getParameterCount() : 0;
  const auto lastValues = [&] {
    for (int32 i = 0; i < queues; ++i) {
      IParamValueQueue* queue = changes->getParameterData(i);
      if (!queue || queue->getPointCount() <= 0) continue;
      ParamValue value = 0.0;
      int32 sampleOffset = 0;
      if (queue->getPoint(queue->getPointCount() - 1, sampleOffset, value) == kResultOk)
        setParamNormalized(queue->getParameterId(), value);
    }
  };

  // Hosts can flush automation with no sample frames or audio buffers.
  if (data.numSamples == 0 || data.numInputs < 1 || data.numOutputs < 1) {
    lastValues();
    return kResultOk;
  }
  if (!data.inputs || !data.outputs) return kInvalidArgument;
  ensureEngine();
  if (!engine_) return kInternalError;

  AudioBusBuffers& inputs = data.inputs[0];
  AudioBusBuffers& outputs = data.outputs[0];
  const int32 channels = inputs.numChannels;
  if (channels != outputs.numChannels || channels < 1 || channels > 2) return kInvalidArgument;
  if (!inputs.channelBuffers32 || !outputs.channelBuffers32) return kInvalidArgument;

  float** inCh = inputs.channelBuffers32;
  float** outCh = outputs.channelBuffers32;
  for (int32 ch = 0; ch < channels; ++ch) {
    if (!inCh[ch] || !outCh[ch]) return kInvalidArgument;
  }
  const int32 n = data.numSamples;

  // VST3 gives separate in/out buffers; the engine processes in place, so
  // copy input to output first, then run the engine on the output buffers.
  for (int32 ch = 0; ch < channels; ++ch) {
    if (inCh[ch] != outCh[ch]) std::memcpy(outCh[ch], inCh[ch], sizeof(float) * n);
  }
  // One place mark for each of the two settings, so that many changes cost no more than one look at each.
  struct Mark { IParamValueQueue* queue = nullptr; int32 next = 0; } marks[2];
  for (int32 i = 0; i < queues; ++i) {
    IParamValueQueue* queue = changes->getParameterData(i);
    if (!queue) continue;
    if (queue->getParameterId() == kParamRate) marks[0].queue = queue;
    else if (queue->getParameterId() == kParamDepth) marks[1].queue = queue;
  }
  int32 position = 0;
  while (position < n) {
    int32 until = n;
    for (Mark& mark : marks) {
      while (mark.queue && mark.next < mark.queue->getPointCount()) {
        ParamValue value = 0.0;
        int32 at = 0;
        if (mark.queue->getPoint(mark.next, at, value) == kResultOk) {
          if (at > position) {
            until = std::min(until, at);
            break;
          }
          setParamNormalized(mark.queue->getParameterId(), value);
        }
        ++mark.next;
      }
    }
    engine_->process(outCh[0] + position, channels >= 2 ? outCh[1] + position : nullptr,
                     static_cast<size_t>(until - position));
    position = until;
  }
  lastValues();  // also a change that the host placed after the last sample

  // mark outputs as non-silent (tremolo of silence is silence, but the host
  // silence flags must not be trusted blindly after processing)
  outputs.silenceFlags = 0;
  return kResultOk;
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::setState(IBStream* state) {
  // Persist the plain parameter values (version 1 layout: two doubles).
  if (!state) return kInvalidArgument;
  double rate = kRateDefault, depth = kDepthDefault;
  int32 bytesRead = 0;
  if (state->read(&rate, sizeof(double), &bytesRead) != kResultOk || bytesRead != sizeof(double)) return kResultFalse;
  bytesRead = 0;
  if (state->read(&depth, sizeof(double), &bytesRead) != kResultOk || bytesRead != sizeof(double)) return kResultFalse;
  if (!std::isfinite(rate) || rate < kRateMin || rate > kRateMax ||
      !std::isfinite(depth) || depth < kDepthMin || depth > kDepthMax) return kResultFalse;
  rateHz_ = rate;
  depth_ = depth;
  if (rateParam_) rateParam_->setNormalized(rateParam_->toNormalized(rateHz_));
  if (depthParam_) depthParam_->setNormalized(depthParam_->toNormalized(depth_));
  applyParamToEngine(kParamRate);
  applyParamToEngine(kParamDepth);
  return kResultOk;
}

//------------------------------------------------------------------------
tresult PLUGIN_API SeTremoloEffect::getState(IBStream* state) {
  if (!state) return kInvalidArgument;
  int32 written = 0;
  if (state->write(&rateHz_, sizeof(double), &written) != kResultOk || written != sizeof(double)) return kResultFalse;
  written = 0;
  if (state->write(&depth_, sizeof(double), &written) != kResultOk || written != sizeof(double)) return kResultFalse;
  return kResultOk;
}

}  // namespace se
