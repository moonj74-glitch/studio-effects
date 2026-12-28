#include "wav_min.h"
#include <iostream>
int main() {
  for (unsigned ch : {1,2}) {
    const size_t limit = (uint64_t(0xffffffff)-44)/(ch*4);
    se::checkSize(limit,ch);
    try { se::checkSize(limit+1,ch); return 1; }
    catch(const std::runtime_error&) {}
  }
  std::cout << "native size boundaries: 2 passed\n";
}
