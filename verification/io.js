// Only instrument the test worker's new staging descriptor.
const {isMainThread}=require('node:worker_threads');
if(!isMainThread){
  const fs=require('node:fs'),mode=process.env.SE_TEST_IO;
  const {openSync,writeSync,closeSync}=fs;
  let file=-1,called=false;
  fs.openSync=function(path,...args){
    const fd=openSync(path,...args);
    if(String(path).endsWith('.part'))file=fd;
    return fd;
  };
  fs.writeSync=function(fd,data,offset,n,pos){
    if(fd!==file||called)return writeSync(...arguments);
    called=true;
    console.error('stage injected');
    if(mode==='short')return 0;
    if(mode==='corrupt'){
      const copy=Buffer.from(data);copy[0]^=1;
      return writeSync(fd,copy,offset,n,pos);
    }
    if(mode==='term'||mode==='int'){
      const k=writeSync(fd,data,offset,48,pos);
      process.kill(process.pid,mode==='int'?'SIGINT':'SIGTERM');
      // Give the CLI supervisor a deterministic window to receive the real signal.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,150);
      return k;
    }
    return writeSync(...arguments);
  };
  fs.closeSync=function(fd){
    const result=closeSync(fd);
    if(fd===file){
      file=-1;
      if(mode==='close')throw Error('injected close failure');
      if(mode==='rival')fs.writeFileSync(process.env.SE_TEST_DEST,'KEEP',{flag:'wx'});
    }
    return result;
  };
}
