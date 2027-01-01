// Binary-level verification for every new class, using synthetic audio only.
#define NOMINMAX
#include <windows.h>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <vector>
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "../src/effect_registry.h"

using namespace Steinberg;
using namespace Steinberg::Vst;
using GetFactory = IPluginFactory* (__stdcall*)();
int failures=0, checks=0;
void verify(bool condition,const char* label) {
  ++checks;
  if(!condition){++failures;std::printf("FAIL: %s\n",label);}
}
int main(int argc,char** argv) {
  if(argc!=2) return 2;
  HMODULE module=LoadLibraryA(argv[1]);
  verify(module!=nullptr,"LoadLibrary");
  if(!module)return 1;
  auto getFactory=reinterpret_cast<GetFactory>(GetProcAddress(module,"GetPluginFactory"));
  verify(getFactory!=nullptr,"GetPluginFactory");
  if(!getFactory){FreeLibrary(module);return 1;}
  auto* factory=getFactory();
  verify(factory && factory->countClasses()==14,"fourteen independent effect classes");
  if(!factory){FreeLibrary(module);return 1;}
  std::vector<std::array<char,16>> classIds;
  for(int32 i=0;i<factory->countClasses() && i<14;++i) {
    PClassInfo info{};
    const auto& entry=se::fx::catalog[i];
    std::printf("Class %s\n",entry.title);
    verify(factory->getClassInfo(i,&info)==kResultOk,"class info");
    verify(std::strcmp(info.name,entry.title)==0,"class title");
    std::array<char,16> cid{};std::memcpy(cid.data(),info.cid,16);
    verify(std::find(classIds.begin(),classIds.end(),cid)==classIds.end(),"unique class ID");classIds.push_back(cid);
    IAudioProcessor* processor=nullptr;
    IComponent* component=nullptr;
    IEditController* controller=nullptr;
    verify(factory->createInstance(info.cid,IAudioProcessor::iid,reinterpret_cast<void**>(&processor))==kResultOk && processor,"processor");
    if(!processor)continue;
    verify(processor->queryInterface(IComponent::iid,reinterpret_cast<void**>(&component))==kResultOk && component,"component");
    verify(processor->queryInterface(IEditController::iid,reinterpret_cast<void**>(&controller))==kResultOk && controller,"controller");
    if(component && controller) {
      verify(component->initialize(nullptr)==kResultOk,"initialize");
      auto reference=se::fx::makeGuarded(entry.id,44100);
      const auto specs=reference->parameters();
      verify(controller->getParameterCount()==static_cast<int32>(specs.size()),"parameter count");
      for(std::size_t p=0;p<specs.size();++p) {
        verify(controller->setParamNormalized(1000+static_cast<ParamID>(p),.37)==kResultOk,"parameter update");
        reference->set(p,specs[p].min+(specs[p].max-specs[p].min)*.37);
      }
      ProcessSetup setup{};
      setup.processMode=kRealtime;setup.symbolicSampleSize=kSample32;setup.maxSamplesPerBlock=257;setup.sampleRate=44100;
      verify(processor->setupProcessing(setup)==kResultOk,"setup");
      verify(component->setActive(true)==kResultOk,"activate");
      reference->reset();
      constexpr int n=257;
      float inL[n],inR[n],expectedL[n],expectedR[n],outL[n]{},outR[n]{};
      for(int j=0;j<n;++j){inL[j]=expectedL[j]=static_cast<float>(.4*std::sin(j*.13));inR[j]=expectedR[j]=static_cast<float>(.3*std::cos(j*.07));}
      reference->process(expectedL,expectedR,n);
      float* inCh[]={inL,inR};float* outCh[]={outL,outR};
      AudioBusBuffers in{},out{};in.numChannels=2;out.numChannels=2;in.channelBuffers32=inCh;out.channelBuffers32=outCh;
      ProcessData data{};data.processMode=kRealtime;data.symbolicSampleSize=kSample32;data.numSamples=n;
      data.numInputs=1;data.numOutputs=1;data.inputs=&in;data.outputs=&out;
      verify(processor->process(data)==kResultOk,"stereo process");
      bool equal=true;
      for(int j=0;j<n;++j)equal=equal&&std::isfinite(outL[j])&&std::isfinite(outR[j])&&std::abs(outL[j]-expectedL[j])<2e-5&&std::abs(outR[j]-expectedR[j])<2e-5;
      verify(equal,"VST3 audio matches the shared native core");
      verify(processor->getTailSamples()==reference->tailSamples(),"tail reported");
      verify(processor->getLatencySamples()==reference->latencySamples() && processor->getLatencySamples()>0,"limiter delay reported");
      // Far too loud a sound comes out of every effect at or under the limiter's ceiling.
      component->setActive(false);component->setActive(true);
      float loudest=0;
      for(int block=0;block<40;++block) {
        float hotL[n],hotR[n];
        for(int j=0;j<n;++j){hotL[j]=static_cast<float>(4*std::sin((block*n+j)*.05));hotR[j]=static_cast<float>(3*std::cos((block*n+j)*.3));}
        inCh[0]=hotL;inCh[1]=hotR;
        verify(processor->process(data)==kResultOk,"loud process");
        for(int j=0;j<n;++j)loudest=std::max({loudest,std::abs(outL[j]),std::abs(outR[j])});
      }
      inCh[0]=inL;inCh[1]=inR;
      verify(loudest<=.8913f,"loud sound held at -1 dB");
      // Real sample offsets must affect only the span after each point.
      component->setActive(false);
      verify(component->setActive(true)==kResultOk && processor->setProcessing(true)==kResultOk,"reactivate and start");
      reference->reset();
      for(int j=0;j<n;++j){expectedL[j]=inL[j];expectedR[j]=inR[j];}
      const auto plain=[&](double v){return specs[0].min+(specs[0].max-specs[0].min)*v;};
      reference->set(0,plain(.25));reference->process(expectedL,expectedR,100);
      reference->set(0,plain(.78));reference->process(expectedL+100,expectedR+100,n-101);
      reference->set(0,plain(.51));reference->process(expectedL+n-1,expectedR+n-1,1);
      ParameterChanges stepped(static_cast<int32>(specs.size()));
      int32 stepQueue=0,stepPoint=0;
      auto* points=stepped.addParameterData(1000,stepQueue);
      verify(points&&points->addPoint(0,.25,stepPoint)==kResultOk&&points->addPoint(100,.78,stepPoint)==kResultOk&&
             points->addPoint(n-1,.51,stepPoint)==kResultOk,"three automation points");
      data.inputParameterChanges=&stepped;
      verify(processor->process(data)==kResultOk,"sample-offset process");
      data.inputParameterChanges=nullptr;
      equal=true;
      for(int j=0;j<n;++j)equal=equal&&std::abs(outL[j]-expectedL[j])<2e-5&&std::abs(outR[j]-expectedR[j])<2e-5;
      verify(equal && std::abs(controller->getParamNormalized(1000)-.51)<1e-7,"automation points applied at exact offsets");
      verify(processor->setProcessing(false)==kResultOk,"stop processing");
      data.numSamples=n+1;
      verify(processor->process(data)!=kResultOk,"oversized block refused");
      data.numSamples=n;
      ParameterChanges changes(static_cast<int32>(specs.size()));
      int32 qi=0,pi=0;
      auto* queue=changes.addParameterData(1000,qi);
      verify(queue&&queue->addPoint(0,.62,pi)==kResultOk,"construct parameter flush");
      ProcessData flush{};flush.symbolicSampleSize=kSample32;flush.inputParameterChanges=&changes;
      verify(processor->process(flush)==kResultOk && std::abs(controller->getParamNormalized(1000)-.62)<1e-7,"zero-frame parameter flush");
      MemoryStream state;
      verify(component->getState(&state)==kResultOk,"save state");
      verify(controller->setParamNormalized(1000,.2)==kResultOk,"change parameter");
      verify(state.seek(0,IBStream::kIBSeekSet,nullptr)==kResultOk && component->setState(&state)==kResultOk &&
             std::abs(controller->getParamNormalized(1000)-.62)<1e-7,"round-trip state");
      double malformed=std::numeric_limits<double>::quiet_NaN();
      MemoryStream invalid(&malformed,sizeof(malformed));
      verify(component->setState(&invalid)!=kResultOk && std::abs(controller->getParamNormalized(1000)-.62)<1e-7,"invalid state fails closed");
      verify(controller->setParamNormalized(1000,malformed)!=kResultOk,"nonfinite automation refused");
      outCh[0]=nullptr;
      verify(processor->process(data)!=kResultOk,"null output guarded");
      component->setActive(false);
      SpeakerArrangement mono=SpeakerArr::kMono;
      verify(processor->setBusArrangements(&mono,1,&mono,1)==kResultOk,"mono routing");
      verify(component->setActive(true)==kResultOk,"activate mono");
      in.numChannels=out.numChannels=1;outCh[0]=outL;
      verify(processor->process(data)==kResultOk,"mono process");
      bool finite=true;for(float v:outL)finite=finite&&std::isfinite(v);
      verify(finite,"mono output finite");
      component->setActive(false);
      verify(component->terminate()==kResultOk,"terminate");
    }
    if(controller)controller->release();
    if(component)component->release();
    processor->release();
  }
  factory->release();FreeLibrary(module);
  std::printf("%d checks, %d failures\n",checks,failures);
  return failures?1:0;
}
