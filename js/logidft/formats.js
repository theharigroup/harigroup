/*
 * LogiDFT Builder - structure file readers and writers beyond .xyz / .mol.
 *
 * Readers (parseAny): xyz, mol / sdf (V2000), mol2, pdb / ent, Gaussian input (.gjf .com .gau), ORCA input (.inp),
 * Gaussian log (.log, last geometry), ORCA output (.out, last geometry), SMILES (.smi .smiles .txt).
 * Writers: toSDF, toPDB, toMol2, toSMILES.
 * parseAny returns {type:'3d', atoms:[{el,x,y,z}], bonds|null, title, charge, mult, note}
 *              or  {type:'2d', mol, title}      (molfile with flat coordinates)
 *              or  {type:'smiles', text, title}.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});
    const C = NS.chem || (typeof require !== 'undefined' ? require('./chem.js') : null);

    const SYMBOLS = [null, 'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne', 'Na', 'Mg', 'Al', 'Si', 'P', 'S', 'Cl', 'Ar', 'K', 'Ca', 'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn', 'Ga', 'Ge', 'As', 'Se', 'Br', 'Kr', 'Rb', 'Sr', 'Y', 'Zr', 'Nb', 'Mo', 'Tc', 'Ru', 'Rh', 'Pd', 'Ag', 'Cd', 'In', 'Sn', 'Sb', 'Te', 'I', 'Xe', 'Cs', 'Ba', 'La', 'Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb', 'Lu', 'Hf', 'Ta', 'W', 'Re', 'Os', 'Ir', 'Pt', 'Au', 'Hg', 'Tl', 'Pb', 'Bi'];
    const MAXATOMS = 600;

    const lines = t => t.replace(/\r/g, '').split('\n');
    const cap = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    function elementOf(tok) {
        let t = String(tok).trim();
        if (/^\d+$/.test(t)) { const z = parseInt(t, 10); if (SYMBOLS[z]) return SYMBOLS[z]; throw new Error('Unknown atomic number ' + t); }
        t = t.replace(/\(.*$/, '').replace(/[-_].*$/, '').replace(/[0-9]+$/, '');
        const el = cap(t.replace(/[^A-Za-z]/g, ''));
        if (!C.known(el)) throw new Error('Unsupported element: ' + tok);
        return el;
    }
    function check(atoms) {
        if (!atoms.length) throw new Error('No atoms found');
        if (atoms.length > MAXATOMS) throw new Error(`Too many atoms (${atoms.length}; limit ${MAXATOMS})`);
        atoms.forEach(a => { if (![a.x, a.y, a.z].every(Number.isFinite)) throw new Error('Bad coordinates in the file'); });
        return atoms;
    }

    // ------------------------------------------------------------------ readers
    function parseMol2(text) {
        const L = lines(text);
        const at = L.findIndex(l => /^@<TRIPOS>ATOM/i.test(l));
        if (at < 0) throw new Error('No @<TRIPOS>ATOM section');
        const atoms = [], ids = new Map();
        let i = at + 1;
        for (; i < L.length && !/^@<TRIPOS>/i.test(L[i]); i++) {
            const t = L[i].trim().split(/\s+/);
            if (t.length < 6) continue;
            const type = t[5].split('.')[0];
            let el;
            try { el = elementOf(/^[A-Za-z]{1,2}$/.test(type) ? type : t[1]); } catch (e) { el = elementOf(t[1]); }
            ids.set(t[0], atoms.length);
            atoms.push({ el, x: parseFloat(t[2]), y: parseFloat(t[3]), z: parseFloat(t[4]), charge: 0 });
        }
        const bonds = [];
        const bt = L.findIndex(l => /^@<TRIPOS>BOND/i.test(l));
        if (bt >= 0) for (let k = bt + 1; k < L.length && !/^@<TRIPOS>/i.test(L[k]); k++) {
            const t = L[k].trim().split(/\s+/);
            if (t.length < 4) continue;
            const a = ids.get(t[1]), b = ids.get(t[2]);
            if (a === undefined || b === undefined) continue;
            const order = t[3] === '2' ? 2 : t[3] === '3' ? 3 : 1;
            bonds.push({ a, b, order });
        }
        const mi = L.findIndex(l => /^@<TRIPOS>MOLECULE/i.test(l));
        return { type: '3d', atoms: check(atoms), bonds: bonds.length ? bonds : null, title: mi >= 0 ? (L[mi + 1] || '').trim() : '' };
    }

    function parsePDB(text) {
        const atoms = [], serial = new Map();
        const L = lines(text);
        let models = 0;
        for (const l of L) {
            if (/^MODEL/.test(l)) { models++; if (models > 1) break; }
            if (/^ENDMDL/.test(l)) break;
            if (!/^(ATOM  |HETATM)/.test(l)) continue;
            const x = parseFloat(l.substr(30, 8)), y = parseFloat(l.substr(38, 8)), z = parseFloat(l.substr(46, 8));
            let el = l.substr(76, 2).trim();
            if (!el) { const nm = l.substr(12, 4).trim().replace(/^[0-9]+/, ''); el = nm.slice(0, 1); if (/^[A-Za-z]{2}/.test(nm) && C.known(cap(nm.slice(0, 2))) && /^HETATM/.test(l)) el = nm.slice(0, 2); }
            serial.set(parseInt(l.substr(6, 5), 10), atoms.length);
            atoms.push({ el: elementOf(el), x, y, z, charge: 0 });
        }
        const bonds = [], seen = new Set();
        L.forEach(l => {
            if (!/^CONECT/.test(l)) return;
            const a = serial.get(parseInt(l.substr(6, 5), 10));
            if (a === undefined) return;
            for (let k = 11; k + 5 <= l.length + 0 && k < 31; k += 5) {
                const v = parseInt(l.substr(k, 5), 10); if (!Number.isFinite(v)) continue;
                const b = serial.get(v); if (b === undefined || b === a) continue;
                const key = a < b ? a + '_' + b : b + '_' + a;
                if (!seen.has(key)) { seen.add(key); bonds.push({ a: Math.min(a, b), b: Math.max(a, b), order: 1 }); }
            }
        });
        // CONECT records are usually only given for ligands; perceive the rest from the geometry when they are sparse
        return { type: '3d', atoms: check(atoms), bonds: null, title: '', conect: bonds.length };
    }

    function parseGaussianInput(text) {
        const L = lines(text);
        let i = 0;
        while (i < L.length && (/^\s*%/.test(L[i]) || !L[i].trim())) i++;
        if (!/^\s*#/.test(L[i] || '')) throw new Error('No route section (# line) found');
        const route = [];
        while (i < L.length && L[i].trim()) route.push(L[i++].trim());
        while (i < L.length && !L[i].trim()) i++;
        const title = [];
        while (i < L.length && L[i].trim()) title.push(L[i++].trim());
        while (i < L.length && !L[i].trim()) i++;
        const cm = /^\s*(-?\d+)[\s,]+(\d+)/.exec(L[i] || '');
        if (!cm) throw new Error('No charge / multiplicity line found');
        i++;
        const atoms = [];
        for (; i < L.length && L[i].trim(); i++) {
            const t = L[i].trim().split(/[\s,]+/);
            if (t.length < 4) throw new Error('Z-matrix input is not supported: use Cartesian coordinates');
            let k = 1;
            if (t.length >= 5 && /^-?\d+$/.test(t[1]) && Number.isFinite(parseFloat(t[4])) && t.length === 5) k = 2;   // freeze flag column
            const x = parseFloat(t[k]), y = parseFloat(t[k + 1]), z = parseFloat(t[k + 2]);
            if (![x, y, z].every(Number.isFinite)) throw new Error('Z-matrix or variables are not supported: use Cartesian coordinates');
            atoms.push({ el: elementOf(t[0]), x, y, z });
        }
        return { type: '3d', atoms: check(atoms), bonds: null, title: title.join(' '), charge: parseInt(cm[1], 10), mult: parseInt(cm[2], 10) };
    }

    function parseOrcaInput(text) {
        const L = lines(text);
        let i = L.findIndex(l => /^\s*\*\s*(xyz|int|gzmt)\b/i.test(l));
        if (i < 0) { if (L.some(l => /^\s*\*\s*xyzfile/i.test(l))) throw new Error('The input points to an external .xyz file; open that file instead'); throw new Error('No "* xyz charge mult" block found'); }
        if (/\*\s*(int|gzmt)/i.test(L[i])) throw new Error('Internal-coordinate input is not supported: use Cartesian coordinates');
        const hm = /^\s*\*\s*xyz\s+(-?\d+)\s+(\d+)/i.exec(L[i]);
        if (!hm) throw new Error('Cannot read charge / multiplicity from the "* xyz" line');
        const atoms = [];
        for (i++; i < L.length && !/^\s*\*/.test(L[i]); i++) {
            const t = L[i].trim().split(/\s+/);
            if (t.length < 4) continue;
            const x = parseFloat(t[1]), y = parseFloat(t[2]), z = parseFloat(t[3]);
            if (![x, y, z].every(Number.isFinite)) continue;
            atoms.push({ el: elementOf(t[0]), x, y, z });
        }
        return { type: '3d', atoms: check(atoms), bonds: null, title: '', charge: parseInt(hm[1], 10), mult: parseInt(hm[2], 10) };
    }

    function parseGaussianLog(text) {
        const L = lines(text);
        let last = -1, kind = '';
        for (let i = 0; i < L.length; i++) {
            if (/^\s+Standard orientation:/.test(L[i])) { last = i; kind = 'std'; }
            else if (/^\s+Input orientation:/.test(L[i]) && kind !== 'std') { last = i; kind = 'in'; }
        }
        // prefer the last Standard orientation; if only Input orientation exists use its last block
        if (kind === 'in') { for (let i = 0; i < L.length; i++) if (/^\s+Input orientation:/.test(L[i])) last = i; }
        if (last < 0) throw new Error('No geometry (Standard / Input orientation) found in this log');
        const atoms = [];
        for (let i = last + 5; i < L.length && !/^\s*-{10,}/.test(L[i]); i++) {
            const t = L[i].trim().split(/\s+/);
            if (t.length < 6) break;
            const z = parseInt(t[1], 10);
            if (!SYMBOLS[z] && z !== 0) throw new Error('Unknown atomic number ' + t[1]);
            if (z === 0) continue;   // dummy atoms
            atoms.push({ el: SYMBOLS[z], x: parseFloat(t[3]), y: parseFloat(t[4]), z: parseFloat(t[5]) });
        }
        const cm = text.match(/Charge\s*=\s*(-?\d+)\s+Multiplicity\s*=\s*(\d+)/);
        return { type: '3d', atoms: check(atoms), bonds: null, title: '', charge: cm ? parseInt(cm[1], 10) : 0, mult: cm ? parseInt(cm[2], 10) : 1, note: 'last geometry in the log' };
    }

    function parseOrcaOutput(text) {
        const L = lines(text);
        let last = -1;
        for (let i = 0; i < L.length; i++) if (/^CARTESIAN COORDINATES \(ANGSTROEM\)/.test(L[i])) last = i;
        if (last < 0) throw new Error('No "CARTESIAN COORDINATES (ANGSTROEM)" block found in this output');
        const atoms = [];
        for (let i = last + 2; i < L.length && L[i].trim(); i++) {
            const t = L[i].trim().split(/\s+/);
            if (t.length < 4) break;
            const x = parseFloat(t[1]), y = parseFloat(t[2]), z = parseFloat(t[3]);
            if (![x, y, z].every(Number.isFinite)) break;
            atoms.push({ el: elementOf(t[0]), x, y, z });
        }
        const ch = text.match(/Total Charge\s+Charge\s+\.\.\.\s+(-?\d+)/), mu = text.match(/Multiplicity\s+Mult\s+\.\.\.\s+(\d+)/);
        return { type: '3d', atoms: check(atoms), bonds: null, title: '', charge: ch ? parseInt(ch[1], 10) : 0, mult: mu ? parseInt(mu[1], 10) : 1, note: 'last geometry in the output' };
    }

    function parseSMILESText(text) {
        const l = text.replace(/\r/g, '').split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'))[0] || '';
        const tok = l.split(/\s+/)[0];
        if (!tok || !/^[A-Za-z0-9@+\-\[\]\(\)=#$:\/\\.%*]+$/.test(tok)) throw new Error('No SMILES found');
        try { C.parseSMILES(tok); } catch (e) { throw new Error('Not a valid SMILES string: ' + e.message); }
        return { type: 'smiles', text: tok, title: l.split(/\s+/).slice(1).join(' ') };
    }

    /** Reads any supported structure file. Throws a readable Error when it cannot. */
    function parseAny(name, text) {
        if (/\u0000/.test(text.slice(0, 2000))) throw new Error('This looks like a binary file, not a text structure file');
        const ext = (String(name).split('.').pop() || '').toLowerCase();
        const base = String(name).replace(/\.[^.]+$/, '');
        const t = text.replace(/^﻿/, '');
        const is = {
            mol: /V2000/.test(t) || /V3000/.test(t),
            mol2: /@<TRIPOS>ATOM/i.test(t),
            pdb: /^(ATOM  |HETATM)/m.test(t),
            glog: /Standard orientation:|Input orientation:/.test(t) && /Gaussian/i.test(t),
            oout: /CARTESIAN COORDINATES \(ANGSTROEM\)/.test(t),
            gin: /^\s*#/m.test(t) && /^\s*-?\d+\s+\d+\s*$/m.test(t),
            oin: /^\s*\*\s*xyz/im.test(t)
        };
        let res;
        const byExt = { mol: 'mol', sdf: 'mol', sd: 'mol', mol2: 'mol2', pdb: 'pdb', ent: 'pdb', gjf: 'gin', com: 'gin', gau: 'gin', inp: 'oin', orca: 'oin', log: 'glog', out: 'oout', smi: 'smi', smiles: 'smi', xyz: 'xyz' };
        let kind = byExt[ext];
        // the extension is only a hint: trust the content when it clearly says something else
        if (kind === 'glog' && !is.glog && is.oout) kind = 'oout';
        if (kind === 'oout' && !is.oout && is.glog) kind = 'glog';
        if (kind === 'oin' && !is.oin && is.gin) kind = 'gin';
        if (kind === 'gin' && !is.gin && is.oin) kind = 'oin';
        if (!kind || (kind === 'xyz' && (is.mol || is.mol2 || is.glog || is.oout || is.pdb || is.oin || is.gin))) kind = is.mol ? 'mol' : is.mol2 ? 'mol2' : is.glog ? 'glog' : is.oout ? 'oout' : is.pdb ? 'pdb' : is.oin ? 'oin' : is.gin ? 'gin' : 'xyz';
        if (kind === 'xyz' || kind === 'smi' || kind === 'mol') { /* handled below, may fall back */ }
        if (kind === 'mol') {
            if (/V3000/.test(t) && !/V2000/.test(t)) throw new Error('V3000 molfiles are not supported; save as V2000');
            const m = C.parseMol(t);
            const nStruct = (t.match(/^\$\$\$\$/gm) || []).length;
            if (m.atoms.length > MAXATOMS) throw new Error(`Too many atoms (${m.atoms.length}; limit ${MAXATOMS})`);
            if (m.hasZ) res = { type: '3d', atoms: check(m.atoms), bonds: m.bonds.map(b => ({ a: b.a, b: b.b, order: b.order })), title: m.title || base };
            else res = { type: '2d', mol: m, title: m.title || base };
            if (nStruct > 1) res.note = `file holds ${nStruct} structures; loaded the first`;
        } else if (kind === 'mol2') res = parseMol2(t);
        else if (kind === 'pdb') res = parsePDB(t);
        else if (kind === 'gin') res = parseGaussianInput(t);
        else if (kind === 'oin') res = parseOrcaInput(t);
        else if (kind === 'glog') res = parseGaussianLog(t);
        else if (kind === 'oout') res = parseOrcaOutput(t);
        else if (kind === 'smi') res = parseSMILESText(t);
        else {
            let p = null, err = null;
            try { p = C.parseXYZ(t); } catch (e) { err = e; }
            if (p && p.atoms.length) res = { type: '3d', atoms: check(p.atoms), bonds: null, title: p.title };
            else {
                try { res = parseSMILESText(t); } catch (e) { /* ignore */ }
                if (!res) throw err || new Error('Unrecognised file format. Supported: xyz, mol / sdf, mol2, pdb, Gaussian .gjf / .com / .log, ORCA .inp / .out, SMILES');
            }
        }
        if (!res.title) res.title = base;
        return res;
    }

    // ------------------------------------------------------------------ writers
    function toSDF(atoms, bonds, title) { return C.toMol(atoms, bonds, title) + '$$$$\n'; }

    function toPDB(atoms, bonds, title) {
        const L = ['REMARK   1 ' + String(title || 'LogiDFT Builder').slice(0, 60)];
        const f = (v, w, d) => v.toFixed(d).padStart(w);
        const cnt = {};
        atoms.forEach((a, i) => {
            cnt[a.el] = (cnt[a.el] || 0) + 1;
            const nm = (a.el + cnt[a.el]).slice(0, 4);
            const nmf = a.el.length === 2 ? nm.padEnd(4) : (' ' + nm).padEnd(4);
            L.push('HETATM' + String(i + 1).padStart(5) + ' ' + nmf + ' ' + 'LIG' + ' A' + '   1' + '    ' + f(a.x, 8, 3) + f(a.y, 8, 3) + f(a.z, 8, 3) + f(1, 6, 2) + f(0, 6, 2) + '          ' + a.el.toUpperCase().padStart(2) + '  ');
        });
        const adj = atoms.map(() => []);
        bonds.forEach(b => { adj[b.a].push(b.b + 1); adj[b.b].push(b.a + 1); });
        adj.forEach((nb, i) => { for (let k = 0; k < nb.length; k += 4) L.push('CONECT' + String(i + 1).padStart(5) + nb.slice(k, k + 4).map(v => String(v).padStart(5)).join('')); });
        L.push('END');
        return L.join('\n') + '\n';
    }

    function toMol2(atoms, bonds, title) {
        const f = v => v.toFixed(4).padStart(10);
        const L = ['@<TRIPOS>MOLECULE', title || 'LogiDFT Builder', `${String(atoms.length).padStart(5)}${String(bonds.length).padStart(6)}     1     0     0`, 'SMALL', 'NO_CHARGES', '', '', '@<TRIPOS>ATOM'];
        const cnt = {};
        atoms.forEach((a, i) => { cnt[a.el] = (cnt[a.el] || 0) + 1; L.push(`${String(i + 1).padStart(7)} ${(a.el + cnt[a.el]).padEnd(8)}${f(a.x)}${f(a.y)}${f(a.z)} ${a.el.padEnd(5)}     1 LIG1      0.0000`); });
        L.push('@<TRIPOS>BOND');
        bonds.forEach((b, k) => L.push(`${String(k + 1).padStart(6)}${String(b.a + 1).padStart(6)}${String(b.b + 1).padStart(6)}    ${b.order || 1}`));
        return L.join('\n') + '\n';
    }

    /** Plain (non-canonical) SMILES of a 2D sketch molecule {atoms:[{el,charge}], bonds:[{a,b,order}]}; stereo is not written. */
    function toSMILES(mol) {
        const n = mol.atoms.length;
        if (!n) return '';
        const g = C.buildGraph(mol);
        const nH = mol.atoms.map(() => 0);
        g.atoms.forEach(a => { if (!a.heavy && a.parent >= 0 && a.parent < n) nH[a.parent]++; });
        const adj = mol.atoms.map(() => []);
        mol.bonds.forEach((b, k) => { adj[b.a].push({ to: b.b, order: b.order, k }); adj[b.b].push({ to: b.a, order: b.order, k }); });
        const ORG = new Set(['B', 'C', 'N', 'O', 'P', 'S', 'F', 'Cl', 'Br', 'I']);
        const atomText = i => {
            const a = mol.atoms[i];
            if (ORG.has(a.el) && !a.charge && !a.radical) return a.el;
            const q = a.charge || 0;
            return '[' + a.el + (nH[i] ? (nH[i] > 1 ? 'H' + nH[i] : 'H') : '') + (q ? (q > 0 ? '+' : '-') + (Math.abs(q) > 1 ? Math.abs(q) : '') : '') + ']';
        };
        const sym = o => (o === 2 ? '=' : o === 3 ? '#' : '');
        const seen = new Array(n).fill(false), usedBond = new Set();
        // pass 1: DFS to find ring-closure bonds
        const closures = new Map();   // key atom -> [{partner,k,order,num}]
        const order = new Array(n).fill(-1); let cnt = 0;
        const tree = new Set();
        const visit = i => { order[i] = cnt++; adj[i].forEach(e => { if (order[e.to] < 0) { tree.add(e.k); visit(e.to); } }); };
        const starts = [];
        for (let i = 0; i < n; i++) if (order[i] < 0) { starts.push(i); visit(i); }
        const ringBonds = mol.bonds.map((b, k) => k).filter(k => !tree.has(k));
        let nextNum = 1; const free = [];
        const numOf = new Map();
        const out = [];
        const emit = (i, from) => {
            seen[i] = true;
            let s = atomText(i);
            // ring closure digits opening / closing at this atom
            adj[i].forEach(e => {
                if (!ringBonds.includes(e.k) || usedBond.has(e.k)) return;
                if (numOf.has(e.k)) { const d = numOf.get(e.k); s += sym(e.order) + (d > 9 ? '%' + d : d); usedBond.add(e.k); free.push(d); free.sort((p, q) => p - q); }
                else { const d = free.length ? free.shift() : nextNum++; numOf.set(e.k, d); s += (d > 9 ? '%' + d : d); }
            });
            const kids = adj[i].filter(e => tree.has(e.k) && e.to !== from && !seen[e.to] && order[e.to] > order[i]);
            // a ring-closure partner is reached through the tree only once
            let res = s;
            kids.forEach((e, idx) => {
                const sub = sym(e.order) + emit(e.to, i);
                res += idx < kids.length - 1 ? '(' + sub + ')' : sub;
            });
            return res;
        };
        starts.forEach(i => out.push(emit(i, -1)));
        return out.join('.');
    }

    NS.formats = { parseAny, parseMol2, parsePDB, parseGaussianInput, parseOrcaInput, parseGaussianLog, parseOrcaOutput, parseSMILESText, toSDF, toPDB, toMol2, toSMILES, SYMBOLS };
    if (typeof module !== 'undefined' && module.exports) module.exports = NS.formats;
})(typeof window !== 'undefined' ? window : globalThis);
