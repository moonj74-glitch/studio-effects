// VST3 wrapper for the shared studio-effects DSP engine (vertical slice:
// tremolo). ONE engine (native/src/dsp_engine.h) consumed by every wrapper;
// this file only adapts the VST3 host interface to it.
//
// Honest scope: stereo-in/stereo-out (mono-in accepted), 32-bit float
// processing only, no custom GUI (the host's generic editor is used).
// Built against the official VST3 SDK; NOT yet loaded in any host —
// host loading (SOUND FORGE Audio Studio 17 / Fairlight) is unverified
// until observed (see README "VST3 wrapper").
#pragma once

#include "public.sdk/source/vst/vstsinglecomponenteffect.h"

#include <memory>

#include "../src/dsp_engine.h"

namespace se {

//------------------------------------------------------------------------
// Parameter IDs
//------------------------------------------------------------------------
enum ParamTags : Steinberg::Vst::ParamID {
  kParamRate = 1000,
  kParamDepth = 1001,
};

//------------------------------------------------------------------------
// SeTremoloEffect: processor + controller in one (SingleComponentEffect)
//------------------------------------------------------------------------
class SeTremoloEffect : public Steinberg::Vst::SingleComponentEffect {
 public:
  SeTremoloEffect();
  ~SeTremoloEffect() override = default;

  static Steinberg::FUnknown* createInstance(void* /*context*/) {
    return static_cast<Steinberg::Vst::IAudioProcessor*>(new SeTremoloEffect);
  }

  //---from IPluginBase---------------------------------------
  Steinberg::tresult PLUGIN_API initialize(Steinberg::FUnknown* context) SMTG_OVERRIDE;
  Steinberg::tresult PLUGIN_API terminate() SMTG_OVERRIDE;

  //---from IComponent----------------------------------------
  Steinberg::tresult PLUGIN_API setActive(Steinberg::TBool state) SMTG_OVERRIDE;
  Steinberg::tresult PLUGIN_API setState(Steinberg::IBStream* state) SMTG_OVERRIDE;
  Steinberg::tresult PLUGIN_API getState(Steinberg::IBStream* state) SMTG_OVERRIDE;

  //---from IAudioProcessor-----------------------------------
  Steinberg::tresult PLUGIN_API setBusArrangements(Steinberg::Vst::SpeakerArrangement* inputs,
                                                   Steinberg::int32 numIns,
                                                   Steinberg::Vst::SpeakerArrangement* outputs,
                                                   Steinberg::int32 numOuts) SMTG_OVERRIDE;
  Steinberg::tresult PLUGIN_API canProcessSampleSize(Steinberg::int32 symbolicSampleSize) SMTG_OVERRIDE;
  Steinberg::tresult PLUGIN_API setupProcessing(Steinberg::Vst::ProcessSetup& newSetup) SMTG_OVERRIDE;
  Steinberg::tresult PLUGIN_API process(Steinberg::Vst::ProcessData& data) SMTG_OVERRIDE;

  //---from IEditController-----------------------------------
  Steinberg::tresult PLUGIN_API setParamNormalized(Steinberg::Vst::ParamID tag,
                                                   Steinberg::Vst::ParamValue value) SMTG_OVERRIDE;

  //---Interface----------------------------------------------
  OBJ_METHODS(SeTremoloEffect, Steinberg::Vst::SingleComponentEffect)
  REFCOUNT_METHODS(Steinberg::Vst::SingleComponentEffect)

 private:
  void applyParamToEngine(Steinberg::Vst::ParamID tag);
  void ensureEngine();

  std::unique_ptr<TremoloEngine> engine_;
  double sampleRate_ = 0.0;
  double rateHz_ = 5.0;   // plain values, always current (engine may not exist yet)
  double depth_ = 0.5;
  Steinberg::Vst::RangeParameter* rateParam_ = nullptr;
  Steinberg::Vst::RangeParameter* depthParam_ = nullptr;
};

}  // namespace se
