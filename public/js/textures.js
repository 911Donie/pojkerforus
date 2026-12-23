// Procedural canvas textures: felt, card faces/backs, chips, wood, leather.
import * as THREE from 'three';

const cache = new Map();
function canvasTex(key, w, h, draw, { repeat } = {}) {
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  cache.set(key, t);
  return t;
}

function noise(ctx, w, h, amount, alpha = 1) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n; d[i + 3] = 255 * alpha;
  }
  ctx.putImageData(img, 0, 0);
}

function stadiumPath(ctx, x, y, w, h) {
  const r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
  ctx.closePath();
}

// Felt mapped over the stadium (2:1). Includes betting line and centre logo.
export function feltTexture() {
  return canvasTex('felt', 2048, 1024, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 50, w / 2, h / 2, w * 0.6);
    g.addColorStop(0, '#0f6540');
    g.addColorStop(0.6, '#0a4c30');
    g.addColorStop(1, '#042418');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    noise(ctx, w, h, 18);
    // betting line
    ctx.strokeStyle = 'rgba(200, 60, 60, 0.5)';
    ctx.lineWidth = 5;
    stadiumPath(ctx, w * 0.11, h * 0.15, w * 0.78, h * 0.7);
    ctx.stroke();
    ctx.lineWidth = 1.5;
    stadiumPath(ctx, w * 0.105 + 3, h * 0.14 + 3, w * 0.79 - 6, h * 0.72 - 6);
    ctx.stroke();
    // centre logo
    ctx.save();
    ctx.translate(w / 2, h * 0.5);
    ctx.fillStyle = 'rgba(232, 196, 120, 0.16)';
    ctx.strokeStyle = 'rgba(232, 196, 120, 0.22)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'italic 700 120px Georgia, "Times New Roman", serif';
    ctx.fillText('Poker Night', 0, 118);
    ctx.font = '600 30px Georgia, serif';
    ctx.letterSpacing = '12px';
    ctx.fillText('THE DEALER IS WATCHING  ·  PAPER STAKES', 0, 205);
    ctx.restore();
  });
}

export function woodTexture() {
  return canvasTex('wood', 1024, 128, (ctx, w, h) => {
    ctx.fillStyle = '#3b1f10';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) {
      ctx.strokeStyle = `rgba(${90 + Math.random() * 60}, ${45 + Math.random() * 30}, 20, ${0.15 + Math.random() * 0.25})`;
      ctx.lineWidth = 1 + Math.random() * 3;
      ctx.beginPath();
      const y = Math.random() * h;
      ctx.moveTo(0, y);
      for (let x = 0; x <= w; x += 64) ctx.lineTo(x, y + Math.sin(x / 90 + i) * 6);
      ctx.stroke();
    }
  }, { repeat: [6, 1] });
}

export function leatherTexture() {
  return canvasTex('leather', 512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#1a1210';
    ctx.fillRect(0, 0, w, h);
    noise(ctx, w, h, 22);
  }, { repeat: [8, 2] });
}

export function carpetTexture() {
  return canvasTex('carpet', 512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#2a0d14';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(200, 150, 70, 0.12)';
    ctx.lineWidth = 3;
    for (let x = 0; x < w; x += 64) {
      for (let y = 0; y < h; y += 64) {
        ctx.beginPath();
        ctx.moveTo(x + 32, y + 6); ctx.lineTo(x + 58, y + 32); ctx.lineTo(x + 32, y + 58); ctx.lineTo(x + 6, y + 32); ctx.closePath();
        ctx.stroke();
      }
    }
    noise(ctx, w, h, 14);
  }, { repeat: [14, 14] });
}

