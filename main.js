/// <reference path="./deskglaze.d.ts" />
// Dock Beats · DeskGlaze API 11. All lengths are logical screen units.
'use strict';

const tr = (zh, en) => desk.lang === 'zh' ? zh : en;
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const round = n => Math.round(n * 10) / 10;
const mix = (a, b, t) => a + (b - a) * t;
const lerp = (a, b, t) => a.map((c, i) => mix(c, b[i], t));
// Formatting decimals is slow in QuickJS, and every frame writes the same few thousand values.
// Tenths index a dense array: an array read is several times cheaper than a Map lookup.
const digits = [];
for (let i = 0; i < 20000; i++) digits.push('');
function str(n) {
  const k = Math.round(n * 10);
  return digits[k] || (k >= 0 && k < 20000 ? digits[k] = String(k / 10) : String(k / 10));
}
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const hex = v => HEX[Math.round(clamp(v, 0, 255))];
const rgb = x => [x >> 16 & 255, x >> 8 & 255, x & 255];
const ink = c => '#' + c.map(hex).join('');
const AURORA = [[112, 246, 255], [219, 211, 255], [255, 160, 205]];
const presets = {
  party: { ends: true, top: true, base: true, motion: 'all', style: 'bars', palette: 'aurora', glow: true, sparks: true },
  wings: { ends: true, top: false, base: false, motion: 'solo', style: 'bars', palette: 'aurora', glow: false, sparks: false },
  quiet: { ends: false, top: false, base: true, motion: 'off', style: 'bars', palette: 'aurora', glow: true, sparks: false },
  wave:  { ends: false, top: true, base: false, motion: 'wave', style: 'line', palette: 'rainbow', glow: false, sparks: false },
  album: { ends: true, top: false, base: true, motion: 'off', style: 'bars', palette: 'album', glow: true, sparks: false },
  icons: { ends: false, top: false, base: false, motion: 'bands', style: 'bars', palette: 'aurora', glow: false, sparks: false },
};
const names = {
  party: tr('霓虹派对','Neon party'), wings: tr('双翼','Wings'), quiet: tr('微光','Soft glow'),
  wave: tr('音浪','Wave'), album: tr('专辑氛围','Album'), icons: tr('跳舞的图标','Dancing icons'),
  custom: tr('自定义','Custom'),
};
const motions = {
  all: tr('同时跳动','Together'), wave: tr('中心扩散','Center out'), sweep: tr('依次弹起','Ripple'),
  solo: tr('轮流轻跳','One by one'), bands: tr('按频段跳动','Frequency bands'), random: tr('随机跳动','Random'),
  sway: tr('左右摇摆','Sway'), off: tr('静止','Still'),
};
const styles = {
  bars:tr('圆角音柱','Bars'), line:tr('连续波浪','Wave'), dots:tr('跳动圆点','Dots'),
  blocks:tr('像素方块','Blocks'), mirror:tr('镜像音柱','Mirror'), groups:tr('每个图标一组','Clusters'),
};
const palettes = {
  aurora:tr('冰蓝桃粉','Ice and peach'), album:tr('专辑封面','Cover art'),
  rainbow:tr('流动彩虹','Rainbow'), custom:tr('自选渐变','Custom'),
};
const choices = {motion:motions, style:styles, palette:palettes};
const has = permission => desk.permissions.includes(permission);
const settings = desk.settings;
function config() {
  const preset = Object.hasOwn(names, settings.preset) ? settings.preset : 'party';
  const values = { ...(presets[preset] || presets.party) };
  if (preset === 'custom') {
    for (const k of Object.keys(values)) {
      if (settings[k] != null) values[k] = typeof values[k] === 'boolean' ? settings[k] === '1' : settings[k];
    }
  }
  const num = (k, d, min, max) => clamp(Number.isFinite(+settings[k]) ? +settings[k] : d, min, max);
  const color = (k, def) => /^#[0-9a-f]{6}$/i.test(settings[k]) ? rgb(parseInt(settings[k].slice(1), 16)) : def;
  return {
    ...values, preset, mediaOnly: settings.source === 'media', home: settings.screen === 'home',
    gradient: [color('first', AURORA[0]), color('last', AURORA[2])],
    follow: settings.follow === '1', density: num('density', 40, 10, 100),
    jump: num('jump', 21, 0, 35) / 100, height: num('height', 42, 12, 100),
    gain: num('gain', 100, 40, 180) / 100, alpha: num('alpha', 95, 20, 100) / 100,
    avoid: settings.avoid !== '0', fps: num('fps', 30, 15, 60),
  };
}

