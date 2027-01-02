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
#include <cmath>
#include <filesystem>
#include <fstream>
#include <chrono>
#include <csignal>
#include <algorithm>
#include <array>
#include <cerrno>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <io.h>
#else
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace se {
inline volatile std::sig_atomic_t stopped = 0;
inline void requestStop(int) { stopped = 1; }
inline void watchStop() {
  std::signal(SIGINT, requestStop);
  std::signal(SIGTERM, requestStop);
}
inline void checkpoint() {
  if (stopped) throw std::runtime_error("render cancelled");
}

struct WavData {
  uint32_t sampleRate = 0;
  std::vector<float> left;
  std::vector<float> right; // empty for mono
  bool twoChannels = false;
  bool stereo() const { return twoChannels || !right.empty(); }
};

inline void checkSize(size_t frames, unsigned channels) {
  if ((channels != 1 && channels != 2) || frames > (UINT32_MAX - 44u) / (4u * channels))
    throw std::runtime_error("WAV too large");
}
inline void checkRate(uint32_t sr) {
  if (sr < 8000 || sr > 384000) throw std::runtime_error("unsupported sample rate");
}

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

// Which file is this, whatever its name? A name alone proves nothing: someone may have put another recording there.
struct FileId {
  uint64_t disk = 0, number = 0;
  bool known = false;
  bool operator==(const FileId& o) const { return known && o.known && disk == o.disk && number == o.number; }
};
#ifdef _WIN32
inline FileId openFileId(HANDLE h) {
  BY_HANDLE_FILE_INFORMATION i{};
  if (h == INVALID_HANDLE_VALUE || !GetFileInformationByHandle(h, &i)) return {};
  return {i.dwVolumeSerialNumber, (uint64_t(i.nFileIndexHigh) << 32) | i.nFileIndexLow, true};
}
inline FileId fileId(FILE* f) { return openFileId(reinterpret_cast<HANDLE>(_get_osfhandle(_fileno(f)))); }
inline FileId fileId(const std::filesystem::path& path) {
  const HANDLE h = CreateFileW(path.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                               OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
  const FileId id = openFileId(h);
  if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
  return id;
}
#else
inline FileId fileId(FILE* f) {
  struct stat s{};
  return ::fstat(fileno(f), &s) ? FileId{} : FileId{uint64_t(s.st_dev), uint64_t(s.st_ino), true};
}
inline FileId fileId(const std::filesystem::path& path) {
  struct stat s{};
  return ::lstat(path.c_str(), &s) ? FileId{} : FileId{uint64_t(s.st_dev), uint64_t(s.st_ino), true};
}
#endif

}  // namespace detail

inline WavData readWav(const std::string& path) {
  const auto size = std::filesystem::file_size(path);
  if (size > UINT32_MAX) throw std::runtime_error("WAV too large");
  std::ifstream f(path, std::ios::binary);
  std::vector<unsigned char> buf(static_cast<size_t>(size));
  if (!f.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(size)))
    throw std::runtime_error("cannot read input: " + path);

  if (buf.size() < 12 || std::memcmp(buf.data(), "RIFF", 4) != 0 ||
      std::memcmp(buf.data() + 8, "WAVE", 4) != 0) {
    throw std::runtime_error("not a RIFF/WAVE file: " + path);
  }
  if (detail::rd32(buf.data()+4) != size-8) throw std::runtime_error("RIFF size mismatch");
  bool haveFmt = false;
  uint16_t format = 0, channels = 0, bits = 0, align = 0;
  uint32_t byteRate = 0;
  uint32_t sampleRate = 0;
  const unsigned char* data = nullptr;
  uint32_t dataSize = 0;
  size_t pos = 12;
  while (pos + 8 <= buf.size()) {
    const unsigned char* id = buf.data() + pos;
    const uint32_t chunkSize = detail::rd32(buf.data() + pos + 4);
    const size_t body = pos + 8;
    if (uint64_t(chunkSize) + (chunkSize & 1) > buf.size()-body) throw std::runtime_error("truncated WAV chunk");
    if (std::memcmp(id, "fmt ", 4) == 0) {
      if (haveFmt || chunkSize < 16) throw std::runtime_error("invalid fmt chunk");
      haveFmt = true;
      byteRate = detail::rd32(buf.data()+body+8);
      align = detail::rd16(buf.data()+body+12);
      format = detail::rd16(buf.data() + body);
      channels = detail::rd16(buf.data() + body + 2);
      sampleRate = detail::rd32(buf.data() + body + 4);
      bits = detail::rd16(buf.data() + body + 14);
    } else if (std::memcmp(id, "data", 4) == 0) {
      if (data) throw std::runtime_error("duplicate data chunk");
      data = buf.data() + body;
      dataSize = chunkSize;
    }
    pos = body + chunkSize + (chunkSize % 2);
  }
  if (pos != buf.size() || !haveFmt || data == nullptr) {
    throw std::runtime_error("missing fmt or data chunk: " + path);
  }
  if (channels < 1 || channels > 2) throw std::runtime_error("only mono/stereo supported");
  const uint32_t bytesPerSample = bits / 8;
  checkRate(sampleRate);
  if (!(format == 3 && bits == 32) && !(format == 1 && (bits == 16 || bits == 24 || bits == 32)))
    throw std::runtime_error("unsupported WAV format");
  if (align != channels * bytesPerSample || byteRate != sampleRate * align || dataSize % align)
    throw std::runtime_error("invalid WAV frame layout");
  const size_t frames = dataSize / (bytesPerSample * channels);

  WavData out;
  checkSize(frames, channels);
  out.twoChannels = channels == 2;
  out.sampleRate = sampleRate;
  out.left.resize(frames);
  if (channels == 2) out.right.resize(frames);
  for (size_t i = 0; i < frames; ++i) {
    if ((i & 4095) == 0) checkpoint();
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
      if (!std::isfinite(v)) throw std::runtime_error("nonfinite input at frame " + std::to_string(i));
      if (ch == 0) out.left[i] = static_cast<float>(v);
      else out.right[i] = static_cast<float>(v);
    }
  }
  return out;
}

