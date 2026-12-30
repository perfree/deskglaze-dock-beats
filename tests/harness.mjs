// Deterministic clock and the subset of API 11 used by main.js.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

export const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
export const ini = readFileSync(new URL('../plugin.ini', import.meta.url), 'utf8');
export const perms = ini.match(/^permissions=(.+)$/m)[1].split(',');
export const defaults = Object.fromEntries([...ini.matchAll(/^set=(\w+)\s*\|[^|]+\|\s*(.+)$/gm)].map(([,k,v]) => {
  const parts = v.trim().split(/\s+/);
  const value = parts[0]==='choice' ? v.split(';')[0].split(':')[1] : parts[parts[0]==='slider'?4:1];
  return [k,value];
}));
export function dock(pos=0,id='home',margin=6,count=7,unit=48) {
  const w=1440,h=1000, vertical=pos===1||pos===2;
  const length=count*(unit+9)+14;
  const depth=unit+16+margin+(pos?Math.min(6,margin):0);
  const x=vertical ? (pos===1 ? 0 : w-depth) : (w-length)/2;
  const y=vertical ? (h-length)/2 : (pos===3 ? 0 : h-depth);
  const items=Array.from({length:count},(_,i)=>{
    const u=11.5+i*(unit+9), v=margin+9;
    return {kind:i===1?'group':'app',id:i+1,w:unit,h:unit,
      x:vertical ? (pos===1 ? v : w-v-unit) : x+u, y:vertical ? y+u : (pos===3 ? v : h-v-unit)};
  });
  return {id,w,h,hz:60,scale:1,home:id==='home',dock:{pos,x,y,w:vertical?depth:length,h:vertical?length:depth,items}};
}
export function run(settings={},permissions=perms) {
  let now=100000, id=0, seed=81;
  const timers=new Map(), listeners=new Map(), layers=new Map(), pokes=[], store=new Map();
  function on(name,f) {
    if (!listeners.has(name)) listeners.set(name,new Set());
    const set=listeners.get(name);
    set.add(f);
    return ()=>set.delete(f);
  }
  function emit(name,data) {
    if(name==='set') Object.assign(desk.settings,data);
    for (const f of [...listeners.get(name)||[]]) f(data);
  }
  function advance(ms) {
    const to=now+ms;
    let n=0;
    for(;;){
      const entry=[...timers.entries()].sort((a,b)=>a[1].t-b[1].t)[0];
      if(!entry || entry[1].t>to)break;
      if(++n>2000)throw Error('runaway timers');
      now=entry[1].t;
      timers.delete(entry[0]);
      entry[1].f();
    }
    now=to;
  }
  const desk={
    permissions,settings:{...defaults,...settings},lang:'zh',on,
    media:{onSpectrum:f=>on('spectrum',f),on:f=>on('media',f),get:async()=>null,cover:async()=>null},
    bar(){},menu(v){desk.menuItems=v},panel(v){desk.ui=v},control(v){desk.tile=v},notify(){},
    storage:{get:(k,d)=>store.get(k)??d,set:(k,v)=>store.set(k,v)},set(k,v){desk.settings[k]=v},
    layer(name,v){if(v)layers.set(name,v);else layers.delete(name)},
    dock:{poke(id,v){pokes.push({id,...v,time:now})}},
  };
  const math=Object.create(Math);
  math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const context=vm.createContext({desk,Math:math,Date:{now:()=>now},
    setTimeout(f,ms){timers.set(++id,{f,t:now+ms});return id},clearTimeout(i){timers.delete(i)}});
  new vm.Script(src,{filename:'main.js'}).runInContext(context);
  return {emit,advance,desk,timers,layers,pokes,store,context,now:()=>now,act:(act,text='')=>emit('act',{act,text}),
    watching:()=>listeners.get('spectrum')?.size||0,first:()=>[...layers.values()][0]};
}