let cfg = config(), enabled = desk.storage.get('enabled', true);
let space, playing = false, track = '', mediaRev = 0, coverRev = 0, retry;
let colors = AURORA, goal = AURORA, demoUntil = 0, locked = false, suspended = false;
const screens = new Map();
let serial = 0, stopSpectrum, timer, lastFrame = 0, lastSample = 0;
const five = () => Array(5).fill(0);
let levels = five(), signal = five(), mean = five(), lastRise = five().fill(-Infinity);
let lastKick = -Infinity, fade = 0, lastDemo = 0;

// Pick a saturated cluster, ignoring very dark and neutral pixels. The host gives packed RGB.
function coverPalette(pixels) {
  const groups = new Map();
  for (const v of pixels || []) {
    const c = rgb(v), high = Math.max(...c), chroma = high - Math.min(...c);
    if (high < 55 || chroma < 26) continue;
    const key = (c[0] >> 5) * 64 + (c[1] >> 5) * 8 + (c[2] >> 5);
    const bin = groups.get(key) || { score: 0, color: c };
    bin.score += chroma;
    groups.set(key, bin);
  }
  const best = [...groups.values()].sort((a,b) => b.score - a.score);
  if (!best.length) return AURORA;
  const bright = c => c.map(v => 65 + v * 190 / Math.max(...c));
  const a = bright(best[0].color);
  const other = best.find(o => bright(o.color).some((x, i) => Math.abs(x - a[i]) > 94));
  const b = other ? bright(other.color) : lerp(a, [252, 241, 225], .72);
  return [a, lerp(a, b, .48), b];
}

function refreshCover() {
  const token = ++coverRev;
  clearTimeout(retry);
  if (!enabled || cfg.palette !== 'album' || !has('media') || !playing) {
    goal = AURORA;
    return;
  }
  async function load(attempt) {
    try {
      const cover = await desk.media.cover();
      if (token !== coverRev) return;
      if (cover?.pixels?.length) goal = coverPalette(cover.pixels);
      else if (attempt < 2) retry = setTimeout(() => load(attempt + 1), 550 * (attempt + 1));
      else goal = AURORA;
    } catch { if (token === coverRev) goal = AURORA; }
  }
  load(0);
}
function mediaChanged(state) {
  ++mediaRev;
  const key = JSON.stringify([state?.title, state?.artist]);
  const next = !!state?.playing;
  if (key === track && playing === next) return;
  track = key;
  playing = next;
  refreshCover();
  sync();
  controls();
}
function readMedia() {
  if (!has('media')) return;
  const token = ++mediaRev;
  desk.media.get().then(m => { if (token === mediaRev) mediaChanged(m); }).catch(() => {});
}

// u runs along the Dock. v grows towards the desktop from its screen-facing edge.
// space.dock includes the outer gap, and on side/top Docks also a small reserve.
function layout(s) {
  const d = s.dock, pos = d.pos || 0, vertical = pos === 1 || pos === 2;
  const length = vertical ? d.h : d.w, depth = vertical ? d.w : d.h;
  const origin = vertical ? d.y : d.x, axis = vertical ? s.h : s.w;
  const outer = pos === 0 ? d.y + d.h : pos === 1 ? d.x : pos === 2 ? d.x + d.w : d.y;
  const dir = pos === 1 || pos === 3 ? 1 : -1;
  const icons = (d.items || []).filter(i => i.w > 0 && i.h > 0).map(i => {
    const coord = vertical ? i.x : i.y, size = vertical ? i.w : i.h;
    const u = (vertical ? i.y + i.h/2 : i.x + i.w/2) - origin;
    return { id: i.id, kind: i.kind, u, size, foot: dir * (coord - outer) - (dir < 0 ? size : 0) };
  }).sort((a,b) => a.u - b.u);
  const unit = icons.length ? Math.min(...icons.map(i => i.size)) : Math.max(12, depth - 22);
  const foot = icons.length ? Math.min(...icons.map(i => i.foot)) : 9;
  // Host padding is 7 above and 9 below the icon, with extra height split evenly.
  const gap = clamp(pos === 0 ? 2 * foot + unit - depth - 2 : foot - 9, 0, 40);
  const edge = clamp(gap, 0, Math.max(0, foot - 6));
  const inside = depth - (pos === 0 ? 0 : Math.min(edge, 6));
  const room = Math.min(origin, axis - origin - length);
  const spacing = cfg.ends ? Math.max(0, Math.min(unit * .19, room / 6.5, 11)) : 0;
  const inset = cfg.ends && spacing < 2.5;
  const pad = inset ? 0 : Math.ceil(spacing * 6.4);
  const head = Math.max(cfg.top ? cfg.height + 9 : 0, cfg.sparks ? 67 : 0, inset ? 24 : 0);
  const maxV = dir > 0 ? (vertical ? s.w : s.h) - outer : outer;
  const reach = Math.min(maxV, Math.ceil(depth + head));
  const start = Math.max(0, origin - pad), end = Math.min(axis, origin + length + pad);
  const cross = dir < 0 ? outer - reach : outer;
  const rect = vertical ? { x: cross, y: start, w: reach, h: end-start } : { x: start, y: cross, w: end-start, h: reach };
  function point(u,v) {
    const a = round(origin - start + u), b = round(dir < 0 ? reach - v : v);
    return vertical ? [b,a] : [a,b];
  }
  const stripPad = Math.min(length*.27, Math.max(8,unit*.31, inset ? 35 : 0));
  return { rect, point, shift: origin - start, reach, length, inside, edge, foot, unit, vertical, dir, spacing, inset,
    pad:stripPad, span:length-2*stripPad,
    apps: icons.filter(i => i.kind === 'app' || i.kind === 'group') };
}

