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

    // Functionals: [key, label, Gaussian keyword (null = not in Gaussian), ORCA keyword (null = not in ORCA), group, flags]
    // Flags: B = already contains dispersion, U = needs integral=ultrafine, C = composite method (no basis set)
    const FN_LIST = [
        ['b3lyp', 'B3LYP', 'b3lyp', 'B3LYP', 'Hybrid'], ['b3pw91', 'B3PW91', 'b3pw91', 'B3PW', 'Hybrid'],
        ['b3p86', 'B3P86', 'b3p86', null, 'Hybrid'], ['o3lyp', 'O3LYP', 'o3lyp', 'O3LYP', 'Hybrid'],
        ['b1lyp', 'B1LYP', 'b1lyp', 'B1LYP', 'Hybrid'], ['b1b95', 'B1B95', 'b1b95', null, 'Hybrid'],
        ['mpw1pw91', 'mPW1PW91', 'mpw1pw91', 'mPW1PW', 'Hybrid'], ['mpw1lyp', 'mPW1LYP', 'mpw1lyp', null, 'Hybrid'],
        ['mpw1pbe', 'mPW1PBE', 'mpw1pbe', null, 'Hybrid'], ['mpw3pbe', 'mPW3PBE', 'mpw3pbe', null, 'Hybrid'],
        ['b98', 'B98', 'b98', null, 'Hybrid'], ['b971', 'B97-1', 'b971', null, 'Hybrid'], ['b972', 'B97-2', 'b972', null, 'Hybrid'],
        ['pbe0', 'PBE0 (PBE1PBE)', 'pbe1pbe', 'PBE0', 'Hybrid'], ['pbeh1pbe', 'PBEh1PBE', 'pbeh1pbe', null, 'Hybrid'],
        ['hse06', 'HSE06 (HSEH1PBE)', 'hseh1pbe', 'HSE06', 'Hybrid'], ['ohse2pbe', 'OHSE2PBE', 'ohse2pbe', null, 'Hybrid'], ['ohse1pbe', 'OHSE1PBE', 'ohse1pbe', null, 'Hybrid'],
        ['x3lyp', 'X3LYP', 'x3lyp', 'X3LYP', 'Hybrid'], ['hissbpbe', 'HISSbPBE', 'hissbpbe', null, 'Hybrid'],
        ['bhandh', 'BHandH', 'bhandh', null, 'Hybrid'], ['bhandhlyp', 'BHandHLYP', 'bhandhlyp', 'BHandHLYP', 'Hybrid'],
        ['tpssh', 'TPSSh', 'tpssh', 'TPSSh', 'Hybrid meta-GGA'], ['thcthhyb', 'tHCTHhyb', 'thcthhyb', null, 'Hybrid meta-GGA'], ['bmk', 'BMK', 'bmk', null, 'Hybrid meta-GGA'],
        ['pw6b95', 'PW6B95', 'pw6b95', 'PW6B95', 'Hybrid meta-GGA'], ['pw6b95d3', 'PW6B95D3', 'pw6b95d3', null, 'Hybrid meta-GGA', 'B'],
        ['m05', 'M05', 'm05', null, 'Minnesota', 'U'], ['m052x', 'M05-2X', 'm052x', null, 'Minnesota', 'U'], ['m06', 'M06', 'm06', 'M06', 'Minnesota', 'U'],
        ['m062x', 'M06-2X', 'm062x', 'M062X', 'Minnesota', 'U'], ['m06hf', 'M06-HF', 'm06hf', 'M06HF', 'Minnesota', 'U'], ['m06l', 'M06-L', 'm06l', 'M06L', 'Minnesota', 'U'],
        ['m08hx', 'M08-HX', 'm08hx', null, 'Minnesota', 'U'], ['m11', 'M11', 'm11', null, 'Minnesota', 'U'], ['m11l', 'M11-L', 'm11l', null, 'Minnesota', 'U'],
        ['mn12l', 'MN12-L', 'mn12l', null, 'Minnesota', 'U'], ['mn12sx', 'MN12-SX', 'mn12sx', null, 'Minnesota', 'U'], ['mn15', 'MN15', 'mn15', 'MN15', 'Minnesota', 'U'],
        ['mn15l', 'MN15-L', 'mn15l', null, 'Minnesota', 'U'], ['n12', 'N12', 'n12', null, 'Minnesota', 'U'], ['n12sx', 'N12-SX', 'n12sx', null, 'Minnesota', 'U'],
        ['sogga11', 'SOGGA11', 'sogga11', null, 'Minnesota', 'U'], ['sogga11x', 'SOGGA11-X', 'sogga11x', null, 'Minnesota', 'U'],
        ['wb97xd', 'ωB97X-D', 'wb97xd', 'wB97X-D3', 'Range-separated', 'B'], ['wb97x', 'ωB97X', 'wb97x', 'wB97X', 'Range-separated'], ['wb97', 'ωB97', 'wb97', 'wB97', 'Range-separated'],
        ['camb3lyp', 'CAM-B3LYP', 'cam-b3lyp', 'CAM-B3LYP', 'Range-separated'], ['lcwpbe', 'LC-ωPBE', 'lc-wpbe', null, 'Range-separated'],
        ['lcwhpbe', 'LC-ωHPBE', 'lc-whpbe', null, 'Range-separated'], ['lcblyp', 'LC-BLYP', 'lc-blyp', 'LC-BLYP', 'Range-separated'], ['apfd', 'APFD', 'apfd', null, 'Range-separated', 'B'],
        ['b2plyp', 'B2PLYP (double hybrid)', 'b2plyp', 'B2PLYP', 'Double hybrid'], ['b2plypd3', 'B2PLYPD3', 'b2plypd3', null, 'Double hybrid', 'B'],
        ['mpw2plyp', 'mPW2PLYP', 'mpw2plyp', 'mPW2PLYP', 'Double hybrid'], ['mpw2plypd', 'mPW2PLYPD', 'mpw2plypd', null, 'Double hybrid', 'B'],
        ['blyp', 'BLYP', 'blyp', 'BLYP', 'Pure GGA'], ['bp86', 'BP86', 'bp86', 'BP86', 'Pure GGA'], ['bpbe', 'BPBE', 'bpbe', null, 'Pure GGA'],
        ['pbepbe', 'PBE (PBEPBE)', 'pbepbe', 'PBE', 'Pure GGA'], ['bpw91', 'BPW91', 'pw91pw91', 'PW91', 'Pure GGA'], ['ohcth', 'HCTH/407', 'hcth407', 'HCTH407', 'Pure GGA'],
        ['hcth', 'HCTH', 'hcth', null, 'Pure GGA'], ['hcth93', 'HCTH93', 'hcth93', null, 'Pure GGA'], ['hcth147', 'HCTH147', 'hcth147', null, 'Pure GGA'],
        ['b97d', 'B97D', 'b97d', null, 'Pure GGA', 'B'], ['b97d3', 'B97D3', 'b97d3', 'B97-D3', 'Pure GGA', 'B'], ['g96lyp', 'G96LYP', 'g96lyp', null, 'Pure GGA'],
        ['mpwlyp', 'mPWLYP', 'mpwlyp', null, 'Pure GGA'], ['mpwpw91', 'mPWPW91', 'mpwpw91', null, 'Pure GGA'], ['vsxc', 'VSXC', 'vsxc', null, 'Pure meta-GGA'],
        ['tpsstpss', 'TPSS', 'tpsstpss', 'TPSS', 'Pure meta-GGA'], ['revtpss', 'revTPSS', 'revtpssrevtpss', 'revTPSS', 'Pure meta-GGA'], ['thcth', 'tHCTH', 'thcth', null, 'Pure meta-GGA'],
        ['bb95', 'BB95', 'bb95', null, 'Pure meta-GGA'], ['pkzb', 'PKZB', 'pkzb', null, 'Pure meta-GGA'],
        ['svwn', 'SVWN (LSDA)', 'svwn', null, 'LDA'], ['svwn5', 'SVWN5', 'svwn5', null, 'LDA'],
        ['mp2', 'MP2', 'mp2', 'MP2', 'Wavefunction'], ['hf', 'HF', 'hf', 'HF', 'Wavefunction'],
        ['r2scan3c', 'r2SCAN-3c (ORCA only)', null, 'r2SCAN-3c', 'Composite', 'BC']
    ];
    const FUNCTIONALS = {};
    FN_LIST.forEach(([k, label, g, o, group, fl]) => {
        fl = fl || '';
        const e = { label, g, o, group, disp: fl.includes('B') ? 'builtin' : (g === 'mp2' || g === 'hf' ? 'none' : 'bj') };
        if (fl.includes('U')) e.ultrafine = true;
        if (fl.includes('C')) e.composite = true;
        if (!g) e.orcaOnly = true;
        if (!o) e.gaussOnly = true;
        FUNCTIONALS[k] = e;
    });
    // Basis sets: [key, label, Gaussian name (null = not in Gaussian), ORCA name (null = not in ORCA), group, flags]; flag P = Pople (H-Kr only)
    const BS_LIST = [
        ['sto3g', 'STO-3G', 'STO-3G', 'STO-3G', 'Pople', 'P'], ['321g', '3-21G', '3-21G', '3-21G', 'Pople', 'P'],
        ['631g', '6-31G', '6-31G', '6-31G', 'Pople', 'P'], ['631gd', '6-31G(d)', '6-31G(d)', '6-31G*', 'Pople', 'P'],
        ['631gdp', '6-31G(d,p)', '6-31G(d,p)', '6-31G**', 'Pople', 'P'], ['631pgd', '6-31+G(d)', '6-31+G(d)', '6-31+G*', 'Pople', 'P'],
        ['631pgdp', '6-31+G(d,p)', '6-31+G(d,p)', '6-31+G**', 'Pople', 'P'], ['631ppgdp', '6-31++G(d,p)', '6-31++G(d,p)', '6-31++G**', 'Pople', 'P'],
        ['6311gdp', '6-311G(d,p)', '6-311G(d,p)', '6-311G**', 'Pople', 'P'], ['6311pgdp', '6-311+G(d,p)', '6-311+G(d,p)', '6-311+G**', 'Pople', 'P'],
        ['6311ppgdp', '6-311++G(d,p)', '6-311++G(d,p)', '6-311++G**', 'Pople', 'P'], ['6311ppg2d2p', '6-311++G(2d,2p)', '6-311++G(2d,2p)', '6-311++G(2d,2p)', 'Pople', 'P'],
        ['6311ppg2df2pd', '6-311++G(2df,2pd)', '6-311++G(2df,2pd)', '6-311++G(2df,2pd)', 'Pople', 'P'], ['6311ppg3df3pd', '6-311++G(3df,3pd)', '6-311++G(3df,3pd)', '6-311++G(3df,3pd)', 'Pople', 'P'],
        ['def2sv', 'def2-SV(P)', 'def2SV', 'def2-SV(P)', 'Karlsruhe def2'], ['def2svp', 'def2-SVP', 'def2SVP', 'def2-SVP', 'Karlsruhe def2'],
        ['def2svpd', 'def2-SVPD', 'def2SVPD', 'def2-SVPD', 'Karlsruhe def2'], ['def2tzvp', 'def2-TZVP', 'def2TZVP', 'def2-TZVP', 'Karlsruhe def2'],
        ['def2tzvpp', 'def2-TZVPP', 'def2TZVPP', 'def2-TZVPP', 'Karlsruhe def2'], ['def2tzvpd', 'def2-TZVPD', 'def2TZVPD', 'def2-TZVPD', 'Karlsruhe def2'],
        ['def2tzvppd', 'def2-TZVPPD', 'def2TZVPPD', 'def2-TZVPPD', 'Karlsruhe def2'], ['def2qzvp', 'def2-QZVP', 'def2QZVP', 'def2-QZVP', 'Karlsruhe def2'],
        ['def2qzvpp', 'def2-QZVPP', 'def2QZVPP', 'def2-QZVPP', 'Karlsruhe def2'], ['def2qzvpd', 'def2-QZVPD', 'def2QZVPD', 'def2-QZVPD', 'Karlsruhe def2'],
        ['def2qzvppd', 'def2-QZVPPD', 'def2QZVPPD', 'def2-QZVPPD', 'Karlsruhe def2'],
        ['madef2svp', 'ma-def2-SVP (ORCA only)', null, 'ma-def2-SVP', 'Karlsruhe def2'], ['madef2tzvp', 'ma-def2-TZVP (ORCA only)', null, 'ma-def2-TZVP', 'Karlsruhe def2'],
        ['ccpvdz', 'cc-pVDZ', 'cc-pVDZ', 'cc-pVDZ', 'Dunning'], ['ccpvtz', 'cc-pVTZ', 'cc-pVTZ', 'cc-pVTZ', 'Dunning'], ['ccpvqz', 'cc-pVQZ', 'cc-pVQZ', 'cc-pVQZ', 'Dunning'],
        ['ccpv5z', 'cc-pV5Z', 'cc-pV5Z', 'cc-pV5Z', 'Dunning'], ['augccpvdz', 'aug-cc-pVDZ', 'aug-cc-pVDZ', 'aug-cc-pVDZ', 'Dunning'],
        ['augccpvtz', 'aug-cc-pVTZ', 'aug-cc-pVTZ', 'aug-cc-pVTZ', 'Dunning'], ['augccpvqz', 'aug-cc-pVQZ', 'aug-cc-pVQZ', 'aug-cc-pVQZ', 'Dunning'],
        ['augccpv5z', 'aug-cc-pV5Z', 'aug-cc-pV5Z', 'aug-cc-pV5Z', 'Dunning'], ['ccpcvdz', 'cc-pCVDZ', 'cc-pCVDZ', 'cc-pCVDZ', 'Dunning'],
        ['ccpcvtz', 'cc-pCVTZ', 'cc-pCVTZ', 'cc-pCVTZ', 'Dunning'], ['ccpcvqz', 'cc-pCVQZ', 'cc-pCVQZ', 'cc-pCVQZ', 'Dunning'],
        ['ccpwcvtz', 'cc-pwCVTZ', 'cc-pwCVTZ', 'cc-pwCVTZ', 'Dunning'],
        ['lanl2dz', 'LANL2DZ', 'LANL2DZ', 'LANL2DZ', 'Effective core potential'], ['lanl2tz', 'LANL2TZ', 'LANL2TZ', null, 'Effective core potential'],
        ['sdd', 'SDD (Stuttgart-Dresden)', 'SDD', null, 'Effective core potential'],
        ['dgdzvp', 'DGDZVP', 'DGDZVP', null, 'Other'], ['dgdzvp2', 'DGDZVP2', 'DGDZVP2', null, 'Other'], ['dgtzvp', 'DGTZVP', 'DGTZVP', null, 'Other'],
        ['svp', 'SVP (Ahlrichs)', 'SVP', null, 'Other'], ['tzvp', 'TZVP (Ahlrichs)', 'TZVP', null, 'Other'],
        ['pc1', 'pc-1 (Jensen)', null, 'pc-1', 'Other'], ['pc2', 'pc-2 (Jensen)', null, 'pc-2', 'Other'],
        ['pcseg1', 'pcseg-1 (Jensen)', null, 'pcseg-1', 'Other'], ['pcseg2', 'pcseg-2 (Jensen)', null, 'pcseg-2', 'Other'],
        ['x2csvpall', 'x2c-SVPall (ORCA, relativistic)', null, 'x2c-SVPall', 'Other'], ['x2ctzvpall', 'x2c-TZVPall (ORCA, relativistic)', null, 'x2c-TZVPall', 'Other']
    ];
    const BASES = {};
    BS_LIST.forEach(([k, label, g, o, group, fl]) => {
        const e = { label, g, o, group };
        if ((fl || '').includes('P')) e.pople = true;
        if (!g) e.orcaOnly = true;
        if (!o) e.gaussOnly = true;
        BASES[k] = e;
    });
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

    const REFERENCES = { auto: 'Auto', r: 'Restricted (RKS / RHF)', u: 'Unrestricted (UKS / UHF)', ro: 'Restricted open-shell (RO)' };
    const DISPERSIONS = { none: 'None', d3: 'D3 (zero damping)', d3bj: 'D3BJ' };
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
        const pg = opts.program === 'gaussian';
        if (pg && (fn.orcaOnly || !fn.g)) warnings.push(`${fn.label} exists only in ORCA.`);
        if (!pg && (fn.gaussOnly || !fn.o)) warnings.push(`${fn.label} has no ORCA keyword in this tool; edit the ! line by hand.`);
        if (pg && !bs.g) warnings.push(`${bs.label} exists only in ORCA.`);
        if (!pg && !bs.o) warnings.push(`${bs.label} has no ORCA keyword in this tool; edit the ! line by hand.`);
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
            route.push(`${pre}${fn.g || fn.label}/${bs.g || bs.label}`);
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
            bang.push(fn.o || fn.label);
            if (!fn.composite) bang.push(bs.o || bs.label);
            if (ref !== 'auto') {
                const hfLike = /^(HF|MP2)$/.test(fn.o || '');
                bang.push({ r: hfLike ? 'RHF' : 'RKS', u: hfLike ? 'UHF' : 'UKS', ro: hfLike ? 'ROHF' : 'ROKS' }[ref]);
            }
            if (!fn.composite) { if (dispUsed === 'd3bj') bang.push('D3BJ'); else if (dispUsed === 'd3') bang.push('D3ZERO'); }
            if (job === 'opt' || job === 'freeze' || job === 'scan') bang.push('Opt');
            else if (job === 'optfreq') bang.push('Opt', 'Freq');
            else if (job === 'freq') bang.push('Freq');
            else if (job === 'tsopt') bang.push('OptTS', 'Freq');
            if (!fn.composite) bang.push('TightSCF');
            if (!fn.composite && !/^(HF|MP2)$/.test(fn.o || '')) bang.push('RIJCOSX', 'def2/J');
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
