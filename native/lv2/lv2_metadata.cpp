#include <cstdint>
#include "lv2_registry.h"

#include <charconv>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <locale>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_set>

namespace {
namespace fs = std::filesystem;
constexpr double sampleRate = 44100.0;
// The registry has no version fields. Use one bundle-wide LV2 version.
constexpr unsigned minorVersion = 0;
constexpr unsigned microVersion = 0;
constexpr char hex[] = "0123456789ABCDEF";

bool asciiLetter(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

std::string literal(std::string_view text) {
  std::string out = "\"";
  for (unsigned char c : text) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += static_cast<char>(c);
    } else if (c < 0x20 || c == 0x7f) {
      out += "\\u00";
      out += hex[c >> 4];
      out += hex[c & 15];
    } else {
      out += static_cast<char>(c); // Registry text is UTF-8.
    }
  }
  return out + '"';
}

std::string pluginIri(const std::string& uri) {
  if (uri.rfind("https://", 0) != 0 || uri.size() == 8) {
    throw std::runtime_error("expected an absolute HTTPS plugin URI: " + uri);
  }
  for (unsigned char c : uri) {
    if (c <= 0x20 || c == 0x7f ||
        std::string_view("<>\"{}|^`\\").find(static_cast<char>(c)) != std::string_view::npos) {
      throw std::runtime_error("invalid registry plugin URI: " + uri);
    }
  }
  return '<' + uri + '>';
}

std::string binaryIri(std::string_view name) {
  if (name.empty() || name == "." || name == ".." ||
      name.find_first_of("/\\") != std::string_view::npos) {
    throw std::runtime_error("binary argument must be a filename, including its platform suffix");
  }
  std::string out = "<";
  for (unsigned char c : name) {
    if (asciiLetter(static_cast<char>(c)) || (c >= '0' && c <= '9') ||
        c == '-' || c == '.' || c == '_' || c == '~') {
      out += static_cast<char>(c);
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 15];
    }
  }
  return out + '>';
}

std::string controlSymbol(std::string_view name, std::unordered_set<std::string>& used) {
  std::string base;
  for (char c : name) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>('a' + c - 'A');
    base += (asciiLetter(c) || (c >= '0' && c <= '9') || c == '_') ? c : '_';
  }
  if (base.empty()) base = "param";
  if (base.front() >= '0' && base.front() <= '9') base.insert(base.begin(), '_');
  std::string result = base;
  for (std::size_t suffix = 2; !used.insert(result).second; ++suffix) {
    result = base + '_' + std::to_string(suffix);
  }
  return result;
}

std::string number(double value) {
  if (!std::isfinite(value)) throw std::runtime_error("nonfinite registry parameter value");
  char buffer[128];
  const auto result = std::to_chars(buffer, buffer + sizeof buffer, value);
  if (result.ec != std::errc{}) throw std::runtime_error("cannot format registry parameter value");
  std::string text(buffer, result.ptr);
  if (text.find_first_of(".eE") == std::string::npos) text += ".0";
  return text;
}