function closeLayer(view) {
  if (view.shown) desk.layer(view.name, null);
  view.shown = view.near = false;
  view.jobs = [];
  view.sparks = [];
}
function relayout() {
  const keep = new Set();
  const list = space?.screens?.length ? space.screens : space ? [space] : [];
  for (const s of list) {
    if (!s.dock || s.dock.w <= 0 || s.dock.h <= 0 || s.full || s.saver || s.idle || (cfg.home && s.home === false)) continue;
    const id = s.id || '';
    const geo = layout(s);
    if (geo.rect.w < 1 || geo.rect.h < 1) continue;
    keep.add(id);
    const view = screens.get(id) || { id, name: 'beats-' + ++serial, near: false, shown: false,
      jobs: [], sparks: [], turns: 0, cooldown: new Map(), damp: 1 };
    if (view.geo && (view.geo.vertical !== geo.vertical || view.geo.dir !== geo.dir)) closeLayer(view);
    view.geo = geo;
    screens.set(id, view);
  }
  for (const [id, view] of screens) if (!keep.has(id)) {
    closeLayer(view);
    screens.delete(id);
  }
  sync();
}

// Trigger once per onset. The native spring runs for 900 ms, so never poke on every frame.
function react(view, now, kick, rises) {
  if (view.near && cfg.avoid) return;
  const { apps, unit, length } = view.geo;
  if (kick && cfg.sparks) {
    const count = Math.min(8, Math.floor(length / 34));
    for (let i = 0; i < count; i++) {
      view.sparks.push({ t: now, at: (i + Math.random()) / count, speed: 46 + 58 * Math.random(),
        vx: Math.random() * 36 - 18, r: .9 + Math.random() * 1.4 });
    }
    if (view.sparks.length > 24) view.sparks.splice(0, view.sparks.length - 24);
  }
  if (cfg.follow || !apps.length || cfg.motion === 'off' || !cfg.jump) return;
  const turn = kick ? view.turns++ : view.turns;
  const chosen = Math.floor(Math.random() * apps.length);
  const mid = (apps.length - 1) / 2;
  const delay = Math.min(48, 310 / Math.max(1, apps.length - 1));
  for (let i = 0; i < apps.length; i++) {
    const item = apps[i], band = Math.min(4, Math.floor((i + .5) * 5 / apps.length));
    if (cfg.motion === 'bands' ? !rises[band] : !kick) continue;
    if (cfg.motion === 'solo' && i !== turn % apps.length) continue;
    if (cfg.motion === 'random' && i !== chosen) continue;
    const dist = Math.abs(i - mid);
    const lag = cfg.motion === 'wave' ? (dist - mid % 1) * delay : cfg.motion === 'sweep' ? i * delay : 0;
    const power = cfg.motion === 'bands' ? signal[band] : Math.max(signal[0], signal[1]);
    const scale = cfg.motion === 'solo' ? .66 : cfg.motion === 'wave' ? 1 - .36 * dist / Math.max(mid,1) : 1;
    const amp = unit * cfg.jump * scale * (.52 + .48 * power);
    const across = cfg.motion === 'sway' ? (turn % 2 ? -1 : 1) * amp * .72 : 0;
    view.jobs.push({ id: item.id, due: now + lag, across, lift: across ? amp * .24 : amp });
  }
}
// Rank only rising columns. Each app samples the same mirrored spectrum as the
// strip, using its actual screen position rather than its index in the app list.
function followColumns(view, now, previous) {
  if (!cfg.jump || (cfg.avoid && view.near)) return;
  const { apps, unit, pad, span } = view.geo;
  const rising = [];
  for (const item of apps) {
    if (view.cooldown.get(item.id) > now) continue;
    const t = (item.u - pad) / span;
    const power = columnEnergy(t, signal);
    const rise = power - columnEnergy(t, previous);
    if (power < .16 || rise < .055 || power < columnEnergy(t, mean) + .045) continue;
    // Vary the selection even for mirror pairs, while favoring stronger attacks.
    const score = (.6 * rise + .4 * power) * (.6 + Math.random() * .8);
    rising.push({ id:item.id, power, score });
  }
  if (!rising.length) return;
  rising.sort((a,b) => b.score - a.score);
  const count = Math.max(1, Math.round(rising.length * cfg.density / 100));
  for (let i=0; i<count; i++) {
    const { id, power } = rising[i];
    const lift = unit * cfg.jump * power * (.88 + .12 * Math.random());
    view.jobs.push({ id, due: now, across:0, lift });
  }
}

