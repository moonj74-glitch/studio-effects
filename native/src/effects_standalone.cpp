// Local offline runner for the additional shared C++ DSP cores.
#include "effect_registry.h"
#include "offline_report.h"
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>

int main(int argc,char** argv) {
  se::watchStop();
  if (argc < 4) {
    std::fprintf(stderr,"usage: se-effects-standalone input.wav output.wav effect [parameter=value ...] [safety=off]\n");
    return 2;
  }
  try {
    const std::string input=argv[1],output=argv[2],effect=argv[3];
    if (std::filesystem::absolute(input).lexically_normal()==std::filesystem::absolute(output).lexically_normal()) {
      std::fprintf(stderr,"refusing to overwrite a recording or existing output\n");
      return 2;
    }
    std::string title;
    for (const auto& item : se::fx::catalog) if (effect == item.key) title = std::string(item.title).substr(3);
    if (title.empty()) return 2;
    if (effect=="eq") title="Parametric EQ";
    if (effect=="drive") title="Overdrive";
    if (effect=="gate") title="Noise Gate";
    if (std::filesystem::exists(output)) return 1;
    auto wav=se::readWav(input);
    const double inPeak = se::samplePeak(wav);
    se::Settings applied,cutoffs;
    bool safety=true;
    auto core=se::fx::makeCore(effect,wav.sampleRate);
    const auto& params=core->parameters();
    for (int arg=4;arg<argc;++arg) {
      const std::string valuePair=argv[arg];
      if (se::safetyArgument(valuePair,safety)) continue;
      const auto split=valuePair.find('=');
      if (split==std::string::npos || split==0) return 2;
      const auto name=valuePair.substr(0,split);
      const auto raw=valuePair.substr(split+1);
      double value;
      if (!se::parseSetting(raw,value)) return 2;
      const auto found=std::find_if(params.begin(),params.end(),[&](const auto& param){return name==param.name;});
      if(found==params.end() || !core->set(static_cast<std::size_t>(found-params.begin()),value)) {
        std::fprintf(stderr,"unknown or invalid parameter: %s\n",name.c_str());
        return 1;
      }
      applied[name] = core->get(static_cast<size_t>(found-params.begin()));
    }
    for (size_t i=0; i<params.size(); ++i) {
      const std::string name=params[i].name;
      if ((effect=="eq" && name.find("FreqHz")!=std::string::npos) || (effect=="drive" && name=="toneHz"))
        cutoffs[name]=std::min(core->get(i),0.45*wav.sampleRate);
    }
    const std::size_t frames=wav.left.size(),tail=frames?core->tailSamples():0;  // an empty recording has no echo either
    const bool stereo=wav.stereo();
    se::checkSize(frames+tail,stereo?2:1);
    wav.left.resize(frames+tail,0);
    if(stereo) wav.right.resize(frames+tail,0);
    const auto processRange=[&](std::size_t start,std::size_t end){
      for(std::size_t pos=start;pos<end;pos+=4096) {
        se::checkpoint();
        const auto n=std::min<std::size_t>(4096,end-pos);
        core->process(wav.left.data()+pos,stereo?wav.right.data()+pos:nullptr,n);
      }
    };
    const bool flatEq = effect=="eq" && core->get(1)==0 && core->get(4)==0 && core->get(6)==0;
    if (!flatEq) processRange(0,frames);
    processRange(frames,frames+tail);
    const double reduced = safety ? se::limitWhole(wav.sampleRate,wav.left,wav.right,stereo) : 0;
    se::writeWav(output,wav.sampleRate,wav.left,wav.right,stereo);
    se::report(effect,title,output,wav,frames,inPeak,applied,cutoffs,safety,reduced);
    return 0;
  } catch(const std::exception& e) {
    std::fprintf(stderr,"%s\n",e.what());
    return se::stopped ? 130 : 1;
  }
}
