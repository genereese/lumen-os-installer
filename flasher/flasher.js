// Lumen OS web installer (Web Serial + esptool-js).
import { ESPLoader, Transport } from 'https://unpkg.com/esptool-js@0.7.1/bundle.js';
import { guessZone } from '../web/js/tz.js';
import { initSmoothDetails, toggleDetails } from '../web/js/smooth-details.js';

initSmoothDetails();

const $ = (id) => document.getElementById(id);
const logEl = $('log');
const log = (s) => { logEl.textContent += s; logEl.scrollTop = logEl.scrollHeight; };
const logLine = (s) => log(s + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------- motion
// Nothing on this page pops or jumps: what appears fades in, what goes fades
// out, changed words fade over, and boxes whose content changes size ease to
// their new height (so whatever sits below them glides instead of jumping).
const EASE = 'cubic-bezier(.2,.9,.25,1)';
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
let resizedAt = -1e9;                 // window resizes re-wrap text: follow those at once
addEventListener('resize', () => { resizedAt = performance.now(); });

// Animate this element? Not with reduced motion, nor in a tab that isn't
// showing (it is simply set there, ready before the tab slides in).
function moving(el) {
  if (lessMotion.matches || el.closest('.panel:not(.on)')) return false;
  return el.parentElement?.checkVisibility?.() !== false;
}

// CSS cubic-bezier() as a function of time, for animations driven per frame.
function bezier(x1, y1, x2, y2) {
  const f = (t, a, b) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  return (x) => {
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 22; i++) { t = (lo + hi) / 2; if (f(t, x1, x2) < x) lo = t; else hi = t; }
    return f(t, y1, y2);
  };
}
const easeOut = bezier(.2, .9, .25, 1);

// Things that start together follow one another, a beat apart.
function stagger(els, delay = 0, gap = 55) {
  els.forEach((e, i) => e.animate(
    [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
    { duration: 360, delay: delay + i * gap, easing: EASE, fill: 'backwards' }));
}

// Slots (class "slot"): the content goes in an inner box; the slot itself
// eases from the old height to the new one whenever the content's size changes.
const slots = new WeakMap();          // slot -> { h, vis, anim }
const slotWatch = new ResizeObserver((entries) => {
  for (const { target: inner } of entries) {
    const box = inner.parentElement, st = slots.get(box);
    if (!st) continue;
    const h = inner.getBoundingClientRect().height, vis = box.checkVisibility();
    const running = st.anim?.playState === 'running';
    const from = running ? box.getBoundingClientRect().height : st.h;
    // A framed box inside that eases its own height (see easeHeight) is
    // followed frame by frame, not eased a second time.
    const followed = [...easing].some((e) => inner.contains(e));
    const go = vis && st.vis && !followed && Math.abs(from - h) > 0.5 && moving(box) && performance.now() - resizedAt > 250;
    st.h = h; st.vis = vis;
    st.anim?.cancel(); st.anim = null;
    if (!go) { box.classList.remove('sliding'); continue; }
    box.classList.add('sliding');
    const a = box.animate([{ height: `${from}px` }, { height: `${h}px` }],
      { duration: Math.min(460, 240 + Math.abs(h - from) * 0.7), easing: EASE });
    st.anim = a;
    a.onfinish = () => { if (st.anim === a) { st.anim = null; box.classList.remove('sliding'); } };
  }
});
for (const box of document.querySelectorAll('.slot')) {
  const inner = document.createElement('div');
  inner.className = 'slot-in';
  inner.append(...box.childNodes);
  box.append(inner);
  slots.set(box, { h: inner.getBoundingClientRect().height, vis: box.checkVisibility(), anim: null });
  slotWatch.observe(inner);
}
// Take the slots under root as they are now, without easing (a tab about to
// slide in was set up while hidden: it arrives finished).
function settle(root) {
  for (const box of root.querySelectorAll('.slot')) {
    const st = slots.get(box);
    if (!st) continue;
    st.anim?.cancel(); st.anim = null;
    box.classList.remove('sliding');
    st.h = box.firstElementChild.getBoundingClientRect().height;
  }
}

// A box with a frame (border, background) whose content just changed: it
// eases from its old height to its new one, frame and all.
const easing = new Set(), heights = new WeakMap();
function easeHeight(el, from, to) {
  if (Math.abs(to - from) < 0.5) return;
  const ms = Math.min(460, 240 + Math.abs(to - from) * 0.7);
  const a = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: ms, easing: EASE });
  heights.set(el, a);
  easing.add(el);
  const end = () => { if (heights.get(el) === a) { heights.delete(el); easing.delete(el); } };
  a.onfinish = end;
  setTimeout(end, ms + 100);
}

// Show or hide an element with a fade. kids: its children rise in one by one.
const fades = new WeakMap();
function reveal(el, show = true, { kids = false, delay = 0 } = {}) {
  const f = fades.get(el);
  if (show) {
    if (!el.hidden && !f) return;
    const from = f ? +getComputedStyle(el).opacity : 0;
    f?.cancel(); fades.delete(el);
    el.hidden = false;
    if (!moving(el)) return;
    if (kids && !f) stagger([...el.children], delay);
    else el.animate([{ opacity: from, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }],
      { duration: 320, delay, easing: EASE, fill: 'backwards' });
  } else {
    if (el.hidden || f) return;
    if (!moving(el)) { el.hidden = true; return; }
    const a = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, easing: 'ease-in', fill: 'forwards' });
    fades.set(el, a);
    const end = () => { if (fades.get(el) !== a) return; fades.delete(el); el.hidden = true; a.cancel(); };
    a.onfinish = end;
    setTimeout(end, 260);             // background tabs hold animation events back
  }
}

// Same tags and classes, only other words? (A countdown or a percentage.)
const sameKids = (a, b) => a.childNodes.length === b.childNodes.length
  && [...a.childNodes].every((c, i) => sameShape(c, b.childNodes[i]));
function sameShape(a, b) {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType !== 1) return true;
  return a.tagName === b.tagName && a.className === b.className && sameKids(a, b);
}
// Copy b's words (and attributes) into a, keeping a's elements.
function patch(a, b) {
  a.childNodes.forEach((c, i) => {
    const d = b.childNodes[i];
    if (c.nodeType === 3) { if (c.data !== d.data) c.data = d.data; return; }
    if (c.nodeType !== 1) return;
    for (const at of d.attributes) if (c.getAttribute(at.name) !== at.value) c.setAttribute(at.name, at.value);
    patch(c, d);
  });
}

// Change an element's text (or html): the old words fade out, the new ones
// fade in. instant: just update them (a ticking countdown); spinners in it
// keep turning. kids: fade the children, not the element, which keeps its
// frame and eases to its new height. Calls during a fade are merged: the
// newest content wins.
const swaps = new WeakMap();          // el -> the content it is fading to
function swap(el, content, { html = false, instant = false, kids = false } = {}) {
  const put = () => { if (html) el.innerHTML = content; else el.textContent = content; };
  const p = swaps.get(el);
  if (p) { p.put = put; p.value = content; return; }
  if ((html ? el.innerHTML : el.textContent) === content) return;
  const parts = () => (kids ? [...el.children] : [el]).filter((e) => !e.classList.contains('fresh'));
  const empty = !el.textContent.trim() && !el.querySelector('*');
  if (instant || empty || !moving(el)) {
    if (instant && html) {
      const t = document.createElement('template');
      t.innerHTML = content;
      if (sameKids(el, t.content)) { patch(el, t.content); return; }
    }
    put();
    if (!instant && content && moving(el)) stagger(parts(), 0, 40);
    return;
  }
  const q = { put, value: content };
  swaps.set(el, q);
  const outs = parts().map((e) => e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 130, easing: 'ease-in', fill: 'forwards' }));
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    swaps.delete(el);
    const h0 = el.getBoundingClientRect().height;
    heights.get(el)?.cancel();
    q.put();
    outs.forEach((a) => a.cancel());
    if (kids && !el.hidden && moving(el)) easeHeight(el, h0, el.getBoundingClientRect().height);
    if (q.value && moving(el)) stagger(parts(), 0, 40);
  };
  if (!outs.length) { done(); return; }
  outs[0].onfinish = done;
  setTimeout(done, 220);              // background tabs hold animation events back
}
// What an element shows, or is about to (its content may still be fading in).
const htmlOf = (el) => swaps.get(el)?.value ?? el.innerHTML;

