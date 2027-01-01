#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#include <lv2/core/lv2.h>
#include <cstdint>
#include "lv2_registry.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <locale>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace {
namespace fs = std::filesystem;
constexpr double metadataSampleRate = 44100.0;
constexpr uint32_t variantCount = 30;
constexpr uint32_t maxFrames = 513;
constexpr float canary = 123456.0f;
using DescriptorFn = const LV2_Descriptor* (*)(uint32_t);
using Audio = std::array<float, maxFrames + 2>; // One leading guard; trailing guards start at n+1.

void check(bool ok, const std::string& message) {
  if (!ok) throw std::runtime_error(message);
}

class Library {
 public:
  explicit Library(const fs::path& path) {
#if defined(_WIN32)
    handle_ = LoadLibraryW(path.c_str());
    if (!handle_) throw std::runtime_error("LoadLibraryW failed: " + std::to_string(GetLastError()));
#else
    handle_ = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
    if (!handle_) {
      const char* error = dlerror();
      throw std::runtime_error(error ? error : "dlopen failed");
    }
#endif
  }
  ~Library() {
#if defined(_WIN32)
    FreeLibrary(handle_);
#else
    dlclose(handle_);
#endif
  }
  Library(const Library&) = delete;
  Library& operator=(const Library&) = delete;

  DescriptorFn accessor() const {
#if defined(_WIN32)
    const auto address = GetProcAddress(handle_, "lv2_descriptor");
    if (!address) throw std::runtime_error("GetProcAddress(lv2_descriptor) failed: " + std::to_string(GetLastError()));
#else
    (void)dlerror();
    const auto address = dlsym(handle_, "lv2_descriptor");
    if (const char* error = dlerror()) throw std::runtime_error(error);
#endif
    check(address != nullptr, "missing lv2_descriptor");
    return reinterpret_cast<DescriptorFn>(address);
  }

 private:
#if defined(_WIN32)
  HMODULE handle_ = nullptr;
#else
  void* handle_ = nullptr;
#endif
};

class Instance {
 public:
  Instance(const LV2_Descriptor& descriptor, const std::string& bundle, double sampleRate) : d_(descriptor) {
    const LV2_Feature* const features[] = {nullptr};
    h_ = d_.instantiate(&d_, sampleRate, bundle.c_str(), features);
    check(h_ != nullptr, "instantiate returned null");
  }
  ~Instance() {
    stop();
    d_.cleanup(h_);
  }
  Instance(const Instance&) = delete;
  Instance& operator=(const Instance&) = delete;

  void start() {
    if (d_.activate) d_.activate(h_);
    active_ = true;
  }
  void stop() {
    if (active_ && d_.deactivate) d_.deactivate(h_);
    active_ = false;
  }
  void connect(uint32_t port, float* data) { d_.connect_port(h_, port, data); }
  void run(uint32_t n) { d_.run(h_, n); }

 private:
  const LV2_Descriptor& d_;
  LV2_Handle h_ = nullptr;
  bool active_ = false;
};

constexpr char hex[] = "0123456789ABCDEF";

std::string literal(std::string_view s) {
  std::string result = "\"";
  for (unsigned char c : s) {
    if (c == '"' || c == '\\') {
      result += '\\';
      result += static_cast<char>(c);
    } else if (c < 32 || c == 127) {
      result += "\\u00";
      result += hex[c / 16];
      result += hex[c % 16];
    } else {
      result += static_cast<char>(c);
    }
  }
  return result + '"';
}

std::string binaryIri(std::string_view filename) {
  check(!filename.empty() && filename != "." && filename != ".." &&
        filename.find_first_of("/\\") == std::string_view::npos, "invalid binary filename");
  std::string result = "<";
  for (unsigned char c : filename) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
        (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_' || c == '~') {
      result += static_cast<char>(c);
    } else {
      result += '%';
      result += hex[c / 16];
      result += hex[c % 16];
    }
  }
  return result + '>';
}

