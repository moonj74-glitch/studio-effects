'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),base=path.resolve(process.env.BASE||'../../snapshot');
const {defs}=require(root+'/src/core'),old=require(base+'/src/core');
const {writeWav,readWav}=require(root+'/src/wav');
const dir=fs.mkdtempSync('compare-')+'/';
const rates=[44100,48000,96000];
const rows=['effect,setting,sample_rate,frames,channels,old_tail,new_tail,old_peak_input_region,new_peak_input_region,JS_changed_samples,native_changed_samples,max_JS_change,max_native_change,max_JS_native_delta,added_peak,removed_peak,retained_tail_max_delta,parameters'];
let count=0,changed=0,worst=0,seq=0;
const named={
 drive:{max:{driveDb:40,toneHz:20000,levelDb:12},'dark-loud':{driveDb:40,toneHz:500,levelDb:12},
 'clean-loud':{driveDb:0,toneHz:20000,levelDb:12},bright:{driveDb:24,toneHz:20000},dark:{driveDb:24,toneHz:1000}},
 compressor:{'STUDIO-04':{thresholdDb:-18,ratio:4,attackMs:100,releaseMs:120,makeupDb:24},
 aggressive:{thresholdDb:0,ratio:1,attackMs:100,releaseMs:500,makeupDb:24}},
 gate:{neutral:{rangeDb:0},deep:{rangeDb:60},shallow:{rangeDb:6}},
 reverb:{dry:{wet:0,dry:1}},delay:{short:{timeMs:1,feedback:.95,mix:1,toneHz:500}},
 tremolo:{explicit:{rate:7.5,depth:.8}}
};
const peak=a=>a.reduce((p,v)=>Math.max(p,Math.abs(v)),0);
const diff=(a,b,n)=>{let max=0,k=0;for(let i=0;i<n;i++){let d=Math.abs(a[i]-b[i]);if(d!==0)k++;max=Math.max(max,d)}return {max,k}};
const file=()=>dir+(seq++)+'.wav';
function render(fx,x,y){
 const a=new Float32Array(x.length+fx.tailSamples),b=new Float32Array(a.length);a.set(x);b.set(y);
 for(const [s,t] of [[0,x.length],[x.length,a.length]])
   for(let i=s;i<t;i+=4096)fx.process(a.subarray(i,Math.min(t,i+4096)),b.subarray(i,Math.min(t,i+4096)));
 return [a,b];
}
function cli(bin,input,id,args){
 const out=file(),js=bin==='js';
 const q=spawnSync(js?process.execPath:bin,[...(js?[root+'/src/standalone.js']:[]),input,out,id,...args],{encoding:'utf8'});
 assert.equal(q.status,0,q.stderr);
 const w=readWav(out);
 return {x:[w.left,w.right],stdout:q.stdout};
}
for(const sr of rates){
 const n=sr+1;
 const l=Float32Array.from({length:n},(_,i)=>.37*Math.cos(2*Math.PI*60*i/sr)+.16*Math.sin(2*Math.PI*997*i/sr));
 const r=Float32Array.from({length:n},(_,i)=>-.19*Math.cos(2*Math.PI*220*i/sr)+.27*Math.sin(2*Math.PI*3503*i/sr));
 const input=file();writeWav(input,sr,l,r);
 for(const def of defs){
  const id=def.id,params=def.create(sr).parameters;
  assert.deepEqual(params,old.getEffect(id).create(sr).parameters);
  const values=f=>Object.fromEntries(params.map(p=>[p.name,f(p)]));
  const settings={defaults:{},minimum:values(p=>p.min),maximum:values(p=>p.max),
    '37percent':values(p=>p.min+.37*(p.max-p.min)),...named[id]};
  for(const [label,p] of Object.entries(settings)){
   const fx=def.create(sr),before=old.getEffect(id).create(sr),args=[];
   for(const [key,v] of Object.entries(p)){fx.setParameter(key,v);before.setParameter(key,v);args.push(key+'='+v)}
   const a=render(before,l,r),b=render(fx,l,r);
   const legacy=cli(id==='tremolo'?'./baseT':'./baseFX',input,id,args);
   const native=cli(root+'/native/build/Release/'+(id==='tremolo'?'se-standalone':'se-effects-standalone')+'.exe',input,id,args);
   const js=cli('js',input,id,args);
   const j=JSON.parse(js.stdout),c=JSON.parse(native.stdout);
   for(const k of ['effect','displayName','params','effectiveCutoffsHz','inputFrames','outputFrames','sampleRate','peakUnit','inputPeak','tailFrames','tailLimitReached'])assert.deepEqual(c[k],j[k],id+' '+k);
   assert.equal(j.outputPeak,Math.max(...b.map(peak)));assert.equal(c.outputPeak,Math.max(...native.x.map(peak)));
   const g=id==='gate'&&fx.getParameter('rangeDb')!==40;
   let dc=0,dn=0,m=0,mn=0,parity=0,added=0,removed=0,retained=0;
   const extra=Math.max(0,b[0].length-a[0].length);
   const continued=[new Float32Array(extra),new Float32Array(extra)];before.process(...continued);
   for(let ch=0;ch<2;ch++){
     const A=a[ch],B=b[ch],C=legacy.x[ch],D=native.x[ch];
     assert.equal(A.length,C.length);assert.equal(B.length,D.length);assert.deepEqual(js.x[ch],B);
     assert.ok(diff(A,C,A.length).max<2e-5);
     parity=Math.max(parity,diff(B,D,B.length).max);
     const u=diff(A,B,n),v=diff(C,D,n);dc+=u.k;dn+=v.k;m=Math.max(m,u.max);mn=Math.max(mn,v.max);
     retained=Math.max(retained,diff(A.subarray(n),B.subarray(n),Math.min(A.length,B.length)-n).max);
     added=Math.max(added,peak(B.subarray(A.length)));removed=Math.max(removed,peak(A.subarray(B.length)));
     if(!g&&extra)assert.equal(diff(B.subarray(A.length),continued[ch],extra).max,0,id+' continuation');
   }
   assert.ok(parity<2e-5,id+' parity '+parity);
   assert.equal(removed,0,id+' removed signal');
   if(!g)assert.equal(dc+dn+retained,0,id+' '+label);
   if(dc||dn)changed++;
   count++;worst=Math.max(worst,parity);
   const line=[id,label,sr,n,2,before.tailSamples,fx.tailSamples,Math.max(...a.map(x=>peak(x.subarray(0,n)))),Math.max(...b.map(x=>peak(x.subarray(0,n)))),dc,dn,m,mn,parity,added,removed,retained,params.map(k=>k.name+'='+fx.getParameter(k.name)).join(';')].join(',');
   rows.push(line);if(sr===48000&&(label==='defaults'||named[id]?.[label]))console.log(line);
  }
 }
}
fs.writeFileSync(process.argv[2],rows.join('\n')+'\n',{flag:'wx'});
console.log({count,changed,worst});