// A button's new label: its width eases to fit and the words fade in.
const labels = new WeakMap();         // button -> its width animation
function relabel(btn, text) {
  if (btn.textContent === text) return;
  if (!moving(btn)) { btn.textContent = text; return; }
  const w0 = btn.getBoundingClientRect().width;
  labels.get(btn)?.cancel();
  const s = document.createElement('span');
  s.textContent = text;
  btn.replaceChildren(s);
  const w1 = btn.getBoundingClientRect().width;
  s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: EASE });
  if (Math.abs(w1 - w0) < 1) { labels.delete(btn); btn.style.whiteSpace = btn.style.overflow = ''; return; }
  btn.style.whiteSpace = 'nowrap';
  btn.style.overflow = 'clip';
  const a = btn.animate([{ width: `${w0}px` }, { width: `${w1}px` }], { duration: 320, easing: EASE });
  labels.set(btn, a);
  const end = () => { if (labels.get(btn) === a) { labels.delete(btn); btn.style.whiteSpace = btn.style.overflow = ''; } };
  a.onfinish = end;
  setTimeout(end, 420);
}

// Flash speeds, fastest first. After a failed attempt we step down one.
const SPEEDS = [921600, 460800, 230400, 115200];
const MAX_ATTEMPTS = 4;

let port = null, transport = null, loader = null, chipName = '', manifest = null, build = null, usbOtg = false;
let baud = 460800;
let serialReader = null, serialWriter = null, serialBuf = '';

if (!('serial' in navigator)) {
  reveal($('unsupported'));
  $('connect').disabled = true;
}

const terminal = { clean() {}, writeLine: logLine, write: log };

// ---------------------------------------------------------------- tabs
// One card, four panels on a sliding track (the viewport clips, so focusing
// something in another panel can't scroll it sideways).
const tabs = [...document.querySelectorAll('.tab')];
const panels = [...document.querySelectorAll('.panel')];
const track = document.querySelector('.track');
const viewport = document.querySelector('.viewport');
const ink = document.querySelector('.ink');
let current = 0;
// At rest the card has its natural height (content easing open inside it is
// followed as it goes). While sliding to another tab, the height goes from
// where it was to the new panel's height measured every frame, so a panel
// still settling as it arrives is followed too, and it ends exactly there.
const SLIDE_MS = 500;
let slide = null;
function go(n) {
  const from = viewport.getBoundingClientRect().height;
  const prev = panels[current];
  if (prev && current !== n) prev.classList.add('leaving');
  current = n;
  if (!panels[n].classList.contains('on')) settle(panels[n]);
  tabs.forEach((t, i) => { t.classList.toggle('on', i === n); t.setAttribute('aria-selected', i === n); if (i === n) t.disabled = false; });
  panels.forEach((p, i) => { p.classList.toggle('on', i === n); p.inert = i !== n; });
  track.style.transform = `translateX(-${n * 25}%)`;
  ink.style.transform = `translateX(${n * 100}%)`;
  if (slide) { cancelAnimationFrame(slide.raf); clearTimeout(slide.timer); }
  const end = () => {
    if (slide) { cancelAnimationFrame(slide.raf); clearTimeout(slide.timer); }
    slide = null;
    viewport.style.height = '';
    panels.forEach((p) => p.classList.remove('leaving'));
  };
  if (lessMotion.matches) end();
  else {
    const t0 = performance.now();
    viewport.style.height = `${from}px`;
    const frame = (now) => {
      slide.seen = performance.now();
      const k = (now - t0) / SLIDE_MS;
      if (k >= 1) { end(); return; }
      const to = panels[n].getBoundingClientRect().height;
      viewport.style.height = `${from + (to - from) * easeOut(k)}px`;
      slide.raf = requestAnimationFrame(frame);
    };
    // In a background tab frames stop: the timer then finishes the slide.
    const check = () => {
      if (!slide) return;
      if (performance.now() - slide.seen > 400) end();
      else slide.timer = setTimeout(check, 150);
    };
    slide = { raf: requestAnimationFrame(frame), timer: setTimeout(check, SLIDE_MS + 150), seen: t0 };
  }
  if (n === 2) wifiTabShown();
}
const enable = (n) => { tabs[n].disabled = false; };
const markDone = (n) => tabs[n].classList.add('done');
tabs.forEach((t, i) => t.onclick = () => go(i));
go(0);