function flush(view, now) {
  if (cfg.avoid && view.near) view.jobs = [];
  const { apps, dir, vertical } = view.geo;
  view.jobs = view.jobs.filter(job => {
    if (job.due > now) return true;
    if (now - job.due > 150 || (view.cooldown.get(job.id) || 0) > now || !apps.some(i => i.id === job.id)) return false;
    const v = job.lift * dir;
    desk.dock.poke(job.id, { screen: view.id, x: vertical ? v : job.across, y: vertical ? job.across : v });
    view.cooldown.set(job.id, now + 250);
    return false;
  });
  for (const [id, until] of view.cooldown) if (until < now) view.cooldown.delete(id);
}
function sample(raw, now) {
  const next = five().map((_,i) => clamp((Number(raw?.[i]) || 0) * cfg.gain));
  const rises = next.map((value,i) => {
    const edge = value > .22 && value > mean[i] * 1.23 + .085 && value - signal[i] > .075 && now - lastRise[i] > 255;
    mean[i] = mix(mean[i], value, .17);
    if (edge) lastRise[i] = now;
    return edge;
  });
  const previous = signal;
  signal = next;
  lastSample = now;
  const kick = (rises[0] || (rises[1] && next[1] > .45)) && now - lastKick > 270;
  if (kick) lastKick = now;
  for (const view of screens.values()) {
    if (kick || (!cfg.follow && cfg.motion === 'bands' && rises.some(Boolean))) react(view, now, kick, rises);
    if (cfg.follow) followColumns(view, now, previous);
  }
  if (Math.max(...next) > .01 || fade > 0) wake();
}

