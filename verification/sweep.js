const {defs}=require('../src/core');
const start=Date.now();
const rates=[8000,11025,16000,22050,32000,44100,48000,88200,96000,192000,384000];
let seed=20,rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
let total=0,fail=0,frames=0,round=0,next=120000;
const bad={},counts={};
function summary(){console.log({seconds:(Date.now()-start)/1000,round,total,frames,fail,bad,counts})}
do {
 const sr=rates[round%rates.length], phase=Math.floor(round/rates.length),stereo=phase%2===0;
 const n=Math.floor(sr*(0.25+rand()*1.75))+1;
 const l=new Float32Array(n),r=stereo?new Float32Array(n):null;
 const freq=[30,80,220,997,0.42*sr,20+rand()*sr*.44][round%6];
 const amp=[.01,.5,1,1.25][round%4];
 for(let i=0;i<n*.8;i++){
   if(phase%7===1)l[i]=i%4096===0?amp:0;
   else if(phase%7!==2)l[i]=amp*Math.sin(i*2*Math.PI*freq/sr);
   if(r) r[i]=phase%7===2?0:.7*l[i];
 }
 for(const d of defs){
   const fx=d.create(sr);
   let ok=true;
   for(const p of fx.parameters){
     let v=[p.min,p.max,p.default,p.min-1,p.max+1,p.min+(p.max-p.min)*rand()][phase<5?phase:Math.floor(rand()*6)];
     fx.setParameter(p.name,v);
     if(fx.getParameter(p.name)!==Math.min(p.max,Math.max(p.min,v)))ok=false;
   }
   const a=l.slice(),b=r?.slice()??null,c=l.slice(),e=r?.slice()??null;
   fx.process(a,b);fx.reset();
   for(let i=0;i<n;){let j=i+[1,31,127,512,4095,4096,4097][Math.floor(rand()*7)];
     fx.process(c.subarray(i,j),e?.subarray(i,j)??null);i=j}
   let reason='';
   const bound=(d.family==='one-knob'&&amp<=1)||['compressor','drive'].includes(d.id);
   for(let i=0;i<n;i++){
     if(!Number.isFinite(a[i])||(b&&!Number.isFinite(b[i]))){reason='finite';break}
     if(bound&&(Math.abs(a[i])>1||(b&&Math.abs(b[i])>1))){reason='ceiling';break}
     if(phase%7===2&&(a[i]!==0||(b&&b[i]!==0))){reason='silence';break}
     if(a[i]!==c[i]||(b&&b[i]!==e[i])){reason='reset/block';break}
   }
   if(!ok)reason='parameter';
   if(reason){fail++;let k=d.id+' '+reason;bad[k]=(bad[k]||0)+1}
   total++;frames+=n;counts[d.id]=(counts[d.id]||0)+1;
 }
 round++;
 if(Date.now()-start>=next){summary();next+=120000}
}while(round<8822);
summary();
if(fail || total!==132330 || frames!==12719221770)process.exitCode=1;
