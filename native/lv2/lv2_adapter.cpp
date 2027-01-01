// native/lv2/lv2_adapter.cpp
#include <lv2/core/lv2.h>

#include "lv2_registry.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <new>
#include <vector>

namespace {

using se::lv2::Plugin;
using se::fx::Core;

constexpr std::size_t kChunkFrames = 256;
constexpr uint32_t kMaxControls = 64;

struct Instance {
  const Plugin* plugin = nullptr;
  std::unique_ptr<Core> core;
  uint32_t controlCount = 0;
  uint32_t controlStart = 0;
  bool stereo = false;

  const float* inL = nullptr;
  const float* inR = nullptr;
  float* outL = nullptr;
  float* outR = nullptr;
  float* latency = nullptr;
  std::array<const float*, kMaxControls> controls{};
  std::array<double, kMaxControls> lastControls{};
  std::array<bool, kMaxControls> controlValid{};

  // Fixed scratch buffers, allocated with the instance (never in run).
  std::array<float, kChunkFrames> scratchL{};
  std::array<float, kChunkFrames> scratchR{};
};

// Descriptor table: built once, stable addresses for the library lifetime.
struct DescriptorTable {
  std::vector<LV2_Descriptor> descriptors;
  DescriptorTable();
};

LV2_Handle instantiate(const LV2_Descriptor* descriptor, double sampleRate,
                       const char* /*bundlePath*/,
                       const LV2_Feature* const* /*features*/);
void connectPort(LV2_Handle handle, uint32_t port, void* data);
void activate(LV2_Handle handle);
void run(LV2_Handle handle, uint32_t sampleCount);
void deactivate(LV2_Handle handle);
void cleanup(LV2_Handle handle);
const void* extensionData(const char* uri);

const std::vector<Plugin>& registry() { return se::lv2::plugins(); }

const Plugin* pluginForDescriptor(const LV2_Descriptor* descriptor) {
  if (descriptor == nullptr || descriptor->URI == nullptr) return nullptr;
  for (const auto& p : registry()) {
    // Match the stable URI, including equivalent descriptors supplied by hosts.
    if (p.uri == descriptor->URI) return &p;
  }
  return nullptr;
}

DescriptorTable::DescriptorTable() {
  const auto& list = registry();
  descriptors.reserve(list.size());
  for (const auto& p : list) {
    LV2_Descriptor d{};
    d.URI = p.uri.c_str();
    d.instantiate = instantiate;
    d.connect_port = connectPort;
    d.activate = activate;
    d.run = run;
    d.deactivate = deactivate;
    d.cleanup = cleanup;
    d.extension_data = extensionData;
    descriptors.push_back(d);
  }
}

const DescriptorTable& table() {
  static const DescriptorTable instance;
  return instance;
}

void applyControls(Instance& inst) {
  for (uint32_t i = 0; i < inst.controlCount; ++i) {
    const float* port = inst.controls[i];
    const double value = port != nullptr && std::isfinite(*port)
        ? static_cast<double>(*port) : inst.core->parameters()[i].initial;
    if (inst.controlValid[i] && inst.lastControls[i] == value) continue;
    if (inst.core->set(i, value)) {
      inst.lastControls[i] = value;
      inst.controlValid[i] = true;
    }
  }
}

LV2_Handle instantiate(const LV2_Descriptor* descriptor, double sampleRate,
                       const char* /*bundlePath*/,
                       const LV2_Feature* const* /*features*/) {
  try {
    const Plugin* plugin = pluginForDescriptor(descriptor);
    if (plugin == nullptr) return nullptr;

    std::unique_ptr<Instance> inst(new Instance());
    inst->plugin = plugin;
    inst->stereo = plugin->stereo;
    inst->controlStart = plugin->controlStart();
    inst->core = se::lv2::makePluginCore(*plugin, sampleRate);
    if (!inst->core) return nullptr;

    const std::size_t count = inst->core->parameters().size();
    if (count > kMaxControls) return nullptr;
    inst->controlCount = static_cast<uint32_t>(count);
    inst->core->reset();
    return static_cast<LV2_Handle>(inst.release());
  } catch (...) {
    return nullptr;
  }
}

void connectPort(LV2_Handle handle, uint32_t port, void* data) {
  auto* inst = static_cast<Instance*>(handle);
  if (inst == nullptr) return;

  if (inst->stereo) {
    switch (port) {
      case 0: inst->inL = static_cast<const float*>(data); return;
      case 1: inst->inR = static_cast<const float*>(data); return;
      case 2: inst->outL = static_cast<float*>(data); return;
      case 3: inst->outR = static_cast<float*>(data); return;
      default: break;
    }
  } else {
    switch (port) {
      case 0: inst->inL = static_cast<const float*>(data); return;
      case 1: inst->outL = static_cast<float*>(data); return;
      default: break;
    }
  }

  if (port >= inst->controlStart) {
    const uint32_t idx = port - inst->controlStart;
    if (idx < inst->controlCount) {
      inst->controls[idx] = static_cast<const float*>(data);
      inst->controlValid[idx] = false;
    } else if (idx == inst->controlCount) {
      inst->latency = static_cast<float*>(data);
    }
  }
}

void activate(LV2_Handle handle) {
  auto* inst = static_cast<Instance*>(handle);
  if (inst == nullptr || !inst->core) return;
  inst->core->reset();
  inst->controlValid.fill(false);
  applyControls(*inst);
}

void run(LV2_Handle handle, uint32_t sampleCount) {
  auto* inst = static_cast<Instance*>(handle);
  if (inst == nullptr || !inst->core) return;

  applyControls(*inst);
  if (inst->latency != nullptr) *inst->latency = static_cast<float>(inst->core->latencySamples());
  if (sampleCount == 0) return;

  // Required output buffers must be present; otherwise nothing safe to do.
  if (inst->outL == nullptr) return;
  if (inst->stereo && inst->outR == nullptr) return;

  const bool haveInL = inst->inL != nullptr;
  const bool haveInR = inst->inR != nullptr;

  uint32_t done = 0;
  while (done < sampleCount) {
    const std::size_t n =
        std::min<std::size_t>(kChunkFrames, sampleCount - done);

    // Copy inputs into scratch first so in-place aliases are safe.
    if (haveInL) {
      for (std::size_t i = 0; i < n; ++i) {
        const float v = inst->inL[done + i];
        inst->scratchL[i] = std::isfinite(v) ? v : 0.0f;
      }
    } else {
      std::fill_n(inst->scratchL.begin(), n, 0.0f);
    }

    if (inst->stereo) {
      if (haveInR) {
        for (std::size_t i = 0; i < n; ++i) {
          const float v = inst->inR[done + i];
          inst->scratchR[i] = std::isfinite(v) ? v : 0.0f;
        }
      } else {
        // Missing right input: mirror left so processing stays coherent.
        std::copy_n(inst->scratchL.begin(), n, inst->scratchR.begin());
      }
      inst->core->process(inst->scratchL.data(), inst->scratchR.data(), n);
    } else {
      inst->core->process(inst->scratchL.data(), nullptr, n);
    }

    for (std::size_t i = 0; i < n; ++i) {
      const float v = inst->scratchL[i];
      inst->outL[done + i] = std::isfinite(v) ? v : 0.0f;
    }
    if (inst->stereo) {
      for (std::size_t i = 0; i < n; ++i) {
        const float v = inst->scratchR[i];
        inst->outR[done + i] = std::isfinite(v) ? v : 0.0f;
      }
    }

    done += static_cast<uint32_t>(n);
  }
}

void deactivate(LV2_Handle handle) {
  auto* inst = static_cast<Instance*>(handle);
  if (inst == nullptr || !inst->core) return;
  inst->core->reset();
}

void cleanup(LV2_Handle handle) {
  delete static_cast<Instance*>(handle);
}

const void* extensionData(const char* /*uri*/) { return nullptr; }

}  // namespace

extern "C" {

LV2_SYMBOL_EXPORT
const LV2_Descriptor* lv2_descriptor(uint32_t index) {
  try {
    const auto& t = table();
    if (index >= t.descriptors.size()) return nullptr;
    return &t.descriptors[index];
  } catch (...) {
    return nullptr;
  }
}

}  // extern "C"
