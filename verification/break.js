'use strict';
const fs=require('node:fs'),{spawnSync}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const {writeWav,checkSize}=require(root+'/src/wav');
const {getEffect}=require(root+'/src/core');
const dir=fs.mkdtempSync('break-')+'/';
const counts={};let seq=0;
function check(k,ok,note=''){
  const c=counts[k]??=[0,0];c[ok?0:1]++;
  if(!ok){console.error('FAIL',k,note);process.exitCode=1;}
}
const file=()=>dir+(seq++)+'.wav';
const l=Float32Array.from({length:32769},(_,i)=>.5*Math.cos(i*2*Math.PI*123/48000));
const r=l.map(v=>-.3*v),input=file();writeWav(input,48000,l,r);
const original=fs.readFileSync(input);
const stages=()=>fs.readdirSync(dir).filter(p=>p.endsWith('.part'));
const native=id=>root+'/native/build/Release/'+(id==='tremolo'?'se-standalone':'se-effects-standalone')+'.exe';
const runners=[['js','tremolo'],['nativeT','tremolo'],['nativeFX','eq']];
function cli(mode,id,f,args=[],fault=''){
  const js=mode==='js',out=file();
  const prefix=js?[...(fault?['-r',__dirname+'/io.js']:[]),root+'/src/standalone.js']:[];
  const cmd=js?process.execPath:fault?'./inject-'+mode:native(id);
  const q=spawnSync(cmd,[...prefix,f,out,id,...args],{encoding:'utf8',timeout:20000,
    env:{...process.env,SE_TEST_IO:fault,SE_TEST_DEST:out}});
  if(q.error)throw q.error;
  let json;try{json=JSON.parse(q.stdout)}catch{}
  return {q,out,json,b:fs.existsSync(out)?fs.readFileSync(out):null};
}
for(const [mode,id] of runners){
  for(const v of [' 0.25 ','+1.','-.5','1e-10','1E+2','0x1p0','0b1','0o1','0x1','1,2','NaN','Infinity','1e999','',' ']){
    const result=cli(mode,id,input,[(id==='tremolo'?'depth':'midQ')+'='+v]);
    const valid=[' 0.25 ','+1.','-.5','1e-10','1E+2'].includes(v);
    check('numeric grammar',valid?result.q.status===0&&!!result.b:result.q.status===2&&!result.b,[mode,v]);
  }
  for(const fault of ['short','corrupt','close','rival','int','term']){
    const {q,b}=cli(mode,id,input,[],fault);
    const expected=fault==='int'||fault==='term'?130:1;
    check('injected '+mode,q.status===expected&&q.stderr.includes('stage injected')&&!q.stdout&&
      (fault==='rival'?b?.toString()==='KEEP':!b)&&!stages().length&&original.equals(fs.readFileSync(input)),
      [fault,q.status,q.signal,q.stderr,b?.length,stages()]);
  }
  for(const [label,modify] of Object.entries({
    shortChunk:b=>b.writeUInt32LE(b.length,40),partial:b=>b.writeUInt32LE(b.length-48,40),
    zero:b=>b.writeUInt32LE(0,24),badRate:b=>b.writeUInt32LE(7,28),badAlign:b=>b.writeUInt16LE(4,32),
    nan:b=>b.writeFloatLE(NaN,44),inf:b=>b.writeFloatLE(Infinity,48),minusInf:b=>b.writeFloatLE(-Infinity,b.length-4),
    bits:b=>b.writeUInt16LE(20,34),badFormat:b=>b.writeUInt16LE(6,20),riff:b=>b.writeUInt32LE(8,4),
    tinyFmt:b=>b.writeUInt32LE(12,16),noData:b=>b.write('JUNK',36),channels:b=>b.writeUInt16LE(3,22),
    wrongTag:b=>{b[0]|=128},
    early:b=>{b.writeUInt32LE(7999,24);b.writeUInt32LE(7999*8,28)},
    high:b=>{b.writeUInt32LE(384001,24);b.writeUInt32LE(384001*8,28)}
  })){
    const buf=Buffer.from(original);modify(buf);const f=file();fs.writeFileSync(f,buf,{flag:'wx'});
    const {q,b}=cli(mode,id,f);
    check('invalid WAV',q.status===1&&!b&&!stages().length&&fs.readFileSync(f).equals(buf),mode+label);
  }
  const empty=file();writeWav(empty,48000,new Float32Array(0),new Float32Array(0));
  const e=cli(mode,id,empty);
  check('empty stereo',e.q.status===0&&e.b?.readUInt16LE(22)===2&&e.b.length===44,mode);
  for(const channels of [1,2])for(const type of [16,24,32,0]){
    const bytes=type?type/8:4,align=channels*bytes,n=5,size=n*align;
    const b=Buffer.alloc(44+size+(size&1));
    original.copy(b,0,0,44);b.writeUInt32LE(b.length-8,4);b.writeUInt16LE(type?1:3,20);
    b.writeUInt16LE(channels,22);b.writeUInt32LE(48000*align,28);b.writeUInt16LE(align,32);
    b.writeUInt16LE(type||32,34);b.writeUInt32LE(size,40);
    for(let i=0;i<channels;i++)if(type)b.writeIntLE((i?1:-1)*2**(type-2),44+i*bytes,bytes);
    else b.writeFloatLE(i?.5:-.5,44+i*bytes);
    const f=file();fs.writeFileSync(f,b,{flag:'wx'});
    const q=cli(mode,id,f,id==='tremolo'?['depth=0']:[]);
    check('valid formats',q.q.status===0&&q.b?.length===44+n*channels*4&&q.b.readFloatLE(44)===-.5&&
      (channels===1||q.b.readFloatLE(48)===.5)&&q.json.outputPeak===.5,[mode,type,channels]);
  }
}
for(const mode of ['js','nativeFX']){
  const huge=file();writeWav(huge,48000,Float32Array.of(3e38,0),null);
  const z=cli(mode,'eq',huge,['highGainDb=18']);
  check('finite input overflow',z.q.status===1&&!z.b&&!stages().length,mode);
  for(const sr of [8000,16000,22050,32000])for(const id of ['eq','drive']){
    const f=file();writeWav(f,sr,l,null);
    const key=id==='eq'?'highFreqHz':'toneHz',hi=id==='eq'?16000:20000;
    const run=v=>cli(mode,id,f,[key+'='+v,...(id==='eq'?['highGainDb=12']:[])]);
    const a=run(hi),b=run(sr*.45);
    check('cutoff labels',a.json.params[key]===hi&&a.json.effectiveCutoffsHz[key]===sr*.45&&a.b.equals(b.b),[sr,id,mode]);
  }
  for(const [id,args] of [['delay',['timeMs=2000','feedback=.95']],['reverb',['roomSize=1']]]){
    const q=cli(mode,id,input,args);check('cap reported',q.json?.tailLimitReached===true,[mode,id]);
  }
}
for(const mode of ['js','nativeT']){
  const q=cli(mode,'tremolo',input,['depth=1','depth=0','rate=70']);
  check('unique parameter',q.b.equals(original)&&q.json.params.rate===20&&(q.q.stdout.match(/"depth":/g)||[]).length===1,mode);
}
for(const c of [1,2]){
  const limit=Math.floor((0xffffffff-44)/(c*4));checkSize(limit,c);
  let caught=false;try{checkSize(limit+1,c)}catch{caught=true}check('size arithmetic',caught);
}
for(const sr of [8000,44100,48000,96000,384000])for(const range of [0,6,40,60])for(const attack of [.1,1,50]){
  const g=getEffect('gate').create(sr);g.process(new Float32Array(0),null);
  g.setParameter('attackMs',attack);g.setParameter('rangeDb',range);
  const a=l.slice(),b=l.slice();g.process(a,null);g.reset();g.process(b.subarray(0,1),null);g.process(b.subarray(1),null);
  g.setParameter('rangeDb',0);const c=l.slice(),d=r.slice();g.process(c,d);
  check('gate reset and midstream zero',a.every((v,i)=>v===b[i]&&c[i]===l[i]&&d[i]===r[i]&&(range!==0||v===l[i])),[sr,range,attack]);
}
console.log(counts);
