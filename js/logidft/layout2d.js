/*
 * LogiDFT Builder - 2D layout / clean-up of a sketch molecule (unit bond length).
 * A small force-field layout: bond springs, ideal 1-3 distances (ring-size aware) and repulsion, with
 * several restarts; the layout with no crossing bonds and the lowest energy is kept.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});
    const C = NS.chem || (typeof require !== 'undefined' ? require('./chem.js') : null);
    const E = NS.embed || (typeof require !== 'undefined' ? require('./embed.js') : null);
    const RAD = Math.PI / 180;

    function bondCrossings(mol, x) {
        let n = 0;
        const B = mol.bonds;
        for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) {
            const a = B[i], b = B[j];
            if (a.a === b.a || a.a === b.b || a.b === b.a || a.b === b.b) continue;
            const p1 = [x[3 * a.a], x[3 * a.a + 1]], p2 = [x[3 * a.b], x[3 * a.b + 1]];
            const p3 = [x[3 * b.a], x[3 * b.a + 1]], p4 = [x[3 * b.b], x[3 * b.b + 1]];
            const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]);
            if (Math.abs(d) < 1e-9) continue;
            const t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d;
            const u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d;
            if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) n++;
        }
        return n;
    }

    function restraints2D(mol) {
        const n = mol.atoms.length;
        const g = C.buildGraph(mol);
        const adj = Array.from({ length: n }, () => []);
        mol.bonds.forEach(b => { adj[b.a].push(b.b); adj[b.b].push(b.a); });
        const dist = [];
        mol.bonds.forEach(b => dist.push({ i: b.a, j: b.b, lo: 1, hi: 1, w: 6 }));
        const topo = Array.from({ length: n }, () => new Int16Array(n).fill(99));
        for (let s = 0; s < n; s++) {
            topo[s][s] = 0;
            let fr = [s], d = 0;
            while (fr.length) { d++; const nx = []; fr.forEach(u => adj[u].forEach(v => { if (topo[s][v] === 99) { topo[s][v] = d; nx.push(v); } })); fr = nx; }
        }
        for (let c = 0; c < n; c++) {
            const nb = adj[c];
            if (nb.length < 2 || nb.length > 3) continue;
            const sp = g.hyb[c] === 'sp';
            const pairs = [];
            for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) pairs.push([nb[i], nb[j]]);
            const ringAng = {};
            let sum = 0, nr = 0;
            pairs.forEach(([a, b]) => {
                let best = null;
                g.ringsOf[c].forEach(ri => { const r = g.rings[ri]; if (r.includes(a) && r.includes(b) && (!best || r.length < best.length)) best = r; });
                if (best) { ringAng[a + ':' + b] = (best.length - 2) * 180 / best.length; sum += ringAng[a + ':' + b]; nr++; }
            });
            pairs.forEach(([a, b]) => {
                let th = sp ? 180 : 120;
                const k = a + ':' + b;
                if (k in ringAng) th = ringAng[k];
                else if (nb.length === 3 && nr) th = Math.max(90, (360 - sum) / (pairs.length - nr));
                const d = 2 * Math.sin(th * RAD / 2);
                dist.push({ i: a, j: b, lo: d, hi: d, w: 2 });
            });
        }
        const nonb = [];
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (topo[i][j] >= 3) nonb.push({ i, j, lo: 1.25 });
        // 1-3 repulsion for crowded centres
        for (let c = 0; c < n; c++) if (adj[c].length >= 4) for (let p = 0; p < adj[c].length; p++) for (let q = p + 1; q < adj[c].length; q++) nonb.push({ i: adj[c][p], j: adj[c][q], lo: 1.3 });
        return { n, dist, chir: [], nonb, tors: [] };
    }

    function treeInit(mol, rnd) {
        const n = mol.atoms.length;
        const x = new Float64Array(3 * n);
        const adj = Array.from({ length: n }, () => []);
        mol.bonds.forEach(b => { adj[b.a].push(b.b); adj[b.b].push(b.a); });
        const placed = new Array(n).fill(false);
        let shift = 0;
        for (let root0 = 0; root0 < n; root0++) {
            if (placed[root0]) continue;
            x[3 * root0] = shift; x[3 * root0 + 1] = 0; placed[root0] = true;
            const q = [[root0, rnd() * 6.28]];
            let maxX = shift;
            while (q.length) {
                const [u, base] = q.shift();
                const kids = adj[u].filter(v => !placed[v]);
                kids.forEach((v, k) => {
                    const spread = kids.length === 1 ? 0 : (k - (kids.length - 1) / 2) * 2.1;
                    const ang = base + spread + (rnd() - 0.5) * 0.4 + (adj[u].length === 2 ? (rnd() < 0.5 ? 1 : -1) * 0.6 : 0);
                    x[3 * v] = x[3 * u] + Math.cos(ang); x[3 * v + 1] = x[3 * u + 1] + Math.sin(ang);
                    placed[v] = true; maxX = Math.max(maxX, x[3 * v]);
                    q.push([v, ang]);
                });
            }
            shift = maxX + 2.5;
        }
        return x;
    }

    /** Lays the molecule out in place.  opts.keep: refine the existing coordinates instead of starting afresh. */
    function layout2D(mol, opts) {
        opts = opts || {};
        const n = mol.atoms.length;
        if (!n) return mol;
        if (n === 1) { mol.atoms[0].x = 0; mol.atoms[0].y = 0; return mol; }
        const R = restraints2D(mol);
        const fg0 = E.energyFn(R, { non: 0.4, tor: 0 });
        const fg = (x, g) => { const f = fg0(x, g); for (let i = 0; i < n; i++) g[3 * i + 2] = 0; return f; };
        const rnd = E.rng32(opts.seed || 12345);
        let best = null;
        const tries = opts.keep ? 4 : 14;
        for (let t = 0; t < tries; t++) {
            const x = new Float64Array(3 * n);
            if (opts.keep) {
                let sum = 0, cnt = 0;
                mol.bonds.forEach(b => { sum += Math.hypot(mol.atoms[b.a].x - mol.atoms[b.b].x, mol.atoms[b.a].y - mol.atoms[b.b].y); cnt++; });
                const s = cnt && sum > 0 ? cnt / sum : 1;
                mol.atoms.forEach((a, i) => { x[3 * i] = a.x * s + (t ? (rnd() - 0.5) * 0.3 * t : 0); x[3 * i + 1] = a.y * s + (t ? (rnd() - 0.5) * 0.3 * t : 0); });
            } else x.set(treeInit(mol, rnd));
            E.minimize(fg, x, 500, 1e-3, 0.3);
            const f = fg(x, new Float64Array(3 * n));
            const cr = bondCrossings(mol, x);
            const score = f + cr * 5;
            if (!best || score < best.score) best = { x: Float64Array.from(x), score, cr };
            if (cr === 0 && f < 0.05 * n && (opts.keep || t >= 3)) break;
        }
        // orient: longest axis horizontal, centre at origin; y is screen-down
        const x = best.x;
        let cx = 0, cy = 0;
        for (let i = 0; i < n; i++) { cx += x[3 * i]; cy += x[3 * i + 1]; }
        cx /= n; cy /= n;
        let sxx = 0, sxy = 0, syy = 0;
        for (let i = 0; i < n; i++) { const dx = x[3 * i] - cx, dy = x[3 * i + 1] - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
        const rot = opts.keep ? 0 : -0.5 * Math.atan2(2 * sxy, sxx - syy);
        const c = Math.cos(rot), s = Math.sin(rot);
        mol.atoms.forEach((a, i) => {
            const dx = x[3 * i] - cx, dy = x[3 * i + 1] - cy;
            a.x = dx * c - dy * s; a.y = dx * s + dy * c;
        });
        mol._crossings = best.cr;
        return mol;
    }

    NS.layout2D = layout2D;
    NS.layout2DCrossings = (mol) => { const x = new Float64Array(3 * mol.atoms.length); mol.atoms.forEach((a, i) => { x[3 * i] = a.x; x[3 * i + 1] = a.y; }); return bondCrossings(mol, x); };
    if (typeof module !== 'undefined' && module.exports) module.exports = layout2D;
})(typeof window !== 'undefined' ? window : globalThis);