function finish({ connected, ssid, ip, host, ap, clock }) {
  const list = [];
  list.push(['✓', `Lumen OS ${manifest?.version || ''} installed`]);
  if (connected) list.push(['📶', `On Wi-Fi <b>${esc(ssid)}</b> at <a href="http://${esc(ip)}/" target="_blank">http://${esc(ip)}/</a>`]);
  else list.push(['📡', `Setup network <b>${esc(ap || 'Lumen-XXXX')}</b> is on: join it, then open http://192.168.4.1`]);
  if (clock) list.push(['🕒', `Clock set · ${esc(clock)}`]);
  $('done-list').innerHTML = list.map(([i, t]) => `<li><span>${i}</span><span>${t}</span></li>`).join('');
  $('done-text').textContent = connected ? 'Open the desktop from any device on your network.' : 'Connect to the device\'s own network to finish setting it up.';
  $('done-link').innerHTML = connected
    ? `<a class="go" href="http://${esc(ip)}/" target="_blank">Open Lumen OS →</a><p class="status" style="margin:10px 0 0">or <a href="http://${esc(host)}.local/" target="_blank">http://${esc(host)}.local/</a></p>`
    : '';
  enable(3);
  go(3);
}
// A dialog in the installer's own style (instead of the browser's
// alert/confirm boxes). Resolves true for the main button, false otherwise.
function dialog({ title, text, ok = 'OK', cancel = null, danger = false }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'dlg-back';
    back.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t">
      <div class="dlg-icon ${danger ? 'danger' : ''}">${danger ? '!' : 'i'}</div>
      <h3 id="dlg-t"></h3><p></p>
      <div class="dlg-actions">${cancel ? '<button class="dlg-cancel"></button>' : ''}<button class="dlg-ok ${danger ? 'danger' : 'primary'}"></button></div></div>`;
    back.querySelector('h3').textContent = title;
    back.querySelector('p').textContent = text;
    back.querySelector('.dlg-ok').textContent = ok;
    if (cancel) back.querySelector('.dlg-cancel').textContent = cancel;
    document.body.append(back);
    const close = (v) => {
      back.classList.add('out');
      removeEventListener('keydown', key, true);
      setTimeout(() => back.remove(), 180);
      resolve(v);
    };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(false); } };
    addEventListener('keydown', key, true);
    back.querySelector('.dlg-ok').onclick = () => close(true);
    back.querySelector('.dlg-cancel')?.addEventListener('click', () => close(false));
    back.onclick = (e) => { if (e.target === back) close(false); };
    (cancel ? back.querySelector('.dlg-cancel') : back.querySelector('.dlg-ok')).focus();
  });
}

// "about 1 min 20 s left"
function fmtLeft(sec) {
  sec = Math.max(1, Math.round(sec));
  if (sec < 60) return `about ${sec} s left`;
  const m = Math.floor(sec / 60), r = Math.round((sec % 60) / 5) * 5;
  return `about ${m} min${r ? ` ${r} s` : ''} left`;
}

function msg(el, html, cls, instant = false) { swap(el, `<div class="msg ${cls}">${html}</div>`, { html: true, instant }); }
const connStatus = (s) => swap($('conn-status'), s);
const SAFE_BAUD = 115200;
const slower = (b) => SPEEDS.find((s) => s < b) || SAFE_BAUD;

async function loadManifest() {
  const r = await fetch('../dist/manifest.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('dist/manifest.json not found. Build the firmware first.');
  return r.json();
}

// How to reach the bootloader: 'default_reset' switches the chip into
// flashing mode with the USB adapter's control lines; 'no_reset' talks to a
// chip that is already waiting (put there by hand with BOOT + EN). Some board
// and USB port combinations can't do the automatic switch: the two lines
// can't change close enough together for the board's reset circuit.
let resetMode = 'default_reset';
const manualPorts = new WeakSet();          // ports that needed BOOT + EN this session

// (Re)open the bootloader connection on the already-chosen port.
async function openLoader(speed) {
  await closeSerial();               // the Wi-Fi step may have the port open for Lumen OS
  await closeLoader();
  transport = new Transport(port, true);
  loader = new ESPLoader({ transport, baudrate: speed, terminal, debugLogging: false });
  chipName = await loader.main(resetMode);
  baud = speed;
  usbOtg = await loader.usesUsbOtg().catch(() => false);
}

async function closeLoader() {
  try { await transport?.disconnect(); } catch { /* already closed */ }
  transport = null;
  loader = null;
}

// Is Lumen OS already on the device? Lumen's partition table (read from the
// device at its address) matches this build's entry for entry - MicroPython
// and other firmware use other sizes. A match also means Update is safe: the
// files and settings sit where this build expects them. (The app header can't
// tell: MicroPython builds leave its name and version blank.)
// Returns true / false, or undefined if the flash could not be read (then
// both install options stay).
async function findLumen(build) {
  const pt = build.parts?.find((p) => /-partitions\.bin$/.test(p.file));
  if (!pt) return undefined;
  try {
    const want = new Uint8Array(await (await fetch(`../dist/${pt.file}`, { cache: 'no-store' })).arrayBuffer());
    let n = 0;                                       // bytes of real entries (each 32, magic AA 50)
    while (n + 32 <= want.length && want[n] === 0xAA && want[n + 1] === 0x50) n += 32;
    if (!n) return undefined;
    const have = await loader.readFlash(pt.address, n);
    for (let i = 0; i < n; i++) if (have[i] !== want[i]) return false;
    return true;
  } catch (e) {
    logLine(`Could not check for an existing Lumen OS (${e.message || e}).`);
    return undefined;
  }
}

// Update only makes sense over an existing Lumen OS (it keeps its files).
let hasLumen;
function showInstallOptions(found) {
  hasLumen = found;
  const keep = document.querySelector('input[name=mode][value=keep]');
  const erase = document.querySelector('input[name=mode][value=erase]');
  reveal($('opt-keep'), found !== false);
  const small = $('opt-erase').querySelector('small');
  if (found === false) {
    erase.checked = true;
    swap(small, 'Erases the device and installs Lumen OS.');
  } else {
    keep.checked = true;
    swap(small, 'Erases everything first, including the files and settings on it.');
  }
  const note = found ? 'Lumen OS is already on this device: Update keeps its files and settings.' : '';
  return note;
}

// ---- boards whose own program runs the USB port
// A chip with USB built in (ESP32-S3, S2) can run firmware that takes the USB
// port over: MicroPython, CircuitPython, many Arduino programs. It doesn't
// listen to the control lines, but can be asked to restart in flashing mode.
// It then comes back as another USB device: the chip's own.
const ESPRESSIF = 0x303A, CHIP_USB = [0x1001, 0x0002, 0x0009];   // the chip's own USB, not a program's
const hasOwnUsb = (p) => {
  const { usbVendorId: v, usbProductId: id } = p.getInfo();
  return v === ESPRESSIF && !CHIP_USB.includes(id);
};
// For MicroPython or CircuitPython, whose program was stopped first (Ctrl-C).
const TO_FLASHING = `exec(${JSON.stringify(`import sys
if sys.platform=='esp32':
 import machine
 machine.bootloader()
else:
 import microcontroller as m
 m.on_next_reset(m.RunMode.BOOTLOADER)
 m.reset()
`)})\r`;

// Resolves true once the port is gone from USB (or was before), false after ms.
function portGone(p, ms) {
  return new Promise((done) => {
    const end = (v) => { clearTimeout(t); p.removeEventListener('disconnect', gone); done(v); };
    const gone = () => end(true);
    const t = setTimeout(() => end(p.connected === false), ms);
    p.addEventListener('disconnect', gone);
  });
}

// The browser's port list, only with chips showing their own USB. Call it right
// after a click: browsers open the list for nothing else.
async function chooseChipPort() {
  try {
    return await navigator.serial.requestPort({ filters: CHIP_USB.map((id) => ({ usbVendorId: ESPRESSIF, usbProductId: id })) });
  } catch { throw new Error('Cancelled: the device\u2019s new port was not chosen'); }
}

// Ask the program on the board to restart in flashing mode, and take the port
// it comes back as. False if it didn't react (then it is done by hand).
async function askForFlashing() {
  // A port the browser already knows (used here before) needs no choosing.
  let back = null;
  const seen = (e) => { const i = e.target.getInfo?.(); if (i?.usbVendorId === ESPRESSIF && CHIP_USB.includes(i.usbProductId)) back = e.target; };
  navigator.serial.addEventListener('connect', seen);
  try {
    connStatus('Asking the device to switch to flashing mode…');
    const old = port;
    let left = false;
    // Python first; then the sign Arduino programs know: opened at 1200 baud.
    for (const how of ['python', 'arduino']) {
      const gone = portGone(old, how === 'python' ? 3500 : 3000);
      try {
        await withTimeout(old.open({ baudRate: how === 'python' ? 115200 : 1200 }), 4000, 'The port did not open');
        if (how === 'python') {
          await old.setSignals({ dataTerminalReady: true }).catch(() => {});
          const w = old.writable.getWriter();
          const type = (t) => withTimeout(w.write(new TextEncoder().encode(t)), 1500, 'The device takes no input');
          try {
            await type('\r\x03\x03');       // stop its program, then give Python a moment
            await sleep(500);
            await type('\r');
            await sleep(200);
            await type(TO_FLASHING);
          } catch (e) { w.abort().catch(() => {}); throw e; } finally { w.releaseLock(); }
        } else {
          await old.setSignals({ dataTerminalReady: false }).catch(() => {});
        }
      } catch (e) { logLine(`Asking for flashing mode (${how}): ${e.message || e}`); }
      if (how === 'arduino') await old.close().catch(() => {});
      left = await gone;
      if (how === 'python') await old.close().catch(() => {});
      if (left) break;
    }
    if (!left) return false;
    logLine('The device restarted in flashing mode.');
    for (let i = 0; i < 25 && !back; i++) await sleep(100);
    if (!back) {
      const go = await dialog({
        title: 'Choose the Device Again',
        text: 'It switched to flashing mode and came back as a new USB port, usually called \u201cUSB JTAG/serial debug unit\u201d. Click Choose Port and pick it. If there are several with that name, unplug the other devices first.',
        ok: 'Choose Port', cancel: 'Cancel',
      });
      if (!go) throw new Error('Cancelled: the device\u2019s new port was not chosen');
      back = await chooseChipPort();
    }
    port = back;
    connStatus('Talking to the bootloader…');
    return true;
  } finally {
    navigator.serial.removeEventListener('connect', seen);
  }
}

// Restart the chip into its firmware. A chip that was asked to start in flashing
// mode (above) keeps doing so until this mark is cleared; esptool-js leaves it.
const FLASHING_MARK = { 'ESP32-S3': 0x6000812C, 'ESP32-S2': 0x3F40812C };
async function restartChip() {
  const reg = FLASHING_MARK[loader.chip?.CHIP_NAME];
  if (reg) await loader.writeReg(reg, 0, 1).catch((e) => logLine(`Could not clear the flashing mark (${e.message || e}).`));
  await loader.after('hard_reset', usbOtg);
}

// Put the board into flashing mode by hand, then connect without resetting it.
// Throws if the user cancels or the board still doesn't answer.
async function connectByHand() {
  for (let tries = 1; ; tries++) {
    await closeLoader();
    const go = await dialog({
      title: tries === 1 ? 'Put the Device in Flashing Mode' : 'Still Not in Flashing Mode',
      text: (tries === 1
        ? 'This device couldn\u2019t be switched to flashing mode automatically on this USB port. '
        : 'The device didn\u2019t answer. ')
        + 'On the board: hold the BOOT button, press and release EN (or RST), then let go of BOOT. Then click Connect'
        + (hasOwnUsb(port) ? ' and pick the port it comes back as, usually \u201cUSB JTAG/serial debug unit\u201d.' : '.'),
      ok: 'Connect', cancel: 'Cancel',
    });
    if (!go) throw new Error('Cancelled: the device was not put in flashing mode');
    if (hasOwnUsb(port)) port = await chooseChipPort();   // in flashing mode it is another USB device
    connStatus('Connecting…');
    resetMode = 'no_reset';
    try {
      await openLoader(SAFE_BAUD);
      manualPorts.add(port);
      logLine('Connected after BOOT + EN (this port will skip the automatic switch next time).');
      return;
    } catch (e) {
      logLine(`Connecting by hand failed (${e.message || e}).`);
      if (tries >= 3) throw e;
    }
  }
}

// ---------------------------------------------------------------- connect
$('connect').onclick = async () => {
  $('connect').disabled = true;
  connStatus('Choose the port…');
  try {
    manifest ||= await loadManifest();
    await closeSerial();
    if (!port) port = await navigator.serial.requestPort();
    connStatus('Talking to the bootloader…');
    resetMode = 'default_reset';
    if (hasOwnUsb(port) && !await askForFlashing()) manualPorts.add(port);
    let speed = 460800;                   // steps down automatically if the link is unreliable
    if (manualPorts.has(port)) {
      await connectByHand();              // this port needed BOOT + EN before: go straight there
    } else {
      for (let attempt = 1; ; attempt++) {
        try {
          await openLoader(speed);
          break;
        } catch (e) {
          if (attempt >= 3) {
            // The automatic switch didn't work: show how to do it by hand.
            logLine(`Automatic connection failed (${e.message || e}).`);
            await connectByHand();
            break;
          }
          speed = slower(speed);
          logLine(`Connect attempt ${attempt} failed (${e.message || e}); retrying at ${speed} baud…`);
          connStatus(`Retrying (${attempt + 1}/3)…`);
          await sleep(600);
        }
      }
    }
    const flashSize = await loader.detectFlashSize().catch(() => '?');
    const mac = await loader.chip.readMac(loader).catch(() => '?');
    // Chip family ("ESP32", "ESP32-S3"); main() returns the full part name.
    const family = (loader.chip.CHIP_NAME || chipName.replace(/\s*\(.*$/, '')).trim().toUpperCase();
    build = manifest.builds.find((b) => b.chip.toUpperCase() === family);
    // Classic ESP32 boards (CP210x / CH340 USB chips) often fail part-way at
    // faster speeds and need several tries: write them at the safe speed.
    if (family === 'ESP32' && baud > SAFE_BAUD) {
      connStatus('Switching to the safe speed for ESP32…');
      logLine(`ESP32: using the safe speed (${SAFE_BAUD} baud).`);
      await openLoader(SAFE_BAUD);
    }
    // Connected: the status, then the device's details one by one, then
    // Disconnect and the tick on the tab, a beat apart.
    const info = $('chip-info');
    info.innerHTML = [['Chip', chipName], ['Flash', flashSize], ['MAC', mac], ['Speed', `${baud} baud`]]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
    connStatus('Connected');
    reveal(info, true, { kids: true, delay: 120 });
    reveal($('disconnect'), true, { delay: 260 });
    setTimeout(() => markDone(0), 380);
    const shownAt = performance.now();
    showConnectedDevice(mac);           // refined below once we know whether Lumen OS is on it

    // Set up the Install tab before it slides in, so it arrives finished.
    const desc = (html) => {
      if (html) { swap($('fw-desc'), html, { html: true }); reveal($('fw-desc')); } else reveal($('fw-desc'), false);
    };
    const mb = parseInt(flashSize, 10);
    if (!build) {
      $('install').disabled = true;
      desc(`<span class="msg err" style="display:block">No Lumen OS build for ${esc(family)} in dist/. Available: ${esc(manifest.builds.map((b) => b.chip).join(', ') || 'none')}.</span>`);
    } else if (build.min_flash_mb && mb && mb < build.min_flash_mb) {
      // The partition table needs a minimum flash size (4 MB ESP32, 8 MB S3).
      $('install').disabled = true;
      desc(`<span class="msg err" style="display:block">This device has ${esc(flashSize)} of flash, but Lumen OS for the ${esc(family)} needs at least ${build.min_flash_mb} MB. It would install but not work properly, so installing is turned off. Look for a device with ${build.min_flash_mb} MB or more (often printed on the module, e.g. "N${build.min_flash_mb}" or "N16").</span>`);
      swap($('fw-size'), '');
    } else {
      $('install').disabled = false;
      probing = true;                   // reading its flash: the Wi-Fi step waits for this
      const found = await findLumen(build).finally(() => { probing = false; });
      const note = showInstallOptions(found);
      showConnectedDevice(mac);
      if (current === 2) wifiTabShown();  // the Wi-Fi step was opened while we were reading
      desc(esc([note, family === 'ESP32-C3' ? 'ESP32-C3 has a single core: MicroPython shares it with the OS at a lower priority.' : ''].filter(Boolean).join(' ')));
      swap($('fw-size'), `${(build.size / 1048576).toFixed(2)} MB`);
    }
    enable(1);
    // Let the details finish rising in, then slide on to Install (unless
    // the Wi-Fi step was opened meanwhile).
    await sleep(Math.max(0, 750 - (performance.now() - shownAt)));
    if (current === 0) go(1);
  } catch (e) {
    connStatus('');
    logLine('Error: ' + (e.message || e));
    if (!$('log-box').open) toggleDetails($('log-box'), true);
    if (!/^Cancelled/.test(e.message || '')) {
      dialog({ title: 'Could Not Connect', text: `${e.message || e}. Try another USB cable or port.`, ok: 'OK' });
    }
    await closeLoader();
    port = null;   // let the user pick a different port next time
    $('connect').disabled = false;
  }
};

$('disconnect').onclick = async () => {
  $('disconnect').disabled = true;
  await closeSerial();
  await closeLoader();
  // Fade the page out; it fades back in as it reloads.
  if (!lessMotion.matches) {
    const a = document.querySelector('main').animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(6px)' }],
      { duration: 260, easing: 'ease-in', fill: 'forwards' });
    await Promise.race([a.finished, sleep(400)]);
  }
  location.reload();
};

// ---------------------------------------------------------------- install
function md5(image) {
  // crypto-js is loaded from cdnjs; without it, esptool-js skips verification.
  return globalThis.CryptoJS ? CryptoJS.MD5(CryptoJS.lib.WordArray.create(image)).toString() : undefined;
}

$('install').onclick = async () => {
  if (!build) return;
  const erase = document.querySelector('input[name=mode]:checked').value === 'erase';
  // Nothing of Lumen's to lose on a device without it: no warning there.
  if (erase && hasLumen !== false && !(await dialog({ title: 'Erase everything?', text: 'A clean install erases the whole device first, including all of its files and settings. This cannot be undone.', ok: 'Erase and Install', cancel: 'Cancel', danger: true }))) return;
  $('install').disabled = true;
  const text = $('progress-text');
  const bar = $('bar');
  // Progress words: a new step fades in; ticks within a step just update,
  // and never make the text shorter (on a phone it would otherwise keep
  // wrapping onto a second line and back as the time left changes).
  let phase = null;
  const say = (s, step = s, html = false) => {
    const tick = step === phase;
    if (!tick) text.style.minHeight = '';
    swap(text, s, { html, instant: tick });
    if (tick) text.style.minHeight = `${text.getBoundingClientRect().height}px`;
    phase = step;
  };
  say('Downloading firmware…');
  bar.style.width = '0%';
  reveal($('progress'));
  try {
    const get = async (file) => {
      const r = await fetch('../dist/' + file, { cache: 'no-store' });
      if (!r.ok) throw new Error('Could not load ' + file);
      return new Uint8Array(await r.arrayBuffer());
    };
    // Clean install: one image from address 0 (it blanks the settings area,
    // which the erase did anyway). Update: only the bootloader, partition
    // table and app, so Wi-Fi and other settings survive. The S3's boot-slot
    // record is blanked too, so a device that had other firmware (with its
    // own update slots) always starts Lumen.
    const files = erase || !build.parts?.length
      ? [{ data: await get(build.file), address: 0 }]
      : [
          ...(await Promise.all(build.parts.map(async (pt) => ({ data: await get(pt.file), address: pt.address })))),
          ...(build.blank || []).map((b) => ({ data: new Uint8Array(b.size).fill(0xff), address: b.address })),
        ];
    const data = { length: files.reduce((n, f) => n + f.data.length, 0) };
    const before = files.map((_, i) => files.slice(0, i).reduce((n, f) => n + f.data.length, 0));
    let erased = false;
    // Serial carries ~10 bits per byte; compression roughly halves the image,
    // and the chip spends some time writing flash between blocks.
    const guessWrite = () => (data.length * 0.6) / (baud / 10) + 4;
    const eraseGuess = 25;
    say(`Preparing… ${fmtLeft(guessWrite() + (erase ? eraseGuess : 0))}`);

    for (let attempt = 1; ; attempt++) {
      try {
        if (!loader) {
          // Back from the Wi-Fi step (Lumen OS running): into the bootloader again.
          if (manualPorts.has(port)) await connectByHand();
          else await openLoader(baud);
        }
        if (erase && !erased) {
          const t0 = performance.now();
          const tick = setInterval(() => {
            const el = (performance.now() - t0) / 1000;
            const left = Math.max(eraseGuess - el, 3) + guessWrite();
            say(`Erasing the device… ${fmtLeft(left)}`, 'erase');
            bar.style.width = Math.min(15, (el / eraseGuess) * 15) + '%';
          }, 500);
          try { await loader.eraseFlash(); } finally { clearInterval(tick); }
          erased = true;
        }
        // The erase filled the first 15 % of the bar: writing carries on from there.
        const base = erased ? 15 : 0;
        bar.style.width = base + '%';
        const w0 = performance.now();
        let shown = null;
        await loader.writeFlash({
          fileArray: files,
          flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep',
          eraseAll: false, compress: true,
          calculateMD5Hash: globalThis.CryptoJS ? md5 : undefined,
          reportProgress: (i, written, total) => {
            const frac = (before[i] + (written / total) * files[i].data.length) / data.length;
            const pct = Math.round(frac * 100);
            bar.style.width = base + frac * (100 - base) + '%';
            const el = (performance.now() - w0) / 1000;
            // Measured rate once a little has been written, smoothed so the
            // estimate doesn't jump around; plus a few seconds to verify.
            const est = frac > 0.04 ? (el / frac) * (1 - frac) + 2 : guessWrite();
            shown = shown == null ? est : shown + (est - shown) * 0.25;
            say(`Writing Lumen OS… ${pct}% · ${fmtLeft(shown)}` + (attempt > 1 ? ` (attempt ${attempt}, ${baud} baud)` : ''), `write${attempt}`);
          },
        });
        break;
      } catch (e) {
        logLine(`Attempt ${attempt} failed: ${e.message || e}`);
        if (attempt >= MAX_ATTEMPTS) throw e;
        // Most failures are line noise: reconnect more slowly and try again.
        const next = slower(baud);
        say(`Connection hiccup, reconnecting at ${next} baud…`);
        await closeLoader();
        await sleep(800);
        await openLoader(next);
      }
    }

    say('Restarting the device…');
    await restartChip();
    await closeLoader();
    say('<b>Installed and verified.</b> Lumen OS is starting.', 'done', true);
    setTimeout(() => markDone(1), 150);
    // Move the user on to Wi-Fi setup, set up before it slides in.
    await sleep(1100);
    if (usbOtg) {
      // Native USB: it comes back as a new port, which only the user can pick.
      setDevice('idle', 'Choose the Device Again', 'It restarted and came back as a new USB port. Choose it to continue.');
      go(2);
      $('dev-choose').focus();
    } else {
      // Same port as before: give Lumen OS a moment to boot, then connect and
      // scan by themselves. The list shows right away that a scan is coming.
      setDevice('busy', 'Your Device', 'Lumen OS is starting up…');
      showScanning('Your device is starting up; the scan begins automatically.');
      go(2);
      setTimeout(() => chooseDevice({ afterInstall: true }), 3500);
    }
  } catch (e) {
    logLine('Error: ' + (e.message || e));
    if (!$('log-box').open) toggleDetails($('log-box'), true);
    say(`<span style="color:var(--danger)">Install failed: ${esc(e.message || e)}. Try another USB cable or port, then click Install again.</span>`, 'failed', true);
    await closeLoader();
  } finally {
    $('install').disabled = false;
  }
};

// ---------------------------------------------------------------- serial REPL (Wi-Fi setup)
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what)), ms))]);

// ---- A device that keeps restarting. When its supply voltage drops too low the chip
// says so and restarts, usually as its Wi-Fi switches on: over and over with a weak
// cable or hub. On the chip's own USB its words are lost with the port, which keeps
// going away instead (that can have other causes too).
const RECENT = 20000;
const recent = (list) => list.filter((t) => performance.now() - t < RECENT);
let dips = [], losses = [], heard = '';
function listen(text) {
  heard += text;
  for (let m; (m = /Brownout detector was triggered|Started \(power dip/.exec(heard));) {
    heard = heard.slice(m.index + m[0].length);
    // (the start after a dip mentions the same one again, about a second later)
    if (m[0][0] === 'B' || !dips.length || performance.now() - dips.at(-1) > 3000) dips = [...recent(dips), performance.now()];
  }
  heard = heard.slice(-60);
}
navigator.serial?.addEventListener('disconnect', () => { losses = [...recent(losses), performance.now()]; });

// Throws once it is clear that waiting any longer is no use.
function checkPower() { if (recent(dips).length > 1) throw new Error(LOW_POWER); }
const LOW_POWER = 'The device isn’t getting enough power: it keeps restarting.';
const KEEPS_LEAVING = 'The device keeps disconnecting from USB.';
// What went wrong, in words: { title, text, tips }.
function explain(e) {
  const low = recent(dips).length > 0, leaving = !low && recent(losses).length > 2;
  if (!low && !leaving) return { title: 'Could Not Reach the Device', text: e.message || String(e) };
  return {
    title: low ? 'Not Enough Power' : 'The Device Keeps Disconnecting',
    text: low ? LOW_POWER : KEEPS_LEAVING,
    tips: `<b>${low ? 'The device reports that its voltage drops too low.' : 'It is probably restarting, often because it isn’t getting enough power.'}</b>${low ? ' Lumen OS is fine and doesn’t need installing again.' : ''} Try these, one at a time:
      <ul style="margin:8px 0 0;padding-left:20px"><li>Plug it straight into the computer, not into a USB hub.</li><li>Use another USB cable, a short one if you can.</li>
      <li>If the board has two USB ports, use the other one.</li><li>Unplug anything connected to the board.</li></ul>`,
  };
}
// The same for a message box under the network list.
function showTrouble(e) {
  const x = explain(e);
  msg($('wifi-result'), x.tips || esc(x.text), x.tips ? 'warn' : 'err');
  return x;
}

// Progress for the Wi-Fi tab ("Opening the port…"): shown under the device
// while choosing it, next to the scan button otherwise.
let stepEl = 'scan-status';
function step(text) { swap($(stepEl), text ? `<span class="spin-sm"></span>${esc(text)}` : '', { html: true }); }

// ---- 1. Device: the USB port of a device running Lumen OS
let deviceReady = false, deviceBusy = false;
let devAction = 'choose';            // what the device card's button does: choose | install | skip
let devShown = {};                   // the state and title on the card
function setDevice(state, title, sub, { html: subIsHtml = false, skip = false } = {}) {
  // Still busy with the same title: a countdown ticking, no fade.
  const tick = state === 'busy' && state === devShown.state && title === devShown.title;
  devShown = { state, title };
  const box = $('dev');
  box.classList.toggle('ready', state === 'ready');
  swap($('dev-title'), title);
  const s = $('dev-sub');
  s.classList.toggle('err', state === 'error');
  const body = subIsHtml ? sub : esc(sub);
  swap(s, state === 'busy' ? `<span class="spin-sm"></span>${body}` : body, { html: true, instant: tick });
  const b = $('dev-choose');
  b.disabled = state === 'busy' && !skip;
  relabel(b, skip ? 'Choose Another Network' : state === 'ready' ? 'Change' : state === 'error' ? 'Try Again' : 'Choose Device');
  b.classList.toggle('primary', state !== 'ready' && !skip);
  devAction = skip ? 'skip' : 'choose';
  deviceBusy = state === 'busy';
  deviceReady = state === 'ready';
  $('wifi-net').disabled = !deviceReady;
}

// Connected on the Connect tab: that is the device here too. It sits in its
// bootloader until the Wi-Fi tab is opened, which starts Lumen OS on it.
function showConnectedDevice(mac) {
  if (deviceReady || deviceBusy) return;
  const title = chipName.replace(/\s*\(.*$/, '') + (mac && mac !== '?' ? ` · ${mac}` : '');
  if (hasLumen === false) {
    setDevice('idle', title, 'Connected over USB, but Lumen OS isn’t installed on it yet. Install it first, then set up Wi-Fi here.');
    relabel($('dev-choose'), 'Go to Install');
    devAction = 'install';
  } else {
    setDevice('idle', title, 'Connected over USB. Its Wi-Fi settings load when you open this step.');
  }
}

// Opening this tab with a device connected on the Connect tab: start Lumen
// OS on it and show its Wi-Fi right away (unless it has no Lumen OS yet).
let probing = false;
function wifiTabShown() {
  if (loader && port && !probing && hasLumen !== false && !deviceReady && !deviceBusy) chooseDevice();
}

const devTitle = (w) => (w.host ? `${w.host}.local` : 'Lumen OS Device');
const ipLink = (w) => `<a href="http://${esc(w.ip)}/" target="_blank">http://${esc(w.ip)}/</a>`;

// Right after a restart (installing, or opening the port on boards whose
// USB chip resets them) the device is still joining its saved network: keep
// asking for a while before saying it isn't connected. show(seconds left).
// joining.stop() ends the wait early (w.skipped). look: after a few seconds,
// see which networks are around; when the saved one isn't among them (the
// device was moved), stop there (w.away). w.nets: the networks, if looked.
let joining = null;
async function waitJoin(w, show, { limit = 30000, look = false } = {}) {
  const t0 = Date.now();
  let wake, nets = null;
  const stopped = new Promise((res) => { wake = res; });
  const me = joining = { skipped: false, stop() { me.skipped = true; wake(); } };
  try {
    while (!w.connected && w.ssid && Date.now() - t0 < limit) {
      show(Math.ceil((limit - (Date.now() - t0)) / 1000));
      await Promise.race([sleep(1200), stopped]);
      if (me.skipped) return { ...w, skipped: true, nets };
      w = await wifiStatus();
      if (look && !w.connected && !me.skipped && Date.now() - t0 > 8000) {
        look = false;
        nets = await scanNets().catch(() => null);
        if (nets?.length && !nets.some(([ssid]) => ssid === w.ssid)) {
          w = await wifiStatus();     // (it may have joined meanwhile: a hidden network)
          if (!w.connected) return { ...w, away: true, nets };
        }
      }
    }
  } finally { if (joining === me) joining = null; }
  return w;
}

// On Wi-Fi: say so, with its address. advance: go on to the Done step.
async function wifiJoined(w, advance) {
  swap($('ap-name'), w.ap_ssid || 'Lumen-XXXX');
  setDevice('ready', devTitle(w), `On Wi-Fi “${esc(w.ssid)}” at ${ipLink(w)}`, { html: true });
  msg($('wifi-result'), `<b>Connected!</b> The device is on <b>${esc(w.ssid)}</b> at ${ipLink(w)}<br><br>
    <a href="http://${esc(w.ip)}/" target="_blank" style="display:inline-block;padding:10px 18px;border-radius:10px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600">Open Lumen OS →</a>
    <span class="sub" style="margin-left:10px">or <a href="http://${esc(w.host)}.local/" target="_blank">http://${esc(w.host)}.local/</a></span>`, 'ok');
  markDone(2);
  if (advance) finish({ connected: true, ssid: w.ssid, ip: w.ip, host: w.host, clock: await setClock() });
}

// Open the device's REPL (asking for the port if none is chosen yet) and
// show its Wi-Fi: once it has joined its saved network, its address; if it
// can't, a scan to pick one. afterInstall: on success, go on to Done.
async function chooseDevice({ afterInstall = false } = {}) {
  setDevice('busy', 'Connecting…', 'Opening the USB port…');
  stepEl = 'dev-sub';
  if (htmlOf($('wifi-result'))) swap($('wifi-result'), '', { html: true });
  try {
    await openSerial();
    step('Waiting for Lumen OS…');
    let w = await wifiStatus();
    swap($('ap-name'), w.ap_ssid || 'Lumen-XXXX');
    w = await waitJoin(w, (left) => setDevice('busy', devTitle(w), `Joining “${w.ssid}”… (up to ${left} s)`, { skip: true }), { look: true });
    stepEl = 'scan-status';
    if (w.connected) {
      await wifiJoined(w, afterInstall);
      return;
    }
    setDevice('ready', devTitle(w), w.away
      ? `The saved network “${w.ssid}” isn’t in range here. Pick a network below.`
      : w.skipped ? `Not on Wi-Fi: stopped waiting for “${w.ssid}”. Pick a network below.`
      : w.ssid ? `Not on Wi-Fi: couldn’t join “${w.ssid}” within 30 seconds. Pick the network below and enter its password again.`
      : 'Not on Wi-Fi yet. Pick a network below.');
    if (w.nets?.length) showNets(w.nets); else $('wifi-scan').click();
  } catch (e) {
    stepEl = 'scan-status';
    reveal($('nets'), false);
    pickNet(null);
    await closeSerial();
    port = null;                      // so "Try Again" asks for the port
    const x = explain(e);
    if (x.tips) showTrouble(e);
    setDevice('error', x.title, x.text);
  }
}

$('dev-choose').onclick = async () => {
  if (devAction === 'install') { go(1); return; }
  if (devAction === 'skip') { $('dev-choose').disabled = true; joining?.stop(); return; }
  if (deviceReady) {                  // "Change": pick another port
    await closeSerial();
    port = null;
    usbOtg = false;
    reveal($('nets'), false);
    pickNet(null);
    swap($('wifi-result'), '', { html: true });
  }
  chooseDevice();
};

$('goto-wifi').onclick = () => go(2);

const wifiStatus = async () => JSON.parse((await replRun("import lumen,json;w=lumen.wifi_status();w['host']=lumen.hostname();print(json.dumps(w))")).split('\n').pop());

// Talk to Lumen OS's REPL over USB. Works right after installing, and for a
// device that already runs Lumen (no install on this page).
async function openSerial() {
  if (serialWriter) return;
  // "Connect" (tab 1) left the device in its bootloader: restart it into Lumen.
  if (loader) {
    // Boards that needed BOOT + EN usually can't be restarted from here either.
    step(manualPorts.has(port) ? 'Press RESET (EN) on the board to start Lumen OS…' : 'Restarting the device into Lumen OS…');
    try { await restartChip(); } catch { /* reset by hand if needed */ }
    await closeLoader();
    await sleep(usbOtg ? 300 : 3000);
  }
  await closeLoader();
  if (!port || usbOtg) {
    step('Choose the device’s USB port in the browser’s window…');
    try { port = await navigator.serial.requestPort(); } catch { throw new Error('No port was chosen.'); }
    usbOtg = false;
  }
  dips = [];
  heard = '';
  if (!port.readable) {
    step('Opening the port…');
    await withTimeout(port.open({ baudRate: 115200 }), 5000,
      'The port could not be opened. Close other programs or browser tabs that use it (another installer tab, a serial monitor) and try again.');
    // Keep EN/IO0 released so the device keeps running (auto-reset circuits).
    await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
  }
  serialWriter = port.writable.getWriter();
  serialReader = port.readable.getReader();
  (async () => {
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await serialReader.read();
        if (done) break;
        const t = dec.decode(value, { stream: true });
        serialBuf = (serialBuf + t).slice(-20000);
        listen(t);
        log(t);
      }
    } catch { /* port closed */ }
  })();
}

