/*
 * LogiDFT Builder - 2D structure sketcher (canvas).
 *
 * Tools: single / double / triple / wedge / hash bonds, element atoms, ring templates, charge +/-,
 * move, erase, lasso (select part of a drawing: move, copy, delete, flip, rotate).  Keyboard while the pointer is over an atom or bond: C N O S F P B I L(Cl) R(Br) set the element,
 * 1 2 3 set the bond order, Delete removes, Ctrl+Z / Ctrl+Y undo / redo.
 * Coordinates are in "model units" (one bond = 1.0, y pointing down); the view scale is in pixels per unit.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});
    const C = NS.chem;
    const RAD = Math.PI / 180;

    const COLORS = {
        dark:  { bg: '#171b22', grid: '#1f252e', bond: '#d6d9df', hi: '#facc15', warn: '#ef4444', sel: '#3b82f6', ghost: '#7f8ba0',
                 el: { C: '#d6d9df', N: '#7f9cff', O: '#ff6b5f', S: '#e8c33a', F: '#8ee06a', Cl: '#4cc94c', Br: '#d0705f', I: '#b36be0', P: '#ffa040', B: '#f5b0c5', Si: '#e0b48c', H: '#ffffff', def: '#c8a2ff' } },
        light: { bg: '#fbfbfb', grid: '#ececec', bond: '#2b2f36', hi: '#a16207', warn: '#dc2626', sel: '#2563eb', ghost: '#8a94a6',
                 el: { C: '#2b2f36', N: '#2a4bd7', O: '#d11f12', S: '#a67c00', F: '#2c9e2c', Cl: '#1f8f1f', Br: '#a52a2a', I: '#7a1fa2', P: '#d9730d', B: '#c2185b', Si: '#a07040', H: '#555', def: '#6a3fb5' } }
    };
    const MAXV = el => { const v = C.ELEMENTS[el] && C.ELEMENTS[el][3]; return v ? Math.max(...v) : 99; };

    const clone = m => JSON.parse(JSON.stringify(m));

    class Sketcher {
        constructor(canvas, hooks) {
            this.cv = canvas;
            this.ctx = canvas.getContext('2d');
            this.hooks = hooks || {};
            this.mol = { atoms: [], bonds: [] };
            this.tool = 'bond';
            this.element = 'C';
            this.ringN = 6;
            this.arom = true;
            this.scale = 46; this.ox = 0; this.oy = 0;
            this.hover = null;       // {atom:i} | {bond:j}
            this.drag = null;
            this.undoStack = []; this.redoStack = [];
            this.theme = 'dark';
            this.info = null;
            this.fitted = false;
            this.sel = new Set();    // lasso selection (atom indices)
            this._bind();
            this.resize();
        }

        // ---------------------------------------------------------------- state
        snapshot() { return JSON.stringify(this.mol); }
        commit(label) {
            const snap = this.snapshot();
            if (this.undoStack.length && this.undoStack[this.undoStack.length - 1] === snap) return;
            this.undoStack.push(snap);
            if (this.undoStack.length > 120) this.undoStack.shift();
            this.redoStack.length = 0;
            this.info = null;
            this.changed(label);
        }
        changed(label) {
            this.info = null;
            if (label !== 'move' && label !== 'sel' && label !== 'paste' && label !== 'flip' && label !== 'rotate' && this.sel.size) { this.sel = new Set(); this._selChanged(); }
            this.draw();
            if (this.hooks.onChange) this.hooks.onChange(this.mol, label);
        }
        setMol(mol, opts) {
            opts = opts || {};
            this.mol = clone(mol);
            this.mol.bonds.forEach(b => { b.stereo = b.stereo || 0; });
            this.mol.atoms.forEach(a => { a.charge = a.charge || 0; });
            if (!opts.keepHistory) { this.undoStack = [this.snapshot()]; this.redoStack = []; }
            else this.commit('load');
            this.info = null;
            if (opts.fit !== false) this.fit();
            this.changed('load');
        }
        undo() {
            if (this.undoStack.length < 2) return false;
            this.redoStack.push(this.undoStack.pop());
            this.mol = JSON.parse(this.undoStack[this.undoStack.length - 1]);
            this.changed('undo'); return true;
        }
        redo() {
            if (!this.redoStack.length) return false;
            const s = this.redoStack.pop();
            this.undoStack.push(s);
            this.mol = JSON.parse(s);
            this.changed('redo'); return true;
        }
        clear() { if (!this.mol.atoms.length) return; this.mol = { atoms: [], bonds: [] }; this.commit('clear'); }
        setTheme(t) { this.theme = t === 'light' ? 'light' : 'dark'; this.draw(); }
        _selChanged() { if (this.hooks.onSelect) this.hooks.onSelect(this.sel.size); }
        setSel(set) { this.sel = set; this._selChanged(); this.draw(); }
        selectAll() { this.setSel(new Set(this.mol.atoms.map((a, i) => i))); }
        clearSel() { if (this.sel.size) this.setSel(new Set()); }
        component(i) {
            const seen = new Set([i]); const st = [i];
            while (st.length) { const a = st.pop(); this.neighbours(a).forEach(b => { if (!seen.has(b)) { seen.add(b); st.push(b); } }); }
            return seen;
        }
        deleteSel() {
            if (!this.sel.size) return false;
            Array.from(this.sel).sort((p, q) => q - p).forEach(i => this.removeAtom(i));
            this.sel = new Set(); this.hover = null; this._selChanged(); this.commit('erase'); return true;
        }
        _selCentre() {
            let x = 0, y = 0; this.sel.forEach(i => { x += this.mol.atoms[i].x; y += this.mol.atoms[i].y; });
            return [x / this.sel.size, y / this.sel.size];
        }
        flipSel(axis) {
            if (!this.sel.size) return;
            const [cx, cy] = this._selCentre();
            this.sel.forEach(i => { const a = this.mol.atoms[i]; if (axis === 'h') a.x = 2 * cx - a.x; else a.y = 2 * cy - a.y; });
            this.mol.bonds.forEach(b => { if (b.stereo && this.sel.has(b.a) && this.sel.has(b.b)) b.stereo = -b.stereo; });   // a mirror image inverts wedge / hash
            this.commit('flip');
        }
        rotateSel(deg) {
            if (!this.sel.size) return;
            const [cx, cy] = this._selCentre(), c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
            this.sel.forEach(i => { const a = this.mol.atoms[i]; const dx = a.x - cx, dy = a.y - cy; a.x = cx + dx * c - dy * s; a.y = cy + dx * s + dy * c; });
            this.commit('rotate');
        }
        /** Copies the selected atoms and the bonds between them; the copy becomes the selection. */
        duplicateSel(offset) {
            if (!this.sel.size) return false;
            const idx = Array.from(this.sel).sort((p, q) => p - q);
            const map = new Map(); const off = offset === undefined ? 0.9 : offset;
            idx.forEach(i => { const a = this.mol.atoms[i]; map.set(i, this.mol.atoms.length); this.mol.atoms.push({ el: a.el, x: a.x + off, y: a.y + off, charge: a.charge || 0, radical: a.radical || 0 }); });
            this.mol.bonds.slice().forEach(b => { if (map.has(b.a) && map.has(b.b)) this.mol.bonds.push({ a: map.get(b.a), b: map.get(b.b), order: b.order, stereo: b.stereo || 0 }); });
            this.sel = new Set(map.values()); this._selChanged(); this.commit('paste'); return true;
        }
        copySel() {
            if (!this.sel.size) return false;
            const idx = Array.from(this.sel).sort((p, q) => p - q); const map = new Map(idx.map((v, k) => [v, k]));
            Sketcher.clip = { atoms: idx.map(i => { const a = this.mol.atoms[i]; return { el: a.el, x: a.x, y: a.y, charge: a.charge || 0, radical: a.radical || 0 }; }), bonds: this.mol.bonds.filter(b => map.has(b.a) && map.has(b.b)).map(b => ({ a: map.get(b.a), b: map.get(b.b), order: b.order, stereo: b.stereo || 0 })) };
            return true;
        }
        paste() {
            const c = Sketcher.clip; if (!c || !c.atoms.length) return false;
            const base = this.mol.atoms.length, off = 0.9;
            c.atoms.forEach(a => this.mol.atoms.push({ el: a.el, x: a.x + off, y: a.y + off, charge: a.charge, radical: a.radical || 0 }));
            c.bonds.forEach(b => this.mol.bonds.push({ a: b.a + base, b: b.b + base, order: b.order, stereo: b.stereo }));
            c.atoms.forEach(a => { a.x += off; a.y += off; });   // the next paste lands further along
            this.sel = new Set(c.atoms.map((a, k) => base + k)); this._selChanged(); this.commit('paste'); return true;
        }
        _polyHit(pts, x, y) {
            let inside = false;
            for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
                const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
                if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
            }
            return inside;
        }
        setTool(t, o) { this.tool = t; if (o && o.element) this.element = o.element; if (o && o.ringN) { this.ringN = o.ringN; this.arom = !!o.arom; } this.cv.dataset.tool = t; }

        // ---------------------------------------------------------------- view
        resize() {
            const r = this.cv.getBoundingClientRect();
            const dpr = Math.min(2, root.devicePixelRatio || 1);
            const w = Math.max(40, Math.floor(r.width)), h = Math.max(40, Math.floor(r.height));
            if (this.cv.width !== w * dpr || this.cv.height !== h * dpr) { this.cv.width = w * dpr; this.cv.height = h * dpr; }
            this.W = w; this.H = h; this.dpr = dpr;
            if (!this.fitted && this.mol.atoms.length) this.fit();
            this.draw();
        }
        fit() {
            const A = this.mol.atoms;
            if (!A.length) { this.scale = 46; this.ox = this.W / 2; this.oy = this.H / 2; this.fitted = true; return; }
            let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
            A.forEach(a => { x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y); });
            const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
            this.scale = Math.max(18, Math.min(58, Math.min((this.W - 90) / w, (this.H - 90) / h)));
            this.ox = this.W / 2 - ((x0 + x1) / 2) * this.scale;
            this.oy = this.H / 2 - ((y0 + y1) / 2) * this.scale;
            this.fitted = true;
        }
        sx(x) { return this.ox + x * this.scale; }
        sy(y) { return this.oy + y * this.scale; }
        mx(px) { return (px - this.ox) / this.scale; }
        my(py) { return (py - this.oy) / this.scale; }

        // ---------------------------------------------------------------- analysis cache
        analyse() {
            if (this.info) return this.info;
            const m = this.mol;
            const info = { nH: m.atoms.map(() => 0), ringCentre: new Map(), bad: new Set(), aromBond: new Set() };
            if (m.atoms.length) {
                const g = C.buildGraph(m);
                g.atoms.forEach(a => { if (!a.heavy && a.parent >= 0) info.nH[a.parent]++; });
                const sums = C.bondOrderSums(m);
                m.atoms.forEach((a, i) => { if (sums[i] + (a.radical || 0) > MAXV(a.el) + (a.charge > 0 && ['N', 'P', 'O', 'S'].includes(a.el) ? a.charge : 0)) info.bad.add(i); });
                m.bonds.forEach((b, j) => {
                    let best = null;
                    g.rings.forEach(r => { if (r.includes(b.a) && r.includes(b.b) && (!best || r.length < best.length)) best = r; });
                    if (best) {
                        const cx = best.reduce((s, k) => s + m.atoms[k].x, 0) / best.length, cy = best.reduce((s, k) => s + m.atoms[k].y, 0) / best.length;
                        info.ringCentre.set(j, [cx, cy]);
                    }
                });
                g.bonds.forEach((b, j) => { if (j < m.bonds.length && b.arom) info.aromBond.add(j); });
                info.formula = C.formulaOf(g.atoms);
            }
            this.info = info;
            return info;
        }

        // ---------------------------------------------------------------- hit testing
        hitAtom(px, py, rad) {
            rad = rad || 15;
            let best = -1, bd = rad * rad;
            this.mol.atoms.forEach((a, i) => { const dx = this.sx(a.x) - px, dy = this.sy(a.y) - py, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } });
            return best;
        }
        hitBond(px, py) {
            let best = -1, bd = 7 * 7;
            this.mol.bonds.forEach((b, j) => {
                const A = this.mol.atoms[b.a], B = this.mol.atoms[b.b];
                const x1 = this.sx(A.x), y1 = this.sy(A.y), x2 = this.sx(B.x), y2 = this.sy(B.y);
                const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy || 1;
                let t = ((px - x1) * dx + (py - y1) * dy) / l2; t = Math.max(0, Math.min(1, t));
                const qx = x1 + t * dx - px, qy = y1 + t * dy - py, d = qx * qx + qy * qy;
                if (d < bd) { bd = d; best = j; }
            });
            return best;
        }

        // ---------------------------------------------------------------- editing primitives
        addAtom(el, x, y) { this.mol.atoms.push({ el, x, y, charge: 0 }); return this.mol.atoms.length - 1; }
        findBond(a, b) { return this.mol.bonds.findIndex(k => (k.a === a && k.b === b) || (k.a === b && k.b === a)); }
        neighbours(i) { const out = []; this.mol.bonds.forEach(b => { if (b.a === i) out.push(b.b); else if (b.b === i) out.push(b.a); }); return out; }
        addBond(a, b, order, stereo) {
            if (a === b) return -1;
            const j = this.findBond(a, b);
            if (j >= 0) { this.mol.bonds[j].order = order; this.mol.bonds[j].stereo = stereo || 0; return j; }
            this.mol.bonds.push({ a, b, order, stereo: stereo || 0 });
            return this.mol.bonds.length - 1;
        }
        removeAtom(i) {
            this.mol.bonds = this.mol.bonds.filter(b => b.a !== i && b.b !== i);
            this.mol.bonds.forEach(b => { if (b.a > i) b.a--; if (b.b > i) b.b--; });
            this.mol.atoms.splice(i, 1);
        }
        removeBond(j) { this.mol.bonds.splice(j, 1); }

        /** Direction (radians, screen coordinates) for a new bond from atom i. */
        freeAngle(i) {
            const A = this.mol.atoms[i];
            const nb = this.neighbours(i).map(k => Math.atan2(this.mol.atoms[k].y - A.y, this.mol.atoms[k].x - A.x));
            let cands;
            if (!nb.length) cands = [-30 * RAD];
            else if (nb.length === 1) cands = [nb[0] + 120 * RAD, nb[0] - 120 * RAD];
            else {
                const s = nb.slice().sort((p, q) => p - q);
                cands = [];
                for (let k = 0; k < s.length; k++) {
                    const nx = k + 1 < s.length ? s[k + 1] : s[0] + 2 * Math.PI;
                    cands.push({ a: s[k] + (nx - s[k]) / 2, gap: nx - s[k] });
                }
                cands.sort((p, q) => q.gap - p.gap);
                cands = cands.map(c => c.a);
            }
            let best = cands[0], bs = -1e9;
            cands.forEach((a, idx) => {
                const px = A.x + Math.cos(a), py = A.y + Math.sin(a);
                let near = 9;
                this.mol.atoms.forEach((o, k) => { if (k !== i) near = Math.min(near, Math.hypot(o.x - px, o.y - py)); });
                const score = Math.min(near, 1.2) * 3 - idx * 0.05 + (nb.length === 1 && ((i % 2 === 0) === (idx === 0)) ? 0.02 : 0);
                if (score > bs) { bs = score; best = a; }
            });
            if (nb.length <= 1) best = Math.round(best / (30 * RAD)) * 30 * RAD;
            return best;
        }

        placeRing(n, cx, cy, rot) {
            const R = 1 / (2 * Math.sin(Math.PI / n));
            const ids = [];
            for (let k = 0; k < n; k++) {
                const a = rot + (2 * Math.PI * k) / n;
                ids.push(this.addAtom('C', cx + R * Math.cos(a), cy + R * Math.sin(a)));
            }
            return ids;
        }
        ringBonds(ids, kekule, firstOrder) {
            const n = ids.length;
            for (let k = 0; k < n; k++) {
                const a = ids[k], b = ids[(k + 1) % n];
                let order = 1;
                if (kekule) order = (k % 2 === (firstOrder === 2 ? 0 : 1)) ? 2 : 1;
                this.addBond(a, b, order, 0);
            }
        }
        /** If bond j is a single bond of a Kekule six-ring, shifts that ring's alternation so that j becomes double. */
        kekuleFlip(j) {
            const g = C.buildGraph(this.mol);
            const b = this.mol.bonds[j];
            for (const r of g.rings) {
                if (r.length !== 6 || !r.includes(b.a) || !r.includes(b.b)) continue;
                const idx = r.map((v, k) => this.findBond(v, r[(k + 1) % 6]));
                if (idx.some(i => i < 0)) continue;
                const ord = idx.map(i => this.mol.bonds[i].order);
                if (ord.every((o, k) => o !== ord[(k + 1) % 6] && (o === 1 || o === 2))) { idx.forEach(i => { this.mol.bonds[i].order = 3 - this.mol.bonds[i].order; }); return true; }
            }
            return false;
        }
        ringAt(px, py) {
            const x = this.mx(px), y = this.my(py);
            const n = this.ringN, R = 1 / (2 * Math.sin(Math.PI / n));
            const hit = this.hitAtom(px, py), hb = hit < 0 ? this.hitBond(px, py) : -1;
            if (hit >= 0) {
                const A = this.mol.atoms[hit];
                const ang = this.freeAngle(hit);
                const v0x = A.x + Math.cos(ang), v0y = A.y + Math.sin(ang);
                const cx = A.x + Math.cos(ang) * (1 + R), cy = A.y + Math.sin(ang) * (1 + R);
                const rot = Math.atan2(v0y - cy, v0x - cx);
                const ids = this.placeRing(n, cx, cy, rot);
                this.ringBonds(ids, this.arom && n === 6, 2);
                this.addBond(hit, ids[0], 1, 0);
            } else if (hb >= 0) {
                if (this.arom && n === 6 && this.mol.bonds[hb].order === 1) this.kekuleFlip(hb);
                const b = this.mol.bonds[hb];
                const A = this.mol.atoms[b.a], B = this.mol.atoms[b.b];
                const mxp = (A.x + B.x) / 2, myp = (A.y + B.y) / 2;
                const dx = B.x - A.x, dy = B.y - A.y, l = Math.hypot(dx, dy) || 1;
                let nx = -dy / l, ny = dx / l;
                // pick the side that has fewer atoms
                const ap = 1 / (2 * Math.tan(Math.PI / n));
                const sideScore = s => this.mol.atoms.reduce((c, o) => (Math.hypot(o.x - (mxp + s * nx * ap), o.y - (myp + s * ny * ap)) < R * 0.9 ? c + 1 : c), 0);
                const s = sideScore(1) <= sideScore(-1) ? 1 : -1;
                const cx = mxp + s * nx * ap, cy = myp + s * ny * ap;
                const ids = [b.a, b.b];
                // build the remaining vertices going around the centre from B back to A
                const a0 = Math.atan2(B.y - cy, B.x - cx), a1 = Math.atan2(A.y - cy, A.x - cx);
                let dir = ((a1 - a0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
                dir = dir > 0 ? -1 : 1;   // walk the other way round, from B back to A
                const step = dir * 2 * Math.PI / n;
                const verts = [];
                for (let k = 1; k < n - 1; k++) verts.push(this.addAtom('C', cx + R * Math.cos(a0 + step * k), cy + R * Math.sin(a0 + step * k)));
                const ring = [b.a, b.b].concat(verts); // A, B, v1...v(n-2)  (v(n-2) is adjacent to A)
                const n2 = ring.length;
                for (let k = 1; k < n2; k++) {
                    const p = ring[k], q = ring[(k + 1) % n2];
                    let order = 1;
                    if (this.arom && n === 6 && b.order === 2) order = (k % 2 === 0) ? 2 : 1;   // alternate from the shared double bond (edge 0 = A-B)
                    this.addBond(p, q, order, 0);
                }
                ids.length = 0;
            } else {
                const ids = this.placeRing(n, x, y, -Math.PI / 2);
                this.ringBonds(ids, this.arom && n === 6, 2);
            }
        }

        // ---------------------------------------------------------------- events
        _bind() {
            const cv = this.cv;
            cv.tabIndex = 0;
            cv.addEventListener('contextmenu', e => e.preventDefault());
            cv.addEventListener('pointerdown', e => this._down(e));
            cv.addEventListener('pointermove', e => this._move(e));
            cv.addEventListener('pointerup', e => this._up(e));
            cv.addEventListener('pointerleave', () => { if (!this.drag) { this.hover = null; this.draw(); } });
            cv.addEventListener('wheel', e => this._wheel(e), { passive: false });
            cv.addEventListener('keydown', e => this._key(e));
            cv.addEventListener('dblclick', e => { const r = cv.getBoundingClientRect(); const px = e.clientX - r.left, py = e.clientY - r.top; if (this.tool !== 'lasso' && this.hitAtom(px, py) < 0 && this.hitBond(px, py) < 0) { this.fit(); this.draw(); } });
            if (root.ResizeObserver) new root.ResizeObserver(() => this.resize()).observe(cv);
        }
        _pt(e) { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

        _wheel(e) {
            e.preventDefault();
            const [px, py] = this._pt(e);
            const f = Math.exp(-e.deltaY * 0.0015);
            const ns = Math.max(14, Math.min(120, this.scale * f));
            const mx = this.mx(px), my = this.my(py);
            this.scale = ns; this.ox = px - mx * ns; this.oy = py - my * ns;
            this.draw();
        }

        _down(e) {
            this.cv.focus();
            const [px, py] = this._pt(e);
            if (e.button === 1 || e.button === 2 || e.altKey) { this.drag = { kind: 'pan', px, py, ox: this.ox, oy: this.oy }; this.cv.setPointerCapture(e.pointerId); return; }
            if (e.button !== 0) return;
            const ai = this.hitAtom(px, py);
            const bj = ai < 0 ? this.hitBond(px, py) : -1;
            this.cv.setPointerCapture(e.pointerId);
            const t = this.tool;
            if (t === 'lasso') {
                const now = Date.now(), dbl = ai >= 0 && this._lastDown && this._lastDown.ai === ai && now - this._lastDown.t < 450;
                this._lastDown = { t: now, ai };
                if (dbl) { this.setSel(this.component(ai)); this.drag = { kind: 'none' }; this._lastDown = null; this.draw(); return; }
                if (ai >= 0 && this.sel.has(ai) && !e.shiftKey) {
                    this.drag = { kind: 'moveSel', px, py, moved: false, start: Array.from(this.sel).map(i => [i, this.mol.atoms[i].x, this.mol.atoms[i].y]) };
                } else if (bj >= 0 && ai < 0 && this.sel.size && this.sel.has(this.mol.bonds[bj].a) && this.sel.has(this.mol.bonds[bj].b) && !e.shiftKey) {
                    this.drag = { kind: 'moveSel', px, py, moved: false, start: Array.from(this.sel).map(i => [i, this.mol.atoms[i].x, this.mol.atoms[i].y]) };
                } else this.drag = { kind: 'lasso', pts: [[px, py]], add: e.shiftKey, px, py, ai, bj };
            } else if (t === 'move') {
                if (ai >= 0) this.drag = { kind: 'moveAtom', i: ai, moved: false, px, py };
                else this.drag = { kind: 'pan', px, py, ox: this.ox, oy: this.oy };
            } else if (t === 'erase') {
                if (ai >= 0) { this.removeAtom(ai); this.hover = null; this.commit('erase'); }
                else if (bj >= 0) { this.removeBond(bj); this.hover = null; this.commit('erase'); }
                this.drag = { kind: 'none' };
            } else if (t === 'ring') {
                this.ringAt(px, py);
                this.commit('ring');
                this.drag = { kind: 'none' };
            } else if (t === 'radical') {
                if (ai >= 0) { const at = this.mol.atoms[ai]; at.radical = e.shiftKey ? ((at.radical || 0) + 2) % 3 : ((at.radical || 0) + 1) % 3; this.commit('charge'); }
            } else if (t === 'charge+' || t === 'charge-') {
                if (ai >= 0) { this.mol.atoms[ai].charge = (this.mol.atoms[ai].charge || 0) + ((t === 'charge+') !== e.shiftKey ? 1 : -1); this.commit('charge'); }
                this.drag = { kind: 'none' };
            } else {
                // bond tools and atom tools
                const atomTool = t === 'atom';
                if (ai >= 0) this.drag = { kind: 'bond', from: ai, px, py, moved: false };
                else if (bj >= 0 && !atomTool) { this._clickBond(bj, t); this.drag = { kind: 'none' }; }
                else if (bj >= 0 && atomTool) { this.drag = { kind: 'none' }; }
                else this.drag = { kind: 'bond', from: -1, px, py, moved: false };
            }
            this.draw();
        }

        _bondSpec() {
            const t = this.tool;
            if (t === 'double') return [2, 0];
            if (t === 'triple') return [3, 0];
            if (t === 'wedge') return [1, 1];
            if (t === 'hash') return [1, -1];
            return [1, 0];
        }

        _clickBond(j, t) {
            const b = this.mol.bonds[j];
            if (t === 'bond') { b.order = b.order >= 3 ? 1 : b.order + 1; b.stereo = 0; }
            else if (t === 'double') { b.order = b.order === 2 ? 1 : 2; b.stereo = 0; }
            else if (t === 'triple') { b.order = b.order === 3 ? 1 : 3; b.stereo = 0; }
            else if (t === 'wedge' || t === 'hash') {
                const st = t === 'wedge' ? 1 : -1;
                if (b.stereo === st && b.order === 1) { const a = b.a; b.a = b.b; b.b = a; }   // flip the narrow end
                else { b.order = 1; b.stereo = st; }
            }
            this.commit('bond');
        }

        _move(e) {
            const [px, py] = this._pt(e);
            const d = this.drag;
            if (!d) {
                const ai = this.hitAtom(px, py);
                const bj = ai < 0 ? this.hitBond(px, py) : -1;
                const h = ai >= 0 ? { atom: ai } : bj >= 0 ? { bond: bj } : null;
                if (JSON.stringify(h) !== JSON.stringify(this.hover)) { this.hover = h; this.draw(); }
                return;
            }
            if (d.kind === 'pan') { this.ox = d.ox + px - d.px; this.oy = d.oy + py - d.py; this.draw(); return; }
            if (d.kind === 'lasso') { const l = d.pts[d.pts.length - 1]; if (Math.hypot(px - l[0], py - l[1]) > 3) { d.pts.push([px, py]); this.draw(); } return; }
            if (d.kind === 'moveSel') {
                if (Math.hypot(px - d.px, py - d.py) > 3) d.moved = true;
                if (d.moved) { const dx = (px - d.px) / this.scale, dy = (py - d.py) / this.scale; d.start.forEach(([i, x, y]) => { this.mol.atoms[i].x = x + dx; this.mol.atoms[i].y = y + dy; }); this.info = null; this.draw(); }
                return;
            }
            if (d.kind === 'moveAtom') {
                d.moved = true;
                const a = this.mol.atoms[d.i]; a.x = this.mx(px); a.y = this.my(py); this.info = null; this.draw(); return;
            }
            if (d.kind === 'bond') {
                if (Math.hypot(px - d.px, py - d.py) > 6) d.moved = true;
                d.cur = [px, py];
                const tgt = this.hitAtom(px, py);
                d.target = tgt >= 0 && tgt !== d.from ? tgt : -1;
                this.draw();
            }
        }

        _up(e) {
            const d = this.drag;
            this.drag = null;
            try { this.cv.releasePointerCapture(e.pointerId); } catch (x) { /* ignore */ }
            if (!d) return;
            const [px, py] = this._pt(e);
            if (d.kind === 'moveAtom') { if (d.moved) this.commit('move'); this.draw(); return; }
            if (d.kind === 'moveSel') { if (d.moved) this.commit('move'); this.draw(); return; }
            if (d.kind === 'lasso') {
                const next = d.add ? new Set(this.sel) : new Set();
                const span = d.pts.length > 3 ? Math.max(...d.pts.map(p => Math.hypot(p[0] - d.px, p[1] - d.py))) : 0;
                if (span > 8) {
                    // close the loop; a nearly straight drag is treated as a thin band around the line
                    this.mol.atoms.forEach((a, i) => { if (this._polyHit(d.pts, this.sx(a.x), this.sy(a.y))) next.add(i); });
                } else if (d.ai >= 0) { if (d.add && next.has(d.ai)) next.delete(d.ai); else next.add(d.ai); }
                else if (d.bj >= 0) { const b = this.mol.bonds[d.bj]; next.add(b.a); next.add(b.b); }
                this.setSel(next); return;
            }
            if (d.kind !== 'bond') { this.draw(); return; }
            const el = this.tool === 'atom' ? this.element : 'C';
            const [order, stereo] = this._bondSpec();
            const isAtomTool = this.tool === 'atom';
            if (d.from >= 0) {
                if (d.moved) {
                    const tgt = this.hitAtom(px, py);
                    if (tgt >= 0 && tgt !== d.from) { this.addBond(d.from, tgt, isAtomTool ? 1 : order, isAtomTool ? 0 : stereo); }
                    else {
                        const A = this.mol.atoms[d.from];
                        let ang = Math.atan2(this.my(py) - A.y, this.mx(px) - A.x);
                        ang = Math.round(ang / (30 * RAD)) * 30 * RAD;
                        const n = this.addAtom(el, A.x + Math.cos(ang), A.y + Math.sin(ang));
                        this.addBond(d.from, n, isAtomTool ? 1 : order, isAtomTool ? 0 : stereo);
                    }
                    this.commit('bond');
                } else if (isAtomTool) {
                    this.mol.atoms[d.from].el = el;
                    this.commit('element');
                } else {
                    const A = this.mol.atoms[d.from];
                    const ang = this.freeAngle(d.from);
                    const n = this.addAtom(el, A.x + Math.cos(ang), A.y + Math.sin(ang));
                    this.addBond(d.from, n, order, stereo);
                    this.commit('bond');
                }
            } else {
                // empty space
                if (!d.moved) {
                    const a = this.addAtom(el, this.mx(px), this.my(py));
                    this.commit('atom');
                } else {
                    const x0 = this.mx(d.px), y0 = this.my(d.py);
                    let ang = Math.atan2(this.my(py) - y0, this.mx(px) - x0);
                    ang = Math.round(ang / (30 * RAD)) * 30 * RAD;
                    const a = this.addAtom(isAtomTool ? el : 'C', x0, y0);
                    const b = this.addAtom(el, x0 + Math.cos(ang), y0 + Math.sin(ang));
                    this.addBond(a, b, isAtomTool ? 1 : order, isAtomTool ? 0 : stereo);
                    this.commit('bond');
                }
            }
            this.draw();
        }

        _key(e) {
            const mod = e.ctrlKey || e.metaKey;
            if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
            if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.redo(); return; }
            if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); this.selectAll(); return; }
            if (mod && e.key.toLowerCase() === 'c') { if (this.copySel()) e.preventDefault(); return; }
            if (mod && e.key.toLowerCase() === 'v') { if (this.paste()) e.preventDefault(); return; }
            if (mod && e.key.toLowerCase() === 'x') { if (this.copySel()) { this.deleteSel(); e.preventDefault(); } return; }
            if (mod || e.altKey) return;
            if (e.key === 'Escape' && this.sel.size) { this.clearSel(); return; }
            if (this.sel.size && (e.key === 'Delete' || e.key === 'Backspace')) { this.deleteSel(); e.preventDefault(); return; }
            const h = this.hover;
            if (!h) return;
            const k = e.key;
            if (h.atom !== undefined) {
                const map = { c: 'C', n: 'N', o: 'O', s: 'S', f: 'F', p: 'P', b: 'B', i: 'I', l: 'Cl', r: 'Br', h: 'H' };
                const lk = k.toLowerCase();
                if (map[lk] && k.length === 1) { this.mol.atoms[h.atom].el = map[lk]; this.commit('element'); e.preventDefault(); }
                else if (k === 'Delete' || k === 'Backspace') { this.removeAtom(h.atom); this.hover = null; this.commit('erase'); e.preventDefault(); }
                else if (k === '.') { const at = this.mol.atoms[h.atom]; at.radical = ((at.radical || 0) + 1) % 3; this.commit('charge'); }
                else if (k === '+' || k === '=') { this.mol.atoms[h.atom].charge++; this.commit('charge'); }
                else if (k === '-' || k === '_') { this.mol.atoms[h.atom].charge--; this.commit('charge'); }
            } else if (h.bond !== undefined) {
                if (k === '1' || k === '2' || k === '3') { const b = this.mol.bonds[h.bond]; b.order = +k; b.stereo = 0; this.commit('bond'); e.preventDefault(); }
                else if (k === 'Delete' || k === 'Backspace') { this.removeBond(h.bond); this.hover = null; this.commit('erase'); e.preventDefault(); }
            }
        }

        // ---------------------------------------------------------------- drawing
        draw() {
            const ctx = this.ctx;
            if (!ctx || !this.W) return;
            const pal = COLORS[this.theme];
            ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
            ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, this.W, this.H);
            // faint dot grid
            ctx.fillStyle = pal.grid;
            const gs = this.scale * 0.5;
            const gx0 = ((this.ox % gs) + gs) % gs, gy0 = ((this.oy % gs) + gs) % gs;
            for (let x = gx0; x < this.W; x += gs) for (let y = gy0; y < this.H; y += gs) ctx.fillRect(x - 0.5, y - 0.5, 1.2, 1.2);
            const m = this.mol;
            if (!m.atoms.length) {
                ctx.fillStyle = pal.ghost; ctx.font = '13px Inter, system-ui, sans-serif'; ctx.textAlign = 'center';
                ctx.fillText('Click to place an atom, drag to draw a bond, or pick a ring', this.W / 2, this.H / 2 - 8);
                ctx.fillText('Keys over an atom: C N O S F P B I L(Cl) R(Br) · over a bond: 1 2 3 · Del', this.W / 2, this.H / 2 + 14);
                return;
            }
            const info = this.analyse();
            const labelled = m.atoms.map((a, i) => this._labelled(i, info));
            const S = this.scale;
            // hover highlight (below)
            if (this.hover && this.hover.bond !== undefined) {
                const b = m.bonds[this.hover.bond];
                if (b) { ctx.strokeStyle = pal.hi; ctx.globalAlpha = 0.35; ctx.lineWidth = 9; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(this.sx(m.atoms[b.a].x), this.sy(m.atoms[b.a].y)); ctx.lineTo(this.sx(m.atoms[b.b].x), this.sy(m.atoms[b.b].y)); ctx.stroke(); ctx.globalAlpha = 1; }
            }
            if (this.sel.size) {
                ctx.save(); ctx.globalAlpha = 0.3; ctx.strokeStyle = pal.sel; ctx.fillStyle = pal.sel; ctx.lineCap = 'round'; ctx.lineWidth = 12;
                m.bonds.forEach(b => { if (this.sel.has(b.a) && this.sel.has(b.b)) { ctx.beginPath(); ctx.moveTo(this.sx(m.atoms[b.a].x), this.sy(m.atoms[b.a].y)); ctx.lineTo(this.sx(m.atoms[b.b].x), this.sy(m.atoms[b.b].y)); ctx.stroke(); } });
                this.sel.forEach(i => { const a = m.atoms[i]; if (a) { ctx.beginPath(); ctx.arc(this.sx(a.x), this.sy(a.y), 11, 0, 7); ctx.fill(); } });
                ctx.restore();
            }
            m.bonds.forEach((b, j) => this._drawBond(b, j, labelled, info, pal));
            if (this.drag && this.drag.kind === 'lasso' && this.drag.pts.length > 1) {
                const pts = this.drag.pts;
                ctx.save(); ctx.strokeStyle = pal.sel; ctx.fillStyle = pal.sel; ctx.lineWidth = 1.6; ctx.setLineDash([6, 4]);
                ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); pts.forEach(p => ctx.lineTo(p[0], p[1])); ctx.stroke();
                ctx.globalAlpha = 0.08; ctx.setLineDash([]); ctx.closePath(); ctx.fill(); ctx.restore();
            }
            // ghost bond while dragging
            const d = this.drag;
            if (d && d.kind === 'bond' && d.moved && d.cur) {
                let x0, y0;
                if (d.from >= 0) { x0 = this.sx(m.atoms[d.from].x); y0 = this.sy(m.atoms[d.from].y); } else { x0 = d.px; y0 = d.py; }
                let x1 = d.cur[0], y1 = d.cur[1];
                if (d.target >= 0) { x1 = this.sx(m.atoms[d.target].x); y1 = this.sy(m.atoms[d.target].y); }
                else {
                    const ang = Math.round(Math.atan2(y1 - y0, x1 - x0) / (30 * RAD)) * 30 * RAD;
                    x1 = x0 + Math.cos(ang) * S; y1 = y0 + Math.sin(ang) * S;
                }
                ctx.strokeStyle = pal.sel; ctx.lineWidth = 2; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]);
                ctx.fillStyle = pal.sel; ctx.beginPath(); ctx.arc(x1, y1, 3.5, 0, 7); ctx.fill();
            }
            // atoms: labels, charges, warnings, hover
            m.atoms.forEach((a, i) => {
                const x = this.sx(a.x), y = this.sy(a.y);
                if (this.hover && this.hover.atom === i) { ctx.fillStyle = pal.hi; ctx.globalAlpha = 0.3; ctx.beginPath(); ctx.arc(x, y, 13, 0, 7); ctx.fill(); ctx.globalAlpha = 1; }
                if (d && d.kind === 'bond' && d.target === i) { ctx.strokeStyle = pal.sel; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 12, 0, 7); ctx.stroke(); }
                if (info.bad.has(i)) { ctx.strokeStyle = pal.warn; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 14, 0, 7); ctx.stroke(); }
                if (labelled[i]) this._drawLabel(a, i, x, y, info, pal);
                else if (a.charge) this._drawCharge(a, x + 8, y - 9, pal, pal.bond);
                if (a.radical) this._drawRadical(a, x, y, pal);
            });
        }

        _labelled(i, info) {
            const a = this.mol.atoms[i];
            if (a.el !== 'C') return true;
            if (a.charge) return true;
            return this.neighbours(i).length === 0;
        }

        _drawLabel(a, i, x, y, info, pal) {
            const ctx = this.ctx;
            const col = pal.el[a.el] || pal.el.def;
            const fs = Math.max(12, Math.min(19, this.scale * 0.38));
            ctx.font = `600 ${fs}px Inter, system-ui, sans-serif`;
            ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
            const nH = info.nH[i];
            let text = a.el;
            const w0 = ctx.measureText(text).width;
            // hydrogens go to the side with more room (left if the neighbours lie to the right)
            const nb = this.neighbours(i);
            let right = true;
            if (nb.length) { const cx = nb.reduce((s, k) => s + this.mol.atoms[k].x, 0) / nb.length; right = cx <= a.x + 0.01; }
            let hText = nH ? 'H' : '', hSub = nH > 1 ? String(nH) : '';
            const wH = hText ? ctx.measureText('H').width + (hSub ? ctx.measureText(hSub).width * 0.75 : 0) : 0;
            let x0 = right ? x - w0 / 2 : x - w0 / 2 - wH;
            const bg = pal.bg;
            ctx.fillStyle = bg;
            const tw = w0 + wH;
            ctx.fillRect((right ? x - w0 / 2 : x - w0 / 2 - wH) - 2, y - fs * 0.62, tw + 4, fs * 1.24);
            ctx.fillStyle = col;
            if (right) {
                ctx.fillText(text, x - w0 / 2, y + 1);
                if (hText) { ctx.fillText('H', x + w0 / 2, y + 1); if (hSub) { ctx.font = `600 ${fs * 0.72}px Inter, system-ui, sans-serif`; ctx.fillText(hSub, x + w0 / 2 + ctx.measureText('H').width * 1.38, y + fs * 0.28); } }
            } else {
                if (hText) { ctx.fillText('H', x0, y + 1); if (hSub) { ctx.font = `600 ${fs * 0.72}px Inter, system-ui, sans-serif`; ctx.fillText(hSub, x0 + fs * 0.75, y + fs * 0.28); ctx.font = `600 ${fs}px Inter, system-ui, sans-serif`; } }
                ctx.fillText(text, x0 + wH, y + 1);
            }
            if (a.charge) this._drawCharge(a, x + w0 / 2 + (right ? wH : 0) + 3, y - fs * 0.45, pal, col);
        }

        _drawRadical(a, x, y, pal) {
            const ctx = this.ctx, n = a.radical >= 2 ? 2 : 1;
            ctx.save(); ctx.fillStyle = pal.hi || pal.bond;
            for (let k = 0; k < n; k++) { ctx.beginPath(); ctx.arc(x - 9 + k * 6 - (n - 1) * 3, y - 12, 2.4, 0, 7); ctx.fill(); }
            ctx.restore();
        }

        _drawCharge(a, x, y, pal, col) {
            const ctx = this.ctx;
            ctx.font = '700 12px Inter, system-ui, sans-serif';
            ctx.fillStyle = col; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            const q = a.charge;
            ctx.fillText((Math.abs(q) > 1 ? Math.abs(q) : '') + (q > 0 ? '+' : '−'), x, y);
        }

        _drawBond(b, j, labelled, info, pal) {
            const ctx = this.ctx, m = this.mol;
            const A = m.atoms[b.a], B = m.atoms[b.b];
            let x1 = this.sx(A.x), y1 = this.sy(A.y), x2 = this.sx(B.x), y2 = this.sy(B.y);
            const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
            const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
            const cut = this.scale * 0.30;
            const sx1 = x1 + (labelled[b.a] ? ux * cut : 0), sy1 = y1 + (labelled[b.a] ? uy * cut : 0);
            const sx2 = x2 - (labelled[b.b] ? ux * cut : 0), sy2 = y2 - (labelled[b.b] ? uy * cut : 0);
            ctx.strokeStyle = pal.bond; ctx.fillStyle = pal.bond; ctx.lineCap = 'round'; ctx.lineWidth = 2;
            const off = this.scale * 0.085;
            const line = (ax, ay, bx, by) => { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); };
            if (b.stereo === 1) {
                const w = this.scale * 0.13;
                ctx.beginPath(); ctx.moveTo(sx1, sy1); ctx.lineTo(sx2 + nx * w, sy2 + ny * w); ctx.lineTo(sx2 - nx * w, sy2 - ny * w); ctx.closePath(); ctx.fill();
                return;
            }
            if (b.stereo === -1) {
                const n = 7;
                for (let k = 1; k <= n; k++) {
                    const t = k / n, px = sx1 + (sx2 - sx1) * t, py = sy1 + (sy2 - sy1) * t, w = this.scale * 0.13 * t;
                    line(px + nx * w, py + ny * w, px - nx * w, py - ny * w);
                }
                return;
            }
            if (b.order === 1) { line(sx1, sy1, sx2, sy2); return; }
            if (b.order === 3) { line(sx1, sy1, sx2, sy2); line(sx1 + nx * off * 1.35, sy1 + ny * off * 1.35, sx2 + nx * off * 1.35, sy2 + ny * off * 1.35); line(sx1 - nx * off * 1.35, sy1 - ny * off * 1.35, sx2 - nx * off * 1.35, sy2 - ny * off * 1.35); return; }
            const rc = info.ringCentre.get(j);
            if (rc) {
                // main line on the bond, shorter parallel line towards the ring centre
                line(sx1, sy1, sx2, sy2);
                const cxs = this.sx(rc[0]), cys = this.sy(rc[1]);
                const side = ((cxs - x1) * nx + (cys - y1) * ny) >= 0 ? 1 : -1;
                const o = off * 2;
                const sh = 0.14;
                line(sx1 + (sx2 - sx1) * sh + nx * o * side, sy1 + (sy2 - sy1) * sh + ny * o * side, sx2 - (sx2 - sx1) * sh + nx * o * side, sy2 - (sy2 - sy1) * sh + ny * o * side);
            } else {
                line(sx1 + nx * off, sy1 + ny * off, sx2 + nx * off, sy2 + ny * off);
                line(sx1 - nx * off, sy1 - ny * off, sx2 - nx * off, sy2 - ny * off);
            }
        }
    }

    Sketcher.clip = null;
    NS.Sketcher = Sketcher;
})(typeof window !== 'undefined' ? window : globalThis);
