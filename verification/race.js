'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),{writeWav,readWav}=require('../src/wav');
const dir=fs.mkdtempSync('writers-')+'/';
const input=dir+'tone.wav',frames=48001;
const x=Float32Array.from({length:frames},(_,i)=>.5*Math.cos(220*2*Math.PI*i/48000));
writeWav(input,48000,x,x.map(v=>-v));
const orig=fs.readFileSync(input);
const js=[process.execPath,root+'/src/standalone.js'];
const t=[root+'/native/build/Release/se-standalone.exe'];
const fx=[root+'/native/build/Release/se-effects-standalone.exe'];
const neutral={
  'sonic-maximizer':['amount=0'],'loudness-maximizer':['amount=0'],
  'harmonic-maximizer':['amount=0'],'bass-enhancer':['amount=0'],
  chorus:['mix=0'],flanger:['mix=0'],phaser:['mix=0'],delay:['mix=0'],
  reverb:['wet=0','dry=1'],compressor:['ratio=1','makeupDb=0'],gate:['rangeDb=0'],
  eq:[],tremolo:['depth=0']
};
let n=0;
for(const [id,args] of Object.entries(neutral))for(const [cmd,...prefix] of [js,id==='tremolo'?t:fx]){
  const out=dir+(++n)+'.wav';
  const q=spawnSync(cmd,[...prefix,input,out,id,...args],{encoding:'utf8'});
  assert.equal(q.status,0,q.stderr);
  assert.ok(orig.equals(fs.readFileSync(out)),id+' must preserve bytes and length');
  assert.equal(JSON.parse(q.stdout).tailFrames,0);
}
console.log(n,'neutral renders byte-identical');
function race(cmd,args){
  return new Promise((resolve,reject)=>{
    const p=spawn(cmd[0],[...cmd.slice(1),...args]);
    let log='';p.stdout.on('data',b=>{log+=b;});p.stderr.resume();
    p.on('error',reject);p.on('close',(code,signal)=>resolve({code,signal,log}));
  });
}
(async()=>{
  for(let i=0;i<12;i++){
    const out=dir+'race'+i+'.wav';
    const results=await Promise.all([
      race(js,[input,out,'gate','rangeDb=0']),race(t,[input,out,'tremolo','depth=.7']),
      race(fx,[input,out,'phaser']),race(js,[input,out,'delay','mix=0'])
    ]);
    const won=results.filter(q=>q.code===0);
    assert.equal(won.length,1);
    assert.ok(results.every(q=>q.code===0||(q.code===1&&!q.signal&&!q.log)));
    const w=readWav(out),summary=JSON.parse(won[0].log);
    assert.equal(w.left.length,summary.outputFrames);
    const peak=a=>a.reduce((v,z)=>Math.max(v,Math.abs(z)),0);
    assert.equal(Math.max(peak(w.left),peak(w.right)),summary.outputPeak);
    assert.ok(orig.equals(fs.readFileSync(input)));
    assert.ok(!fs.readdirSync(dir).some(f=>f.endsWith('.part')));
  }
  console.log('12 four-process races: exactly one complete file each');
})().catch(e=>{console.error(e);process.exitCode=1;});
