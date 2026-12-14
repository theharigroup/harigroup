/*
 * LogiDFT Builder - 2D sketch -> 3D structure, conformers, clean-up and internal-coordinate editing.
 *
 * No external chemistry library is used.  The 3D structure is a distance-geometry style relaxation:
 *   - ideal bond lengths (covalent radii with order / conjugation corrections)
 *   - ideal angles via 1-3 distances (hybridisation and ring-size aware)
 *   - planarity of double bonds, aromatic rings, amides via cis/trans 1-4 distances read from the 2D drawing
 *   - chirality from wedge / hash bonds (signed volumes), repulsion between non-bonded atoms
 *   - a weak 3-fold torsion term on sp3-sp3 bonds so that staggered conformers are preferred
 * The result is a reasonable *starting* geometry; it is not a substitute for a DFT optimisation.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});
    const C = NS.chem || (typeof require !== 'undefined' ? require('./chem.js') : null);
    const RAD = Math.PI / 180;

    function rng32(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // ---------------------------------------------------------------- vector helpers (flat Float64Array of xyz)
    function sub(x, i, j) { return [x[3 * i] - x[3 * j], x[3 * i + 1] - x[3 * j + 1], x[3 * i + 2] - x[3 * j + 2]]; }
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = a => Math.sqrt(dot(a, a));

    function distance(x, i, j) { return norm(sub(x, i, j)); }
    function angleDeg(x, i, j, k) {
        const a = sub(x, i, j), b = sub(x, k, j);
        const c = dot(a, b) / (norm(a) * norm(b));
        return Math.acos(Math.max(-1, Math.min(1, c))) / RAD;
    }
    /** IUPAC dihedral (positive = clockwise looking from atom j to atom k), the sign convention of Gaussian and ORCA. */
    function dihedralDeg(x, i, j, k, l) {
        const b1 = sub(x, j, i), b2 = sub(x, k, j), b3 = sub(x, l, k);
        const n1 = cross(b1, b2), n2 = cross(b2, b3);
        return Math.atan2(norm(b2) * dot(b1, n2), dot(n1, n2)) / RAD;
    }
    const wrap180 = a => { let r = a % 360; if (r > 180) r -= 360; if (r <= -180) r += 360; return r; };

    // ---------------------------------------------------------------- ideal geometry

    const XH = { C: 1.09, N: 1.01, O: 0.96, S: 1.34, B: 1.19, Si: 1.48, P: 1.42, Se: 1.46 };

    function idealLength(g, b) {
        const ea = g.atoms[b.a].el, eb = g.atoms[b.b].el;
        if (ea === 'H' || eb === 'H') {
            const o = ea === 'H' ? eb : ea;
            return XH[o] || (C.covR('H') + C.covR(o));
        }
        let d = C.covR(ea) + C.covR(eb);
        const o = b.arom ? 1.5 : b.order;
        if (o === 3) d -= 0.32;
        else if (o === 2) d -= 0.20;
        else if (o === 1.5) d -= 0.12;
        else {
            const ha = g.hyb[b.a], hb = g.hyb[b.b];
            const pa = ha === 'sp2' || ha === 'sp', pb = hb === 'sp2' || hb === 'sp';
            if (pa && pb) {
                d -= 0.07;
                const donor = el => el === 'N' || el === 'O';
                if (donor(ea) || donor(eb)) d -= 0.07;
            } else if (ha === 'sp' || hb === 'sp') d -= 0.04;
        }
        return d;
    }

    function smallestRingWith(g, a, c, b) {
        let best = null;
        for (const ri of g.ringsOf[c]) {
            const r = g.rings[ri];
            if (r.includes(a) && r.includes(b) && (!best || r.length < best.length)) best = r;
        }
        return best;
    }

    /** Interior angles (deg) of a planar ring whose sides have the ideal bond lengths (cyclic polygon, so it closes). */
    function polygonAngles(g, ring) {
        const m = ring.length;
        const bl = (i, j) => idealLength(g, C.bondBetween(g, i, j));
        const s = ring.map((v, k) => bl(v, ring[(k + 1) % m]));
        let lo = Math.max(...s) / 2 + 1e-9, hi = 50;
        for (let it = 0; it < 80; it++) {
            const R = (lo + hi) / 2;
            const f = s.reduce((a, l) => a + Math.asin(Math.min(1, l / (2 * R))), 0) - Math.PI;
            if (f > 0) lo = R; else hi = R;
        }
        const R = (lo + hi) / 2;
        const out = new Map();
        ring.forEach((v, k) => {
            const sp = s[(k + m - 1) % m], sn = s[k];
            out.set(v, (Math.PI - Math.asin(Math.min(1, sp / (2 * R))) - Math.asin(Math.min(1, sn / (2 * R)))) / RAD);
        });
        return out;
    }

    /** Ideal angle table: key "c:a:b" (a<b) -> degrees, for every pair of neighbours of every atom c. */
    function angleTable(g) {
        const T = new Map();
        const poly = new Map();
        g.rings.forEach((r, ri) => {
            if (r.length >= 4 && r.length <= 7 && r.every(i => g.hyb[i] === 'sp2')) poly.set(ri, polygonAngles(g, r));
        });
        const key = (c, a, b) => c + ':' + Math.min(a, b) + ':' + Math.max(a, b);
        g.atoms.forEach((at, c) => {
            const nb = g.adj[c];
            if (nb.length < 2) return;
            const hyb = g.hyb[c];
            const pairs = [];
            for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) pairs.push([nb[i], nb[j]]);
            const set = (a, b, v) => T.set(key(c, a, b), v);
            if (hyb === 'metal' || (nb.length >= 5) || (hyb === 'sp3' && (at.el === 'Cl' || at.el === 'Br' || at.el === 'I') && nb.length >= 3)) {
                const sq = C.SQUARE_PLANAR.has(at.el) && nb.length === 4;
                pairs.forEach(([a, b]) => {
                    if (nb.length === 2) return set(a, b, 180);
                    if (nb.length === 3) return set(a, b, 120);
                    if (nb.length === 4 && !sq && hyb === 'metal') return set(a, b, 109.5);
                    const va = [g.atoms[a].x2 - at.x2, g.atoms[a].y2 - at.y2], vb = [g.atoms[b].x2 - at.x2, g.atoms[b].y2 - at.y2];
                    const ang = Math.acos(Math.max(-1, Math.min(1, (va[0] * vb[0] + va[1] * vb[1]) / (Math.hypot(...va) * Math.hypot(...vb) || 1)))) / RAD;
                    set(a, b, ang > 150 ? 180 : 90);
                });
                return;
            }
            if (hyb === 'sp') { pairs.forEach(([a, b]) => set(a, b, 180)); return; }
            const trigonal = hyb === 'sp2' || (['B', 'Al', 'Ga'].includes(at.el) && nb.length === 3);
            if (trigonal) {
                const ringAng = {};
                let sumRing = 0, nRing = 0;
                pairs.forEach(([a, b]) => {
                    const r = smallestRingWith(g, a, c, b);
                    if (r && isAdjInRing(r, c, a) && isAdjInRing(r, c, b)) {
                        const pm = poly.get(g.rings.indexOf(r));
                        ringAng[key(c, a, b)] = pm ? pm.get(c) : (r.length - 2) * 180 / r.length;
                        sumRing += ringAng[key(c, a, b)]; nRing++;
                    }
                });
                const rest = pairs.length - nRing;
                pairs.forEach(([a, b]) => {
                    const k = key(c, a, b);
                    if (k in ringAng) set(a, b, ringAng[k]);
                    else if (nb.length === 3) set(a, b, rest ? Math.max(95, (360 - sumRing) / rest) : 120);
                    else set(a, b, 120);
                });
                return;
            }
            // sp3
            let base = 109.5;
            const el = at.el;
            if (nb.length === 3 && (el === 'N' || at.charge < 0 && el === 'C')) base = 107.5;
            else if (nb.length === 3 && (el === 'P' || el === 'As')) base = 100;
            else if (nb.length === 3 && (el === 'S' || el === 'Se')) base = 106;
            else if (nb.length === 2 && el === 'O') base = 109;
            else if (nb.length === 2 && (el === 'S' || el === 'Se' || el === 'Te')) base = 98;
            const ringVal = new Map();
            let deficit = 0;
            pairs.forEach(([a, b]) => {
                const r = smallestRingWith(g, a, c, b);
                if (r && isAdjInRing(r, c, a) && isAdjInRing(r, c, b)) {
                    let v = base;
                    if (r.length === 3) v = 60;
                    else if (r.length === 4) v = 88;
                    else if (r.length === 5) v = 104;
                    else if (el === 'C' && nb.length === 4) v = 110.5;
                    ringVal.set(a + ':' + b, v);
                    if (r.length <= 4) deficit += Math.max(0, base - v);
                }
            });
            // strained rings open up the remaining angles at that atom (cyclopropane H-C-H ~ 115, cubane C-C-H ~ 125)
            const open = pairs.length ? 0.9 * deficit / pairs.length : 0;
            pairs.forEach(([a, b]) => {
                const rv = ringVal.get(a + ':' + b);
                set(a, b, rv !== undefined ? rv : base + open);
            });
        });
        return T;
    }
    function isAdjInRing(r, a, b) {
        const ia = r.indexOf(a), ib = r.indexOf(b);
        if (ia < 0 || ib < 0) return false;
        const d = Math.abs(ia - ib);
        return d === 1 || d === r.length - 1;
    }

    // ---------------------------------------------------------------- restraints

    function topoDist(g) {
        const n = g.atoms.length;
        const D = new Uint8Array(n * n).fill(255);
        for (let s = 0; s < n; s++) {
            D[s * n + s] = 0;
            let fr = [s], d = 0;
            while (fr.length && d < 6) {
                d++;
                const nx = [];
                for (const u of fr) for (const v of g.adj[u]) if (D[s * n + v] === 255) { D[s * n + v] = d; nx.push(v); }
                fr = nx;
            }
        }
        return D;
    }

    function chordLen(l1, l2, th) { return Math.sqrt(l1 * l1 + l2 * l2 - 2 * l1 * l2 * Math.cos(th * RAD)); }

    /**
     * Builds the restraint set for graph g.
     * stereoFrom: 'sketch' (cis/trans and chirality from the 2D drawing) or an xyz array (from existing 3D coordinates).
     */
    function buildRestraints(g, stereoFrom) {
        const n = g.atoms.length;
        const AT = angleTable(g);
        const akey = (c, a, b) => c + ':' + Math.min(a, b) + ':' + Math.max(a, b);
        const bondLen = new Map();
        g.bonds.forEach(b => { b.d0 = idealLength(g, b); bondLen.set(Math.min(b.a, b.b) + ':' + Math.max(b.a, b.b), b.d0); });
        const L = (i, j) => bondLen.get(Math.min(i, j) + ':' + Math.max(i, j));
        const dist = [];
        g.bonds.forEach(b => dist.push({ i: b.a, j: b.b, lo: b.d0, hi: b.d0, w: 8, kind: 'bond' }));
        // 1-3
        g.atoms.forEach((at, c) => {
            const nb = g.adj[c];
            for (let p = 0; p < nb.length; p++) for (let q = p + 1; q < nb.length; q++) {
                const th = AT.get(akey(c, nb[p], nb[q]));
                if (th === undefined) continue;
                const d = chordLen(L(c, nb[p]), L(c, nb[q]), th);
                dist.push({ i: nb[p], j: nb[q], lo: d, hi: d, w: 3, kind: 'angle' });
            }
        });
        // cis / trans planarity from 2D or 3D
        const useXYZ = stereoFrom && stereoFrom !== 'sketch' ? stereoFrom : null;
        const sideCis = (a, j, k, d) => {
            if (useXYZ) return Math.abs(dihedralDeg(useXYZ, a, j, k, d)) < 90;
            const A = g.atoms;
            const ux = A[k].x2 - A[j].x2, uy = A[k].y2 - A[j].y2;
            const s1 = ux * (A[a].y2 - A[j].y2) - uy * (A[a].x2 - A[j].x2);
            const s2 = ux * (A[d].y2 - A[j].y2) - uy * (A[d].x2 - A[j].x2);
            return (s1 >= 0) === (s2 >= 0);
        };
        const amideLike = (b) => {
            if (b.inRing || b.order !== 1) return false;
            const ea = g.atoms[b.a].el, eb = g.atoms[b.b].el;
            if (!(g.hyb[b.a] === 'sp2' && g.hyb[b.b] === 'sp2')) return false;
            return ((ea === 'N' && eb === 'C') || (ea === 'C' && eb === 'N') || (ea === 'O' && eb === 'C') || (ea === 'C' && eb === 'O')) && g.adj[b.a].length + g.adj[b.b].length >= 6;
        };
        g.bonds.forEach(b => {
            const j = b.a, k = b.b;
            if (g.hyb[j] === 'sp' || g.hyb[k] === 'sp') return;
            const planar = b.order === 2 || b.arom || (b.inRing && g.hyb[j] === 'sp2' && g.hyb[k] === 'sp2') || amideLike(b);
            if (!planar) return;
            g.adj[j].forEach(a => {
                if (a === k) return;
                g.adj[k].forEach(d => {
                    if (d === j || d === a) return;
                    const tha = AT.get(akey(j, a, k)), thd = AT.get(akey(k, j, d));
                    if (tha === undefined || thd === undefined) return;
                    const cis = sideCis(a, j, k, d);
                    const La = L(j, a), Lk = L(j, k), Ld = L(k, d);
                    const ax = La * Math.cos(tha * RAD), ay = La * Math.sin(tha * RAD);
                    // place d: k->d makes angle thd with k->j (the -x direction)
                    const px = Lk - Ld * Math.cos(thd * RAD), py = Ld * Math.sin(thd * RAD) * (cis ? 1 : -1);
                    const dd = Math.hypot(px - ax, py - ay);
                    dist.push({ i: a, j: d, lo: dd, hi: dd, w: 12, kind: 'plan' });
                });
            });
        });
        // chirality
        const chir = [];
        const heavyNb = c => g.adj[c].filter(x => g.atoms[x].heavy);
        g.atoms.forEach((at, c) => {
            if (!at.heavy || g.hyb[c] !== 'sp3' || !['C', 'Si', 'Ge', 'Sn'].includes(at.el)) return;
            const hn = heavyNb(c);
            if (hn.length < 3 || g.adj[c].length !== 4) return;
            const triples = [];
            for (let p = 0; p < hn.length; p++) for (let q = p + 1; q < hn.length; q++) for (let r = q + 1; r < hn.length; r++) triples.push([hn[p], hn[q], hn[r]]);
            if (useXYZ) {
                const t = triples[0];
                const V = dot(sub(useXYZ, t[0], c), cross(sub(useXYZ, t[1], c), sub(useXYZ, t[2], c)));
                if (Math.abs(V) > 0.3) chir.push({ c, a: t[0], b: t[1], d: t[2], s: V > 0 ? 1 : -1 });
                return;
            }
            // sketch: lift neighbours by wedge/hash z
            const zOf = {};
            g.bonds.forEach(b => {
                if (b.stereo && b.a === c) zOf[b.b] = b.stereo > 0 ? 0.8 : -0.8;
            });
            if (!Object.keys(zOf).length) return;
            const lift = j => [g.atoms[j].x2 - at.x2, -(g.atoms[j].y2 - at.y2), zOf[j] || 0];
            let best = null, bestV = 0;
            triples.forEach(t => {
                if (!t.some(j => zOf[j] !== undefined)) return;
                const V = dot(lift(t[0]), cross(lift(t[1]), lift(t[2])));
                if (Math.abs(V) > Math.abs(bestV)) { bestV = V; best = t; }
            });
            if (best && Math.abs(bestV) > 0.05) chir.push({ c, a: best[0], b: best[1], d: best[2], s: bestV > 0 ? 1 : -1 });
        });
        // non-bonded
        const D = topoDist(g);
        const nonb = [];
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
            const t = D[i * n + j];
            if (t < 3) continue;
            const heavyPair = g.atoms[i].heavy && g.atoms[j].heavy;
            const f = t === 3 ? (heavyPair ? 0.62 : 0.74) : 0.84;
            nonb.push({ i, j, lo: f * (C.vdwR(g.atoms[i].el) + C.vdwR(g.atoms[j].el)) });
        }
        // torsions (sp3-sp3 single bonds, 3-fold)
        const tors = [];
        g.bonds.forEach(b => {
            if (b.order !== 1 || g.hyb[b.a] !== 'sp3' || g.hyb[b.b] !== 'sp3') return;
            if (g.adj[b.a].length < 3 || g.adj[b.b].length < 3) return;
            if (!g.atoms[b.a].heavy || !g.atoms[b.b].heavy) return;
            if (g.rings.some(r => r.length < 6 && r.includes(b.a) && r.includes(b.b))) return;   // small rings set their own pucker
            g.adj[b.a].forEach(a => { if (a === b.b) return; g.adj[b.b].forEach(d => { if (d !== b.a && d !== a) tors.push([a, b.a, b.b, d]); }); });
        });
        return { n, dist, chir, nonb, tors };
    }

    // ---------------------------------------------------------------- energy + gradient

    function energyFn(R, W) {
        W = W || {};
        const wNon = W.non === undefined ? 0.8 : W.non;
        const wTor = W.tor === undefined ? 0.15 : W.tor;
        const wChir = W.chir === undefined ? 4 : W.chir;
        const extra = W.extra || [];
        const scale = W.scale || 1;
        return function (x, gr) {
            gr.fill(0);
            let E = 0;
            for (const t of R.dist) {
                const i3 = 3 * t.i, j3 = 3 * t.j;
                const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
                const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-12;
                let diff = 0;
                if (d < t.lo) diff = d - t.lo; else if (d > t.hi) diff = d - t.hi;
                if (diff !== 0) {
                    const w = t.w * scale;
                    E += w * diff * diff;
                    const f = 2 * w * diff / d;
                    gr[i3] += f * dx; gr[i3 + 1] += f * dy; gr[i3 + 2] += f * dz;
                    gr[j3] -= f * dx; gr[j3 + 1] -= f * dy; gr[j3 + 2] -= f * dz;
                }
            }
            if (wNon > 0) for (const t of R.nonb) {
                const i3 = 3 * t.i, j3 = 3 * t.j;
                const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 >= t.lo * t.lo) continue;
                const d = Math.sqrt(d2) + 1e-12;
                const diff = d - t.lo;
                E += wNon * diff * diff;
                const f = 2 * wNon * diff / d;
                gr[i3] += f * dx; gr[i3 + 1] += f * dy; gr[i3 + 2] += f * dz;
                gr[j3] -= f * dx; gr[j3 + 1] -= f * dy; gr[j3 + 2] -= f * dz;
            }
            for (const t of R.chir) {
                const c3 = 3 * t.c, a3 = 3 * t.a, b3 = 3 * t.b, d3 = 3 * t.d;
                const u = [x[a3] - x[c3], x[a3 + 1] - x[c3 + 1], x[a3 + 2] - x[c3 + 2]];
                const v = [x[b3] - x[c3], x[b3 + 1] - x[c3 + 1], x[b3 + 2] - x[c3 + 2]];
                const w = [x[d3] - x[c3], x[d3 + 1] - x[c3 + 1], x[d3 + 2] - x[c3 + 2]];
                const V = dot(u, cross(v, w));
                const m = 1.4;
                const viol = m - t.s * V;
                if (viol <= 0) continue;
                E += wChir * viol * viol;
                const k = -2 * wChir * viol * t.s;
                const gu = cross(v, w), gv = cross(w, u), gw = cross(u, v);
                for (let q = 0; q < 3; q++) {
                    gr[a3 + q] += k * gu[q]; gr[b3 + q] += k * gv[q]; gr[d3 + q] += k * gw[q];
                    gr[c3 + q] -= k * (gu[q] + gv[q] + gw[q]);
                }
            }
            if (wTor > 0) for (const t of R.tors) E += torsionTerm(x, gr, t[0], t[1], t[2], t[3], wTor, 3, 1);
            for (const ex of extra) E += ex(x, gr);
            return E;
        };
    }

    /** Adds w*(1+cos(n*phi - delta)) with analytic gradient; returns the energy. */
    function torsionTerm(x, gr, i, j, k, l, w, nfold, sgn) {
        const b1 = sub(x, j, i), b2 = sub(x, k, j), b3 = sub(x, l, k);
        const n1 = cross(b1, b2), n2 = cross(b2, b3);
        const n1s = dot(n1, n1), n2s = dot(n2, n2);
        if (n1s < 1e-8 || n2s < 1e-8) return 0;
        const b2n = norm(b2);
        const phi = dihedralFromVecs(b1, b2, b3, n1, n2, b2n);
        const E = w * (1 + sgn * Math.cos(nfold * phi));
        const dE = -w * sgn * nfold * Math.sin(nfold * phi);
        addPhiGrad(gr, i, j, k, l, b1, b2, b3, n1, n2, n1s, n2s, b2n, dE);
        return E;
    }
    function dihedralFromVecs(b1, b2, b3, n1, n2, b2n) {
        return Math.atan2(b2n * dot(b1, n2), dot(n1, n2));
    }
    function addPhiGrad(gr, i, j, k, l, b1, b2, b3, n1, n2, n1s, n2s, b2n, dE) {
        // Blondel & Karplus derivatives of phi with respect to the four positions
        const fi = -b2n / n1s, fl = b2n / n2s;
        const p1 = dot(b1, b2) / (b2n * b2n), p3 = dot(b3, b2) / (b2n * b2n);
        for (let q = 0; q < 3; q++) {
            const di = fi * n1[q], dl = fl * n2[q];
            const dj = -(1 + p1) * di + p3 * dl;
            const dk = p1 * di - (1 + p3) * dl;
            gr[3 * i + q] += dE * di; gr[3 * j + q] += dE * dj; gr[3 * k + q] += dE * dk; gr[3 * l + q] += dE * dl;
        }
    }

    // ---------------------------------------------------------------- L-BFGS

    function minimize(fg, x, maxIter, gtol, maxStep) {
        maxIter = maxIter || 400; gtol = gtol || 2e-3; maxStep = maxStep || 0.25;
        const n = x.length, m = 8;
        const S = [], Y = [], RHO = [];
        let g = new Float64Array(n), f = fg(x, g);
        const d = new Float64Array(n), xn = new Float64Array(n), gn = new Float64Array(n);
        const nat = n / 3;
        for (let it = 0; it < maxIter; it++) {
            let gmax = 0;
            for (let i = 0; i < n; i++) gmax = Math.max(gmax, Math.abs(g[i]));
            if (gmax < gtol) break;
            const q = Float64Array.from(g);
            const alpha = new Array(S.length);
            for (let i = S.length - 1; i >= 0; i--) {
                let a = 0; for (let k = 0; k < n; k++) a += S[i][k] * q[k];
                a *= RHO[i]; alpha[i] = a;
                for (let k = 0; k < n; k++) q[k] -= a * Y[i][k];
            }
            let gamma = 0.02;
            if (S.length) {
                let sy = 0, yy = 0; const L = S.length - 1;
                for (let k = 0; k < n; k++) { sy += S[L][k] * Y[L][k]; yy += Y[L][k] * Y[L][k]; }
                gamma = yy > 0 ? sy / yy : gamma;
            }
            for (let k = 0; k < n; k++) q[k] *= gamma;
            for (let i = 0; i < S.length; i++) {
                let b = 0; for (let k = 0; k < n; k++) b += Y[i][k] * q[k];
                b *= RHO[i];
                for (let k = 0; k < n; k++) q[k] += S[i][k] * (alpha[i] - b);
            }
            let gd = 0;
            for (let k = 0; k < n; k++) { d[k] = -q[k]; gd += d[k] * g[k]; }
            if (!(gd < 0)) { for (let k = 0; k < n; k++) d[k] = -g[k] * 0.02; gd = 0; for (let k = 0; k < n; k++) gd += d[k] * g[k]; S.length = 0; Y.length = 0; RHO.length = 0; }
            let md = 0;
            for (let a = 0; a < nat; a++) md = Math.max(md, Math.hypot(d[3 * a], d[3 * a + 1], d[3 * a + 2]));
            let step = md > maxStep ? maxStep / md : 1;
            let fn = 0, ok = false;
            for (let ls = 0; ls < 25; ls++) {
                for (let k = 0; k < n; k++) xn[k] = x[k] + step * d[k];
                fn = fg(xn, gn);
                if (fn <= f + 1e-4 * step * gd) { ok = true; break; }
                step *= 0.5;
            }
            if (!ok) { if (S.length) { S.length = 0; Y.length = 0; RHO.length = 0; continue; } break; }
            const s = new Float64Array(n), y = new Float64Array(n);
            let sy = 0;
            for (let k = 0; k < n; k++) { s[k] = xn[k] - x[k]; y[k] = gn[k] - g[k]; sy += s[k] * y[k]; }
            if (sy > 1e-12) { S.push(s); Y.push(y); RHO.push(1 / sy); if (S.length > m) { S.shift(); Y.shift(); RHO.shift(); } }
            x.set(xn); g.set(gn);
            if (Math.abs(f - fn) < 1e-11 && it > 20) { f = fn; break; }
            f = fn;
        }
        return f;
    }

    // ---------------------------------------------------------------- embedding

    function initialCoords(g, rnd) {
        const n = g.atoms.length;
        let sum = 0, cnt = 0;
        g.bonds.forEach(b => {
            if (g.atoms[b.a].heavy && g.atoms[b.b].heavy) { sum += Math.hypot(g.atoms[b.a].x2 - g.atoms[b.b].x2, g.atoms[b.a].y2 - g.atoms[b.b].y2); cnt++; }
        });
        const s = cnt && sum > 0 ? 1.5 / (sum / cnt) : 1;
        const zlift = {};
        g.bonds.forEach(b => { if (b.stereo) zlift[b.b] = (zlift[b.b] || 0) + (b.stereo > 0 ? 0.9 : -0.9); });
        const x = new Float64Array(3 * n);
        g.atoms.forEach((a, i) => {
            if (a.heavy) {
                x[3 * i] = a.x2 * s; x[3 * i + 1] = -a.y2 * s;
                x[3 * i + 2] = (rnd() - 0.5) * 0.9 + (zlift[i] || 0);
            }
        });
        g.atoms.forEach((a, i) => {
            if (a.heavy) return;
            const p = a.parent;
            let dx = a.x2 - g.atoms[p].x2, dy = -(a.y2 - g.atoms[p].y2);
            const dz = (rnd() - 0.5) * 1.6;
            const l = Math.hypot(dx, dy, dz) || 1;
            x[3 * i] = x[3 * p] + 1.05 * dx / l; x[3 * i + 1] = x[3 * p + 1] + 1.05 * dy / l; x[3 * i + 2] = x[3 * p + 2] + 1.05 * dz / l;
        });
        return x;
    }

    function chiralOK(R, x) {
        for (const t of R.chir) {
            const V = dot(sub(x, t.a, t.c), cross(sub(x, t.b, t.c), sub(x, t.d, t.c)));
            if (t.s * V < 0.3) return false;
        }
        return true;
    }

    function relaxStages(R, x) {
        minimize(energyFn(R, { non: 0.25, tor: 0, scale: 1 }), x, 300, 5e-3);
        minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 1 }), x, 500, 2e-3);
        minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 4, chir: 8 }), x, 400, 1e-3, 0.1);
        return minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 25, chir: 8 }), x, 300, 1e-3, 0.05);
    }

    function center(x) {
        const n = x.length / 3;
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < n; i++) { cx += x[3 * i]; cy += x[3 * i + 1]; cz += x[3 * i + 2]; }
        cx /= n; cy /= n; cz /= n;
        for (let i = 0; i < n; i++) { x[3 * i] -= cx; x[3 * i + 1] -= cy; x[3 * i + 2] -= cz; }
    }

    function distMatrixSig(x, heavy) {
        const idx = heavy;
        const out = [];
        for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) out.push(distance(x, idx[a], idx[b]));
        return out;
    }
    function sigRms(a, b) {
        let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
        return Math.sqrt(s / Math.max(1, a.length));
    }

    /** Reachable atoms from `start` when the bond (u,v) is removed. */
    function sideOf(g, start, u, v) {
        const seen = new Set([start]);
        const st = [start];
        while (st.length) {
            const a = st.pop();
            for (const b of g.adj[a]) {
                if ((a === u && b === v) || (a === v && b === u)) continue;
                if (!seen.has(b)) { seen.add(b); st.push(b); }
            }
        }
        return seen;
    }

    function rotateAbout(x, atoms, p0, axis, ang) {
        const l = norm(axis);
        const k = [axis[0] / l, axis[1] / l, axis[2] / l];
        const c = Math.cos(ang), s = Math.sin(ang);
        atoms.forEach(i => {
            const v = [x[3 * i] - p0[0], x[3 * i + 1] - p0[1], x[3 * i + 2] - p0[2]];
            const kv = cross(k, v), kd = dot(k, v);
            for (let q = 0; q < 3; q++) x[3 * i + q] = p0[q] + v[q] * c + kv[q] * s + k[q] * kd * (1 - c);
        });
    }

    /** Rotatable single bonds (non-ring, both ends with other substituents, not amide-like planar). */
    function rotatableBonds(g) {
        const out = [];
        g.bonds.forEach(b => {
            if (b.order !== 1 || b.inRing || b.arom) return;
            if (!g.atoms[b.a].heavy || !g.atoms[b.b].heavy) return;
            if (g.adj[b.a].length < 2 || g.adj[b.b].length < 2) return;
            if (g.hyb[b.a] === 'sp' || g.hyb[b.b] === 'sp') return;
            // methyl / tert-butyl type rotors only change H positions: skip when one side is all hydrogens
            const sa = g.adj[b.a].filter(j => j !== b.b), sb = g.adj[b.b].filter(j => j !== b.a);
            if (sa.every(j => !g.atoms[j].heavy) || sb.every(j => !g.atoms[j].heavy)) return;
            if (g.hyb[b.a] === 'sp2' && g.hyb[b.b] === 'sp2' && (g.atoms[b.a].el === 'N' || g.atoms[b.b].el === 'N' || g.atoms[b.a].el === 'O' || g.atoms[b.b].el === 'O')) return;
            out.push(b);
        });
        return out;
    }

    /**
     * Sketch -> 3D.  Returns {graph, conformers:[Float64Array], ok, warnings}.
     * opts: {nConf (default 1), seed}
     */
    function embed(g, opts) {
        opts = opts || {};
        const nConf = Math.max(1, opts.nConf || 1);
        const R = buildRestraints(g, 'sketch');
        const warnings = [];
        let best = null;
        const tries = 8;
        for (let t = 0; t < tries; t++) {
            const rnd = rng32((opts.seed || 1) * 7919 + t * 104729);
            const x = initialCoords(g, rnd);
            const E = relaxStages(R, x);
            const ok = chiralOK(R, x);
            const score = E + (ok ? 0 : 1e3);
            if (!best || score < best.score) best = { x, E, ok, score };
            if (ok && E < 0.02 * g.atoms.length) break;
        }
        // cages and tangled drawings: a flat 2D start can be stuck, so fall back to random 3D starts
        if (best.E > 0.05 * g.atoms.length || worstClash(g, best.x) < 0.5 || !best.ok) {
            for (let t = 0; t < 10; t++) {
                const rnd = rng32((opts.seed || 1) * 15485863 + t * 32452843);
                const x = new Float64Array(3 * g.atoms.length);
                const R0 = 1.1 * Math.cbrt(g.atoms.length);
                for (let i = 0; i < x.length; i++) x[i] = (rnd() - 0.5) * 2 * R0;
                const E = relaxStages(R, x);
                const ok = chiralOK(R, x);
                const score = E + (ok ? 0 : 1e3) + (worstClash(g, x) < 0.5 ? 50 : 0);
                if (score < best.score) best = { x, E, ok, score };
                if (ok && E < 0.02 * g.atoms.length) break;
            }
        }
        const FF0 = buildFF(g, R);
        ffMinimize(FF0, best.x, 800);
        if (!chiralOK(R, best.x)) best.ok = false;
        center(best.x);
        if (!best.ok) warnings.push('Could not satisfy every wedge/hash stereocentre; check the 3D structure.');
        const confs = [{ x: best.x, E: best.E }];
        if (nConf > 1) {
            const rot = rotatableBonds(g);
            const R3 = buildRestraints(g, best.x), FF3 = buildFF(g, R3);
            const heavy = g.atoms.map((a, i) => (a.heavy ? i : -1)).filter(i => i >= 0);
            const sigs = [distMatrixSig(best.x, heavy)];
            const rnd = rng32((opts.seed || 1) * 31 + 7);
            let attempts = 0;
            while (confs.length < nConf && attempts < nConf * 12 && rot.length) {
                attempts++;
                const x = Float64Array.from(confs[Math.floor(rnd() * confs.length)].x);
                const k = 1 + Math.floor(rnd() * Math.min(3, rot.length));
                for (let q = 0; q < k; q++) {
                    const b = rot[Math.floor(rnd() * rot.length)];
                    const mover = sideOf(g, b.b, b.a, b.b);
                    if (mover.has(b.a)) continue;
                    const p0 = [x[3 * b.a], x[3 * b.a + 1], x[3 * b.a + 2]];
                    rotateAbout(x, Array.from(mover), p0, sub(x, b.b, b.a), (60 + rnd() * 240) * RAD);
                }
                let E = relaxStages(R3, x);
                if (!chiralOK(R3, x)) continue;
                ffMinimize(FF3, x, 600);
                if (!chiralOK(R3, x)) continue;
                const sg = distMatrixSig(x, heavy);
                if (sigs.some(s => sigRms(s, sg) < 0.12)) continue;
                center(x); confs.push({ x, E }); sigs.push(sg);
            }
        }
        // rank by total energy including a crude Lennard-Jones to give sensible ordering
        confs.forEach(c => { c.score = ffEnergyOf(FF0, c.x); });
        confs.sort((p, q) => p.score - q.score);
        return { graph: g, conformers: confs.map(c => c.x), scores: confs.map(c => c.score), ok: best.ok, warnings };
    }

    /** Rough pair energy used only to order conformers (arbitrary units). */
    function crudeEnergy(g, x) {
        const n = g.atoms.length;
        let e = 0;
        const R = g._rank || (g._rank = buildRestraints(g, 'sketch'));
        R.tors.forEach(t => { const gr = new Float64Array(x.length); e += torsionTerm(x, gr, t[0], t[1], t[2], t[3], 0.15, 3, 1); });
        R.nonb.forEach(t => {
            const d = distance(x, t.i, t.j);
            const r0 = (C.vdwR(g.atoms[t.i].el) + C.vdwR(g.atoms[t.j].el)) * 0.89;
            const s = Math.pow(r0 / d, 6);
            e += 0.02 * (s * s - 2 * s);
        });
        return e;
    }


    // ---------------------------------------------------------------- built-in force field (UFF/MMFF-like, simplified)
    // bonds + angles (harmonic), torsions (sp3-sp3 three-fold, sp2 planarity two-fold), out-of-plane, 12-6 van der Waals,
    // plus the chirality restraint.  Energies are in kcal/mol-like units; only relative values are meaningful.
    const EPS = { H: 0.03, C: 0.10, N: 0.12, O: 0.15 };
    function buildFF(g, R) {
        const n = g.atoms.length;
        R = R || buildRestraints(g, 'sketch');
        const AT = angleTable(g);
        const akey = (c, a, b) => c + ':' + Math.min(a, b) + ':' + Math.max(a, b);
        const F = { n, bonds: [], angles: [], tors: [], oop: [], vdw: [], chir: R.chir };
        g.bonds.forEach(b => { F.bonds.push({ i: b.a, j: b.b, d0: b.d0 || idealLength(g, b), k: 350 }); });
        g.atoms.forEach((at, c) => {
            const nb = g.adj[c];
            for (let p = 0; p < nb.length; p++) for (let q = p + 1; q < nb.length; q++) {
                const th = AT.get(akey(c, nb[p], nb[q]));
                if (th === undefined) continue;
                F.angles.push({ i: nb[p], c, j: nb[q], th0: th * RAD, k: th > 175 ? 25 : 80, lin: th > 175 });
            }
            if (nb.length === 3 && (g.hyb[c] === 'sp2' || (['B', 'Al', 'Ga'].includes(at.el)))) F.oop.push({ c, a: nb[0], b: nb[1], d: nb[2], k: 30 });
        });
        const sp2 = i => g.hyb[i] === 'sp2';
        g.bonds.forEach(b => {
            const j = b.a, k = b.b;
            const outs = (x, y) => g.adj[x].filter(t => t !== y);
            const A = outs(j, k), D = outs(k, j);
            if (!A.length || !D.length) return;
            let V = 0, nf = 0, sgn = 0;
            if (sp2(j) && sp2(k) && (b.order === 2 || b.arom)) { V = b.arom ? 12 : 22; nf = 2; sgn = -1; }
            else if (sp2(j) && sp2(k) && b.order === 1 && !b.inRing) {
                const ea = g.atoms[j].el, eb = g.atoms[k].el;
                V = (ea === 'N' || eb === 'N' || ea === 'O' || eb === 'O') ? 12 : 4; nf = 2; sgn = -1;
            } else if (g.hyb[j] === 'sp3' && g.hyb[k] === 'sp3' && b.order === 1 && A.length >= 2 && D.length >= 2) {
                if (g.rings.some(r => r.length < 6 && r.includes(j) && r.includes(k))) return;
                const hetero = ['N', 'O', 'S', 'P'].includes(g.atoms[j].el) || ['N', 'O', 'S', 'P'].includes(g.atoms[k].el);
                V = hetero ? 1.5 : 2.9; nf = 3; sgn = 1;
            } else return;
            const w = V / 2 / (A.length * D.length);
            A.forEach(a => D.forEach(d => { if (a !== d) F.tors.push([a, j, k, d, w, nf, sgn]); }));
        });
        const T = topoDist(g);
        const vdwE = i => EPS[g.atoms[i].el] !== undefined ? EPS[g.atoms[i].el] : 0.15;
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
            const t = T[i * n + j];
            if (t < 3) continue;
            const r0 = 0.95 * (C.vdwR(g.atoms[i].el) + C.vdwR(g.atoms[j].el));
            const eps = Math.sqrt(vdwE(i) * vdwE(j)) * (t === 3 ? 0.5 : 1);
            F.vdw.push({ i, j, r0, eps });
        }
        return F;
    }

    function ffEnergy(F, W) {
        W = W || {};
        const wChir = W.chir === undefined ? 8 : W.chir;
        const extra = W.extra || [];
        return function (x, gr) {
            gr.fill(0);
            let E = 0;
            for (const t of F.bonds) {
                const i3 = 3 * t.i, j3 = 3 * t.j;
                const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
                const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-12, diff = d - t.d0;
                E += t.k * diff * diff;
                const f = 2 * t.k * diff / d;
                gr[i3] += f * dx; gr[i3 + 1] += f * dy; gr[i3 + 2] += f * dz;
                gr[j3] -= f * dx; gr[j3 + 1] -= f * dy; gr[j3 + 2] -= f * dz;
            }
            for (const t of F.angles) {
                const i3 = 3 * t.i, c3 = 3 * t.c, j3 = 3 * t.j;
                const ux = x[i3] - x[c3], uy = x[i3 + 1] - x[c3 + 1], uz = x[i3 + 2] - x[c3 + 2];
                const vx = x[j3] - x[c3], vy = x[j3 + 1] - x[c3 + 1], vz = x[j3 + 2] - x[c3 + 2];
                const lu = Math.sqrt(ux * ux + uy * uy + uz * uz) + 1e-12, lv = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-12;
                const cs = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)));
                // dE/dcos
                let dEdc;
                if (t.lin) { E += t.k * (1 + cs); dEdc = t.k; }
                else {
                    const th = Math.acos(cs), sn = Math.max(1e-3, Math.sin(th)), diff = th - t.th0;
                    E += t.k * diff * diff; dEdc = -2 * t.k * diff / sn;
                }
                // dcos/du = (v^ - cos u^)/|u|
                const gux = (vx / lv - cs * ux / lu) / lu, guy = (vy / lv - cs * uy / lu) / lu, guz = (vz / lv - cs * uz / lu) / lu;
                const gvx = (ux / lu - cs * vx / lv) / lv, gvy = (uy / lu - cs * vy / lv) / lv, gvz = (uz / lu - cs * vz / lv) / lv;
                gr[i3] += dEdc * gux; gr[i3 + 1] += dEdc * guy; gr[i3 + 2] += dEdc * guz;
                gr[j3] += dEdc * gvx; gr[j3 + 1] += dEdc * gvy; gr[j3 + 2] += dEdc * gvz;
                gr[c3] -= dEdc * (gux + gvx); gr[c3 + 1] -= dEdc * (guy + gvy); gr[c3 + 2] -= dEdc * (guz + gvz);
            }
            for (const t of F.tors) E += torsionTerm(x, gr, t[0], t[1], t[2], t[3], t[4], t[5], t[6]);
            for (const t of F.oop) {
                const c3 = 3 * t.c, a3 = 3 * t.a, b3 = 3 * t.b, d3 = 3 * t.d;
                const u = [x[a3] - x[c3], x[a3 + 1] - x[c3 + 1], x[a3 + 2] - x[c3 + 2]];
                const v = [x[b3] - x[c3], x[b3 + 1] - x[c3 + 1], x[b3 + 2] - x[c3 + 2]];
                const w = [x[d3] - x[c3], x[d3 + 1] - x[c3 + 1], x[d3 + 2] - x[c3 + 2]];
                const V = dot(u, cross(v, w));
                E += t.k * V * V;
                const k = 2 * t.k * V;
                const gu = cross(v, w), gv = cross(w, u), gw = cross(u, v);
                for (let q = 0; q < 3; q++) {
                    gr[a3 + q] += k * gu[q]; gr[b3 + q] += k * gv[q]; gr[d3 + q] += k * gw[q];
                    gr[c3 + q] -= k * (gu[q] + gv[q] + gw[q]);
                }
            }
            for (const t of F.vdw) {
                const i3 = 3 * t.i, j3 = 3 * t.j;
                const dx = x[i3] - x[j3], dy = x[i3 + 1] - x[j3 + 1], dz = x[i3 + 2] - x[j3 + 2];
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 > 64) continue;
                const d = Math.sqrt(d2) + 1e-12, rc = 0.7 * t.r0;
                let e, de;
                if (d < rc) {
                    const s = Math.pow(t.r0 / rc, 6);
                    const e0 = t.eps * (s * s - 2 * s), de0 = t.eps * (-12 * s * s + 12 * s) / rc;
                    e = e0 + de0 * (d - rc); de = de0;
                } else {
                    const s = Math.pow(t.r0 / d, 6);
                    e = t.eps * (s * s - 2 * s); de = t.eps * (-12 * s * s + 12 * s) / d;
                }
                E += e;
                const f = de / d;
                gr[i3] += f * dx; gr[i3 + 1] += f * dy; gr[i3 + 2] += f * dz;
                gr[j3] -= f * dx; gr[j3 + 1] -= f * dy; gr[j3 + 2] -= f * dz;
            }
            if (wChir > 0) for (const t of F.chir) {
                const c3 = 3 * t.c, a3 = 3 * t.a, b3 = 3 * t.b, d3 = 3 * t.d;
                const u = [x[a3] - x[c3], x[a3 + 1] - x[c3 + 1], x[a3 + 2] - x[c3 + 2]];
                const v = [x[b3] - x[c3], x[b3 + 1] - x[c3 + 1], x[b3 + 2] - x[c3 + 2]];
                const w = [x[d3] - x[c3], x[d3 + 1] - x[c3 + 1], x[d3 + 2] - x[c3 + 2]];
                const V = dot(u, cross(v, w));
                const viol = 1.4 - t.s * V;
                if (viol <= 0) continue;
                E += wChir * viol * viol;
                const k = -2 * wChir * viol * t.s;
                const gu = cross(v, w), gv = cross(w, u), gw = cross(u, v);
                for (let q = 0; q < 3; q++) {
                    gr[a3 + q] += k * gu[q]; gr[b3 + q] += k * gv[q]; gr[d3 + q] += k * gw[q];
                    gr[c3 + q] -= k * (gu[q] + gv[q] + gw[q]);
                }
            }
            for (const ex of extra) E += ex(x, gr);
            return E;
        };
    }

    /** Force-field minimisation of coordinates x (in place); returns the energy. */
    function ffMinimize(F, x, iters) {
        const fg = ffEnergy(F);
        minimize(fg, x, Math.round((iters || 800) * 0.4), 5e-3, 0.1);
        return minimize(fg, x, iters || 800, 2e-3, 0.15);
    }
    function ffEnergyOf(F, x) { return ffEnergy(F)(x, new Float64Array(x.length)); }

    /** Searches torsion space for a lower-energy conformer, starting from x0 (keeps stereochemistry). */
    function optimizeConformer(g, x0, opts) {
        opts = opts || {};
        const R = buildRestraints(g, x0), F = buildFF(g, R);
        let best = Float64Array.from(x0);
        let bestE = ffMinimize(F, best);
        const start = bestE;
        const rot = rotatableBonds(g);
        if (!rot.length) return { x: best, E: bestE, E0: start, tried: 0 };
        const rnd = rng32((opts.seed || 1) * 977 + 13);
        const tries = opts.tries || Math.min(60, 10 + 6 * rot.length);
        const pool = [best];
        for (let t = 0; t < tries; t++) {
            const x = Float64Array.from(pool[Math.floor(rnd() * pool.length)]);
            const k = 1 + Math.floor(rnd() * Math.min(3, rot.length));
            for (let q = 0; q < k; q++) {
                const b = rot[Math.floor(rnd() * rot.length)];
                const mover = sideOf(g, b.b, b.a, b.b);
                if (mover.has(b.a)) continue;
                rotateAbout(x, Array.from(mover), [x[3 * b.a], x[3 * b.a + 1], x[3 * b.a + 2]], sub(x, b.b, b.a), (60 + rnd() * 240) * RAD);
            }
            minimize(energyFn(R, { non: 0.8, tor: 0, scale: 1 }), x, 150, 5e-3, 0.1);   // remove clashes first
            const E = ffMinimize(F, x, 600);
            if (!chiralOK(R, x)) continue;
            if (E < bestE - 1e-4) { best = x; bestE = E; pool.push(x); }
        }
        return { x: best, E: bestE, E0: start, tried: tries };
    }

    /** Relaxes existing 3D coordinates (keeps current chirality and cis/trans). */
    function cleanup(g, x0) {
        const x = Float64Array.from(x0);
        const R = buildRestraints(g, x0);
        minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 1 }), x, 400, 2e-3);       // remove clashes first
        minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 4, chir: 8 }), x, 300, 1e-3, 0.1);
        ffMinimize(buildFF(g, R), x, 1000);
        return x;
    }

    // ---------------------------------------------------------------- internal coordinate editing

    function currentValue(x, type, at) {
        if (type === 'bond') return distance(x, at[0], at[1]);
        if (type === 'angle') return angleDeg(x, at[0], at[1], at[2]);
        return dihedralDeg(x, at[0], at[1], at[2], at[3]);
    }

    function isBonded(g, a, b) { return g.adj[a].includes(b); }

    /**
     * Which atoms would move for an edit; {atoms:Set, ring:boolean, ok:boolean, inter:boolean}.
     * The selected atoms need not be bonded: when the pivot atoms belong to different species (or the pivot pair is
     * not a bond) the whole species on the chosen side moves rigidly.  `ring` is true when the moving side contains
     * a selected atom that has to stay put (ring, or two atoms of one molecule that are not bonded): those edits
     * need the relaxing mode.
     */
    function editPlan(g, type, at, side) {
        const useEnd = side !== 'start';
        let moving, cutU, cutV;
        if (type === 'bond') { moving = useEnd ? [1] : [0]; cutU = at[0]; cutV = at[1]; }
        else if (type === 'angle') { moving = useEnd ? [2] : [0]; cutU = at[1]; cutV = useEnd ? at[2] : at[0]; }
        else { moving = useEnd ? [2, 3] : [1, 0]; cutU = at[1]; cutV = at[2]; }
        const atoms = new Set();
        moving.forEach(m => sideOf(g, at[m], cutU, cutV).forEach(v => atoms.add(v)));
        const fixedIdx = at.map((_, i) => i).filter(i => !moving.includes(i));
        const ring = fixedIdx.some(i => atoms.has(at[i]));
        let chainBonded = true;
        for (let i = 0; i + 1 < at.length; i++) if (!isBonded(g, at[i], at[i + 1])) chainBonded = false;
        const inter = !chainBonded && !ring;
        return { ok: true, atoms, ring, inter, chainBonded };
    }

    /**
     * Sets a bond length (A), angle or dihedral (degrees).  Acyclic edits move the smaller chosen side rigidly;
     * for atoms in rings pass relax:true to relax the rest of the structure with the coordinate held at its target.
     */
    function editCoordinate(g, x0, edit) {
        const { type, atoms: at, value } = edit;
        const x = Float64Array.from(x0);
        const plan = editPlan(g, type, at, edit.side);
        if (!plan.ok) return { ok: false, message: plan.reason };
        if (plan.ring) {
            if (!edit.relax) return { ok: false, ring: true, message: 'These atoms cannot be moved independently (ring, or atoms of one molecule that are not bonded). Tick "Relax" to adjust the value and relax the rest.' };
            return relaxEdit(g, x0, edit);
        }
        const mover = Array.from(plan.atoms);
        if (type === 'bond') {
            const a = at[0], b = at[1];
            const d = distance(x, a, b);
            const dir = edit.side === 'start' ? sub(x, a, b) : sub(x, b, a);
            const l = norm(dir);
            const sh = (value - d) / l;
            mover.forEach(i => { x[3 * i] += dir[0] * sh; x[3 * i + 1] += dir[1] * sh; x[3 * i + 2] += dir[2] * sh; });
        } else if (type === 'angle') {
            const [a, b, c] = at;
            const p0 = [x[3 * b], x[3 * b + 1], x[3 * b + 2]];
            let axis = cross(sub(x, a, b), sub(x, c, b));
            if (norm(axis) < 1e-6) { const u = sub(x, a, b); axis = Math.abs(u[0]) < 0.9 * norm(u) ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]); }
            const cur = angleDeg(x, a, b, c);
            const delta = (value - cur) * RAD;
            const t1 = Float64Array.from(x), t2 = Float64Array.from(x);
            rotateAbout(t1, mover, p0, axis, delta); rotateAbout(t2, mover, p0, axis, -delta);
            const e1 = Math.abs(angleDeg(t1, a, b, c) - value), e2 = Math.abs(angleDeg(t2, a, b, c) - value);
            x.set(e1 <= e2 ? t1 : t2);
        } else {
            const [a, b, c, d] = at;
            const p0 = [x[3 * b], x[3 * b + 1], x[3 * b + 2]];
            const axis = sub(x, c, b);
            const cur = dihedralDeg(x, a, b, c, d);
            const delta = wrap180(value - cur) * RAD;
            const t1 = Float64Array.from(x), t2 = Float64Array.from(x);
            rotateAbout(t1, mover, p0, axis, delta); rotateAbout(t2, mover, p0, axis, -delta);
            const err = v => Math.abs(wrap180(dihedralDeg(v, a, b, c, d) - value));
            x.set(err(t1) <= err(t2) ? t1 : t2);
        }
        return { ok: true, x, value: currentValue(x, type, at), clash: worstClash(g, x) };
    }

    /** Ring edit: step the coordinate towards its target while minimising everything else. */
    function relaxEdit(g, x0, edit) {
        const { type, atoms: at, value } = edit;
        const R = buildRestraints(g, x0);
        let x = Float64Array.from(x0);
        const cur0 = currentValue(x0, type, at);
        const steps = 12;
        for (let s = 1; s <= steps; s++) {
            const f = s / steps;
            const tgt = type === 'dihedral' ? cur0 + wrap180(value - cur0) * f : cur0 + (value - cur0) * f;
            const extra = coordRestraint(type, at, tgt);
            minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 1, extra: [extra] }), x, 250, 4e-3, 0.15);
        }
        const extra = coordRestraint(type, at, value);
        minimize(energyFn(R, { non: 0.8, tor: 0.15, scale: 1, extra: [extra] }), x, 400, 1e-3, 0.1);
        const got = currentValue(x, type, at);
        const err = type === 'dihedral' ? Math.abs(wrap180(got - value)) : Math.abs(got - value);
        const tol = type === 'bond' ? 0.05 : 3;
        return { ok: true, x, value: got, relaxed: true, clash: worstClash(g, x),
            message: err > tol ? `Reached ${got.toFixed(type === 'bond' ? 3 : 1)} (target ${value}); the ring resists this change.` : '' };
    }

    function coordRestraint(type, at, tgt) {
        const W = 300;
        if (type === 'bond') {
            return (x, gr) => {
                const d = distance(x, at[0], at[1]);
                const diff = d - tgt, f = 2 * W * diff / (d + 1e-12);
                for (let q = 0; q < 3; q++) { const v = x[3 * at[0] + q] - x[3 * at[1] + q]; gr[3 * at[0] + q] += f * v; gr[3 * at[1] + q] -= f * v; }
                return W * diff * diff;
            };
        }
        if (type === 'angle') {
            return (x, gr) => {
                const a = sub(x, at[0], at[1]), c = sub(x, at[2], at[1]);
                const la = norm(a), lc = norm(c);
                let cs = dot(a, c) / (la * lc); cs = Math.max(-0.9999999, Math.min(0.9999999, cs));
                const th = Math.acos(cs);
                const diff = th - tgt * RAD;
                const sn = Math.sqrt(1 - cs * cs);
                const dth = -1 / sn;
                const k = 2 * W * 3.4 * diff * dth;
                for (let q = 0; q < 3; q++) {
                    const ga = (c[q] / (la * lc) - cs * a[q] / (la * la));
                    const gc = (a[q] / (la * lc) - cs * c[q] / (lc * lc));
                    gr[3 * at[0] + q] += k * ga; gr[3 * at[2] + q] += k * gc; gr[3 * at[1] + q] -= k * (ga + gc);
                }
                return W * 3.4 * diff * diff;
            };
        }
        return (x, gr) => {
            const [i, j, k, l] = at;
            const b1 = sub(x, j, i), b2 = sub(x, k, j), b3 = sub(x, l, k);
            const n1 = cross(b1, b2), n2 = cross(b2, b3);
            const n1s = dot(n1, n1), n2s = dot(n2, n2);
            if (n1s < 1e-8 || n2s < 1e-8) return 0;
            const b2n = norm(b2);
            const phi = dihedralFromVecs(b1, b2, b3, n1, n2, b2n);
            const diff = wrap180(phi / RAD - tgt) * RAD;
            const kk = 3.4 * W;
            addPhiGrad(gr, i, j, k, l, b1, b2, b3, n1, n2, n1s, n2s, b2n, 2 * kk * diff);
            return kk * diff * diff;
        };
    }

    /** Smallest ratio of a non-bonded distance to the sum of van der Waals radii (for a clash warning). */
    function worstClash(g, x) {
        const n = g.atoms.length;
        const D = g._D || (g._D = topoDist(g));
        let worst = 9;
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
            if (D[i * n + j] < 3) continue;
            const r = distance(x, i, j) / (C.vdwR(g.atoms[i].el) + C.vdwR(g.atoms[j].el));
            if (r < worst) worst = r;
        }
        return worst;
    }

    NS.embed = {
        embed, cleanup, editCoordinate, editPlan, currentValue, distance, angleDeg, dihedralDeg, wrap180,
        buildRestraints, energyFn, buildFF, ffEnergy, ffMinimize, ffEnergyOf, optimizeConformer, minimize, torsionTerm, rotatableBonds, sideOf, worstClash, rng32, angleTable, idealLength
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = NS.embed;
})(typeof window !== 'undefined' ? window : globalThis);
