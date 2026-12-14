/*
 * LogiDFT GIF encoder: median-cut palette + LZW, animated, looping.  No dependencies.
 * NS.encodeGIF(frames, { delay }) -> Uint8Array, where frames are {width,height,data:Uint8ClampedArray RGBA}.
 */
(function (root) {
    'use strict';
    const NS = root.LogiDFT = root.LogiDFT || {};

    function buildPalette(frames, size) {
        // sample pixels from every frame, quantised to 5 bits per channel
        const counts = new Map();
        frames.forEach(f => {
            const d = f.data, step = Math.max(1, Math.floor(d.length / 4 / 6000));
            for (let p = 0; p < d.length; p += 4 * step) {
                const k = ((d[p] >> 3) << 10) | ((d[p + 1] >> 3) << 5) | (d[p + 2] >> 3);
                counts.set(k, (counts.get(k) || 0) + 1);
            }
        });
        let boxes = [{ cols: Array.from(counts, ([k, n]) => ({ r: (k >> 10) & 31, g: (k >> 5) & 31, b: k & 31, n })) }];
        const range = b => {
            let r0 = 31, r1 = 0, g0 = 31, g1 = 0, b0 = 31, b1 = 0;
            b.cols.forEach(c => { r0 = Math.min(r0, c.r); r1 = Math.max(r1, c.r); g0 = Math.min(g0, c.g); g1 = Math.max(g1, c.g); b0 = Math.min(b0, c.b); b1 = Math.max(b1, c.b); });
            return [r1 - r0, g1 - g0, b1 - b0];
        };
        while (boxes.length < size) {
            let bi = -1, best = 0;
            boxes.forEach((b, i) => { if (b.cols.length < 2) return; const r = range(b), m = Math.max(...r) * Math.sqrt(b.cols.reduce((s, c) => s + c.n, 0)); if (m > best) { best = m; bi = i; } });
            if (bi < 0) break;
            const b = boxes[bi], r = range(b), ch = r[0] >= r[1] && r[0] >= r[2] ? 'r' : r[1] >= r[2] ? 'g' : 'b';
            b.cols.sort((p, q) => p[ch] - q[ch]);
            const total = b.cols.reduce((s, c) => s + c.n, 0);
            let acc = 0, cut = 1;
            for (let i = 0; i < b.cols.length - 1; i++) { acc += b.cols[i].n; if (acc >= total / 2) { cut = i + 1; break; } cut = i + 1; }
            boxes.splice(bi, 1, { cols: b.cols.slice(0, cut) }, { cols: b.cols.slice(cut) });
        }
        return boxes.map(b => {
            let n = 0, r = 0, g = 0, bl = 0;
            b.cols.forEach(c => { n += c.n; r += c.r * c.n; g += c.g * c.n; bl += c.b * c.n; });
            n = n || 1;
            return [Math.round(r / n * 8 + 4), Math.round(g / n * 8 + 4), Math.round(bl / n * 8 + 4)].map(v => Math.min(255, v));
        });
    }

    function indexFrame(f, pal) {
        const out = new Uint8Array(f.width * f.height), cache = new Map(), d = f.data;
        for (let i = 0, p = 0; i < out.length; i++, p += 4) {
            const key = ((d[p] >> 3) << 10) | ((d[p + 1] >> 3) << 5) | (d[p + 2] >> 3);
            let ix = cache.get(key);
            if (ix === undefined) {
                let bd = 1e9; ix = 0;
                for (let j = 0; j < pal.length; j++) {
                    const dr = pal[j][0] - d[p], dg = pal[j][1] - d[p + 1], db = pal[j][2] - d[p + 2];
                    const dist = dr * dr + dg * dg + db * db;
                    if (dist < bd) { bd = dist; ix = j; if (!dist) break; }
                }
                cache.set(key, ix);
            }
            out[i] = ix;
        }
        return out;
    }

    function lzw(indices, minCode) {
        const clear = 1 << minCode, eoi = clear + 1;
        const bytes = [];
        let cur = 0, nbits = 0;
        const emit = (code, size) => { cur |= code << nbits; nbits += size; while (nbits >= 8) { bytes.push(cur & 255); cur >>= 8; nbits -= 8; } };
        let size = minCode + 1, next = eoi + 1, dict = new Map();
        emit(clear, size);
        let prefix = indices[0];
        for (let i = 1; i < indices.length; i++) {
            const k = indices[i], key = (prefix << 8) | k, hit = dict.get(key);
            if (hit !== undefined) { prefix = hit; continue; }
            emit(prefix, size);
            if (next < 4096) { dict.set(key, next++); if (next > (1 << size) && size < 12) size++; }
            else { emit(clear, size); dict = new Map(); size = minCode + 1; next = eoi + 1; }
            prefix = k;
        }
        emit(prefix, size); emit(eoi, size);
        if (nbits > 0) bytes.push(cur & 255);
        return bytes;
    }

    function encodeGIF(frames, opts) {
        opts = opts || {};
        if (!frames.length) throw new Error('No frames to encode');
        const w = frames[0].width, h = frames[0].height, delay = Math.max(2, Math.round((opts.delay || 40) / 10));
        const pal = buildPalette(frames, 256);
        while (pal.length < 256) pal.push([0, 0, 0]);
        const out = [];
        const u16 = v => out.push(v & 255, (v >> 8) & 255);
        'GIF89a'.split('').forEach(c => out.push(c.charCodeAt(0)));
        u16(w); u16(h); out.push(0xF7, 0, 0);
        pal.forEach(c => out.push(c[0], c[1], c[2]));
        out.push(0x21, 0xFF, 0x0B); 'NETSCAPE2.0'.split('').forEach(c => out.push(c.charCodeAt(0))); out.push(3, 1, 0, 0, 0);
        frames.forEach(f => {
            out.push(0x21, 0xF9, 4, 0x08, delay & 255, (delay >> 8) & 255, 0, 0);
            out.push(0x2C); u16(0); u16(0); u16(w); u16(h); out.push(0);
            out.push(8);
            const data = lzw(indexFrame(f, pal), 8);
            for (let i = 0; i < data.length; i += 255) { const n = Math.min(255, data.length - i); out.push(n); for (let j = 0; j < n; j++) out.push(data[i + j]); }
            out.push(0);
        });
        out.push(0x3B);
        return Uint8Array.from(out);
    }

    NS.encodeGIF = encodeGIF;
    if (typeof module !== 'undefined' && module.exports) module.exports = { encodeGIF };
})(typeof window !== 'undefined' ? window : globalThis);
