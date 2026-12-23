// Synthesized sound effects (no audio files). Toggle is persisted in localStorage.
let ctx = null;
let enabled = localStorage.getItem('pn_sound') !== 'off';
const ac = () => {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
};
addEventListener('pointerdown', () => ac(), { once: true });

function noise(dur, freq, gain = 0.25, q = 1, type = 'bandpass', when = 0) {
  if (!ctx || !enabled) return;
  const c = ac();
  const buf = c.createBuffer(1, Math.max(1, c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(c.destination);
  src.start(c.currentTime + when);
}

function sweep(dur, f0, f1, gain = 0.12) {
  if (!ctx || !enabled) return;
  const c = ac();
  const buf = c.createBuffer(1, c.sampleRate * dur, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.sin((Math.PI * i) / d.length);
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = 1.2;
  f.frequency.setValueAtTime(f0, c.currentTime);
  f.frequency.exponentialRampToValueAtTime(f1, c.currentTime + dur);
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(c.destination);
  src.start();
}

function tone(freq, dur, gain = 0.12, type = 'sine', when = 0) {
  if (!ctx || !enabled) return;
  const c = ac();
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  const t = c.currentTime + when;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

export const sfx = {
  get enabled() { return enabled; },
  setEnabled(on) { enabled = on; localStorage.setItem('pn_sound', on ? 'on' : 'off'); },
  shuffle() { for (let r = 0; r < 3; r++) for (let i = 0; i < 14; i++) noise(0.02, 4200 + Math.random() * 1500, 0.12, 2, 'bandpass', r * 0.42 + i * 0.018); },
  glide() { sweep(0.28, 1800, 4200, 0.07); },
  land() { noise(0.04, 2400, 0.14, 1.5); },
  flip() { noise(0.05, 3200, 0.16, 1); },
  peek() { noise(0.09, 5200, 0.05, 2); },
  deal() { this.glide(); },
  chips() { for (let i = 0; i < 4; i++) noise(0.035, 5200 + Math.random() * 1500, 0.2, 6, 'bandpass', i * 0.045); },
  check() { noise(0.05, 900, 0.3, 2); noise(0.05, 900, 0.3, 2, 'bandpass', 0.11); },
  fold() { noise(0.12, 1800, 0.12, 0.6); },
  click() { tone(1400, 0.05, 0.05, 'square'); },
  tick() { tone(1900, 0.06, 0.07, 'square'); },
  turn() { tone(660, 0.25, 0.08); tone(990, 0.35, 0.06, 'sine', 0.12); },
  win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.4, 0.07, 'triangle', i * 0.09)); },
  round() { tone(196, 0.6, 0.06, 'triangle'); tone(147, 0.8, 0.05, 'sine', 0.1); },
};
