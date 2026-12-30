import {test} from 'node:test';
import assert from 'node:assert/strict';
import {run,dock,defaults} from './harness.mjs';
const loud=[1,.83,.57,.31,.62], quiet=[0,0,0,0,0];
function start(settings={},screen=dock()){
  const v=run(settings);
  v.emit('space',screen);
  v.emit('spectrum',loud);
  v.advance(180);
  return v;
}
function check(layer) {
  assert.equal(layer.hit,false);
  assert.ok(layer.opacity>0 && layer.opacity<=1);
  assert.ok(layer.draw.length>0 && layer.draw.length<=500,layer.draw.length);
  for(const op of layer.draw) {
    const [type,...parts]=op.split(' ');
    const color=parts.splice(type==='poly'?1:parts.length-1,1)[0];
    assert.match(color,/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
    assert.ok(parts.every(n=>Number.isFinite(+n)),op);
    if(type==='poly')assert.ok(parts.length>=5 && parts.length%2===1);
    else assert.equal(parts.length,{rect:5,circle:3}[type],op);
  }
}
test('party matches three enabled edges, with icons bouncing together',()=>{
  const v=start(), l=v.first();
  assert.equal(defaults.preset,'party');
  assert.equal(v.pokes.length,7);
  assert.equal(v.watching(),1);
  check(l);
  const d=dock().dock;
  const xy=l.draw.filter(c=>c.startsWith('rect ')).map(c=>c.split(' ').slice(1,3).map(Number));
  for(const test of [(x,y)=>x<d.x,(x,y)=>x>d.x+d.w,(x,y)=>y<d.y,(x,y)=>y>=d.y+d.h-6]){
    assert.ok(xy.some(([x,y])=>test(l.x+x,l.y+y)));
  }
  for(let i=0;i<15;i++){v.emit('spectrum',loud);v.advance(67)}
  assert.equal(v.pokes.length,7);
  v.emit('spectrum',quiet);v.advance(600);
  assert.equal(v.layers.size,0);assert.equal(v.timers.size,0);
});
test('all orientations, only apps and groups, monitor routing and hot unplug',()=>{
  const v=run();
  const screens=[0,1,2,3].map(pos=>dock(pos,'s'+pos));
  screens.forEach(s=>s.dock.items[0].kind='bin');
  v.emit('space',{screens});v.emit('spectrum',loud);v.advance(95);
  assert.equal(v.layers.size,4);assert.equal(v.pokes.length,24);
  for (const [pos,s] of screens.entries()) {
    const l=[...v.layers.values()].find(l=>l.screen===s.id);
    check(l);
    assert.ok(l.x>=0 && l.y>=0 && l.x+l.w<=s.w && l.y+l.h<=s.h);
    for(const p of v.pokes.filter(p=>p.screen===s.id)){
      assert.ok(p.id!==1 && [-p.y,p.x,-p.x,p.y][pos]>0);
    }
  }
  v.emit('space',{screens:[screens[0]]});assert.equal(v.layers.size,1);
  v.emit('space',{});assert.equal(v.layers.size+v.timers.size+v.watching(),0);
});
test('power, visibility, pause and unload clean up subscriptions',()=>{
  const v=start();
  for (const flag of ['full','idle','saver']){
    v.emit('space',{...dock(),[flag]:true});
    assert.equal(v.watching()+v.layers.size+v.timers.size,0);
    v.emit('space',dock());assert.equal(v.watching(),1);
  }
  for (const [pause,resume] of [['lock','unlock'],['suspend','resume']]){
    v.emit('system.'+pause);assert.equal(v.watching(),0);
    v.emit('system.'+resume);assert.equal(v.watching(),1);
  }
  v.act('toggle');assert.equal(v.store.get('enabled'),false);assert.equal(v.watching(),0);
  v.act('control');v.emit('spectrum',loud);v.advance(120);
  v.emit('unload');assert.equal(v.layers.size+v.timers.size+v.watching(),0);
});
test('native controls copy a preset before customization and restore it later',()=>{
  const v=start({preset:'quiet'});
  assert.equal(v.pokes.length,0);
  v.act('top');v.advance(50);
  assert.equal(v.desk.settings.preset,'custom');
  assert.equal(v.desk.settings.ends,'0');assert.equal(v.desk.settings.top,'1');
  assert.equal(v.desk.settings.motion,'off');
  v.act('preset:party');v.act('preset:custom');assert.equal(v.desk.settings.motion,'off');
  v.act('jump','13');assert.equal(v.desk.settings.jump,'13');
  v.act('source','1');v.advance(600);assert.equal(v.layers.size,0);assert.equal(v.watching(),0);
  v.emit('media',{playing:true});assert.equal(v.watching(),1);
  v.emit('media',{playing:false});assert.equal(v.watching(),0);
});
test('near/far suppresses pending and future hits',()=>{
  const v=run({preset:'wave'});
  v.emit('space',dock());v.emit('spectrum',loud);v.advance(16);
  assert.equal(v.pokes.length,1);
  const name=[...v.layers.keys()][0];
  v.emit('layer',{name,type:'near'});
  v.advance(300);v.emit('spectrum',quiet);v.advance(70);v.emit('spectrum',loud);v.advance(260);
  assert.equal(v.pokes.length,1);
  v.emit('layer',{name,type:'far'});
  v.emit('spectrum',quiet);v.advance(70);v.emit('spectrum',loud);v.advance(250);
  assert.equal(v.pokes.length,8);
});
test('independent band hits, swing axis, static and staggered motion',()=>{
  for(const mode of ['sway','sweep','solo','random','off','bands']){
    const v=run({preset:'custom',motion:mode});
    v.emit('space',dock(0,'home',6,5));
    v.emit('spectrum',mode==='bands'?[0,0,1,0,0]:loud);
    v.advance(320);
    assert.equal(v.pokes.length,{sway:5,sweep:5,solo:1,random:1,off:0,bands:1}[mode]);
    if(mode==='bands') assert.equal(v.pokes[0].id,3);
    if(mode==='sway')assert.ok(v.pokes[0].x>0);
    if(mode==='sweep')assert.ok(v.pokes[0].time<v.pokes[4].time);
  }
});
test('all drawing styles stay within host quotas on different Dock widths',()=>{
  for(const style of ['line','bars','dots','mirror','blocks','groups']){
    for(const [m,n,u] of [[0,1,24],[6,7,48],[40,30,36]]){
      const v=start({preset:'custom',style,palette:'custom'},dock(0,'home',m,n,u));
      check(v.first());
      if(style==='line')assert.ok(v.first().draw.some(o=>o.startsWith('poly ')));
    }
  }
  const s=dock();s.dock.w=s.w;s.dock.x=0;
  const v=start({preset:'wings'},s);
  assert.equal(v.first().x,0);check(v.first());
});
test('silent demo expires, releases fake input and restores listener',()=>{
  const v=run();
  v.emit('space',dock());v.act('demo');assert.equal(v.watching(),0);
  v.advance(500);check(v.first());assert.ok(v.pokes.length);
  v.advance(8150);assert.equal(v.layers.size+v.timers.size,0);assert.equal(v.watching(),1);
});
test('album artwork and late replies cannot override newer tracks',async()=>{
  const v=run({preset:'album'});
  const reply=[];
  v.desk.media.cover=()=>new Promise(done=>reply.push(done));
  v.emit('media',{playing:true,title:'A'});v.emit('media',{playing:true,title:'B'});
  reply[1]({pixels:[0xff0000]});reply[0]({pixels:[0x00ff00]});
  await new Promise(r=>setImmediate(r));
  v.emit('space',dock());v.emit('spectrum',loud);v.advance(1070);
  assert.ok(v.first().draw.some(cmd=>/#f[0-9a-f]4[0-9a-f]4[0-9a-f]/.test(cmd)));
});
test('no layer permissions, no activity; no media permission, system mode works',()=>{
  const a=run({},['spectrum']);a.emit('space',dock());assert.equal(a.watching(),0);
  const b=run({},['spectrum','layer']);b.emit('space',dock());assert.equal(b.watching(),1);
  b.emit('space',{screens:[dock(1,'away')]});b.emit('set',{screen:'home'});assert.equal(b.watching(),0);
});
test('motion, top style, palette, glow and sparks work through the panel',()=>{
  const v=start();
  for (const [act,index,id] of [['style',1,'line'],['motion',7,'off'],['palette',3,'custom']]){
    const field=v.desk.ui.find(item=>item.act===act);
    assert.equal(field.drop,true);
    v.act(act,field.options[index]);
    assert.equal(v.desk.settings[act],id);
  }
  v.act('glow','0');v.act('sparks','0');
  v.emit('set',{first:'#7865aa',last:'#7865aa'});
  v.advance(100);
  assert.equal(v.desk.settings.preset,'custom');
  assert.ok(v.first().draw.some(op=>op.startsWith('poly ')&&op.includes('#7865aa')));
});
test('dense drawing and repeated strong hits never exceed the host canvas limit',()=>{
  const s=dock(0,'home',20,42,54);
  s.w=3400;s.dock.x=(s.w-s.dock.w)/2;
  for(const style of ['groups','blocks','bars']){
    const v=start({preset:'custom',style},s);
    for(let i=0;i<3;i++){
      v.emit('spectrum',quiet);v.advance(110);
      v.emit('spectrum',[1,1,1,1,1]);v.advance(185);
      check(v.first());
    }
  }
});

test('follow switch is independent of presets and restores the original motion',()=>{
  const v=run({preset:'party',motion:'sway'});
  const field=key=>v.desk.ui.find(node=>node.act===key);
  assert.equal(field('follow').check,false);
  assert.equal(field('density'),undefined);
  const original=field('motion').value;
  v.act('follow','1');
  assert.equal(field('density').value,40);
  assert.equal(field('motion'),undefined);
  v.act('density','75');
  assert.equal(v.desk.settings.density,'75');
  assert.equal(v.desk.menuItems.find(m=>m.act==='follow').check,true);
  v.act('follow');
  assert.equal(field('motion').value,original);
  assert.equal(v.desk.settings.preset,'party');
  assert.equal(v.desk.settings.motion,'sway');
  v.emit('set',{follow:'1'});v.act('preset:quiet');
  assert.equal(field('density').value,75);
  v.act('follow','0');
  assert.equal(field('motion').value,'静止');
});
test('follow uses physical positions, including asymmetric gaps, on all four edges',()=>{
  for(const pos of [0,1,2,3]){
    const s=dock(pos);
    s.dock.items[1].kind='bin';
    s.dock.items[6].kind='tray';
    const v=run({follow:'1',density:'100'});
    v.emit('space',s);
    v.emit('spectrum',[1,0,0,0,0]);v.advance(80);
    assert.deepEqual(v.pokes.map(p=>p.id),[4]);
    v.emit('spectrum',[0,0,0,0,1]);v.advance(80);
    assert.deepEqual(v.pokes.map(p=>p.id),[4,1]);
    for(const p of v.pokes)assert.ok([-p.y,p.x,-p.x,p.y][pos]>0);
  }
});
test('density controls the number of rising icons and strong columns lift higher',()=>{
  for(const [density,count] of [[10,1],[40,3],[100,7]]){
    const v=run({follow:'1',density:String(density)});
    v.emit('space',dock());
    v.emit('spectrum',[1,.8,.6,.4,.2]);v.advance(80);
    assert.equal(v.pokes.length,count);
    if(count===7){
      const height=id=>-v.pokes.find(p=>p.id===id).y;
      assert.ok(height(4)>height(2) && height(2)>height(1));
    }
    v.advance(275);
    v.emit('spectrum',[1,.8,.6,.4,.2]);v.advance(75);
    v.emit('spectrum',[.5,.4,.3,.2,.1]);v.advance(80);
    assert.equal(v.pokes.length,count);
  }
});
test('follow varies picks, respects hover, cooldown, silence and zero height',()=>{
  const v=run({follow:'1',density:'10',preset:'quiet'});
  const peak=[1,1,1,1,1];
  v.emit('space',dock());
  for(let i=0;i<6;i++){
    v.emit('spectrum',peak);v.advance(130);v.emit('spectrum',quiet);v.advance(170);
  }
  assert.equal(v.pokes.length,6);
  assert.ok(new Set(v.pokes.map(p=>p.id)).size>1);
  const name=[...v.layers.keys()][0];
  v.emit('layer',{name,type:'near'});v.emit('spectrum',peak);v.advance(75);
  assert.equal(v.pokes.length,6);
  v.emit('layer',{name,type:'far'});v.emit('set',{jump:'0'});
  v.emit('spectrum',quiet);v.advance(130);v.emit('spectrum',peak);v.advance(100);
  assert.equal(v.pokes.length,6);
  v.emit('spectrum',quiet);v.advance(650);assert.equal(v.layers.size+v.timers.size,0);
  const one=run({follow:'1'});
  one.emit('space',dock(0,'home',6,1));
  for(let i=0;i<4;i++){
    one.emit('spectrum',peak);one.advance(70);one.emit('spectrum',quiet);one.advance(70);
  }
  assert.equal(one.pokes.length,2);
  assert.ok(one.pokes[1].time-one.pokes[0].time>=250);
});
