// Binary-level smoke test for the VST3 wrapper — NO host involved.
// Loads the built .vst3 with LoadLibrary, calls the exported GetPluginFactory,
// checks the registered class, instantiates it, and verifies the required
// interfaces (IComponent, IAudioProcessor, IEditController) and parameter
// count. This verifies the plugin binary is well-formed and instantiable;
// it does NOT verify behavior inside a real host (Sound Forge / Fairlight),
// which remains unobserved and unclaimed.
#include <windows.h>

#include <cstdio>
#include <cstring>
#include <limits>

#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

typedef IPluginFactory* (__stdcall* GetFactoryFn)();

#define CHECK(cond, msg)                          \
  do {                                            \
    if (!(cond)) {                                \
      std::printf("FAIL: %s\n", msg);             \
      failures++;                                 \
    } else {                                      \
      std::printf("ok: %s\n", msg);               \
    }                                             \
  } while (0)

int main(int argc, char** argv) {
  const char* path = argc > 1 ? argv[1] : "se-tremolo-vst3.vst3";
  int failures = 0;

  HMODULE module = LoadLibraryA(path);
  if (!module) std::printf("LoadLibrary error code: %lu\n", GetLastError());
  CHECK(module != nullptr, "LoadLibrary(.vst3)");

  GetFactoryFn getFactory = nullptr;
  if (module) {
    getFactory = reinterpret_cast<GetFactoryFn>(GetProcAddress(module, "GetPluginFactory"));
    CHECK(getFactory != nullptr, "GetProcAddress(GetPluginFactory)");
  }

  IPluginFactory* factory = getFactory ? getFactory() : nullptr;
  CHECK(factory != nullptr, "GetPluginFactory() returns a factory");

  if (factory) {
    const int32 count = factory->countClasses();
    std::printf("classCount=%d\n", count);
    CHECK(count == 1, "exactly one class registered");

    PClassInfo info;
    bool gotInfo = count > 0 && factory->getClassInfo(0, &info) == kResultOk;
    CHECK(gotInfo, "getClassInfo(0)");
    if (gotInfo) {
      std::printf("class name=%s category=%s\n", info.name, info.category);
      CHECK(std::strcmp(info.category, kVstAudioEffectClass) == 0, "category is kVstAudioEffectClass");
      const TUID expectedUid = INLINE_UID(0xb8b794a9, 0x11e445e9, 0x9a8a12aa, 0xe51a96b5);
      CHECK(std::memcmp(info.cid, expectedUid, sizeof(TUID)) == 0, "exact declared stable class UID");

      // Instantiate the component and check the required interfaces.
      IAudioProcessor* processor = nullptr;
      const tresult created =
          factory->createInstance(info.cid, IAudioProcessor::iid, reinterpret_cast<void**>(&processor));
      CHECK(created == kResultOk && processor != nullptr, "createInstance(IAudioProcessor)");

      if (processor) {
        IComponent* component = nullptr;
        IEditController* controller = nullptr;
        CHECK(processor->queryInterface(IComponent::iid, reinterpret_cast<void**>(&component)) == kResultOk &&
                  component != nullptr,
              "queryInterface(IComponent)");
        CHECK(processor->queryInterface(IEditController::iid, reinterpret_cast<void**>(&controller)) ==
                      kResultOk &&
                  controller != nullptr,
              "queryInterface(IEditController)");
        if (controller) {
          // Hosts call initialize() before reading parameters; do the same.
          CHECK(component && component->initialize(nullptr) == kResultOk, "initialize(nullptr)");
          const int32 paramCount = controller->getParameterCount();
          std::printf("parameterCount=%d\n", paramCount);
          CHECK(paramCount == 2, "two parameters (rate, depth)");

          // Parameter round-trip through the VST3 interface.
          CHECK(controller->setParamNormalized(1000, 0.5) == kResultOk, "setParamNormalized(rate)");
          CHECK(controller->setParamNormalized(1001, 1.0) == kResultOk, "setParamNormalized(depth)");
          const ParamValue rateNorm = controller->getParamNormalized(1000);
          const ParamValue depthNorm = controller->getParamNormalized(1001);
          std::printf("rateNorm=%f depthNorm=%f\n", rateNorm, depthNorm);
          CHECK(rateNorm > 0.49 && rateNorm < 0.51, "rate normalized round-trip");
          CHECK(depthNorm > 0.99, "depth normalized round-trip");

          // Run real audio through the VST3 process() path (64 frames stereo).
          ProcessSetup setup;
          setup.processMode = kRealtime;
          setup.symbolicSampleSize = kSample32;
          setup.maxSamplesPerBlock = 64;
          setup.sampleRate = 44100.0;
          CHECK(processor->setupProcessing(setup) == kResultOk, "setupProcessing");
          CHECK(component->setActive(true) == kResultOk, "setActive(true)");

          constexpr int32 kN = 64;
          float inL[kN], inR[kN], outL[kN] = {}, outR[kN] = {};
          for (int i = 0; i < kN; ++i) { inL[i] = 0.5f; inR[i] = 0.5f; }
          float* inCh[2] = {inL, inR};
          float* outCh[2] = {outL, outR};
          AudioBusBuffers inBus, outBus;
          inBus.numChannels = 2; inBus.silenceFlags = 0; inBus.channelBuffers32 = inCh;
          outBus.numChannels = 2; outBus.silenceFlags = 0; outBus.channelBuffers32 = outCh;
          ProcessData data;
          data.processMode = kRealtime;
          data.symbolicSampleSize = kSample32;
          data.numSamples = kN;
          data.numInputs = 1;
          data.numOutputs = 1;
          data.inputs = &inBus;
          data.outputs = &outBus;
          CHECK(processor->process(data) == kResultOk, "process(64 stereo frames)");
          bool modulated = false, finite = true;
          for (int i = 0; i < kN; ++i) {
            if (outL[i] != 0.5f) modulated = true;
            if (!(outL[i] == outL[i])) finite = false; // NaN check
          }
          std::printf("outL[0]=%f outL[63]=%f\n", outL[0], outL[kN - 1]);
          CHECK(finite, "processed output finite");
          CHECK(modulated, "tremolo actually modulated the signal (depth=1)");
          // Hosts flush automation even when the transport has no audio frames.
          ParameterChanges parameterChanges(2);
          int32 queueIndex = 0;
          auto* depthQueue = parameterChanges.addParameterData(1001, queueIndex);
          int32 pointIndex = 0;
          CHECK(depthQueue && depthQueue->addPoint(0, 0.0, pointIndex) == kResultOk, "construct synthetic depth automation");
          ProcessData flush;
          flush.symbolicSampleSize = kSample32;
          flush.numSamples = 0;
          flush.numInputs = 0;
          flush.numOutputs = 0;
          flush.inputParameterChanges = &parameterChanges;
          CHECK(processor->process(flush) == kResultOk, "zero-frame parameter flush");
          CHECK(controller->getParamNormalized(1001) == 0.0, "zero-frame flush changed depth");
          CHECK(processor->process(data) == kResultOk, "process after flush");
          bool passthrough = true;
          for (int i = 0; i < kN; ++i) {
            passthrough = passthrough && outL[i] == inL[i] && outR[i] == inR[i];
          }
          CHECK(passthrough, "flushed depth=0 is exact passthrough");

          // The existing two-double state format stays compatible. Bad reads
          // must leave both the controller and the audio processor unchanged.
          MemoryStream state;
          CHECK(component->getState(&state) == kResultOk && state.getSize() == 2 * sizeof(double), "two-double state saved");
          CHECK(controller->setParamNormalized(1001, 0.75) == kResultOk, "change depth before restore");
          CHECK(state.seek(0, IBStream::kIBSeekSet, nullptr) == kResultOk, "rewind state");
          CHECK(component->setState(&state) == kResultOk, "restore valid state");
          CHECK(controller->getParamNormalized(1001) == 0.0, "valid restore preserves depth");
          double partial = 12.0;
          MemoryStream truncated(&partial, sizeof(partial));
          CHECK(component->setState(&truncated) != kResultOk, "truncated state refused");
          CHECK(controller->getParamNormalized(1001) == 0.0, "truncated state preserves prior depth");
          double invalid[2] = {5.0, std::numeric_limits<double>::quiet_NaN()};
          MemoryStream malformed(invalid, sizeof(invalid));
          CHECK(component->setState(&malformed) != kResultOk, "nonfinite state refused");
          CHECK(controller->getParamNormalized(1001) == 0.0, "nonfinite state preserves prior depth");
          CHECK(controller->setParamNormalized(1001, std::numeric_limits<double>::quiet_NaN()) != kResultOk, "nonfinite automation refused");
          CHECK(controller->getParamNormalized(1001) == 0.0, "invalid automation preserves prior depth");
          outCh[0] = nullptr;
          CHECK(processor->process(data) != kResultOk, "null output channel refused without dereference");
          outCh[0] = outL;
          component->setActive(false);
          controller->release();
        }
        if (component) component->release();
        processor->release();
      }
    }
    factory->release();
  }

  if (module) FreeLibrary(module);
  std::printf(failures == 0 ? "SMOKE PASS\n" : "SMOKE FAIL (%d)\n", failures);
  return failures == 0 ? 0 : 1;
}