std::string controlSymbol(std::string_view name, std::unordered_set<std::string>& used) {
  std::string base;
  for (unsigned char c : name) {
    if (c >= 'A' && c <= 'Z') c = static_cast<unsigned char>(c - 'A' + 'a');
    base += ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_')
        ? static_cast<char>(c) : '_';
  }
  if (base.empty()) base = "param";
  if (base[0] >= '0' && base[0] <= '9') base = '_' + base;
  if (used.insert(base).second) return base;
  for (std::size_t n = 2;; ++n) {
    auto candidate = base + '_' + std::to_string(n);
    if (used.insert(candidate).second) return candidate;
  }
}

// Deliberately checks the generator's line structure, not arbitrary Turtle.
class Lines {
 public:
  explicit Lines(const fs::path& path) : file_(path, std::ios::binary), name_(path.filename().u8string()) {
    check(file_.is_open(), "cannot open " + path.u8string());
  }
  void expect(const std::string& expected) {
    const auto found = next();
    check(found == expected, location() + "expected `" + expected + "`, got `" + found + "`");
  }
  void number(const std::string& prefix, double expected, const std::string& suffix) {
    const auto line = next();
    check(line.size() > prefix.size() + suffix.size() &&
          line.compare(0, prefix.size(), prefix) == 0 &&
          line.compare(line.size() - suffix.size(), suffix.size(), suffix) == 0,
          location() + "invalid numeric property: " + line);
    const auto token = line.substr(prefix.size(), line.size() - prefix.size() - suffix.size());
    check(token.find_first_not_of("0123456789+-.eE") == std::string::npos,
          location() + "invalid numeric token: " + token);
    std::istringstream input(token);
    input.imbue(std::locale::classic());
    double actual = 0;
    check((input >> std::noskipws >> actual) && input.eof() && std::isfinite(actual) &&
          actual == expected, location() + "wrong or invalid numeric value: " + token);
  }
  void end() {
    std::string extra;
    check(!std::getline(file_, extra) && file_.eof() && !file_.bad(),
          name_ + ": unexpected trailing data or read error");
  }

 private:
  std::string location() const { return name_ + ':' + std::to_string(line_) + ": "; }
  std::string next() {
    ++line_;
    std::string s;
    check(static_cast<bool>(std::getline(file_, s)), location() + "missing line or read error");
    if (!s.empty() && s.back() == '\r') s.pop_back();
    return s;
  }
  std::ifstream file_;
  std::string name_;
  std::size_t line_ = 0;
};

