'use strict';
const {getEffect}=require('../src/core');
const pk=a=>a.reduce((p,v)=>Math.max(p,Math.abs(v)),0);
const {spawnSync}=require('node:child_process');
const {readWav,writeWav}=require('../src/wav');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const dir=fs.mkdtempSync('decay-')+'/';
let n=0,bad=0,worst=0,where;
for(const sr of [44100,48000,96000])
for(const timeMs of [1,2,5,10,20,40])
for(const feedback of [.35,.6,.8,.9,.95])
for(const toneHz of [500,1000,3000,6000,12000])
for(const hz of [25,50,100,200,500,1000]){
  const fx=getEffect('delay').create(sr);
  for(const [k,v] of Object.entries({timeMs,feedback,toneHz,mix:1}))fx.setParameter(k,v);
  assert.ok(fx.tailSamples<sr*10);
  const a=Float32Array.from({length:sr},(_,i)=>.5*Math.sin(i*2*Math.PI*hz/sr));
  fx.process(a,null);fx.process(new Float32Array(fx.tailSamples),null);
  const r=new Float32Array(sr/5);fx.process(r,null);
  const peak=pk(r);
  n++;if(!(peak<=.001))bad++;
  if(peak>worst){worst=peak;where={sr,timeMs,feedback,toneHz,hz}}
}
console.log('delay matrix',{n,bad,worst,where});
if(bad)process.exitCode=1;
const examples=[
 ['delay',{timeMs:1,feedback:.95,toneHz:500,mix:1},30],
 ['delay',{timeMs:10,feedback:.9,toneHz:6000,mix:1},100],
 ['delay',{timeMs:2000,feedback:.95,mix:1},0],
 ['delay',{timeMs:375,feedback:.35,mix:1},0],
 ['phaser',{},0],['eq',{highGainDb:12},0],['drive',{},0],
 ['bass-enhancer',{amount:1},60],['sonic-maximizer',{amount:1},0],
 ['harmonic-maximizer',{amount:1},0],['reverb',{wet:1,dry:0},0],
 ['flanger',{feedback:.95,mix:1},0]
];
let count=0,matched=0,capped=0,fail=0;
for(const sr of [44100,48000,96000])for(const [id,params,hz] of examples){
 const fx=getEffect(id).create(sr);for(const [k,v] of Object.entries(params))fx.setParameter(k,v);
 const frames=hz?sr:4097,x=new Float32Array(frames);
 if(hz)for(let i=0;i<frames;i++)x[i]=.5*Math.sin(2*Math.PI*hz*i/sr);else x[frames-1]=.5;
 const t=fx.tailSamples,y=new Float32Array(frames+t+Math.ceil(sr*2.1));y.set(x);
 fx.process(y,null);
 const beyond=pk(y.subarray(frames+t));
 const native=(signal,label)=>{
   const input=dir+count+label+'i.wav',out=dir+count+label+'o.wav';
   writeWav(input,sr,signal,null);
   const q=spawnSync(__dirname+'/../native/build/Release/se-effects-standalone.exe',
     [input,out,id,...Object.entries(params).map(([k,v])=>k+'='+v)],{encoding:'utf8'});
   assert.equal(q.status,0,q.stderr);return {a:readWav(out).left,report:JSON.parse(q.stdout)};
 };
 const z=new Float32Array(y.length);z.set(x);
 const a=native(x,'short'),b=native(z,'long');
 const np=pk(b.a.subarray(a.a.length,y.length));
 const expectedCap=id==='delay'&&params.timeMs===2000;
 assert.equal(a.report.tailLimitReached,expectedCap);
 if(expectedCap)capped++;else if(!(beyond<=.001&&np<=.001))fail++;
 if(a.a.length===frames+t&&Math.abs(np-beyond)<2e-5)matched++;
 count++;
 if(sr===48000)console.log(id,params.timeMs||'',t,beyond,np,expectedCap?'CAP':'');
}
console.log({count,matched,capped,fail});
if(matched!==36||capped!==3||fail)process.exitCode=1;