// Gradient colors depend only on the position until the source colors change.
let inks = new Map(), inkFrom;
function palette(t, now) {
  if (cfg.palette === 'rainbow') {
    const a = 5.5*t - now/1370;
    return '#' + hex(179 + 76 * Math.cos(a)) + hex(179 + 76 * Math.cos(a - 2.094)) + hex(179 + 76 * Math.cos(a - 2 * 2.094));
  }
  const cs = cfg.palette === 'custom' ? cfg.gradient : cfg.palette === 'album' ? colors : AURORA;
  if (inkFrom !== cs || inks.size > 1000) { inks.clear(); inkFrom = cs; }
  let color = inks.get(t);
  if (color === undefined) {
    color = ink(cs.length === 2 ? lerp(cs[0],cs[1],t) : t < .5 ? lerp(cs[0],cs[1],t*2) : lerp(cs[1],cs[2],t*2-1));
    inks.set(t, color);
  }
  return color;
}
function energy(t, bands = levels) {
  const f = t <= 0 ? 0 : t >= 1 ? 4 : t * 4, a = f >= 3 ? 3 : Math.floor(f);
  return bands[a] + (bands[a+1] - bands[a]) * (f-a);
}
function columnEnergy(t, bands = levels) {
  return energy(Math.abs(2*t-1), bands);
}
// The parts of a bar that stay the same between frames. Only its height moves.
function bone(geo, u, width, radius, color = '') {
  const along = str(round(geo.shift + u) - width/2), size = str(width), tail = ' ' + str(radius) + ' ' + color;
  return geo.vertical ? ['rect ', ' ' + along + ' ', ' ' + size + tail] : ['rect ' + along + ' ', ' ' + size + ' ', tail];
}
// Where a column reads the mirrored spectrum: lower band index and the fraction towards the next.
function tap(t) {
  const f = Math.abs(2*t-1) * 4, a = Math.min(3, Math.floor(f));
  return [a, f-a];
}
// Evenly spaced columns, rebuilt when the layout or the settings change.
function strip(geo, key, count, make) {
  let kept = geo[key];
  if (!kept || kept.cfg !== cfg) {
    kept = geo[key] = { cfg, list: Array.from({ length: count }, (_, i) => make(i, (i+.5)/count)) };
  }
  return kept.list;
}
function paint(view, now, dt) {
  const { rect, point, shift, reach, dir, length: L, inside, edge, unit, foot, vertical, spacing, inset, apps } = view.geo;
  const draw = [];
  const dim = cfg.avoid && view.near;
  view.damp = mix(view.damp, dim ? .28 : 1, 1 - Math.exp(-dt / (dim ? 58 : 210)));
  const intensity = view.damp, phase = now - lastKick;
  function bar(u, v, width, height, color, radius = width/2) {
    if (width <= 0 || height <= 0) return;
    const a = round(shift + u), b = round(dir < 0 ? reach - (v + height/2) : v + height/2);
    const along = str(a - width/2), across = str(b - height/2);
    draw.push(vertical
      ? 'rect ' + across + ' ' + along + ' ' + str(height) + ' ' + str(width) + ' ' + str(radius) + ' ' + color
      : 'rect ' + along + ' ' + across + ' ' + str(width) + ' ' + str(height) + ' ' + str(radius) + ' ' + color);
  }
  // Same output as bar(), for a prepared bone. Runs hundreds of times a frame, so str() is spelled out.
  const texts = digits, near = Math.round, down = dir < 0;
  function grow(b, v, height, color) {
    if (height <= 0) return;
    const half = height/2, a = near((near((down ? reach - (v + half) : v + half) * 10) / 10 - half) * 10), h = near(height * 10);
    draw.push(b[0] + (texts[a] || str(a/10)) + b[1] + (texts[h] || str(h/10)) + b[2] + color);
  }
  // Cover colors fade between tracks and the rainbow keeps flowing, so those are looked up every frame.
  const still = cfg.palette === 'aurora' || cfg.palette === 'custom';
  function dot(u,v,r,color) {
    const [x,y] = point(u,v);
    draw.push('circle ' + str(x) + ' ' + str(y) + ' ' + str(r) + ' ' + color);
  }

  // On a full-width Dock the two groups move to the inner corners.
  if (cfg.ends) {
    const gap = inset ? Math.min(5,L/17) : spacing;
    for (let i=0;i<5;i++) {
      const t = i/4, color = palette(t, now);
      const u = inset ? gap*(5.8-i) : -gap*(i+1.5);
      const size = (inset ? 18 : Math.min(92,inside-edge)) * (.11 + .82*levels[i]*intensity);
      const start = inset ? inside + 3 : (inside+edge-size)/2;
      for (const pos of [u,L-u]) {
        if (cfg.glow && !inset) bar(pos,start-2,gap*.94,size+4,color+'39');
        bar(pos,start,gap*.58,size,color);
      }
    }
  }

  const { pad, span } = view.geo;
  const baseline = inside + 4;
  if (cfg.top) {
    const H = cfg.height, style = cfg.style;
    const count = clamp(Math.round(span/6.6), 5, style === 'blocks' ? 48 : 115);
    const step = span/count;
    const path = [];
    function column(u,t,value,width) {
      const size = 2 + (H-2)*value*intensity;
      // The line is colored per segment below, so skip the per-column color.
      if (style === 'line') {
        path.push(...point(u,baseline+size));
        return;
      }
      const color = palette(t, now);
      if (style === 'dots') {
        dot(u,baseline+size,Math.min(width/2,2.8),color);
        dot(u,baseline+size*.67,Math.min(width/3,1.5),color+'88');
      } else if (style === 'blocks') {
        const n = Math.min(5,Math.ceil(size/H*5));
        for (let k=0;k<n;k++) bar(u,baseline+k*H/5,width,H/5-1.2,color, .7);
      } else {
        const v = style === 'mirror' ? baseline + (H-size)/2 : baseline;
        if (cfg.glow && (style !== 'groups' || apps.length <= 25)) bar(u,v-1,width+2,size+2,color+'27');
        bar(u,v,width,size,color);
      }
    }
    if (style === 'groups' && apps.length && apps.length <= 125) {
      // Leave room for the other edges under the 500-command canvas limit.
      const n = apps.length <= 50 ? 5 : apps.length <= 83 ? 3 : 2;
      const gap = Math.min(unit*.7/n,8);
      for (const item of apps) {
        for (let j=0;j<n;j++) {
          const u = item.u + (j-(n-1)/2)*gap;
          const power = cfg.follow ? columnEnergy((u-pad)/span) : energy(j/(n-1));
          column(u,item.u/L,power,gap*.59);
        }
      }
    } else if (style === 'bars' || style === 'mirror') {
      const wide = Math.min(8,step*.61), beat = phase < 650, sway = levels[4]*3;
      const cols = strip(view.geo, 'topBars', count, (i,t) => {
        const color = still ? palette(t,now) : '', u = pad+span*t, [a,f] = tap(t);
        return { t, a, f, dist: Math.abs(2*t-1), turn: 1.57*i, body: bone(view.geo,u,wide,wide/2,color),
          halo: cfg.glow && bone(view.geo,u,wide+2,(wide+2)/2,color) };
      });
      for (const c of cols) {
        const band = levels[c.a] + (levels[c.a+1] - levels[c.a]) * c.f;
        const ripple = beat ? Math.exp(-Math.pow((c.dist - phase/490)*5,2)) : 0;
        const value = clamp(band*(.82 + .18*Math.cos(c.turn + sway))*.9 + .25*ripple);
        const size = 2 + (H-2)*value*intensity, v = style === 'mirror' ? baseline + (H-size)/2 : baseline;
        const color = still ? '' : palette(c.t, now);
        if (c.halo) grow(c.halo, v-1, size+2, color+'27');
        grow(c.body, v, size, color);
      }
    } else {
      for (let i=0;i<count;i++) {
        const t = (i+.5)/count, dist = Math.abs(2*t-1);
        const band = columnEnergy(t);
        // Correlated detail within each band, with a traveling crest on bass transients.
        const ripple = phase < 650 ? Math.exp(-Math.pow((dist - phase/490)*5,2)) : 0;
        const grain = style === 'line' ? 1 : .82 + .18*Math.cos(1.57*i + levels[4]*3);
        const value = clamp(band*grain*.9 + .25*ripple);
        column(pad+span*t,t,value,Math.min(8,step*.61));
      }
      if (path.length) {
        for (let i=0;i<path.length-2;i+=8) {
          const coords = path.slice(i,i+10).join(' '), color = palette(i/path.length,now);
          draw.push('poly 5 '+color+'30 '+coords, 'poly 2.3 '+color+' '+coords);
        }
      }
    }
  }
  if (cfg.base || cfg.glow) {
    // Keep clear of the running indicators even if the user selected a zero margin.
    const offset = edge > 11 ? 3 : 1;
    const H = clamp(Math.min(foot-7, edge-offset), 1.6, 20);
    const count = clamp(Math.round(span/5.4),5,106);
    const step = span/count;
    const pos = Math.max(H,edge-offset), sway = levels[2]*3, wide = Math.min(step*.66,7);
    const cols = strip(view.geo, 'baseBars', count, (i,t) => {
      const u = pad+t*span, color = still ? palette(t,now) : '', [a,f] = tap(t);
      return { t, a, f, turn: i*1.42, body: bone(view.geo,u,wide,wide/2,color),
        halo: cfg.glow && i%2 === 0 && bone(view.geo,u,step*2.1,1,color),
        line: cfg.glow && i%4 === 0 && bone(view.geo,u,step*4.1,.7,color) };
    });
    for (const c of cols) {
      const t = c.t, color = still ? '' : palette(t,now);
      const v = levels[c.a] + (levels[c.a+1] - levels[c.a]) * c.f;
      if (c.halo) {
        const beam = .5+.5*Math.cos(6.28*t-now/700);
        const glow = (32+108*beam)*(.38+levels[0]*.62)*intensity;
        const halo = Math.min(H,2.4+5.5*beam);
        grow(c.halo,pos-halo,halo,color+hex(.48*glow));
        if (c.line) grow(c.line,pos-1.5,1.5,color+hex(glow));
      }
      if (cfg.base) {
        const size = 1 + (H-1)*v*intensity*(.83+.17*Math.cos(c.turn+sway));
        grow(c.body,pos-size,size,color+hex(115+v*140));
      }
    }
  }
  view.sparks = view.sparks.filter(p => {
    const age = (now-p.t)/1000;
    if (age >= .68 || dim || !cfg.sparks) return false;
    const u = p.at*L+p.vx*age, lift = age*(p.speed-68*age);
    dot(u,inside+5+lift,p.r,palette(p.at,now)+hex(236*(1-age/.68)));
    return true;
  });

  // A non-empty, transparent canvas keeps near/far events alive in icon-only mode.
  if (!draw.length) draw.push('circle 0 0 1 #00000000');
  desk.layer(view.name, { ...rect, screen: view.id, hit:false, near:cfg.avoid?8:0,
    opacity:round(100*cfg.alpha*fade*(.58+.42*intensity))/100, draw });
  view.shown = true;
}

