// Local offline runner for the additional shared C++ DSP cores.
#include "effect_registry.h"
#include "wav_min.h"
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>

int main(int argc,char** argv) {
  if (argc < 4) {
    std::fprintf(stderr,"usage: se-effects-standalone input.wav output.wav effect [parameter=value ...]\n");
    return 2;
  }
  try {
    const std::string input=argv[1],output=argv[2],effect=argv[3];
    if (std::filesystem::absolute(input).lexically_normal()==std::filesystem::absolute(output).lexically_normal() ||
        std::filesystem::exists(output)) {
      std::fprintf(stderr,"refusing to overwrite a recording or existing output\n");
      return 2;
    }
    auto wav=se::readWav(input);
    auto core=se::fx::makeCore(effect,wav.sampleRate);
    const auto& params=core->parameters();
    for (int arg=4;arg<argc;++arg) {
      const std::string valuePair=argv[arg];
      const auto split=valuePair.find('=');
      if (split==std::string::npos || split==0) return 2;
      const auto name=valuePair.substr(0,split);
      const auto raw=valuePair.substr(split+1);
      char* end=nullptr;
      const double value=std::strtod(raw.c_str(),&end);
      if (end==raw.c_str() || *end!='\0' || !std::isfinite(value)) return 2;
      const auto found=std::find_if(params.begin(),params.end(),[&](const auto& param){return name==param.name;});
      if(found==params.end() || !core->set(static_cast<std::size_t>(found-params.begin()),value)) {
        std::fprintf(stderr,"unknown or invalid parameter: %s\n",name.c_str());
        return 2;
      }
    }
    const std::size_t frames=wav.left.size(),tail=core->tailSamples();
    const bool stereo=wav.stereo();
    wav.left.resize(frames+tail,0);
    if(stereo) wav.right.resize(frames+tail,0);
    const auto processRange=[&](std::size_t start,std::size_t end){
      for(std::size_t pos=start;pos<end;pos+=4096) {
        const auto n=std::min<std::size_t>(4096,end-pos);
        core->process(wav.left.data()+pos,stereo?wav.right.data()+pos:nullptr,n);
      }
    };
    processRange(0,frames); processRange(frames,frames+tail);
    se::writeWav(output,wav.sampleRate,wav.left,wav.right);
    std::printf("effect=%s input=%zu output=%zu tail=%zu\n",effect.c_str(),frames,frames+tail,tail);
    return 0;
  } catch(const std::exception& e) {
    std::fprintf(stderr,"%s\n",e.what());
    return 1;
  }
}
