// Minimal RIFF/WAVE reader/writer for the native standalone harness.
// Mirrors src/wav.js EXACTLY: same supported formats (PCM 16/24/32-bit int,
// 32-bit IEEE float, mono/stereo), same sample conversion factors, same
// float32 output layout (44-byte header), and the same fail-closed rule:
// an existing output file is never overwritten.
#pragma once

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>

namespace se {

struct WavData {
  uint32_t sampleRate = 0;
  std::vector<float> left;
  std::vector<float> right; // empty for mono
  bool stereo() const { return !right.empty(); }
};

namespace detail {

inline uint16_t rd16(const unsigned char* p) {
  return static_cast<uint16_t>(p[0] | (p[1] << 8));
}
inline uint32_t rd32(const unsigned char* p) {
  return static_cast<uint32_t>(p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24));
}
inline void wr16(std::vector<unsigned char>& b, size_t at, uint16_t v) {
  b[at] = static_cast<unsigned char>(v & 0xff);
  b[at + 1] = static_cast<unsigned char>((v >> 8) & 0xff);
}
inline void wr32(std::vector<unsigned char>& b, size_t at, uint32_t v) {
  b[at] = static_cast<unsigned char>(v & 0xff);
  b[at + 1] = static_cast<unsigned char>((v >> 8) & 0xff);
  b[at + 2] = static_cast<unsigned char>((v >> 16) & 0xff);
  b[at + 3] = static_cast<unsigned char>((v >> 24) & 0xff);
}
inline void wrfloat(std::vector<unsigned char>& b, size_t at, float v) {
  uint32_t u;
  std::memcpy(&u, &v, 4);
  wr32(b, at, u);
}

}  // namespace detail

inline WavData readWav(const std::string& path) {
  FILE* f = std::fopen(path.c_str(), "rb");
  if (!f) throw std::runtime_error("cannot open input: " + path);
  std::fseek(f, 0, SEEK_END);
  const long size = std::ftell(f);
  std::fseek(f, 0, SEEK_SET);
  std::vector<unsigned char> buf(static_cast<size_t>(size));
  if (size > 0 && std::fread(buf.data(), 1, static_cast<size_t>(size), f) != static_cast<size_t>(size)) {
    std::fclose(f);
    throw std::runtime_error("cannot read input: " + path);
  }
  std::fclose(f);

  if (buf.size() < 12 || std::memcmp(buf.data(), "RIFF", 4) != 0 ||
      std::memcmp(buf.data() + 8, "WAVE", 4) != 0) {
    throw std::runtime_error("not a RIFF/WAVE file: " + path);
  }
  uint16_t format = 0, channels = 0, bits = 0;
  uint32_t sampleRate = 0;
  const unsigned char* data = nullptr;
  uint32_t dataSize = 0;
  size_t pos = 12;
  while (pos + 8 <= buf.size()) {
    const unsigned char* id = buf.data() + pos;
    const uint32_t chunkSize = detail::rd32(buf.data() + pos + 4);
    const size_t body = pos + 8;
    if (body + chunkSize > buf.size()) break;
    if (std::memcmp(id, "fmt ", 4) == 0 && chunkSize >= 16) {
      format = detail::rd16(buf.data() + body);
      channels = detail::rd16(buf.data() + body + 2);
      sampleRate = detail::rd32(buf.data() + body + 4);
      bits = detail::rd16(buf.data() + body + 14);
    } else if (std::memcmp(id, "data", 4) == 0) {
      data = buf.data() + body;
      dataSize = chunkSize;
    }
    pos = body + chunkSize + (chunkSize % 2);
  }
  if (format == 0 || data == nullptr) {
    throw std::runtime_error("missing fmt or data chunk: " + path);
  }
  if (channels < 1 || channels > 2) throw std::runtime_error("only mono/stereo supported");
  const uint32_t bytesPerSample = bits / 8;
  if (bytesPerSample == 0) throw std::runtime_error("unsupported WAV bits=" + std::to_string(bits));
  const size_t frames = dataSize / (bytesPerSample * channels);

  WavData out;
  out.sampleRate = sampleRate;
  out.left.resize(frames);
  if (channels == 2) out.right.resize(frames);
  for (size_t i = 0; i < frames; ++i) {
    for (uint16_t ch = 0; ch < channels; ++ch) {
      const size_t off = (i * channels + ch) * bytesPerSample;
      const unsigned char* p = data + off;
      double v;
      if (format == 3 && bits == 32) {
        float fv;
        std::memcpy(&fv, p, 4);
        v = fv;
      } else if (format == 1 && bits == 16) {
        v = static_cast<int16_t>(detail::rd16(p)) / 32768.0;
      } else if (format == 1 && bits == 24) {
        int32_t n = static_cast<int32_t>(p[0] | (p[1] << 8) | (p[2] << 16));
        if (n & 0x800000) n |= ~0xffffff;
        v = n / 8388608.0;
      } else if (format == 1 && bits == 32) {
        v = static_cast<int32_t>(detail::rd32(p)) / 2147483648.0;
      } else {
        throw std::runtime_error("unsupported WAV format=" + std::to_string(format) +
                                 " bits=" + std::to_string(bits));
      }
      if (ch == 0) out.left[i] = static_cast<float>(v);
      else out.right[i] = static_cast<float>(v);
    }
  }
  return out;
}

// Writes 32-bit float WAV. Refuses to overwrite an existing file (fail-closed,
// same as wav.js writeWav with flag 'wx').
inline void writeWav(const std::string& path, uint32_t sampleRate,
                     const std::vector<float>& left, const std::vector<float>& right) {
  FILE* probe = std::fopen(path.c_str(), "rb");
  if (probe) {
    std::fclose(probe);
    throw std::runtime_error("refusing to overwrite existing file: " + path);
  }
  const uint16_t channels = right.empty() ? 1 : 2;
  const uint32_t frames = static_cast<uint32_t>(left.size());
  const uint32_t dataSize = frames * channels * 4;
  std::vector<unsigned char> buf(44 + dataSize, 0);
  std::memcpy(buf.data(), "RIFF", 4);
  detail::wr32(buf, 4, 36 + dataSize);
  std::memcpy(buf.data() + 8, "WAVE", 4);
  std::memcpy(buf.data() + 12, "fmt ", 4);
  detail::wr32(buf, 16, 16);
  detail::wr16(buf, 20, 3); // IEEE float
  detail::wr16(buf, 22, channels);
  detail::wr32(buf, 24, sampleRate);
  detail::wr32(buf, 28, sampleRate * channels * 4);
  detail::wr16(buf, 32, static_cast<uint16_t>(channels * 4));
  detail::wr16(buf, 34, 32);
  std::memcpy(buf.data() + 36, "data", 4);
  detail::wr32(buf, 40, dataSize);
  for (uint32_t i = 0; i < frames; ++i) {
    detail::wrfloat(buf, 44 + i * channels * 4, left[i]);
    if (channels == 2) detail::wrfloat(buf, 44 + (i * 2 + 1) * 4, right[i]);
  }
  FILE* f = std::fopen(path.c_str(), "wb");
  if (!f) throw std::runtime_error("cannot create output: " + path);
  const size_t written = std::fwrite(buf.data(), 1, buf.size(), f);
  std::fclose(f);
  if (written != buf.size()) throw std::runtime_error("cannot write output: " + path);
}

}  // namespace se