// Wait for MicroPython's ">>>" prompt. Pressing Enter shows it if Python is
// idle; while the device is still starting we keep trying. If a program is
// running, ask before stopping it (Ctrl-C) instead of stopping it silently.
let allowStop = false;
async function waitPrompt(maxMs = 12000) {
  const t0 = Date.now();
  let asked = false, said = false;
  while (Date.now() - t0 < maxMs) {
    if (!said && Date.now() - t0 > 900) { said = true; step('Waiting for Lumen OS…'); }
    serialBuf = '';
    await send('\r');
    for (let i = 0; i < 8; i++) {
      await sleep(100);
      checkPower();
      if (/>>> ?$/.test(serialBuf.replace(/\r/g, '').trimEnd() + ' ') || serialBuf.includes('>>> ')) return;
    }
    if (!asked && Date.now() - t0 > 3000 && !allowStop && !dips.length && recent(losses).length < 2) {
      asked = true;
      const ok = await dialog({ title: 'A Program Seems to Be Running', text: 'The device is running a Python program, so it cannot answer right now. Stop the program to continue? (It starts again at the next restart if it runs at boot.)', ok: 'Stop It', cancel: 'Cancel' });
      if (!ok) throw new Error('Cancelled: the program on the device was left running.');
      allowStop = true;
    }
    if (allowStop) { await send('\x03\x03'); await sleep(200); }
  }
  throw new Error('Lumen OS did not answer over USB. Check that this is the right port and that the device is running Lumen OS (try unplugging it and plugging it back in).');
}