// ---- cards ----
const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
const SUIT_COLOR = { s: '#14161c', c: '#14161c', h: '#c8102e', d: '#c8102e' };
const RANK_LABEL = { T: '10' };

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export function cardFace(code) {
  return canvasTex('card:' + code, 360, 504, (ctx, w, h) => {
    const r = code[0];
    const s = code[1];
    const label = RANK_LABEL[r] || r;
    const col = SUIT_COLOR[s];
    ctx.fillStyle = '#fbfaf5';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#d9d4c5';
    ctx.lineWidth = 6;
    roundRect(ctx, 3, 3, w - 6, h - 6, 26);
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    // Four-corner index (as on casino "peek" decks) so the rank and suit sit
    // right under whichever corner a player lifts.
    const corner = (x, rot) => {
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate(rot);
      ctx.translate(-w / 2, -h / 2);
      ctx.font = `800 ${label.length > 1 ? 66 : 76}px "Segoe UI", Arial, sans-serif`;
      ctx.fillText(label, x, 84);
      ctx.font = '60px "Segoe UI Symbol", "Segoe UI", Arial, sans-serif';
      ctx.fillText(SUIT[s], x, 146);
      ctx.restore();
    };
    corner(46, 0);
    corner(w - 46, 0);
    corner(46, Math.PI);
    corner(w - 46, Math.PI);
    // centre
    if ('JQK'.includes(r)) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 4;
      roundRect(ctx, 112, 112, w - 224, h - 224, 14);
      ctx.stroke();
      ctx.fillStyle = s === 'h' || s === 'd' ? 'rgba(200,16,46,0.08)' : 'rgba(20,22,28,0.07)';
      ctx.fill();
      ctx.fillStyle = col;
      ctx.font = 'italic 700 150px Georgia, serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(r, w / 2, h / 2 - 20);
      ctx.font = '80px "Segoe UI Symbol", Arial, sans-serif';
      ctx.fillText(SUIT[s], w / 2, h / 2 + 95);
    } else {
      ctx.textBaseline = 'middle';
      ctx.font = `${r === 'A' ? 230 : 190}px "Segoe UI Symbol", "Segoe UI", Arial, sans-serif`;
      ctx.fillText(SUIT[s], w / 2, h / 2 + 10);
    }
  });
}

export function cardBack() {
  return canvasTex('card:back', 360, 504, (ctx, w, h) => {
    ctx.fillStyle = '#fbfaf5';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#7a1022';
    roundRect(ctx, 20, 20, w - 40, h - 40, 18);
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 215, 150, 0.35)';
    ctx.lineWidth = 3;
    for (let i = -h; i < w + h; i += 22) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + h, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(i, h); ctx.lineTo(i + h, 0); ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = '#e8c478';
    ctx.lineWidth = 5;
    roundRect(ctx, 34, 34, w - 68, h - 68, 12);
    ctx.stroke();
    ctx.fillStyle = '#7a1022';
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 62, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e8c478';
    ctx.font = 'italic 700 64px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PN', w / 2, h / 2 + 4);
  });
}

export function glowTexture() {
  return canvasTex('glow', 256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255, 220, 120, 1)');
    g.addColorStop(0.45, 'rgba(255, 190, 60, 0.55)');
    g.addColorStop(1, 'rgba(255, 170, 40, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

// Vertical fade for the visible spotlight beam (bright at top → transparent at bottom).
export function beamTexture() {
  return canvasTex('beam', 64, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255, 240, 200, 0.0)');
    g.addColorStop(0.08, 'rgba(255, 240, 200, 0.55)');
    g.addColorStop(1, 'rgba(255, 240, 200, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

// ---- chips ----
export const CHIP_DENOMS = [
  { v: 5000, color: '#d35400', edge: '#ffffff', label: '5K' },
  { v: 1000, color: '#c9a227', edge: '#3b2a00', label: '1K' },
  { v: 500, color: '#6c2a9a', edge: '#ffffff', label: '500' },
  { v: 100, color: '#16171c', edge: '#ffffff', label: '100' },
  { v: 25, color: '#1d7a3a', edge: '#ffffff', label: '25' },
  { v: 5, color: '#b0182b', edge: '#ffffff', label: '5' },
  { v: 1, color: '#e9e6dc', edge: '#1d4fa0', label: '1' },
];

export function chipTop(d) {
  return canvasTex('chiptop:' + d.v, 256, 256, (ctx, w, h) => {
    const cx = w / 2;
    ctx.fillStyle = d.color;
    ctx.beginPath(); ctx.arc(cx, cx, cx, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = d.edge;
    for (let i = 0; i < 8; i++) {
      ctx.save();
      ctx.translate(cx, cx);
      ctx.rotate((i * Math.PI) / 4);
      ctx.fillRect(-14, -cx, 28, 30);
      ctx.restore();
    }
    ctx.strokeStyle = d.edge;
    ctx.lineWidth = 4;
    ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.arc(cx, cx, cx * 0.66, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath(); ctx.arc(cx, cx, cx * 0.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = d.edge;
    ctx.font = `800 ${d.label.length > 2 ? 52 : 64}px "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(d.label, cx, cx + 3);
  });
}

export function chipSide(d) {
  return canvasTex('chipside:' + d.v, 256, 16, (ctx, w, h) => {
    ctx.fillStyle = d.color;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = d.edge;
    for (let i = 0; i < 8; i++) ctx.fillRect(i * 32 + 8, 0, 14, h);
  });
}