// A single clock serves all monitors. Stable readings are not resent by API 11.
function wake() {
  if (timer === undefined) timer = setTimeout(frame, 1);
}
function reset() {
  clearTimeout(timer);
  timer = undefined;
  for (const v of screens.values()) {
    closeLayer(v);
    v.cooldown.clear();
    v.damp = 1;
  }
  fade = lastFrame = lastSample = lastDemo = 0;
  signal = five();
  levels = five();
  mean = five();
  lastRise.fill(-Infinity);
  lastKick = -Infinity;
}
function sync() {
  const active = enabled && has('layer') && !locked && !suspended && screens.size > 0 &&
    !space?.full && !space?.saver && !space?.idle &&
    (cfg.top || cfg.ends || cfg.base || cfg.glow || cfg.sparks || ((cfg.follow || cfg.motion !== 'off') && cfg.jump));
  const need = active && !demoUntil && has('spectrum') && (!cfg.mediaOnly || playing);
  if (!need && stopSpectrum) {
    stopSpectrum();
    stopSpectrum = undefined;
    signal = five();
    for (const view of screens.values()) view.jobs = [];
  }
  if (!active) {
    if (demoUntil) { demoUntil = 0; controls(); }
    reset();
    return;
  }
  if (need && !stopSpectrum) {
    stopSpectrum = desk.media.onSpectrum(b => { if (stopSpectrum) sample(b, Date.now()); });
  }
  if (demoUntil || fade || Math.max(...signal) > .01) wake();
}
function demoBands(elapsed) {
  const t = elapsed / 545, f = t % 1;
  const beat = Math.exp(-5*f) * (Math.floor(t)%2 ? .55 : 1);
  return [beat, .24 + beat*.67, .39+.29*Math.sin(t*3.5), .13+.75*Math.exp(-5*((t+.52)%1)),
    .13+.76*Math.exp(-4*((t*2+.18)%1))];
}
function frame() {
  const now = Date.now();
  const dt = lastFrame ? clamp(now-lastFrame, 1, 96) : 33;
  lastFrame = now;
  // Keep the timer marked pending while the synthetic sample is processed.
  if (demoUntil && now >= demoUntil) {
    demoUntil = 0;
    signal = five();
    controls();
    sync();
  } else if (demoUntil && now-lastDemo >= 60) {
    lastDemo = now;
    sample(demoBands(8000 - (demoUntil-now)), now);
  }
  timer = undefined;
  const active = Math.max(...signal) > .01;
  fade = clamp(fade + (active ? dt/170 : -dt/410));
  if (!fade && !active) { reset(); return; }
  levels = levels.map((v,i) => mix(v,signal[i],1-Math.exp(-dt/(signal[i]>v ? 38 : 148))));
  if (cfg.palette === 'album') colors = colors.map((v,i) => lerp(v,goal[i],1-Math.exp(-dt/320)));
  for (const v of screens.values()) {
    flush(v, now);
    if (cfg.top || cfg.base || cfg.ends || cfg.glow || cfg.sparks || !v.shown || v.redraw) {
      paint(v,now,dt);
      v.redraw = false;
    }
  }
  // After the last sample, settle the springs and stop redrawing a constant signal.
  if (demoUntil || !active || now-lastSample < 1100 || [...screens.values()].some(v => v.jobs.length)) {
    timer = setTimeout(frame, Math.max(1,Math.round(1000/cfg.fps) - (Date.now()-now)));
  }
}
function demo() {
  if (!demoUntil && (!screens.size || !has('layer'))) {
    desk.notify({title:tr('请先显示 Dock 并允许图层权限','Show the Dock and allow layers first')});
    return;
  }
  if (!enabled) { enabled = true; desk.storage.set('enabled',true); refreshCover(); }
  demoUntil = demoUntil ? 0 : Date.now()+8000;
  reset();
  sync();
  controls();
}
function update() {
  const old = cfg;
  cfg = config();
  if (old.palette !== cfg.palette) refreshCover();
  for (const v of screens.values()) {
    v.jobs = [];
    v.redraw = true;
    if (!cfg.avoid) v.near = false;
  }
  relayout();
  controls();
}
function write(values) {
  for (const [key, value] of Object.entries(values)) {
    const str = typeof value === 'boolean' ? (value?'1':'0') : String(value);
    if (settings[key] === str) continue;
    settings[key] = str;
    desk.set(key,str);
  }
  update();
}
function customize(patch) {
  write({ ...presets[cfg.preset], ...patch, preset:'custom' });
}