async function closeSerial() {
  try { await serialReader?.cancel(); } catch { /* ignore */ }
  try { serialReader?.releaseLock(); serialWriter?.releaseLock(); } catch { /* ignore */ }
  if (serialReader || serialWriter) { try { await port?.close(); } catch { /* ignore */ } }
  serialReader = serialWriter = null;
}

const send = (s) => serialWriter.write(new TextEncoder().encode(s));
const pyStr = (s) => JSON.stringify(s);   // JSON strings are valid Python string literals

// Run one line at the REPL and return what it printed between markers.
async function replRun(code, waitMs = 4000) {
  const el = $(stepEl), before = htmlOf(el);
  await waitPrompt();
  if (htmlOf(el) !== before) swap(el, before, { html: true });   // back to the caller's message
  serialBuf = '';
  await send(`print('<<'+'L>>');${code};print('<<'+'E>>')\r`);
  for (let t = 0; t < waitMs; t += 100) {
    await sleep(100);
    checkPower();
    const m = serialBuf.match(/<<L>>\r?\n([\s\S]*?)<<E>>/);
    if (m) return m[1].trim();
    const err = serialBuf.match(/Traceback[\s\S]*?\n(\w+Error[^\r\n]*)/);
    if (err) throw new Error(err[1]);
  }
  throw new Error('The device did not answer in time. Is Lumen OS running on it?');
}