void verifyMetadata(const fs::path& bundle, const fs::path& binary) {
  Lines manifest(bundle / "manifest.ttl");
  Lines details(bundle / "plugins.ttl");
  const auto declaredBinary = binaryIri(binary.filename().u8string());
  const std::string prefix = "@prefix lv2: <http://lv2plug.in/ns/lv2core#> .";
  manifest.expect(prefix);
  manifest.expect("@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .");
  details.expect(prefix);
  details.expect("@prefix doap: <http://usefulinc.com/ns/doap#> .");
  for (const auto& plugin : se::lv2::plugins()) {
    const auto head = '<' + plugin.uri + "> a lv2:Plugin ;";
    manifest.expect("");
    manifest.expect(head);
    manifest.expect("  lv2:binary " + declaredBinary + " ;");
    manifest.expect("  rdfs:seeAlso <plugins.ttl> .");
    details.expect("");
    details.expect(head);
    details.expect("  doap:name " + literal(plugin.title) + " ;");
    details.expect("  lv2:minorVersion 0 ;");
    details.expect("  lv2:microVersion 0 ;");
    const auto core = se::lv2::makePluginCore(plugin, metadataSampleRate);
    const auto& parameters = core->parameters();
    const auto total = plugin.controlStart() + parameters.size() + 1;
    const unsigned channels = plugin.stereo ? 2 : 1;
    std::unordered_set<std::string> symbols;
    for (std::size_t i = 0; i + 1 < total; ++i) {
      const bool audio = i < plugin.controlStart();
      const bool input = !audio || i < channels;
      const auto* direction = input ? "InputPort" : "OutputPort";
      details.expect("  lv2:port [");
      details.expect(std::string("    a lv2:") + direction +
                     (audio ? ", lv2:AudioPort ;" : ", lv2:ControlPort ;"));
      details.expect("    lv2:index " + std::to_string(i) + " ;");
      if (audio) {
        std::string symbol = input ? "in" : "out";
        std::string name = input ? "Input" : "Output";
        if (plugin.stereo) {
          symbol += i % 2 == 0 ? "_l" : "_r";
          name += i % 2 == 0 ? " L" : " R";
        }
        check(symbols.insert(symbol).second, "duplicate audio symbol");
        details.expect("    lv2:symbol " + literal(symbol) + " ;");
        details.expect("    lv2:name " + literal(name));
      } else {
        const auto& p = parameters[i - plugin.controlStart()];
        details.expect("    lv2:symbol " + literal(controlSymbol(p.name, symbols)) + " ;");
        details.expect("    lv2:name " + literal(p.name) + " ;");
        details.number("    lv2:minimum ", p.min, " ;");
        details.number("    lv2:maximum ", p.max, " ;");
        details.number("    lv2:default ", p.initial, "");
      }
      details.expect("  ] ;");
    }
    details.expect("  lv2:port [");
    details.expect("    a lv2:OutputPort, lv2:ControlPort ;");
    details.expect("    lv2:index " + std::to_string(total - 1) + " ;");
    details.expect("    lv2:symbol " + literal(controlSymbol("latency", symbols)) + " ;");
    details.expect("    lv2:name \"Latency\" ;");
    details.expect("    lv2:designation lv2:latency ;");
    details.expect("    lv2:portProperty lv2:reportsLatency, lv2:integer");
    details.expect("  ] .");
  }
  manifest.end();
  details.end();
}

void guard(const Audio& buffer, uint32_t n, const std::string& label) {
  check(buffer.front() == canary &&
        std::all_of(buffer.begin() + n + 1, buffer.end(), [](float x) { return x == canary; }),
        label + ": audio buffer guard overwritten");
}

float signal(std::size_t t, bool right) {
  const double x = static_cast<double>(t);
  const double tone = right ? 0.23 * std::cos(0.113 * x) - 0.09 * std::sin(0.031 * x)
                            : 0.31 * std::sin(0.071 * x) + 0.11 * std::cos(0.179 * x);
  return static_cast<float>(tone + (t % 127 == 0 ? (right ? -0.37 : 0.42) : 0.0));
}

void compare(const Audio& got, const Audio& expected, uint32_t n, const std::string& label) {
  guard(got, n, label);
  for (uint32_t j = 1; j <= n; ++j) {
    const double a = got[j], b = expected[j];
    if (!std::isfinite(a) || !std::isfinite(b) ||
        std::abs(a - b) > 2e-6 + 2e-5 * std::abs(b)) {
      throw std::runtime_error(label + ": frame " + std::to_string(j - 1) +
                               " got " + std::to_string(a) + ", expected " + std::to_string(b));
    }
  }
}