const title = tr('Dock 律动','Dock Beats'), glyph = 'E9D9';
const followLabel = tr('图标跟随音柱','Follow spectrum bars');
const options = [
  ['ends',tr('双侧音柱','Side bars')], ['top',tr('顶部频谱','Inner spectrum')], ['base',tr('底部短条','Outer strip')],
];
function controls() {
  const toggle = enabled ? tr('暂停律动','Pause') : tr('开启律动','Enable');
  const preview = demoUntil ? tr('结束演示','End demo') : tr('无声演示 8 秒','Silent demo · 8s');
  const state = !enabled ? tr('已暂停','Paused') : demoUntil ? tr('演示中','Demo') :
    !has('layer') || !has('spectrum') ? tr('请允许图层和频谱','Allow layers and spectrum') :
    cfg.mediaOnly && !playing ? tr('等待媒体播放','Waiting for media') : names[cfg.preset];
  desk.bar({ icon:glyph, text:'', ...(!enabled ? {color:'#92929A'} : {}) });
  desk.control({ text:title, sub:state, icon:glyph, check:enabled, act:'toggle' });
  desk.menu([
    {text:toggle, act:'toggle'}, {text:preview,act:'demo'}, {sep:true},
    ...Object.entries(names).map(([key,label]) => ({text:label,check:key===cfg.preset,act:'preset:'+key})),
    {sep:true}, {text:followLabel, check:cfg.follow, act:'follow'},
    ...options.map(([k,text]) => ({text,check:cfg[k],act:k})),
  ]);
  const button = (text,act,check=false) => ({tag:'button',text,act,check});
  const pick = (k,text) => ({tag:'select',text,options:Object.values(choices[k]),drop:true,value:choices[k][cfg[k]],act:k});
  const picks = Object.keys(presets).map(k => ({tag:'cell', text:names[k], act:'preset:'+k, check:cfg.preset===k, cols:3}));
  desk.panel([
    {tag:'title',text:title,right:state},
    button(toggle,'toggle'),button(preview,'demo'),
    {tag:'gap'},...picks,
    {tag:'gap'},...options.map(([k,text]) => button(text,k,cfg[k])),
    {tag:'gap'}, {tag:'switch', text:followLabel, check:cfg.follow, act:'follow'},
    cfg.follow
      ? {tag:'slider',text:tr('跟随密度','Follow density'),value:cfg.density,min:10,max:100,step:5,right:cfg.density+'%',act:'density'}
      : pick('motion',tr('图标','Icons')),
    pick('style',tr('顶部','Top')),
    {tag:'slider',text:tr('跳动幅度','Bounce'),value:Math.round(cfg.jump*100),min:0,max:35,step:1,right:Math.round(cfg.jump*100)+'%',act:'jump'},
    {tag:'slider',text:tr('频谱高度','Height'),value:cfg.height,min:12,max:100,step:2,right:cfg.height+' px',act:'height'},
    {tag:'switch',text:tr('仅媒体播放时律动','Only while media is playing'),check:cfg.mediaOnly,act:'source'},
    {tag:'gap'},pick('palette',tr('配色','Colors')),
    {tag:'switch',text:tr('呼吸流光','Moving glow'),check:cfg.glow,act:'glow'},
    {tag:'switch',text:tr('重拍粒子','Beat sparks'),check:cfg.sparks,act:'sparks'},
  ]);
}

