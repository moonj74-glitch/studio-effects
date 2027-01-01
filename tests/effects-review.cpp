// No host. Link with native/vst3/tremolo_effect.cpp and the SDK sources in
// native/vst3/CMakeLists.txt (omit main/ and entry points; add hosting/parameterchanges.cpp).
// Use -DRELEASE -std=c++17 and the VST3 SDK root as an include directory.
#include "../native/vst3/tremolo_effect.h"
#include "../native/vst3/additional_effect.h"
#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include <cstdio>
#include <stdexcept>

using namespace Steinberg;
using namespace Steinberg::Vst;
using namespace se::fx;

void ok(tresult r) {
  if (r != kResultOk) throw std::runtime_error("SDK call failed");
}

void point(ParameterChanges& changes, ParamID id, int32 offset, double value) {
  int32 i = 0;
  auto* q = changes.addParameterData(id, i);
  ok(q->addPoint(offset, value, i));
}

// Two successive edits while playback is stopped, then save and reopen.
bool saved_echo_time() {
  AdditionalEffect delay(EffectId::Delay), restored(EffectId::Delay);
  ok(delay.initialize(nullptr));
  ok(restored.initialize(nullptr));
  for (double value : {0.25, 0.75}) {
    ParameterChanges changes(1);
    point(changes, 1000, 0, value);
    ProcessData data{};
    data.inputParameterChanges = &changes;
    ok(delay.process(data));
  }
  MemoryStream state;
  ok(delay.getState(&state));
  ok(state.seek(0, IBStream::kIBSeekSet, nullptr));
  ok(restored.setState(&state));
  double actual = restored.getParamNormalized(1000);
  std::printf("echo time: saved %.2f ms, expected 1500.25 ms\n", 1 + 1999 * actual);
  ok(restored.terminate());
  ok(delay.terminate());
  return std::abs(actual - 0.75) < 1e-9;
}

// A short hit before the depth change must remain dry, as in a split render.
bool tremolo_offset() {
  se::SeTremoloEffect fx;
  ok(fx.initialize(nullptr));
  ProcessSetup setup{kRealtime, kSample32, 1024, 44100};
  ok(fx.setupProcessing(setup));
  ok(fx.setActive(true));
  ok(fx.setParamNormalized(se::kParamDepth, 0));
  ParameterChanges changes(1);
  point(changes, se::kParamDepth, 0, 0);
  point(changes, se::kParamDepth, 999, 0);
  point(changes, se::kParamDepth, 1000, 1);
  float hit[1024]{};
  hit[0] = 0.5f;
  float other[1024]{};
  float* channels[] = {hit, other};
  AudioBusBuffers bus{};
  bus.numChannels = 2;
  bus.channelBuffers32 = channels;
  ProcessData data{};
  data.numSamples = 1024;
  data.numInputs = data.numOutputs = 1;
  data.inputs = data.outputs = &bus;
  data.inputParameterChanges = &changes;
  ok(fx.process(data));
  ok(fx.setActive(false));
  ok(fx.terminate());
  std::printf("first hit: %.6f, expected 0.5\n", hit[0]);
  return hit[0] == .5f;
}

int main() {
  int failed = 0;
  for (auto test : {saved_echo_time, tremolo_offset}) {
    bool pass = test();
    std::printf("%s %s\n", pass ? "PASS" : "FAIL",
                test == saved_echo_time ? "saved_echo_time" : "tremolo_offset");
    failed += !pass;
  }
  return failed ? 1 : 0;
}