function bars(rssi) {
  const n = rssi > -55 ? 4 : rssi > -65 ? 3 : rssi > -75 ? 2 : 1;
  return `<span class="sig" title="${rssi} dBm">${[5, 8, 11, 14].map((h, i) => `<i class="${i < n ? 'on' : ''}" style="height:${h}px"></i>`).join('')}</span>`;
}

// The network list while the device scans: a clear "looking" header and
// shimmering placeholder rows where the networks will appear.
function showScanning(note = 'This takes a few seconds.') {
  const box = $('nets');
  reveal(box);
  const ghost = (w) => `<div class="ghost" aria-hidden="true"><i></i><i style="width:${w}%"></i></div>`;
  swap(box, `<div class="nets-looking" role="status"><span class="spin-sm"></span><div>Looking for Wi-Fi networks near your device…<small>${esc(note)}</small></div></div>`
    + ghost(46) + ghost(62) + ghost(38) + ghost(54), { html: true, kids: true });
}

// The networks found; the rows are buttons (one listener for all of them,
// as the rows arrive after the placeholders have faded out).
let netList = [];
$('nets').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  joining?.stop();                    // another network was picked: no use waiting for the last one
  pickNet(b.dataset.i === 'other' ? OTHER : netList[b.dataset.i]);
  (picked === OTHER ? $('ssid') : picked[3] ? $('pass') : $('wifi-save')).focus();
});