desk.on('space', value => {
  space = value;
  for (const v of screens.values()) v.redraw = true;
  relayout();
});
desk.on('layer', e => {
  if (!cfg.avoid || (e.type !== 'near' && e.type !== 'far')) return;
  for (const v of screens.values()) if (v.name === e.name && v.shown) {
    const near = e.type === 'near';
    if (near === v.near) return;
    v.near = near;
    if (near) { v.sparks = []; v.jobs = []; }
    lastSample = Date.now();
    wake();
  }
});
desk.on('set', update);
desk.on('show', controls);
desk.on('act', ({act,text}) => {
  if (act === 'toggle' || act === 'control') {
    enabled = !enabled;
    desk.storage.set('enabled',enabled);
    demoUntil = 0;
    refreshCover();
    sync();
    controls();
  } else if (act === 'demo') demo();
  else if (act === 'follow') write({follow:text === '0' || text === '1' ? text : !cfg.follow});
  else if (act.startsWith('preset:') && Object.hasOwn(names,act.slice(7))) write({preset:act.slice(7)});
  else if (options.some(([k]) => k===act)) customize({[act]:!cfg[act]});
  else if (Object.hasOwn(choices,act)) {
    const key = Object.keys(choices[act]).find(k => choices[act][k] === text);
    if (key) customize({[act]:key});
  } else if (act === 'glow' || act === 'sparks') customize({[act]:text==='1'});
  else if (act === 'source') write({source:text==='1'?'media':'system'});
  else if (act === 'height' || act === 'jump' || act === 'density') write({[act]:text});
});
desk.on('system.lock', () => { locked = true; sync(); });
desk.on('system.unlock', () => { locked = false; sync(); readMedia(); });
desk.on('system.suspend', () => { suspended = true; sync(); });
desk.on('system.resume', () => { suspended = false; sync(); readMedia(); });
desk.on('unload', () => {
  ++coverRev;
  ++mediaRev;
  clearTimeout(retry);
  stopSpectrum?.();
  stopSpectrum = undefined;
  reset();
});
if (has('media')) { desk.media.on(mediaChanged); readMedia(); }
controls();