void exercise(const se::lv2::Plugin& plugin, const LV2_Descriptor& descriptor,
              const std::string& bundlePath, double sampleRate) {
  check(descriptor.instantiate && descriptor.connect_port && descriptor.run && descriptor.cleanup,
        "missing mandatory LV2 callback");
  check(descriptor.activate != nullptr, "missing activation callback for reset check");
  if (descriptor.extension_data) {
    check(!descriptor.extension_data("urn:se:lv2:smoke:unknown-extension"),
          "unknown extension returned non-null data");
  }

  auto reference = se::lv2::makePluginCore(plugin, sampleRate);
  const auto& parameters = reference->parameters();
  std::vector<float> controls(parameters.size());
  Audio inL{}, inR{}, outL{}, outR{}, refL{}, refR{};
  Instance instance(descriptor, bundlePath, sampleRate);
  const uint32_t leftOut = plugin.stereo ? 2 : 1;
  const auto controlPort = [&](std::size_t i) {
    return plugin.controlStart() + static_cast<uint32_t>(i);
  };
  for (std::size_t i = 0; i < parameters.size(); ++i) {
    controls[i] = static_cast<float>(parameters[i].initial);
    instance.connect(controlPort(i), &controls[i]);
  }
  auto connectAudio = [&](bool inPlace) {
    instance.connect(0, inL.data() + 1);
    instance.connect(leftOut, (inPlace ? inL : outL).data() + 1);
    if (plugin.stereo) {
      instance.connect(1, inR.data() + 1);
      instance.connect(3, (inPlace ? inR : outR).data() + 1);
    }
  };
  float latency = -1;
  instance.connect(controlPort(parameters.size()), &latency);
  connectAudio(false);
  instance.start();
  reference->reset();
  std::size_t position = 0;
  auto prepare = [&](uint32_t n) {
    inL.fill(canary);
    inR.fill(canary);
    outL.fill(canary);
    outR.fill(canary);
    for (uint32_t j = 0; j < n; ++j) {
      inL[j + 1] = signal(position + j, false);
      if (plugin.stereo) inR[j + 1] = signal(position + j, true);
    }
  };

  // The wrapper contract exercised here uses registry defaults for nonfinite
  // or disconnected controls, and passes a null right channel to mono cores.
  auto block = [&](uint32_t n, bool inPlace, const std::string& label,
                   std::size_t absentControl) {
    prepare(n);
    refL = inL;
    refR = inR;
    connectAudio(inPlace);
    instance.run(n);
    if (n != 0) {
      for (std::size_t i = 0; i < parameters.size(); ++i) {
        const double value = i != absentControl && std::isfinite(controls[i])
            ? static_cast<double>(controls[i]) : parameters[i].initial;
        check(reference->set(i, value), "direct core rejected reference control");
      }
      reference->process(refL.data() + 1, plugin.stereo ? refR.data() + 1 : nullptr, n);
    }
    compare(inPlace ? inL : outL, refL, n, label + " left");
    if (plugin.stereo) compare(inPlace ? inR : outR, refR, n, label + " right");
    if (!inPlace) {
      guard(inL, n, label + " input left");
      guard(inR, plugin.stereo ? n : 0, label + " input right");
      for (uint32_t j = 0; j < n; ++j) {
        check(inL[j + 1] == signal(position + j, false) &&
              (!plugin.stereo || inR[j + 1] == signal(position + j, true)),
              label + ": out-of-place run modified input");
      }
    }
    position += n;
  };

  const auto allConnected = parameters.size();
  block(0, false, "zero frames", allConnected);
  block(1, false, "one frame", allConnected);
  block(257, false, "default controls", allConnected);
  check(latency == static_cast<float>(reference->latencySamples()), "limiter delay not reported");
  check(plugin.key == "tremolo" ? latency == 0 : latency > 0, "unexpected delay");
  for (unsigned pass = 0; pass < 2; ++pass) {
    for (std::size_t i = 0; i < parameters.size(); ++i) {
      const auto& p = parameters[i];
      const double fraction = (i + pass) % 2 == 0 ? 0.19 : 0.81;
      controls[i] = static_cast<float>(p.min + (p.max - p.min) * fraction);
    }
    block(0, true, "zero frames with changed controls", allConnected);
    for (unsigned j = 0; j < 32; ++j) {
      block(j % 2 == 0 ? 513 : 127, j % 3 != 0,
            "changed controls pass " + std::to_string(pass) + " block " + std::to_string(j),
            allConnected);
    }
  }

  const auto finiteControls = controls;
  const float badValues[] = {std::numeric_limits<float>::quiet_NaN(),
                             std::numeric_limits<float>::infinity(),
                             -std::numeric_limits<float>::infinity()};
  for (std::size_t pass = 0; pass < 3; ++pass) {
    // Restore non-default finite values before each fallback check so a
    // wrapper that simply retains the last value does not pass by accident.
    std::copy(finiteControls.begin(), finiteControls.end(), controls.begin());
    block(31, false, "finite controls before fallback", allConnected);
    for (std::size_t i = 0; i < controls.size(); ++i) controls[i] = badValues[(pass + i) % 3];
    block(257, pass % 2 == 0, "nonfinite fallback pass " + std::to_string(pass), allConnected);
  }
  std::copy(finiteControls.begin(), finiteControls.end(), controls.begin());
  block(129, false, "finite control recovery", allConnected);
  if (!parameters.empty()) {
    instance.connect(controlPort(0), nullptr);
    block(257, false, "disconnected control", 0);
    instance.connect(controlPort(0), &controls[0]);
  }

  auto resetAndCheck = [&](const std::string& label) {
    instance.stop();
    connectAudio(false);
    instance.start();
    reference->reset();
    position = 0;
    block(513, false, label, allConnected);
    block(127, true, label + " in-place continuation", allConnected);
  };
  resetAndCheck("reactivation reset");

  // Missing audio has no asserted sample semantics. Check guards and verify
  // that ordinary processing still works after reconnecting and resetting.
  for (uint32_t p = 0; p < plugin.controlStart(); ++p) {
    constexpr uint32_t n = 17;
    prepare(n);
    connectAudio(false);
    instance.connect(p, nullptr);
    instance.run(n);
    guard(inL, n, "null audio port input L");
    guard(outL, n, "null audio port output L");
    guard(inR, plugin.stereo ? n : 0, "null audio port input R");
    guard(outR, plugin.stereo ? n : 0, "null audio port output R");
  }
  for (uint32_t p = 0; p < plugin.controlStart(); ++p) instance.connect(p, nullptr);
  instance.run(0);
  instance.run(17);
  resetAndCheck("recovery after null audio");
}

