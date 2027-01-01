'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { writeWav, readWav } = require('../src/wav');
const { defs } = require('../src/core');
const exe = path.join(__dirname,'..','native','build','Release','se-effects-standalone.exe');
const cases = defs.filter(d => d.id !== 'tremolo');
const options = {skip: !fs.existsSync(exe) && 'native additional-effects executable unavailable'};
for(const definition of cases) for(const stereo of [true,false]) {
  test(definition.id + ' native parity ' + (stereo?'44.1 kHz stereo defaults':'48 kHz mono changed parameters'),options,()=>{
    const sr = stereo ? 44100 : 48000, frames = Math.round(sr * .24);
    const left = Float32Array.from({length:frames},(_,i)=>.27*Math.sin(i*2*Math.PI*440/sr)+.21*Math.sin(i*2*Math.PI*67/sr));
    const right=stereo?Float32Array.from({length:frames},(_,i)=>.23*Math.sin(i*2*Math.PI*237/sr+.25)):null;
    const fx=definition.create(sr), args=[];
    if(!stereo) for(const p of fx.parameters) {
      const value=p.min+(p.max-p.min)*.37;
      fx.setParameter(p.name,value);args.push(p.name+'='+value);
    }
    const tail=fx.tailSamples|0, expectL=new Float32Array(frames+tail), expectR=stereo?new Float32Array(frames+tail):null;
    expectL.set(left);if(stereo)expectR.set(right);
    const run=(start,end)=>{for(let i=start;i<end;i+=4096)fx.process(expectL.subarray(i,Math.min(end,i+4096)),expectR?expectR.subarray(i,Math.min(end,i+4096)):null);};
    run(0,frames);run(frames,frames+tail);
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'se-native-fx-')), input=path.join(dir,'in.wav'), output=path.join(dir,'out.wav');
    writeWav(input,sr,left,right);
    const r=spawnSync(exe,[input,output,definition.id,...args, 'safety=off'],{encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    const actual=readWav(output);
    function compare(got,expected){assert.equal(got.length,expected.length,definition.id+' frame count');let max=0;for(let i=0;i<got.length;i++){assert.ok(Number.isFinite(got[i]),'nonfinite output');max=Math.max(max,Math.abs(got[i]-expected[i]));}assert.ok(max<2e-5,'maximum sample error '+max);}
    compare(actual.left,expectL);if(stereo)compare(actual.right,expectR);
    assert.deepEqual(readWav(input).left,left,'unchanged input');
  });
}
