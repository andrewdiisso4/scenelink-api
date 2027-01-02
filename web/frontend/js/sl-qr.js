/* Client-side QR for a venue URL. Byte mode, versions 1-6, error correction L. */
(function (root) {
  'use strict';
  const EXP = new Array(512);
  const LOG = new Array(256);
  (function init() {
    let x = 1;
    for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();
  function mul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }
  function rs(data, ecLen) {
    const gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = gen.concat([0]);
      for (let j = 0; j < gen.length; j++) next[j + 1] ^= mul(gen[j], EXP[i]);
      gen.splice(0, gen.length, ...next);
    }
    const res = data.concat(new Array(ecLen).fill(0));
    for (let i = 0; i < data.length; i++) {
      const factor = res[i];
      if (!factor) continue;
      for (let j = 0; j < gen.length; j++) res[i + j] ^= mul(gen[j], factor);
    }
    return res.slice(data.length);
  }
  const SPECS = {
    1:{size:21, data:19, ec:7, align:[]},
    2:{size:25, data:34, ec:10, align:[6,18]},
    3:{size:29, data:55, ec:15, align:[6,22]},
    4:{size:33, data:80, ec:20, align:[6,26]},
    5:{size:37, data:108, ec:26, align:[6,30]},
    6:{size:41, data:136, ec:18, align:[6,34], blocks:2, blockData:68}
  };
  function bitsPush(bits, value, len) { for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); }
  function choose(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    for (const version of [1,2,3,4,5,6]) {
      const spec = SPECS[version];
      const capacity = version === 6 ? 134 : spec.data;
      if (bytes.length + 2 <= capacity) return {version, bytes, spec};
    }
    return null;
  }
  function codewords(bytes, spec, version) {
    const bits = [];
    bitsPush(bits, 4, 4);
    bitsPush(bits, bytes.length, version < 10 ? 8 : 16);
    bytes.forEach(b => bitsPush(bits, b, 8));
    const total = (version === 6 ? 136 : spec.data) * 8;
    bitsPush(bits, 0, Math.min(4, total - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((n, b) => (n << 1) | b, 0));
    const pad = [0xec, 0x11];
    let p = 0;
    const dataCap = version === 6 ? 136 : spec.data;
    while (data.length < dataCap) data.push(pad[p++ % 2]);
    if (version !== 6) return data.concat(rs(data, spec.ec));
    const a = data.slice(0, 68), b = data.slice(68);
    const ea = rs(a, 18), eb = rs(b, 18);
    const out = [];
    for (let i = 0; i < 68; i++) out.push(a[i], b[i]);
    for (let i = 0; i < 18; i++) out.push(ea[i], eb[i]);
    return out;
  }
  function place(version, words) {
    const spec = SPECS[version];
    const n = spec.size;
    const mod = Array.from({length:n}, () => Array(n).fill(null));
    const reserved = Array.from({length:n}, () => Array(n).fill(false));
    function set(r, c, v, lock) { if (r < 0 || c < 0 || r >= n || c >= n) return; mod[r][c] = v; if (lock) reserved[r][c] = true; }
    function finder(r, c) {
      for (let y = -1; y <= 7; y++) for (let x = -1; x <= 7; x++) {
        const rr = r + y, cc = c + x;
        if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
        const on = y >= 0 && y <= 6 && x >= 0 && x <= 6 && (y === 0 || y === 6 || x === 0 || x === 6 || (y >= 2 && y <= 4 && x >= 2 && x <= 4));
        set(rr, cc, on ? 1 : 0, true);
      }
    }
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0 ? 1 : 0, true); set(i, 6, i % 2 === 0 ? 1 : 0, true); }
    spec.align.forEach(row => spec.align.forEach(col => {
      if ((row === 6 && col === 6) || (row === 6 && col === spec.align[spec.align.length - 1] && col > n - 9) || (col === 6 && row === spec.align[spec.align.length - 1] && row > n - 9)) return;
      if (row < 9 && col < 9) return;
      if (row < 9 && col > n - 9) return;
      if (col < 9 && row > n - 9) return;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(row + y, col + x, Math.max(Math.abs(y), Math.abs(x)) !== 1 ? 1 : 0, true);
    }));
    set(n - 8, 8, 1, true);
    for (let i = 0; i < 9; i++) { reserved[8][i] = true; reserved[i][8] = true; }
    for (let i = 0; i < 8; i++) { reserved[8][n - 1 - i] = true; reserved[n - 1 - i][8] = true; }
    const bits = [];
    words.forEach(w => bitsPush(bits, w, 8));
    if (version >= 2) bitsPush(bits, 0, 7);
    let bit = 0, upward = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < n; i++) {
        const row = upward ? n - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (reserved[row][c]) continue;
          let v = bit < bits.length ? bits[bit++] : 0;
          if ((row + c) % 2 === 0) v ^= 1;
          mod[row][c] = v;
        }
      }
      upward = !upward;
    }
    const format = 0x77c4;
    const coords = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
    coords.forEach(([r,c], i) => { mod[r][c] = (format >>> (14 - i)) & 1; });
    for (let i = 0; i < 8; i++) mod[8][n - 1 - i] = (format >>> (14 - i)) & 1;
    for (let i = 0; i < 7; i++) mod[n - 7 + i][8] = (format >>> (6 - i)) & 1;
    return mod;
  }
  function draw(canvas, text) {
    const chosen = choose(String(text || ''));
    if (!chosen || !canvas) return false;
    const matrix = place(chosen.version, codewords(chosen.bytes, chosen.spec, chosen.version));
    const n = matrix.length, quiet = 2, scale = 4;
    canvas.width = (n + quiet * 2) * scale;
    canvas.height = canvas.width;
    let ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (_) { return false; }
    if (!ctx) return false;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#111';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (matrix[r][c]) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
    return true;
  }
  root.SLQR = {draw};
})(typeof window !== 'undefined' ? window : global);
