/*
 * LogiDFT Builder - Gaussian and ORCA input-file writers (single points, optimisations, frequencies,
 * transition-state searches, constrained optimisations and relaxed scans).
 *
 * The syntax follows the Gaussian 16 and ORCA 5/6 manuals.  The files have been checked for structure,
 * but they have not been run through either program from here: always read the route / keyword lines once.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});
    const C = NS.chem || (typeof require !== 'undefined' ? require('./chem.js') : null);

    const FUNCTIONALS = {
        b3lyp:  { label: 'B3LYP',    g: 'b3lyp',   o: 'B3LYP',     disp: 'bj' },
        pbe0:   { label: 'PBE0',     g: 'pbe1pbe', o: 'PBE0',      disp: 'bj' },
        tpssh:  { label: 'TPSSh',    g: 'tpssh',   o: 'TPSSh',     disp: 'bj' },
        m062x:  { label: 'M06-2X',   g: 'm062x',   o: 'M062X',     disp: 'none', ultrafine: true },
        wb97xd: { label: 'ωB97X-D',  g: 'wb97xd',  o: 'wB97X-D3',  disp: 'builtin' },
        mp2:    { label: 'MP2',      g: 'mp2',     o: 'MP2',       disp: 'none' },
        hf:     { label: 'HF',       g: 'hf',      o: 'HF',        disp: 'none' },
        r2scan3c: { label: 'r2SCAN-3c (ORCA only)', o: 'r2SCAN-3c', disp: 'builtin', composite: true, orcaOnly: true }
    };
    const BASES = {
        'def2svp':   { label: 'def2-SVP',      g: 'def2SVP',     o: 'def2-SVP' },
        'def2tzvp':  { label: 'def2-TZVP',     g: 'def2TZVP',    o: 'def2-TZVP' },
        'def2qzvp':  { label: 'def2-QZVP',     g: 'def2QZVP',    o: 'def2-QZVP' },
        '631gd':     { label: '6-31G(d)',      g: '6-31G(d)',    o: '6-31G*',  pople: true },
        '631pgdp':   { label: '6-31+G(d,p)',   g: '6-31+G(d,p)', o: '6-31+G**', pople: true },
        '6311pgdp':  { label: '6-311+G(d,p)',  g: '6-311+G(d,p)', o: '6-311+G**', pople: true },
        'ccpvtz':    { label: 'cc-pVTZ',       g: 'cc-pVTZ',     o: 'cc-pVTZ' }
    };
    const JOBS = {
        sp:      'Single point',
        opt:     'Optimisation',
        optfreq: 'Optimisation + frequencies',
        freq:    'Frequencies only',
        tsopt:   'Transition-state optimisation + frequencies',
        freeze:  'Constrained optimisation (hold the selected coordinate)',
        scan:    'Relaxed scan of the selected coordinate'
    };
    // [label, Gaussian SMD/PCM name, ORCA CPCM name, ORCA SMD name]
    const SOLVENTS = {
        none:  ['Gas phase', null, null, null],
        water: ['Water', 'water', 'Water', 'water'],
        dmso:  ['DMSO', 'dimethylsulfoxide', 'DMSO', 'dimethylsulfoxide'],
        mecn:  ['Acetonitrile', 'acetonitrile', 'Acetonitrile', 'acetonitrile'],
        meoh:  ['Methanol', 'methanol', 'Methanol', 'methanol'],
        dcm:   ['Dichloromethane', 'dichloromethane', 'CH2Cl2', 'dichloromethane'],
        thf:   ['THF', 'tetrahydrofuran', 'THF', 'tetrahydrofuran'],
        tol:   ['Toluene', 'toluene', 'Toluene', 'toluene'],
        chcl3: ['Chloroform', 'chloroform', 'Chloroform', 'chloroform'],
        acetone: ['Acetone', 'acetone', 'Acetone', 'acetone'],
        dmf:   ['DMF', 'n,n-dimethylformamide', 'DMF', 'n,n-dimethylformamide']
    };

    const REFERENCES = { auto: 'Auto (program default)', r: 'Restricted (RKS / RHF)', u: 'Unrestricted (UKS / UHF)', ro: 'Restricted open-shell (ROKS / ROHF)' };
    const DISPERSIONS = { none: 'None', d3: 'D3 (zero damping) - GD3 / D3ZERO', d3bj: 'D3BJ (Becke-Johnson) - GD3BJ / D3BJ' };
    // output formats: [label, extension, program or null for structure files]
    const INPUT_FORMATS = {
        gjf: ['Gaussian input (.gjf)', 'gjf', 'gaussian'],
        com: ['Gaussian input (.com)', 'com', 'gaussian'],
        inp: ['ORCA input (.inp)', 'inp', 'orca']
    };

    const f = (v) => v.toFixed(6).padStart(12);
    const coordLines = atoms => atoms.map(a => `${a.el.padEnd(2)} ${f(a.x)} ${f(a.y)} ${f(a.z)}`);

    function coordSpec(type, at, base) {
        // base 1 for Gaussian, 0 for ORCA
        return at.map(i => i + base).join(' ');
    }

    /**
     * opts: {program, job, functional, basis, dispersion, solvent, solvModel, charge, mult, nproc, memGB, title, name,
     *        coord:{type, atoms (0-based), value (current), step, n}}
     * atoms: [{el,x,y,z}]
     */
    function buildInput(opts, atoms) {
        const warnings = [];
        const fn = FUNCTIONALS[opts.functional] || FUNCTIONALS.b3lyp;
        const bs = BASES[opts.basis] || BASES.def2svp;
        const solv = SOLVENTS[opts.solvent] || SOLVENTS.none;
        const name = (opts.name || 'molecule').replace(/[^A-Za-z0-9_.-]/g, '_');
        const nproc = Math.max(1, Math.floor(opts.nproc || 8));
        const mem = Math.max(1, Math.floor(opts.memGB || 16));
        const title = (opts.title || name).replace(/[\r\n]+/g, ' ');
        const charge = Math.round(opts.charge || 0);
        const mult = Math.max(1, Math.round(opts.mult || 1));
        const job = opts.job || 'opt';
        const ref = REFERENCES[opts.reference] ? opts.reference : 'auto';
        let disp = opts.dispersion === true ? 'd3bj' : (DISPERSIONS[opts.dispersion] ? opts.dispersion : 'none');
        let dispUsed = disp;
        if (disp !== 'none') {
            if (fn.disp === 'builtin') { dispUsed = 'none'; warnings.push(`${fn.label} already contains its own dispersion correction; no D3 keyword was added.`); }
            else if (fn.g === 'mp2') { dispUsed = 'none'; warnings.push('Empirical dispersion is not applicable to MP2; no D3 keyword was added.'); }
            else if (fn.g === 'm062x' && disp === 'd3bj') warnings.push('M06-2X is normally used with D3 (zero damping); check that D3BJ parameters exist for your program version.');
        }
        const needsCoord = job === 'scan' || job === 'freeze';
        const co = opts.coord;
        if (needsCoord && !(co && co.atoms && co.atoms.length)) warnings.push('Select a bond, angle or dihedral in the 3D view first.');
        const ne = C.electronCount(atoms, charge);
        if ((ne % 2 === 0) !== (mult % 2 === 1)) warnings.push(`Charge ${charge} and multiplicity ${mult} are inconsistent with ${ne} electrons.`);
        const heavyZ = Math.max(...atoms.map(a => C.Z(a.el)));
        if (bs.pople && heavyZ > 36) warnings.push(`${bs.label} is not defined for elements beyond Kr; choose a def2 basis set.`);
        if (opts.program === 'gaussian' && fn.orcaOnly) warnings.push(`${fn.label} exists only in ORCA.`);
        if (ref === 'r' && mult > 1) warnings.push(`A restricted reference needs a closed shell (multiplicity 1); with multiplicity ${mult} choose Unrestricted or Restricted open-shell.`);
        if (ref === 'ro' && mult === 1) warnings.push('Restricted open-shell is meant for open-shell systems; multiplicity 1 is a closed shell.');
        if (ref === 'u' && mult === 1 && !opts.brokenSym) warnings.push('Unrestricted with a singlet usually collapses to the restricted solution; tick the broken-symmetry guess (Gaussian) if you want a diradical-type solution.');
        if (opts.brokenSym && opts.program === 'orca') warnings.push('Broken-symmetry starting guesses are not written for ORCA; add %scf FlipSpin / BrokenSym by hand.');
        if (job === 'tsopt') warnings.push('A TS search needs a starting geometry close to the saddle point; scan the reaction coordinate first.');
        if (job === 'scan' && co && (co.step === 0 || !co.n)) warnings.push('Give a non-zero step and number of steps for the scan.');

        let text;
        if (opts.program === 'orca') text = orcaText();
        else text = gaussianText();
        const ext = String(opts.ext || (opts.program === 'orca' ? 'inp' : 'gjf')).replace(/^\./, '').replace(/[^A-Za-z0-9]/g, '') || 'txt';
        return { text, filename: name + '.' + ext, warnings };

        function gaussianText() {
            const lines = [];
            lines.push(`%nprocshared=${nproc}`, `%mem=${mem}GB`, `%chk=${name}.chk`);
            const route = ['#p'];
            const pre = { auto: '', r: 'r', u: 'u', ro: 'ro' }[ref];
            route.push(`${pre}${fn.g || 'b3lyp'}/${bs.g}`);
            const kw = [];
            if (job === 'opt') kw.push('opt');
            else if (job === 'optfreq') kw.push('opt', 'freq');
            else if (job === 'freq') kw.push('freq');
            else if (job === 'tsopt') kw.push('opt=(ts,calcfc,noeigentest)', 'freq');
            else if (job === 'freeze' || job === 'scan') kw.push('opt=modredundant');
            if (/freq|opt/.test(job) || job === 'freeze' || job === 'scan') { if (fn.ultrafine) kw.push('integral=ultrafine'); }
            if (dispUsed === 'd3bj') kw.push('empiricaldispersion=gd3bj');
            else if (dispUsed === 'd3') kw.push('empiricaldispersion=gd3');
            if (opts.brokenSym && ref === 'u' && mult === 1) kw.push('guess=mix');
            if (solv[1]) kw.push(`scrf=(${opts.solvModel === 'cpcm' ? 'cpcm' : 'smd'},solvent=${solv[1]})`);
            if (!kw.length) kw.push('');
            route.push(kw.filter(Boolean).join(' '));
            lines.push(route.filter(Boolean).join(' '), '', title, '', `${charge} ${mult}`);
            lines.push(...coordLines(atoms));
            if (needsCoord && co && co.atoms && co.atoms.length) {
                lines.push('');
                const code = { bond: 'B', angle: 'A', dihedral: 'D' }[co.type];
                const idx = coordSpec(co.type, co.atoms, 1);
                if (job === 'freeze') lines.push(`${code} ${idx} F`);
                else lines.push(`${code} ${idx} S ${co.n} ${co.step}`);
            }
            lines.push('', '');
            return lines.join('\n');
        }

        function orcaText() {
            const lines = [];
            const bang = ['!'];
            bang.push(fn.o);
            if (!fn.composite) bang.push(bs.o);
            if (ref !== 'auto') {
                const hfLike = /^(HF|MP2)$/.test(fn.o);
                bang.push({ r: hfLike ? 'RHF' : 'RKS', u: hfLike ? 'UHF' : 'UKS', ro: hfLike ? 'ROHF' : 'ROKS' }[ref]);
            }
            if (!fn.composite) { if (dispUsed === 'd3bj') bang.push('D3BJ'); else if (dispUsed === 'd3') bang.push('D3ZERO'); }
            if (job === 'opt' || job === 'freeze' || job === 'scan') bang.push('Opt');
            else if (job === 'optfreq') bang.push('Opt', 'Freq');
            else if (job === 'freq') bang.push('Freq');
            else if (job === 'tsopt') bang.push('OptTS', 'Freq');
            if (!fn.composite) bang.push('TightSCF');
            if (!fn.composite && !/^(HF|MP2)$/.test(fn.o)) bang.push('RIJCOSX', 'def2/J');
            if (solv[2] && opts.solvModel === 'cpcm') bang.push(`CPCM(${solv[2]})`);
            else if (solv[3]) bang.push('CPCM');
            lines.push(bang.join(' '));
            lines.push(`%pal nprocs ${nproc} end`, `%maxcore ${Math.max(500, Math.floor(mem * 1000 / nproc))}`);
            if (solv[3] && opts.solvModel !== 'cpcm') lines.push('%cpcm', '  smd true', `  SMDsolvent "${solv[3]}"`, 'end');
            if (needsCoord && co && co.atoms && co.atoms.length) {
                const code = { bond: 'B', angle: 'A', dihedral: 'D' }[co.type];
                const idx = coordSpec(co.type, co.atoms, 0);
                lines.push('%geom');
                if (job === 'freeze') lines.push('  Constraints', `    { ${code} ${idx} ${fmtVal(co)} C }`, '  end');
                else lines.push('  Scan', `    ${code} ${idx} = ${fmtVal({ type: co.type, value: co.value })}, ${fmtVal({ type: co.type, value: co.value + co.step * co.n })}, ${co.n + 1}`, '  end');
                lines.push('end');
            }
            lines.push(`* xyz ${charge} ${mult}`);
            lines.push(...coordLines(atoms));
            lines.push('*', '');
            return lines.join('\n');
        }
        function fmtVal(c) { return c.type === 'bond' ? c.value.toFixed(4) : c.value.toFixed(2); }
    }

    NS.inputs = { FUNCTIONALS, BASES, JOBS, SOLVENTS, REFERENCES, DISPERSIONS, INPUT_FORMATS, buildInput };
    if (typeof module !== 'undefined' && module.exports) module.exports = NS.inputs;
})(typeof window !== 'undefined' ? window : globalThis);
