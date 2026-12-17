'use strict';
// Regression: homepage "How SceneLink works" feature tiles must show a dark glyph on the
// gold tile (a later polish rule recoloured it gold, leaving blank gold squares),
// and every static page must declare a device-width viewport so phones do not
// fall back to a desktop-width layout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function lum(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Collect declarations for selectors that target the feature icon, in document
// order across the stylesheets index.html loads (in load order).
function iconColorCascade() {
  const html = read('index.html');
  const sheets = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="\/?([^"?]+\.css)/g)].map(m => m[1]).filter(h => !/^https?:/.test(h));
  const rules = [];
  for (const sheet of sheets) {
    const css = read(sheet).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = m[1].trim();
      if (!/\.sl-phase8-feature-icon(?![\w-])/.test(selector)) continue;
      const color = m[2].match(/(?:^|;)\s*color\s*:\s*([^;!]+?)\s*(!important)?\s*(;|$)/);
      if (color) rules.push({sheet, selector, color: color[1].trim(), important: !!color[2]});
    }
  }
  return rules;
}

test('homepage feature icon tiles keep a dark, readable glyph on the gold tile', () => {
  const html = read('index.html');
  assert.equal((html.match(/class="sl-phase8-feature-icon"/g) || []).length, 4);
  const base = read('css/sl-phase8-launch.css');
  assert.match(base, /\.sl-phase8-feature-icon \{[^}]*background:linear-gradient\(135deg,var\(--sl-gold-light\),var\(--sl-gold\)\)/);

  const rules = iconColorCascade();
  assert(rules.length >= 2, 'expected the base and override colour rules');
  // Winner: last !important rule, otherwise last rule.
  const important = rules.filter(r => r.important);
  const winner = important.length ? important[important.length - 1] : rules[rules.length - 1];
  assert.match(winner.color, /^#[0-9a-f]{3,6}$/i, 'winning icon colour should be an explicit hex: ' + JSON.stringify(winner));
  // Gold tile is roughly #D4AF37..#F5D97A; require strong contrast against #D4AF37.
  assert(contrast(winner.color, '#D4AF37') >= 4.5, 'icon glyph ' + winner.color + ' has too little contrast on the gold tile (' + winner.sheet + ' ' + winner.selector + ')');
});

test('every static page declares a device-width viewport', () => {
  const files = [...fs.readdirSync(root).filter(f => f.endsWith('.html')), ...fs.readdirSync(path.join(root, 'neighborhoods')).filter(f => f.endsWith('.html')).map(f => 'neighborhoods/' + f)];
  assert(files.length >= 30);
  for (const file of files) {
    const metas = [...read(file).matchAll(/<meta\s+name="viewport"\s+content="([^"]*)"/g)];
    assert.equal(metas.length, 1, file + ' should have exactly one viewport meta');
    assert.match(metas[0][1], /width=device-width/, file);
    assert.match(metas[0][1], /initial-scale=1(\.0)?\b/, file);
    assert(!/width=\d+/.test(metas[0][1]), file + ' must not pin a fixed layout width');
  }
});