// The name and password fields show once a network is picked, and the password
// only if that network has one. "Other Network…" is for one that doesn't show
// itself: its name is typed. pickNet(null): none picked, the fields go away.
const OTHER = ['', 0, 0, true];
let picked = null;
function pickNet(net) {
  picked = net;
  markPicked();
  if (net) {
    $('ssid').value = net[0];
    $('pass').value = '';
    $('pass').placeholder = net === OTHER ? 'Leave empty if it has none' : 'Wi-Fi password';
    const shown = !$('wifi-form').hidden;
    if (shown) reveal($('pass-field'), net[3]); else $('pass-field').hidden = !net[3];
  }
  reveal($('wifi-form'), !!net);
  syncSave();
}
function markPicked() {
  for (const b of $('nets').querySelectorAll('button')) {
    const on = !!picked && (b.dataset.i === 'other' ? picked === OTHER : picked !== OTHER && netList[b.dataset.i]?.[0] === picked[0]);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  }
}

// The networks around the device: [[name, rssi, channel, needs a password]].
// None at all usually means it was busy joining: ask once more.
async function scanNets() {
  const ask = async () => {
    try {
      return JSON.parse(await replRun('import lumen,json;print(json.dumps(lumen.wifi_scan()))', 15000));
    } catch (e) {
      if (!/AttributeError/.test(e.message)) throw e;
      // Older firmware: fall back to MicroPython's network module.
      return JSON.parse(await replRun("import network,json;print(json.dumps([[s[0].decode(),s[3],s[2],s[4]>0] for s in network.WLAN(network.STA_IF).scan()]))", 15000));
    }
  };
  const list = await ask();
  return list.length ? list : ask();
}