// Writes 32-bit float WAV. Refuses to overwrite an existing file (fail-closed,
// same as wav.js writeWav with flag 'wx').
inline void writeWav(const std::string& path, uint32_t sampleRate,
                     const std::vector<float>& left, const std::vector<float>& right,
                     bool emptyStereo = false) {
  if (std::filesystem::exists(path)) throw std::runtime_error("refusing to overwrite existing file: " + path);
  const uint16_t channels = emptyStereo || !right.empty() ? 2 : 1;
  checkRate(sampleRate);
  checkSize(left.size(), channels);
  if (channels == 2 && left.size() != right.size()) throw std::runtime_error("unequal channels");
  const uint32_t frames = static_cast<uint32_t>(left.size());
  const uint32_t dataSize = frames * channels * 4;
  std::vector<unsigned char> buf(44 + left.size() * channels * 4, 0);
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
    if ((i & 4095) == 0) checkpoint();
    if (!std::isfinite(left[i]) || (channels == 2 && !std::isfinite(right[i])))
      throw std::runtime_error("nonfinite output at frame " + std::to_string(i));
    detail::wrfloat(buf, 44 + i * channels * 4, left[i]);
    if (channels == 2) detail::wrfloat(buf, 44 + (i * 2 + 1) * 4, right[i]);
  }
  namespace fs = std::filesystem;
  fs::path stage;
  FILE* f = nullptr;
  const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
  for (int i = 0; i < 64; ++i) {
    checkpoint();
    stage = fs::path(path).parent_path() / (".se-" + std::to_string(stamp) + "-" + std::to_string(i) + ".part");
    f = std::fopen(stage.string().c_str(), "w+bx");
    if (f || errno != EEXIST) break;
  }
  if (!f) throw std::runtime_error("cannot create staging file");
  const auto me = detail::fileId(f);
#ifndef _WIN32
  // Kept open to the end, so its number cannot go to another file. Windows never gives a number out twice.
  struct Hold { int fd; ~Hold() { if (fd >= 0) ::close(fd); } } hold{::dup(fileno(f))};
#endif
  const auto clean = [&] { if (detail::fileId(stage) == me) fs::remove(stage); };  // never someone else's file
  try {
    std::array<unsigned char,65536> block;
    for (size_t i = 0; i < buf.size(); i += block.size()) {
      checkpoint();
      const size_t n = std::min(block.size(), buf.size()-i);
      if (std::fwrite(buf.data()+i, 1, n, f) != n) throw std::runtime_error("short WAV write");
    }
    if (std::fflush(f)) throw std::runtime_error("WAV flush failed");
#ifdef _WIN32
    if (_commit(_fileno(f))) throw std::runtime_error("WAV sync failed");
#else
    if (::fsync(fileno(f))) throw std::runtime_error("WAV sync failed");
#endif
    if (std::fseek(f,0,SEEK_SET)) throw std::runtime_error("cannot verify WAV");
    for (size_t i = 0; i < buf.size(); i += block.size()) {
      checkpoint();
      const size_t n = std::min(block.size(), buf.size()-i);
      if (std::fread(block.data(),1,n,f) != n || std::memcmp(block.data(),buf.data()+i,n))
        throw std::runtime_error("WAV verification failed");
    }
    if (std::fgetc(f) != EOF || std::ferror(f)) throw std::runtime_error("incorrect staged length");
    const int status = std::fclose(f);
    f = nullptr;
    if (status) throw std::runtime_error("WAV close failed");
    checkpoint(); // Commit point. Hard linking cannot replace a concurrent destination.
    if (!(detail::fileId(stage) == me))
      throw std::runtime_error("the unfinished file was replaced by another one; nothing was saved");
    fs::create_hard_link(stage, path);
    if (!(detail::fileId(fs::path(path)) == me))
      throw std::runtime_error("another file took the place of the finished one: " + path);
  } catch (...) {
    if (f) std::fclose(f);
    clean();
    throw;
  }
  clean();
}

}  // namespace se
