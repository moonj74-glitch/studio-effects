// Test-only bridge: native-endian float32 planes in and out, diagnostics on stderr.
#include "../native/src/output_limiter.h"
#include <cstdio>
#include <cstdlib>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main(int argc, char** argv) {
  if (argc != 4) return 1;
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  const int rate = std::atoi(argv[1]), n = std::atoi(argv[2]);
  const bool stereo = std::atoi(argv[3]) == 2;
  if (n < 1 || rate < 8000 || rate > 192000) return 2;
  std::vector<float> l(n), r(stereo ? n : 0);
  for (auto* plane : {&l, &r})
    if (!plane->empty() && std::fread(plane->data(), sizeof(float), plane->size(), stdin) != plane->size()) return 3;
  auto a = l, b = r;
  const auto db = se::limitWhole(rate, l, r, stereo);
  se::OutputLimiter live(rate);
  const auto delay = live.latency();
  a.resize(n + delay);
  if (stereo) b.resize(n + delay);
  for (std::size_t i = 0; i < a.size(); i += 37)
    live.process(a.data() + i, stereo ? b.data() + i : nullptr, std::min<std::size_t>(37, a.size() - i));
  for (std::size_t i = 0; i < a.size(); ++i) {
    if (a[i] != (i < delay ? 0 : l.at(i - delay))) return 4;
    if (stereo && b[i] != (i < delay ? 0 : r.at(i - delay))) return 5;
  }
  std::fprintf(stderr, "%zu %.17g", delay, db);
  for (auto* plane : {&l, &r})
    if (!plane->empty() && std::fwrite(plane->data(), sizeof(float), plane->size(), stdout) != plane->size()) return 6;
}
