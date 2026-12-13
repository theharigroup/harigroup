/*
 * LogiDFT Builder - molecular graph model, perception and file formats.
 *
 * A "sketch" molecule is   { atoms:[{el,x,y,charge}], bonds:[{a,b,order,stereo}] }
 *   order  1 | 2 | 3        (aromatic rings are drawn as Kekule structures)
 *   stereo 0 | 1 (wedge, narrow end at bond.a) | -1 (hash, narrow end at bond.a)
 * Hydrogens are implicit in a sketch and made explicit by buildGraph().
 *
 * Everything here is plain JavaScript with no DOM access so it can be unit-tested in Node.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});

    // symbol: [Z, covalent radius (A), van der Waals radius (A), allowed valences]
    const ELEMENTS = {
        H: [1, 0.31, 1.10, [1]], Li: [3, 1.28, 1.82, [1]], B: [5, 0.84, 1.92, [3]], C: [6, 0.76, 1.70, [4]],
        N: [7, 0.71, 1.55, [3]], O: [8, 0.66, 1.52, [2]], F: [9, 0.57, 1.47, [1]], Na: [11, 1.66, 2.27, [1]],
        Mg: [12, 1.41, 1.73, [2]], Al: [13, 1.21, 1.84, [3]], Si: [14, 1.11, 2.10, [4]], P: [15, 1.07, 1.80, [3, 5]],
        S: [16, 1.05, 1.80, [2, 4, 6]], Cl: [17, 1.02, 1.75, [1, 3, 5, 7]], K: [19, 2.03, 2.75, [1]],
        Ca: [20, 1.76, 2.31, [2]], Ti: [22, 1.60, 2.0, null], Cr: [24, 1.39, 2.0, null], Mn: [25, 1.39, 2.0, null],
        Fe: [26, 1.32, 2.0, null], Co: [27, 1.26, 2.0, null], Ni: [28, 1.24, 1.63, null], Cu: [29, 1.32, 1.40, null],
        Zn: [30, 1.22, 1.39, null], Ga: [31, 1.22, 1.87, [3]], Ge: [32, 1.20, 2.11, [4]], As: [33, 1.19, 1.85, [3, 5]],
        Se: [34, 1.20, 1.90, [2, 4, 6]], Br: [35, 1.20, 1.85, [1, 3, 5, 7]], Zr: [40, 1.75, 2.0, null],
        Mo: [42, 1.54, 2.0, null], Ru: [44, 1.46, 2.0, null], Rh: [45, 1.42, 2.0, null], Pd: [46, 1.39, 1.63, null],
        Ag: [47, 1.45, 1.72, null], Cd: [48, 1.44, 1.58, null], Sn: [50, 1.39, 2.17, [4]], Sb: [51, 1.39, 2.06, [3, 5]],
        Te: [52, 1.38, 2.06, [2, 4, 6]], I: [53, 1.39, 1.98, [1, 3, 5, 7]], Ir: [77, 1.41, 2.0, null],
        Pt: [78, 1.36, 1.75, null], Au: [79, 1.36, 1.66, null], Hg: [80, 1.32, 1.55, null], Pb: [82, 1.46, 2.02, [4]]
    };
    const SQUARE_PLANAR = new Set(['Pd', 'Pt', 'Ni', 'Rh', 'Ir', 'Au']);

    const known = el => !!ELEMENTS[el];
    const Z = el => (ELEMENTS[el] ? ELEMENTS[el][0] : 0);
    const covR = el => (ELEMENTS[el] ? ELEMENTS[el][1] : 1.5);
    const vdwR = el => (ELEMENTS[el] ? ELEMENTS[el][2] : 2.0);

    const GROUP = { N: 15, P: 15, As: 15, Sb: 15, O: 16, S: 16, Se: 16, Te: 16, C: 14, Si: 14, Ge: 14, Sn: 14, Pb: 14,
        B: 13, Al: 13, Ga: 13, F: 17, Cl: 17, Br: 17, I: 17, Li: 1, Na: 1, K: 1, Mg: 2, Ca: 2, H: 1 };

    /** Number of implicit hydrogens on atom i of a sketch (0 for metals and odd valences). */
    function implicitH(mol, i, sums) {
        const a = mol.atoms[i];
        const val = ELEMENTS[a.el] && ELEMENTS[a.el][3];
        if (!val) return 0;
        const g = GROUP[a.el];
        const q = a.charge || 0;
        const rad = a.radical || 0;
        let delta = 0;
        if (g === 15 || g === 16) delta = q;
        else if (g === 14) delta = -Math.abs(q);
        else if (g === 13) delta = -q;
        else if (g === 17) delta = q;
        else if (g === 1 || g === 2) delta = -q;
        const sum = sums ? sums[i] : mol.bonds.reduce((s, b) => s + ((b.a === i || b.b === i) ? b.order : 0), 0);
        for (const v of val) {
            const vv = v + delta;
            if (vv >= sum + rad) return Math.max(0, vv - sum - rad);
        }
        return 0;
    }

    function bondOrderSums(mol) {
        const s = new Array(mol.atoms.length).fill(0);
        mol.bonds.forEach(b => { s[b.a] += b.order; s[b.b] += b.order; });
        return s;
    }

    // ---------------------------------------------------------------- explicit-hydrogen graph

    /**
     * Expands a sketch into a graph with explicit hydrogens:
     *   atoms: [{el, charge, heavy:boolean, x2, y2 (2D position, H placed in the largest gap), parent}]
     *   bonds: [{a, b, order, stereo, arom}]
     *   adj:   neighbour index lists
     * Heavy atoms keep their sketch indices; hydrogens are appended.
     */
    function buildGraph(mol) {
        const n0 = mol.atoms.length;
        const sums = bondOrderSums(mol);
        const atoms = mol.atoms.map(a => ({ el: a.el, charge: a.charge || 0, radical: a.radical || 0, heavy: true, x2: a.x, y2: a.y, parent: -1 }));
        const bonds = mol.bonds.map(b => ({ a: b.a, b: b.b, order: b.order, stereo: b.stereo || 0, arom: false }));
        const heavyNb = Array.from({ length: n0 }, () => []);
        mol.bonds.forEach(b => { heavyNb[b.a].push(b.b); heavyNb[b.b].push(b.a); });
        for (let i = 0; i < n0; i++) {
            const nh = implicitH(mol, i, sums);
            if (!nh) continue;
            // 2D directions for the hydrogens: spread in the largest angular gap
            const ang = heavyNb[i].map(j => Math.atan2(-(mol.atoms[j].y - mol.atoms[i].y), mol.atoms[j].x - mol.atoms[i].x)).sort((p, q) => p - q);
            let start = 0, gap = 2 * Math.PI;
            if (ang.length) {
                gap = 0;
                for (let k = 0; k < ang.length; k++) {
                    const nxt = k + 1 < ang.length ? ang[k + 1] : ang[0] + 2 * Math.PI;
                    if (nxt - ang[k] > gap) { gap = nxt - ang[k]; start = ang[k]; }
                }
            }
            for (let h = 0; h < nh; h++) {
                const t = start + gap * (h + 1) / (nh + 1);
                const idx = atoms.length;
                atoms.push({ el: 'H', charge: 0, heavy: false, x2: mol.atoms[i].x + Math.cos(t), y2: mol.atoms[i].y - Math.sin(t), parent: i });
                bonds.push({ a: i, b: idx, order: 1, stereo: 0, arom: false });
            }
        }
        const adj = atoms.map(() => []);
        bonds.forEach((b, k) => { adj[b.a].push(b.b); adj[b.b].push(b.a); b.k = k; });
        const g = { atoms, bonds, adj, nHeavy: n0 };
        perceive(g);
        return g;
    }

    function bondBetween(g, i, j) {
        for (const b of g.bonds) if ((b.a === i && b.b === j) || (b.a === j && b.b === i)) return b;
        return null;
    }

    // ---------------------------------------------------------------- rings, aromaticity, hybridisation

    /** Smallest ring through each bond (heavy atoms only); returns unique rings as atom-index arrays. */
    function findRings(g, maxSize) {
        maxSize = maxSize || 9;
        const rings = [];
        const seen = new Set();
        g.bonds.forEach(b => {
            if (!g.atoms[b.a].heavy || !g.atoms[b.b].heavy) return;
            const prev = new Map([[b.a, -1]]);
            let frontier = [b.a];
            let depth = 0, found = false;
            while (frontier.length && !found && depth < maxSize) {
                const next = [];
                for (const u of frontier) {
                    for (const v of g.adj[u]) {
                        if (!g.atoms[v].heavy || prev.has(v)) continue;
                        if (u === b.a && v === b.b) continue;
                        prev.set(v, u);
                        if (v === b.b) { found = true; break; }
                        next.push(v);
                    }
                    if (found) break;
                }
                frontier = next; depth++;
            }
            if (!found) return;
            const ring = [];
            for (let v = b.b; v !== -1; v = prev.get(v)) ring.push(v);
            if (ring.length < 3 || ring.length > maxSize) return;
            const key = ring.slice().sort((p, q) => p - q).join(',');
            if (seen.has(key)) return;
            seen.add(key);
            rings.push(ring);
        });
        return rings;
    }

    function perceive(g) {
        g.rings = findRings(g, 9);
        const n = g.atoms.length;
        g.ringsOf = Array.from({ length: n }, () => []);
        g.rings.forEach((r, ri) => r.forEach(a => g.ringsOf[a].push(ri)));
        g.bonds.forEach(b => {
            b.inRing = g.rings.some(r => r.includes(b.a) && r.includes(b.b) && isRingBond(r, b.a, b.b));
        });
        markAromatic(g);
        // hybridisation
        g.hyb = g.atoms.map((a, i) => hybridOf(g, i));
        // second pass: lone-pair donors conjugated to an sp2/sp neighbour become planar
        g.atoms.forEach((a, i) => {
            if (g.hyb[i] !== 'sp3' || !a.heavy) return;
            if (!(a.el === 'N' || a.el === 'P' && false)) return;
            if (g.adj[i].length !== 3) return;
            if (g.adj[i].some(j => g.hyb[j] === 'sp2' || g.hyb[j] === 'sp')) g.hyb[i] = 'sp2n';
        });
        g.hyb = g.hyb.map(h => (h === 'sp2n' ? 'sp2' : h));
    }

    function isRingBond(ring, a, b) {
        const ia = ring.indexOf(a), ib = ring.indexOf(b);
        const d = Math.abs(ia - ib);
        return d === 1 || d === ring.length - 1;
    }

    function markAromatic(g) {
        // pi-capable ring systems (fused rings that share a bond and consist of sp2-type atoms)
        const dbl = i => g.bonds.some(b => b.order === 2 && (b.a === i || b.b === i));
        const lonePairDonor = i => {
            const a = g.atoms[i];
            if (dbl(i) || g.adj[i].length > 3) return false;
            if (a.el === 'N' && a.charge <= 0) return g.adj[i].length === 3 || a.charge < 0;
            if ((a.el === 'O' || a.el === 'S' || a.el === 'Se') && a.charge === 0) return g.adj[i].length === 2;
            if (a.el === 'C' && a.charge < 0) return true;
            return false;
        };
        const rings = g.rings.filter(r => r.length >= 5 && r.length <= 7);
        // fused-system membership
        const sysOf = new Array(rings.length).fill(-1);
        let ns = 0;
        for (let i = 0; i < rings.length; i++) {
            if (sysOf[i] >= 0) continue;
            sysOf[i] = ns;
            const stack = [i];
            while (stack.length) {
                const u = stack.pop();
                for (let j = 0; j < rings.length; j++) {
                    if (sysOf[j] >= 0) continue;
                    const shared = rings[u].filter(a => rings[j].includes(a)).length;
                    if (shared >= 2) { sysOf[j] = ns; stack.push(j); }
                }
            }
            ns++;
        }
        const sysAtoms = Array.from({ length: ns }, () => new Set());
        rings.forEach((r, i) => r.forEach(a => sysAtoms[sysOf[i]].add(a)));
        rings.forEach((r, ri) => {
            const S = sysAtoms[sysOf[ri]];
            let e = 0;
            for (const a of r) {
                const at = g.atoms[a];
                const dbs = g.bonds.filter(b => b.order === 2 && (b.a === a || b.b === a));
                if (dbs.length > 1) return;
                if (dbs.length === 1) {
                    const o = dbs[0].a === a ? dbs[0].b : dbs[0].a;
                    if (S.has(o)) e += 1;
                    else if (['O', 'N', 'S', 'Se'].includes(g.atoms[o].el)) e += 0;
                    else return;
                } else if (lonePairDonor(a)) e += 2;
                else if (at.el === 'C' && at.charge > 0 && g.adj[a].length === 3) e += 0;
                else return;
            }
            if (e % 4 !== 2) return;
            r.forEach((a, k) => {
                const b = bondBetween(g, a, r[(k + 1) % r.length]);
                if (b) b.arom = true;
            });
        });
    }

    function hybridOf(g, i) {
        const a = g.atoms[i];
        const nb = g.adj[i].length;
        if (!ELEMENTS[a.el] || !ELEMENTS[a.el][3]) return 'metal';
        let dbl = 0, trp = 0, aromatic = false;
        g.bonds.forEach(b => {
            if (b.a !== i && b.b !== i) return;
            if (b.order === 3) trp++;
            else if (b.order === 2) dbl++;
            if (b.arom) aromatic = true;
        });
        if (trp || dbl >= 2) return 'sp';
        if (dbl || aromatic) return 'sp2';
        if (a.radical && a.el === 'C' && nb === 3) return 'sp2';   // planar carbon radical
        if (nb <= 1) return 'sp3';
        return 'sp3';
    }

    // ---------------------------------------------------------------- formula, charge, electrons

    function formulaOf(atoms) {
        const c = {};
        atoms.forEach(a => { c[a.el] = (c[a.el] || 0) + 1; });
        const order = Object.keys(c).sort();
        let keys;
        if (c.C) keys = ['C'].concat(c.H ? ['H'] : [], order.filter(e => e !== 'C' && e !== 'H'));
        else keys = order;
        return keys.map(e => e + (c[e] > 1 ? c[e] : '')).join('');
    }

    function electronCount(atoms, charge) {
        return atoms.reduce((s, a) => s + Z(a.el), 0) - (charge || 0);
    }

    // ---------------------------------------------------------------- parsers

    /** XYZ text -> {atoms:[{el,x,y,z}], title}; accepts Gaussian-style atomic numbers too. */
    function parseXYZ(text) {
        const lines = text.replace(/\r/g, '').split('\n');
        let k = 0;
        while (k < lines.length && !lines[k].trim()) k++;
        const n = parseInt(lines[k], 10);
        const hasHeader = Number.isInteger(n) && /^\s*\d+\s*$/.test(lines[k]);
        let title = '';
        let start = k;
        if (hasHeader) { title = (lines[k + 1] || '').trim(); start = k + 2; }
        const atoms = [];
        for (let i = start; i < lines.length; i++) {
            const t = lines[i].trim().split(/\s+/);
            if (t.length < 4) continue;
            let el = t[0].replace(/[^A-Za-z0-9]/g, '');
            if (/^\d+$/.test(el)) el = (NS.ELEMENT_MAP || {})[parseInt(el, 10)] || el;
            el = el.charAt(0).toUpperCase() + el.slice(1).toLowerCase();
            if (!/^[A-Z][a-z]?$/.test(el)) { if (hasHeader) continue; return null; }
            const x = parseFloat(t[1]), y = parseFloat(t[2]), z = parseFloat(t[3]);
            if (![x, y, z].every(Number.isFinite)) continue;
            atoms.push({ el, x, y, z });
            if (hasHeader && atoms.length === n) break;
        }
        if (!atoms.length) return null;
        if (atoms.some(a => !known(a.el))) throw new Error('Unsupported element: ' + atoms.find(a => !known(a.el)).el);
        return { atoms, title };
    }

    /** Bonds from 3D geometry (covalent-radius test). Orders are not perceived (all 1). */
    function perceiveBonds3D(atoms) {
        const bonds = [];
        for (let i = 0; i < atoms.length; i++) {
            for (let j = i + 1; j < atoms.length; j++) {
                const dx = atoms[i].x - atoms[j].x, dy = atoms[i].y - atoms[j].y, dz = atoms[i].z - atoms[j].z;
                const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
                const lim = (covR(atoms[i].el) + covR(atoms[j].el)) * 1.2 + 0.05;
                if (d > 0.4 && d < lim) bonds.push({ a: i, b: j, order: 1 });
            }
        }
        return bonds;
    }

    /** MDL molfile (V2000) -> {atoms (with z), bonds, hasZ}. */
    function parseMol(text) {
        const L = text.replace(/\r/g, '').split('\n');
        const cl = L.findIndex(l => /V2000/.test(l));
        if (cl < 0) throw new Error('Only V2000 molfiles are supported');
        const na = parseInt(L[cl].substr(0, 3), 10), nb = parseInt(L[cl].substr(3, 3), 10);
        const atoms = [], bonds = [];
        let hasZ = false;
        for (let i = 0; i < na; i++) {
            const l = L[cl + 1 + i];
            const x = parseFloat(l.substr(0, 10)), y = parseFloat(l.substr(10, 10)), z = parseFloat(l.substr(20, 10));
            const el = l.substr(31, 3).trim();
            const q = [0, 3, 2, 1, 0, -1, -2, -3][parseInt(l.substr(36, 3), 10) || 0] || 0;
            if (!known(el)) throw new Error('Unsupported element: ' + el);
            if (Math.abs(z) > 1e-4) hasZ = true;
            atoms.push({ el, x, y, z, charge: q });
        }
        for (let i = 0; i < nb; i++) {
            const l = L[cl + 1 + na + i];
            const a = parseInt(l.substr(0, 3), 10) - 1, b = parseInt(l.substr(3, 3), 10) - 1;
            let order = parseInt(l.substr(6, 3), 10);
            const st = parseInt(l.substr(9, 3), 10) || 0;
            if (order > 3) order = 1;
            bonds.push({ a, b, order, stereo: st === 1 ? 1 : st === 6 ? -1 : 0 });
        }
        for (let i = cl + 1 + na + nb; i < L.length; i++) {
            if (/^M  END/.test(L[i])) break;
            const mr = /^M  RAD(.*)$/.exec(L[i]);
            if (mr) {
                const t = mr[1].trim().split(/\s+/).map(Number);
                for (let k = 1; k + 1 < t.length; k += 2) if (atoms[t[k] - 1]) atoms[t[k] - 1].radical = t[k + 1] === 2 ? 1 : t[k + 1] === 3 ? 2 : 0;
            }
            const m = /^M  CHG(.*)$/.exec(L[i]);
            if (m) {
                const t = m[1].trim().split(/\s+/).map(Number);
                for (let k = 1; k + 1 < t.length; k += 2) if (atoms[t[k] - 1]) atoms[t[k] - 1].charge = t[k + 1];
            }
        }
        return { atoms, bonds, hasZ, title: (L[0] || '').trim() };
    }

    /**
     * SMILES -> sketch (no coordinates yet; the caller lays it out).  Supports organic-subset and bracket atoms,
     * branches, ring closures, charges, explicit H counts, aromatic atoms (kekulised) and = # bonds.
     * Stereo marks (@, /, \) are accepted and ignored.
     */
    function parseSMILES(smiles) {
        const s = smiles.trim();
        if (s.length > 4000) throw new Error('SMILES is too long (limit 4000 characters)');
        const atoms = [], bonds = [];
        const aromatic = [];
        const hcount = [];
        const stack = [];
        const rings = {};
        let prev = -1, order = 0;
        let i = 0;
        const ORG = ['Cl', 'Br', 'B', 'C', 'N', 'O', 'P', 'S', 'F', 'I'];
        const addAtom = (el, charge, arom, h) => {
            atoms.push({ el, x: 0, y: 0, charge: charge || 0 });
            aromatic.push(arom);
            hcount.push(h);
            const idx = atoms.length - 1;
            if (prev >= 0) bonds.push({ a: prev, b: idx, order: order || (arom && aromatic[prev] ? 1.5 : 1), stereo: 0 });
            prev = idx; order = 0;
        };
        while (i < s.length) {
            const c = s[i];
            if (c === '(') { stack.push(prev); i++; continue; }
            if (c === ')') { if (!stack.length) throw new Error('Unmatched ) in SMILES'); prev = stack.pop(); i++; continue; }
            if (c === '-') { order = 1; i++; continue; }
            if (c === '=') { order = 2; i++; continue; }
            if (c === '#') { order = 3; i++; continue; }
            if (c === ':') { order = 1.5; i++; continue; }
            if (c === '/' || c === '\\') { i++; continue; }
            if (c === '.') { prev = -1; i++; continue; }
            if (c === '%' || /\d/.test(c)) {
                let num;
                if (c === '%') { num = s.substr(i + 1, 2); i += 3; } else { num = c; i++; }
                if (rings[num] !== undefined) {
                    const o = rings[num];
                    const ord = order || o.order || (aromatic[o.atom] && aromatic[prev] ? 1.5 : 1);
                    bonds.push({ a: o.atom, b: prev, order: ord, stereo: 0 });
                    delete rings[num]; order = 0;
                } else { rings[num] = { atom: prev, order }; order = 0; }
                continue;
            }
            if (c === '[') {
                const j = s.indexOf(']', i);
                if (j < 0) throw new Error('Unclosed [ in SMILES');
                const body = s.slice(i + 1, j);
                const m = /^(\d*)([A-Za-z][a-z]?)(@{0,2})(?:H(\d*))?([+-]+\d*|)(?::\d+)?$/.exec(body);
                if (!m) throw new Error('Cannot read atom [' + body + ']');
                let el = m[2];
                const arom = el[0] === el[0].toLowerCase();
                el = el[0].toUpperCase() + el.slice(1);
                if (!known(el)) throw new Error('Unsupported element: ' + el);
                let q = 0;
                if (m[5]) {
                    const sign = m[5][0] === '+' ? 1 : -1;
                    const digits = m[5].replace(/[+-]/g, '');
                    q = sign * (digits ? parseInt(digits, 10) : m[5].length);
                }
                const h = m[4] === undefined ? 0 : (m[4] === '' ? 1 : parseInt(m[4], 10));
                addAtom(el, q, arom, h);
                i = j + 1; continue;
            }
            let el = null;
            const two = s.substr(i, 2);
            if (two === 'Cl' || two === 'Br') { el = two; i += 2; }
            else if ('BCNOPSFI'.includes(c)) { el = c; i++; }
            else if ('bcnops'.includes(c)) { el = c.toUpperCase(); i++; addAtom(el, 0, true, -1); continue; }
            else throw new Error('Unexpected "' + c + '" in SMILES');
            addAtom(el, 0, false, -1);
        }
        if (stack.length) throw new Error('Unclosed ( in SMILES');
        if (Object.keys(rings).length) throw new Error('Unclosed ring in SMILES');
        if (!atoms.length) throw new Error('Empty SMILES');
        kekulise(atoms, bonds, aromatic, hcount);
        // bracket atoms with fewer explicit H than the valence allows are radicals, e.g. [CH3], [O]
        const sm = { atoms, bonds };
        const sums = bondOrderSums(sm);
        atoms.forEach((a, i) => {
            if (hcount[i] < 0) return;
            const deficit = implicitH(sm, i, sums) - hcount[i];
            if (deficit > 0 && deficit <= 2) a.radical = deficit;
        });
        return { atoms, bonds };
    }

    /** Turns 1.5-order aromatic bonds into alternating single/double bonds (backtracking matching). */
    function kekulise(atoms, bonds, aromatic, hcount) {
        const ab = bonds.filter(b => b.order === 1.5);
        if (!ab.length) return;
        const inv = atoms.map(() => []);
        ab.forEach(b => { inv[b.a].push(b); inv[b.b].push(b); });
        const nodes = [];
        atoms.forEach((a, i) => { if (inv[i].length) nodes.push(i); });
        // atoms that need a double bond: those whose valence would otherwise be unsatisfied
        const single = atoms.map(() => 0);
        bonds.forEach(b => { if (b.order !== 1.5) { single[b.a] += b.order; single[b.b] += b.order; } });
        const needs = {};
        nodes.forEach(i => {
            const a = atoms[i];
            const val = ELEMENTS[a.el] && ELEMENTS[a.el][3];
            if (!val) { needs[i] = false; return; }
            const tmp = { atoms: [a], bonds: [] };
            // bonds in ring count as single for the valence test; an aromatic atom with H count / lone pair needs no double bond
            const ringBonds = inv[i].length;
            const sum = single[i] + ringBonds;
            const g = GROUP[a.el];
            let v = val[0];
            if (g === 15 || g === 16) v += a.charge; else if (g === 14) v -= Math.abs(a.charge); else if (g === 13) v -= a.charge;
            const h = hcount[i] >= 0 ? hcount[i] : 0;
            needs[i] = (v - sum - h) >= 1;
            // pyrrole-type N / furan O / thiophene S: lone pair donor
            if ((a.el === 'N' && (ringBonds + single[i] + h) >= 3 && a.charge === 0) || ((a.el === 'O' || a.el === 'S') && a.charge === 0)) needs[i] = false;
        });
        const match = new Map();
        const order = nodes.filter(i => needs[i]);
        function dfs(k) {
            while (k < order.length && match.has(order[k])) k++;
            if (k >= order.length) return true;
            const i = order[k];
            for (const b of inv[i]) {
                const j = b.a === i ? b.b : b.a;
                if (!needs[j] || match.has(j)) continue;
                match.set(i, j); match.set(j, i);
                if (dfs(k + 1)) return true;
                match.delete(i); match.delete(j);
            }
            return false;
        }
        const ok = dfs(0);
        ab.forEach(b => {
            b.order = ok && match.get(b.a) === b.b ? 2 : 1;
        });
    }

    // ---------------------------------------------------------------- writers

    function toXYZ(atoms, comment) {
        const lines = [String(atoms.length), comment || ''];
        atoms.forEach(a => lines.push(`${a.el.padEnd(2)} ${a.x.toFixed(6).padStart(12)} ${a.y.toFixed(6).padStart(12)} ${a.z.toFixed(6).padStart(12)}`));
        return lines.join('\n') + '\n';
    }

    function toMol(atoms, bonds, title) {
        const f = (v, w, d) => v.toFixed(d).padStart(w);
        const L = [title || 'LogiDFT Builder', '  LogiDFT          3D', ''];
        L.push(String(atoms.length).padStart(3) + String(bonds.length).padStart(3) + '  0  0  0  0  0  0  0  0999 V2000');
        atoms.forEach(a => L.push(f(a.x, 10, 4) + f(a.y, 10, 4) + f(a.z, 10, 4) + ' ' + a.el.padEnd(3) + ' 0  0  0  0  0  0  0  0  0  0  0  0'));
        bonds.forEach(b => L.push(String(b.a + 1).padStart(3) + String(b.b + 1).padStart(3) + String(b.order).padStart(3) + '  0'));
        atoms.forEach((a, i) => { if (a.charge) L.push('M  CHG  1 ' + String(i + 1).padStart(3) + ' ' + String(a.charge).padStart(3)); });
        atoms.forEach((a, i) => { if (a.radical) L.push('M  RAD  1 ' + String(i + 1).padStart(3) + ' ' + String(a.radical >= 2 ? 3 : 2).padStart(3)); });
        L.push('M  END');
        return L.join('\n') + '\n';
    }

    NS.chem = {
        ELEMENTS, SQUARE_PLANAR, known, Z, covR, vdwR, GROUP,
        implicitH, bondOrderSums, buildGraph, bondBetween, findRings,
        formulaOf, electronCount,
        parseXYZ, parseMol, parseSMILES, perceiveBonds3D, toXYZ, toMol
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = NS.chem;
})(typeof window !== 'undefined' ? window : globalThis);
