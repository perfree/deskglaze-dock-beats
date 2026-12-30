// Runs the packaged script in DeskGlaze's QuickJS child without starting the user's desktop.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {defaults,dock,perms} from './harness.mjs';

const exe = resolve(process.argv[2] || join(import.meta.dirname,'../../perfree-dock/target/release/deskglaze.exe'));
const dir = resolve(process.argv[3] || join(import.meta.dirname,'..'));
const data = mkdtempSync(join(tmpdir(),'dock-beats-host-'));
const host = spawn(exe,['--plugin-host'],{windowsHide:true,env:{...process.env,APPDATA:data}});
const messages = [], errors = [];
const send = packet => host.stdin.write(JSON.stringify({id:'dock-beats',...packet})+'\n');
const event = (name,data) => send({t:'event',name,data});
const closed = once(host,'close');
async function until(predicate) {
  for(let i=0;i<150;i++) {
    if (errors.length) throw Error(JSON.stringify(errors));
    if (messages.some(predicate)) return;
    await sleep(20);
  }
  throw Error('Timed out: '+predicate+' '+JSON.stringify(messages.slice(-1)).slice(0,360));
}
const reader = createInterface({input:host.stdout});
reader.on('line',line=>{
  const msg=JSON.parse(line);
  if (msg.t==='rpc') {
    const req=JSON.parse(msg.body);
    const value=req.method==='media'?{playing:true,title:'Test'}:req.method==='cover'?{pixels:[0x00aa99]}:true;
    event('response',{seq:req.seq,value});
    messages.push(req);
  } else {
    if (msg.t==='error'||msg.t==='log')errors.push(msg);
    messages.push(msg);
  }
});
try {
  await until(m=>m.t==='ready');
  send({t:'load',file:'main.js',dir,data,lang:'zh',level:11,api:11,perms,rev:1,sets:defaults});
  await until(m=>m.t==='out'&&m.ui?.length>0);
  const s=dock();
  event('space',{...s,screens:[s]});
  await until(m=>m.method==='watch'&&m.arg.name==='spectrum'&&m.arg.enabled);
  event('spectrum',[.96,.63,.17,.35,.51]);
  await until(m=>m.t==='layer'&&m.v?.draw.length>100);
  await until(m=>m.t==='poke'&&m.n===7);
  assert.equal(messages.filter(m=>m.t==='poke').length,7);
  const layer=messages.find(m=>m.t==='layer');
  assert.equal(layer.v.hit,false);
  assert.equal(layer.v.screen,'home');
  event('act',{act:'preset:wave',text:''});
  await until(m=>m.t==='set'&&m.k==='preset'&&m.v==='wave');
  await until(m=>m.t==='layer'&&m.v?.draw.some(op=>op.startsWith('poly ')));
  event('spectrum',[0,0,0,0,0]);
  await until(m=>m.t==='layer'&&m.v===null);
  event('act',{act:'follow',text:'1'});
  await until(m=>m.t==='set' && m.k==='follow' && m.v==='1');
  await until(m=>m.ui?.some(e=>e.act==='density' && e.value===40));
  event('act',{act:'density',text:'100'});
  await until(m=>m.t==='set' && m.k==='density' && m.v==='100');
  const start=messages.length;
  event('spectrum',[1,0,0,0,0]);
  await until(m=>m.t==='poke' && m.n===4 && messages.indexOf(m)>=start);
  assert.deepEqual(messages.slice(start).filter(m=>m.t==='poke').map(m=>m.n),[4]);
  const high=messages.length;
  event('spectrum',[0,0,0,0,1]);
  await until(m=>m.t==='poke' && m.n===1 && messages.indexOf(m)>=high);
  await sleep(80);
  assert.deepEqual(messages.slice(high).filter(m=>m.t==='poke').map(m=>m.n).sort(),[1,7]);
  event('space',{});
  await until(m=>m.method==='watch'&&m.arg.name==='spectrum'&&!m.arg.enabled);
  send({t:'unload'});
  assert.deepEqual(errors,[]);
  console.log('API 11 host passed: panel, watch, 7 icon pokes, '+layer.v.draw.length+' drawing ops, follow bars, density, settings, silence and cleanup.');
} finally {
  host.stdin.end();
  await closed;
  rmSync(data,{recursive:true,force:true});
}