void writePorts(std::ostream& out, const se::lv2::Plugin& plugin,
                const std::vector<se::lv2::Parameter>& parameters) {
  std::unordered_set<std::string> symbols;
  const std::size_t total = plugin.controlStart() + parameters.size() + 1;
  auto endPort = [&](std::size_t index) {
    out << "  ] " << (index + 1 == total ? '.' : ';') << '\n';
  };
  auto audio = [&](std::size_t index, bool input, const char* symbol, const char* name) {
    symbols.insert(symbol);
    out << "  lv2:port [\n"
        << "    a lv2:" << (input ? "InputPort" : "OutputPort") << ", lv2:AudioPort ;\n"
        << "    lv2:index " << index << " ;\n"
        << "    lv2:symbol " << literal(symbol) << " ;\n"
        << "    lv2:name " << literal(name) << '\n';
    endPort(index);
  };
  if (plugin.stereo) {
    audio(0, true, "in_l", "Input L");
    audio(1, true, "in_r", "Input R");
    audio(2, false, "out_l", "Output L");
    audio(3, false, "out_r", "Output R");
  } else {
    audio(0, true, "in", "Input");
    audio(1, false, "out", "Output");
  }
  for (std::size_t i = 0; i < parameters.size(); ++i) {
    const auto& p = parameters[i];
    if (!(p.min <= p.initial && p.initial <= p.max)) {
      throw std::runtime_error("invalid registry parameter range: " + plugin.uri + " / " + p.name);
    }
    const std::size_t index = plugin.controlStart() + i;
    out << "  lv2:port [\n"
        << "    a lv2:InputPort, lv2:ControlPort ;\n"
        << "    lv2:index " << index << " ;\n"
        << "    lv2:symbol " << literal(controlSymbol(p.name, symbols)) << " ;\n"
        << "    lv2:name " << literal(p.name) << " ;\n"
        << "    lv2:minimum " << number(p.min) << " ;\n"
        << "    lv2:maximum " << number(p.max) << " ;\n"
        << "    lv2:default " << number(p.initial) << '\n';
    endPort(index);
  }
  // How many samples later the sound comes out: the safety limiter looks ahead.
  out << "  lv2:port [\n"
      << "    a lv2:OutputPort, lv2:ControlPort ;\n"
      << "    lv2:index " << total - 1 << " ;\n"
      << "    lv2:symbol " << literal(controlSymbol("latency", symbols)) << " ;\n"
      << "    lv2:name \"Latency\" ;\n"
      << "    lv2:designation lv2:latency ;\n"
      << "    lv2:portProperty lv2:reportsLatency, lv2:integer\n";
  endPort(total - 1);
}

void writeMetadata(const fs::path& bundle, const std::string& binary) {
  if (!fs::is_directory(bundle)) throw std::runtime_error("bundle directory does not exist");
  const auto& registry = se::lv2::plugins();
  if (registry.size() != 30) throw std::runtime_error("expected 30 registry variants");
  std::ofstream manifest, details;
  manifest.exceptions(std::ios::failbit | std::ios::badbit);
  details.exceptions(std::ios::failbit | std::ios::badbit);
  manifest.imbue(std::locale::classic());
  details.imbue(std::locale::classic());
  manifest.open(bundle / "manifest.ttl", std::ios::binary | std::ios::trunc);
  details.open(bundle / "plugins.ttl", std::ios::binary | std::ios::trunc);
  manifest << "@prefix lv2: <http://lv2plug.in/ns/lv2core#> .\n"
           << "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n";
  details << "@prefix lv2: <http://lv2plug.in/ns/lv2core#> .\n"
          << "@prefix doap: <http://usefulinc.com/ns/doap#> .\n";
  std::unordered_set<std::string> uris;
  for (const auto& plugin : registry) {
    if (!uris.insert(plugin.uri).second) throw std::runtime_error("duplicate URI: " + plugin.uri);
    const auto iri = pluginIri(plugin.uri);
    const auto core = se::lv2::makePluginCore(plugin, sampleRate);
    manifest << '\n' << iri << " a lv2:Plugin ;\n"
             << "  lv2:binary " << binary << " ;\n"
             << "  rdfs:seeAlso <plugins.ttl> .\n";
    details << '\n' << iri << " a lv2:Plugin ;\n"
            << "  doap:name " << literal(plugin.title) << " ;\n"
            << "  lv2:minorVersion " << minorVersion << " ;\n"
            << "  lv2:microVersion " << microVersion << " ;\n";
    writePorts(details, plugin, core->parameters());
  }
  details.close();
  manifest.close();
}
} // namespace

int main(int argc, char** argv) {
  if (argc != 3) {
    std::cerr << "usage: lv2_metadata BUNDLE_DIRECTORY PLATFORM_BINARY_FILENAME\n";
    return 2;
  }
  try {
    writeMetadata(fs::u8path(argv[1]), binaryIri(argv[2]));
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "lv2_metadata: " << e.what() << '\n';
    return 1;
  }
}
