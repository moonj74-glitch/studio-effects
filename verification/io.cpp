// GNU linker fault-injection harness. Never linked to the normal executables.
#include <cstdio>
#include <csignal>
#include <cstring>
#include <cstdlib>
#include <cerrno>
static FILE* writer = nullptr;
static bool mode(const char* s) {
  const char* m=std::getenv("SE_TEST_IO");
  return m && !std::strcmp(s,m);
}
extern "C" size_t __real_fwrite(const void*,size_t,size_t,FILE*);
extern "C" int __real_fclose(FILE*);
extern "C" size_t __wrap_fwrite(const void* p,size_t s,size_t n,FILE* f){
  if(s==1 && n>48 && !std::memcmp(p,"RIFF",4)){
    writer=f;
    std::fprintf(stderr,"stage injected\n");
    if(mode("short")) return __real_fwrite(p,1,48,f);
    if(mode("corrupt")) {
      __real_fwrite("BAD!",1,4,f);
      return 4+__real_fwrite(static_cast<const char*>(p)+4,1,n-4,f);
    }
    if(mode("int")||mode("term")){
      __real_fwrite(p,1,48,f);
      std::fflush(f);
      std::raise(mode("int")?SIGINT:SIGTERM);
      return n;
    }
  }
  return __real_fwrite(p,s,n,f);
}
extern "C" int __wrap_fclose(FILE* f){
  bool out=f==writer;
  int r=__real_fclose(f);
  if(out && mode("close")) {errno=EIO;return EOF;}
  if(out && mode("rival")){
    FILE* g=std::fopen(std::getenv("SE_TEST_DEST"),"wbx");
    if(!g)std::abort();
    __real_fwrite("KEEP",1,4,g);
    __real_fclose(g);
  }
  return r;
}