function showNets(list) {
  netList = list;
  // Scanned again: what was picked (and typed) stays if it is still there.
  if (picked && picked !== OTHER && !list.some((n) => n[0] === picked[0])) pickNet(null);
  const on = (n) => (picked && picked !== OTHER && n[0] === picked[0] ? ' on' : '');
  const box = $('nets');
  reveal(box);
  swap(box, (list.length
    ? list.map(([ssid, rssi, ch, secure], i) =>
      `<button type="button" class="fresh${on(list[i])}" aria-pressed="${!!on(list[i])}" style="animation-delay:${Math.min(i, 8) * 40}ms" data-i="${i}">${bars(rssi)}<span class="ssid">${esc(ssid)}</span><span class="sub">${secure ? '🔒' : 'open'} · ch ${ch}</span></button>`).join('')
    : '<div class="msg warn" style="margin:0">No networks found. Move the device closer to the router and scan again.</div>')
    + `<button type="button" class="fresh other${picked === OTHER ? ' on' : ''}" aria-pressed="${picked === OTHER}" style="animation-delay:${Math.min(list.length, 9) * 40}ms" data-i="other"><span class="plus" aria-hidden="true">+</span><span class="ssid">Other Network…</span></button>`,
  { html: true, kids: true });
  swap($('scan-status'), `${list.length} network${list.length === 1 ? '' : 's'}`);
  relabel($('wifi-scan'), 'Scan Again');
}

$('wifi-scan').onclick = async () => {
  if (!deviceReady) return;
  const btn = $('wifi-scan');
  btn.disabled = true;
  showScanning();
  try {
    await openSerial();
    step('Scanning…');
    showNets(await scanNets());
  } catch (e) {
    swap($('scan-status'), '');
    reveal($('nets'), false);
    showTrouble(e);
  } finally {
    btn.disabled = false;
  }
};

// "Save and Connect" only once there is a network name to save.
// Not while the last one is still being saved and joined.
let saving = false;
const syncSave = () => { $('wifi-save').disabled = saving || !$('ssid').value.trim(); };
const setSaving = (on) => { saving = on; $('wifi-scan').disabled = on; syncSave(); };
$('ssid').addEventListener('input', syncSave);

$('wifi-form').onsubmit = async (e) => {
  e.preventDefault();
  const ssid = $('ssid').value.trim(), pass = $('pass').value;
  if (!ssid || !deviceReady || saving) return;
  setSaving(true);
  swap($('wifi-result'), '', { html: true });
  try {
    await openSerial();
    step(`Saving ${ssid}…`);
    await replRun(`import lumen;lumen.wifi_connect(${pyStr(ssid)},${pyStr(pass)})`);
    $('pass').value = '';
    msg($('wifi-result'), `<span class="spin-sm"></span> Saved. The device is joining <b>${esc(ssid)}</b>…`, 'ok');
    await sleep(2000);                // (it leaves the old network first)
    await checkWifi();
  } catch (err) {
    showTrouble(err);
  } finally {
    setSaving(false);
    step('');
  }
};

async function checkWifi() {
  await openSerial();
  step('Checking the connection…');
  const ask = wifiStatus;
  let w = await ask();
  let ticking = false;                // the countdown fades in once, then just counts
  w = await waitJoin(w, (left) => {
    msg($('wifi-result'), `<span class="spin-sm"></span> Waiting for the device to join <b>${esc(w.ssid)}</b>… (up to ${left} s)
      <div style="margin-top:10px"><button type="button" class="small" id="wifi-stop">Stop Waiting</button></div>`, 'ok', ticking);
    ticking = true;
  });
  swap($('ap-name'), w.ap_ssid);
  if (w.connected) {
    await wifiJoined(w, true);
  } else {
    // The password is worth another look: bring its field up.
    if (!picked && w.ssid) pickNet(netList.find((n) => n[0] === w.ssid) || null);
    msg($('wifi-result'), `Not connected to Wi-Fi${w.ssid ? `: ${w.skipped ? `stopped waiting for “${esc(w.ssid)}”` : `the device could not join “${esc(w.ssid)}” within 30 seconds`}. Check the password and that the router is in range, then save it again` : ' yet: choose a network above'}. Its setup network <b>${esc(w.ap_ssid)}</b> ${w.ap_active ? 'is on at http://' + esc(w.ap_ip) + '/' : 'is off'}.
      <div style="margin-top:10px"><button type="button" class="small" id="wifi-recheck">Check Again</button></div>`, 'warn');
  }
}
// "Check Again" (it arrives with the message, after the old one fades out).
$('wifi-result').addEventListener('click', async (ev) => {
  if (ev.target.closest('#wifi-stop')) { joining?.stop(); return; }
  const b = ev.target.closest('#wifi-recheck');
  if (!b || saving) return;
  b.disabled = true;
  setSaving(true);
  try { await checkWifi(); } catch (err) { showTrouble(err); } finally { setSaving(false); step(''); }
});

// Set the device's clock and time zone from this computer (it has no
// battery-backed clock; it also syncs from the internet once on Wi-Fi).
async function setClock() {
  const z = guessZone();
  try {
    await replRun(`import lumen;lumen.set_time(${Math.floor(Date.now() / 1000)},${pyStr(z.tz)},${pyStr(z.name)})`);
    return `${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${z.name}`;
  } catch { return ''; }      // older firmware without set_time
}

$('wifi-skip').onclick = async () => {
  let ap = '', clock = '';
  try {
    if (port) {
      await openSerial();
      const w = JSON.parse((await replRun("import lumen,json;print(json.dumps(lumen.wifi_status()))")).split('\n').pop());
      ap = w.ap_ssid;
      clock = await setClock();
    }
  } catch { /* not connected over USB: still show the instructions */ }
  finish({ connected: false, ap: ap || (swaps.get($('ap-name'))?.value ?? $('ap-name').textContent), clock });
};



// ---------------------------------------------------------------- background
// The desktop's "Silk" wallpaper on a dark background: a soft nebula glow and
// ribbons of fine, slowly twisting threads. Still when the system asks for
// reduced motion.
(function silk() {
  const cv = document.getElementById('sky');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let W = 0, H = 0;
  const resize = () => {
    const dpr = Math.min(1.5, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (reduced.matches) draw(performance.now());
  };
  const HUE = 228;
  let last = 0, t = 8;
  function draw(now) {
    const dt = last ? Math.min(100, now - last) : 16;
    last = now;
    t += (dt / 1000) * 2;                        // the desktop's default 3x feels rushed here
    const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
    bg.addColorStop(0, '#171b38');
    bg.addColorStop(1, '#07080f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    for (const [x, y, r, dh] of [[0.3, 0.35, 0.55, 0], [0.75, 0.6, 0.5, 70]]) {
      const n = ctx.createRadialGradient(W * x, H * y, 0, W * x, H * y, Math.max(W, H) * r);
      n.addColorStop(0, `hsla(${HUE + dh} 90% 50% / .30)`);
      n.addColorStop(1, `hsla(${HUE + dh} 90% 40% / 0)`);
      ctx.fillStyle = n;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const ribbons = [{ y: 0.42, amp: 0.16, dh: 0, ph: 0, sp: 0.11 }, { y: 0.62, amp: 0.12, dh: 70, ph: 2.4, sp: 0.08 }];
    for (const rb of ribbons) {
      for (let i = 0; i < 28; i++) {
        const f = i / 28;
        const twist = Math.sin(t * rb.sp * 3 + f * Math.PI + rb.ph);
        ctx.beginPath();
        for (let x = -20; x <= W + 20; x += 14) {
          const u = x / W;
          const y = H * (rb.y + Math.sin(u * 3.2 + t * rb.sp + rb.ph) * rb.amp + Math.sin(u * 7 - t * rb.sp * 1.4 + f * 2) * rb.amp * 0.18 * twist)
            + (f - 0.5) * H * 0.09 * Math.sin(u * 2.4 + t * rb.sp * 0.8 + rb.ph);
          x === -20 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `hsla(${HUE + rb.dh + f * 40} 90% 68% / ${0.2 * (0.4 + 0.6 * Math.sin(f * Math.PI))})`;
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }
    }
    ctx.restore();
    const v = ctx.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.35, W / 2, H * 0.5, Math.max(W, H) * 0.8);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,.4)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
  }
  resize();
  addEventListener('resize', resize);
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden || reduced.matches) return;
    if (now - last < 33) return;
    draw(now);
  }
  draw(performance.now());
  requestAnimationFrame(loop);
})();
