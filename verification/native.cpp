#include "effect_registry.h"
#include <iostream>
#include <map>
using namespace se::fx;
int main(){
 unsigned total=0,fail=0;std::map<std::string,int> failures;
 for(int sr:{8000,11025,16000,22050,32000,44100,48000,88200,96000,192000,384000})
 for(auto entry:catalog)for(int channels:{1,2})for(int setting=0;setting<6;setting++)for(int type=0;type<3;type++){
    auto c=makeCore(entry.id,sr);
    bool range=true,finite=true,same=true,zero=true;
    int j=0;
    for(auto p:c->parameters()){
      double values[]={p.min-1,p.min,p.initial,p.max,p.max+1,p.min+.67*(p.max-p.min)};
      range &= c->set(j,values[setting]) && c->get(j)==std::clamp(values[setting],p.min,p.max);
      j++;
    }
    std::vector<float> a(8193),b(8193);
    if(type==1){a[0]=.5;b[4096]=-.75;}
    if(type==2)for(int i=0;i<8193;i++){a[i]=.8*sin(2*se::kPi*440*i/sr);b[i]=.25*sin(2*se::kPi*55*i/sr);}
    auto x=a,y=b;
    c->process(a.data(),channels==2?b.data():nullptr,a.size());
    c->reset();
    for(size_t i=0;i<x.size();i+=127)c->process(x.data()+i,channels==2?y.data()+i:nullptr,std::min<size_t>(127,x.size()-i));
    for(int i=0;i<8193;i++){
      finite &= std::isfinite(a[i]) && std::isfinite(b[i]);
      same &= a[i]==x[i]&&b[i]==y[i];
      if(type==0)zero &= a[i]==0&&b[i]==0;
    }
    total++;
    if(!range||!finite||!same||!zero){fail++;failures[std::string(entry.key)+(!range?" range":!finite?" finite":!zero?" silence":" reset")]++;}
 }
 std::cout<<"native pass "<<total-fail<<" fail "<<fail<<" total "<<total<<"\n";
 for(auto& kv:failures)std::cout<<kv.first<<" "<<kv.second<<"\n";
 return fail || total!=5544;
}