void smoke(const fs::path& binary, const fs::path& bundle) {
  check(fs::is_directory(bundle), "bundle directory does not exist");
  const auto& registry = se::lv2::plugins();
  check(registry.size() == variantCount, "expected exactly 30 registry variants");
  verifyMetadata(bundle, binary);

  const Library library(binary);
  const auto get = library.accessor();
  std::array<const LV2_Descriptor*, variantCount> descriptors{};
  std::unordered_set<std::string> uris;
  for (uint32_t i = 0; i < variantCount; ++i) {
    const auto* d = get(i);
    check(d && d->URI && *d->URI, "missing descriptor or URI at index " + std::to_string(i));
    const std::string uri(d->URI);
    check(uris.insert(uri).second, "duplicate descriptor URI: " + uri);
    check(uri == registry[i].uri, "descriptor URI does not match registry at index " + std::to_string(i));
    descriptors[i] = d;
  }
  for (uint32_t i : {variantCount, variantCount + 1, std::numeric_limits<uint32_t>::max()}) {
    check(get(i) == nullptr, "out-of-range descriptor index accepted: " + std::to_string(i));
  }
  const auto bundlePath = (bundle / fs::path{}).make_preferred().u8string();
  for (uint32_t i = variantCount; i-- > 0;) {
    const auto* again = get(i);
    check(again && again->URI && registry[i].uri == again->URI &&
          descriptors[i]->URI && registry[i].uri == descriptors[i]->URI,
          "unstable descriptor URI at index " + std::to_string(i));
    try {
      for (const double sampleRate : {44100.0, 48000.0, 96000.0}) {
        exercise(registry[i], *descriptors[i], bundlePath, sampleRate);
      }
    } catch (const std::exception& e) {
      throw std::runtime_error(registry[i].uri + ": " + e.what());
    }
  }
  check(get(variantCount) == nullptr, "descriptor enumeration changed after cleanup");
}
} // namespace

int main(int argc, char** argv) {
  if (argc != 3) {
    std::cerr << "usage: lv2_smoke BINARY_PATH BUNDLE_DIRECTORY\n";
    return 2;
  }
  try {
    smoke(fs::absolute(fs::u8path(argv[1])), fs::absolute(fs::u8path(argv[2])));
    std::cout << "LV2 smoke passed: 30 descriptors, bundle metadata, and 90 effect/rate DSP exercises at 44100, 48000, and 96000 Hz\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "lv2_smoke: " << e.what() << '\n';
    return 1;
  }
}
