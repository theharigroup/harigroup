/*
 * LogiDFT 2.0 - Blender-style workspace controller.
 * Reuses the LogiDFT engine (parser, species/profile solver, format helpers, MolViewer, profile SVG);
 * this file only owns the page state and the DOM of logidft.2.0.html.
 */
(function (root) {
    'use strict';
    const NS = (root.LogiDFT = root.LogiDFT || {});
    const doc = root.document;
    const esc = NS.escapeHtml;
    const $ = (s, c) => (c || doc).querySelector(s);
    const $$ = (s, c) => Array.from((c || doc).querySelectorAll(s));

    // ------------------------------------------------------------------ state

    const KEY = 'logidft2.settings.v1';
    const DEFAULTS = {
        unit: 'kcal', energyType: 'G', refId: '', decimals: '', energyFormat: 'HF', coordFormat: 'atomic',
        showValues: true, showTypes: true, gridLines: true, showRefLine: true, lineStyle: 'solid',
        dotSize: 6.5, minColor: '', tsColor: '', showYAxis: true, showXAxis: true, overlays: true, ptab: 'species', ws: 'structures',
        style: 'ballstick', labels: 'none', hideH: false,
        sw: 320, bh: 270, tw: 480, ew: 270, oh: 0, hidden: '', theme: 'dark', vpBg: 'dark'
    };
    const PERSIST = Object.keys(DEFAULTS).filter(k => k !== 'refId');
    const PROJECT_FORMAT = 1;
    const MENU_IDS = ['file', 'edit', 'view', 'export', 'window', 'help'];

    function loadSettings() {
        const s = Object.assign({}, DEFAULTS);
        try {
            const st = JSON.parse(root.localStorage.getItem(KEY) || '{}');
            PERSIST.forEach(k => { if (st[k] !== undefined && typeof st[k] === typeof DEFAULTS[k]) s[k] = st[k]; });
        } catch (e) { /* storage unavailable */ }
        if (!NS.UNITS[s.unit]) s.unit = DEFAULTS.unit;
        if (!NS.ENERGY_TYPES[s.energyType]) s.energyType = DEFAULTS.energyType;
        if (!['files', 'structures', 'table', 'profile'].includes(s.ws)) s.ws = 'structures';
        if (s.theme !== 'light') s.theme = 'dark';
        return s;
    }

    const state = {
        logs: [], files: [], activeId: '', parents: {}, edgeStyles: {},
        settings: loadSettings(), viewer: null, tool: 'select', toastTimer: null,
        view: { style: 'ballstick', labels: 'none', hideH: false, bg: 'blender', spin: false, measure: false },
        retry: 0, projName: '', tree: { pa: true, bal: true }, dock: 'table', collapsed: {}
    };
    state.view.style = state.settings.style;
    state.view.labels = state.settings.labels;
    state.view.hideH = state.settings.hideH;

    function save() {
        try {
            const o = {};
            PERSIST.forEach(k => { o[k] = state.settings[k]; });
            root.localStorage.setItem(KEY, JSON.stringify(o));
            root.localStorage.setItem('logidft2.theme', state.settings.theme);
        } catch (e) { /* ignore */ }
    }

    const active = () => state.files.find(f => f.id === state.activeId) || null;
    // used by the Builder workspace ("From Analyse")
    NS.activeStructure = () => { const f = active(); return f ? { title: f.title || f.fileName || 'structure', atoms: f.atoms } : null; };
    const inBuilder = () => $('#app').dataset.mode === 'builder';
    const typeInfo = () => NS.ENERGY_TYPES[state.settings.energyType];
    const unitInfo = () => NS.UNITS[state.settings.unit];
    const digits = () => (state.settings.decimals === '' ? unitInfo().digits : Math.max(0, Math.min(6, Number(state.settings.decimals))));
    const siOpts = () => ({ energyFormat: state.settings.energyFormat, coordFormat: state.settings.coordFormat });
    const stamp = () => new Date().toISOString().slice(0, 10);
    const fmt = (v, d) => (v === null || v === undefined || isNaN(v) ? 'N/A' : v.toFixed(d));
    const signed = (v, d) => (v === null || v === undefined || isNaN(v) ? 'N/A' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d));
    const hexOk = c => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#000000');

    // ------------------------------------------------------------------ helpers

    function toast(msg, kind) {
        const t = $('#toast');
        t.textContent = msg;
        t.className = 'toast' + (kind === 'error' ? ' err' : kind === 'success' ? ' ok' : '');
        t.hidden = false;
        clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'error' ? 7000 : 4200);
    }

    function download(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url; a.download = name;
        doc.body.appendChild(a); a.click(); doc.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    const downloadText = (t, name, mime) => download(new Blob([t], { type: (mime || 'text/plain') + ';charset=utf-8' }), name);

    function copyText(text, msg) {
        const done = () => toast(msg, 'success');
        const fallback = () => {
            const ta = doc.createElement('textarea');
            ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
            doc.body.appendChild(ta); ta.select();
            let ok = false;
            try { ok = doc.execCommand('copy'); } catch (e) { /* ignore */ }
            doc.body.removeChild(ta);
            if (ok) done(); else toast('Copy failed. Your browser blocked clipboard access.', 'error');
        };
        if (root.navigator.clipboard && root.isSecureContext) root.navigator.clipboard.writeText(text).then(done, fallback);
        else fallback();
    }

    function readFileText(file) {
        if (file.text) return file.text();
        return new Promise((res, rej) => {
            const r = new FileReader();
            r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsText(file);
        });
    }

    // ------------------------------------------------------------------ species & profile

    function rebuildSpecies() {
        const prev = new Map(state.files.map(f => [f.key, f]));
        const order = new Map(state.files.map((f, i) => [f.key, i]));
        const fresh = NS.pairLogs(state.logs).map((pair, i) => {
            const sp = NS.makeSpecies(pair);
            sp.logIds = [pair.freq, pair.sp].filter(Boolean).map(l => l.id);
            const old = prev.get(sp.key);
            if (old) { sp.title = old.title; sp.role = old.role; sp.stageLabel = old.stageLabel; }
            sp.formula = NS.hillFormula(sp.atoms);
            sp._ord = order.has(sp.key) ? order.get(sp.key) : 1e6 + i;
            return sp;
        });
        fresh.sort((a, b) => a._ord - b._ord);
        state.files = fresh;
        if (!state.files.some(f => f.id === state.activeId)) {
            const first = state.files.find(f => f.role !== 'balance') || state.files[0];
            state.activeId = first ? first.id : '';
        }
    }

    function currentProfile() {
        return NS.buildProfile(state.files, typeInfo().key, state.settings.refId);
    }

    function stageGraph(profile) {
        const plotted = profile.stages.filter(st => st.status === 'ok' && st.rel !== null);
        const keys = new Set(plotted.map(st => st.key));
        const parents = {};
        plotted.forEach((st, i) => {
            const own = state.parents[st.key];
            parents[st.key] = own !== undefined ? own.filter(k => keys.has(k) && k !== st.key) : (i > 0 ? [plotted[i - 1].key] : []);
        });
        return { plotted, parents };
    }

    function profileSVG(profile, palette, height, width) {
        const s = state.settings;
        const graph = stageGraph(profile);
        const f = unitInfo().factor;
        const items = profile.stages.map(st => ({
            key: st.key, label: st.label, isTS: st.isTS,
            value: st.status === 'ok' && st.rel !== null ? st.rel * f : null,
            name: s.showTypes ? st.label : '',
            parents: graph.parents[st.key]
        }));
        return NS.buildProfileSVG(items, {
            palette, unit: unitInfo().label, symbol: typeInfo().symbol, digits: digits(),
            showValues: s.showValues, gridLines: s.gridLines, lineStyle: s.lineStyle, showRefLine: s.showRefLine,
            showYAxis: s.showYAxis !== false, showXAxis: s.showXAxis !== false, dotSize: Number(s.dotSize) || 6.5, minColor: s.minColor || (palette === 'dark' ? '#2dd4bf' : ''), tsColor: s.tsColor || (palette === 'dark' ? '#fb923c' : ''),
            edgeStyles: state.edgeStyles, height: height, width: width
        });
    }

    // ------------------------------------------------------------------ rendering

    function renderAll() {
        renderChrome();
        renderOutliner();
        renderProps();
        renderBottom();
        renderFiles();
        showActive();
    }

    function renderChrome() {
        const n = state.files.length;
        $('#projPill').textContent = n ? `${n} structure${n === 1 ? '' : 's'} loaded` : 'No project';
        $('#vpEmpty').hidden = n > 0;
        const has = n > 0;
        $$('#toolbar [data-tool]').forEach(b => { b.disabled = !has; });
    }

    const sub = t => String(t || '').replace(/\d/g, d => '₀₁₂₃₄₅₆₇₈₉'[d]);

    function pathEdges(profile) {
        const g = stageGraph(profile), edges = [];
        g.plotted.forEach(st => (g.parents[st.key] || []).forEach(k => { const from = g.plotted.find(x => x.key === k); if (from) edges.push({ from, to: st, d: st.rel - from.rel }); }));
        return edges;
    }

    function renderOutliner() {
        const profile = currentProfile();
        const f = unitInfo().factor, d = digits();
        const box = $('#outliner');
        const stageOfSp = sp => NS.stageOf(profile, sp);
        const row = sp => {
            const st = sp.role === 'balance' ? null : stageOfSp(sp);
            const ok = st && st.status === 'ok' && st.rel !== null;
            const val = sp.role === 'balance' ? 'balancing' : ok ? signed(st.rel * f, d) : 'N/A';
            const label = sp.role === 'balance' ? sp.title : (st ? st.label : sp.title);
            const cls = ['row'];
            if (sp.id === state.activeId) cls.push('sel');
            if (sp.warnings.length) cls.push('warn');
            const dot = sp.role === 'balance' ? 'bal' : (!ok ? 'bad' : sp.imaginaryFreqCount > 0 ? 'ts' : '');
            return `<div class="${cls.join(' ')}" draggable="true" role="treeitem" aria-selected="${sp.id === state.activeId}" data-id="${esc(sp.id)}" title="${esc(sp.fileName)}">
                <span class="dot ${dot}"></span><span class="nm">${esc(label)}</span><em>${esc(val)}</em><button type="button" class="x" data-rm="${esc(sp.id)}" aria-label="Remove ${esc(sp.title)}">×</button></div>`;
        };
        const node = (id, ic, label, count, body) => `<div class="tnode${state.tree[id] ? ' closed' : ''}"><div class="coll" data-tg="${id}"><i>▾</i><span class="ti ${ic}"></span><span class="nm">${label}</span><em>${count}</em></div><div class="tkids">${body}</div></div>`;
        const q = (state.filter || '').trim().toLowerCase();
        const shown = q ? state.files.filter(sp => [sp.title, sp.fileName, sp.stageLabel].some(t => String(t || '').toLowerCase().includes(q))) : state.files;
        const h = state.files.length ? (shown.length ? shown.map(row).join('') : '<p class="empty-note">No structure matches the filter.</p>') : '<p class="empty-note">No structures yet. Drop log files onto the window.</p>';
        box.innerHTML = h;
        $('#outCount').textContent = '';
    }

    function group(title, body, id) {
        const closed = state.collapsed && state.collapsed[id];
        return `<div class="grp${closed ? ' closed' : ''}" data-grp="${id}"><h4>${title}</h4><div class="gb">${body}</div></div>`;
    }
    const opt = (v, label, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(label)}</option>`;
    const chk = (k, label, on) => `<label class="chk"><input type="checkbox" data-set="${k}"${on ? ' checked' : ''}>${label}</label>`;

    const isDark = () => doc.documentElement.getAttribute('data-theme') !== 'light';

    function syncRibbon() {
        const st = state.settings;
        const set = (id, html) => { const el = $(id); if (el && el.innerHTML !== html) el.innerHTML = html; return el; };
        set('#rbUnit', Object.keys(NS.UNITS).map(k => opt(k, NS.UNITS[k].label, st.unit)).join(''));
        const prof = currentProfile(), stages = prof.stages || [], refKey = (prof.ref || {}).key || '';
        const rr = set('#rbRef', stages.length ? stages.map(x => opt(x.key, x.label, refKey)).join('') : '<option>—</option>');
        if (rr) rr.disabled = !stages.length;
        set('#rbType', Object.keys(NS.ENERGY_TYPES).map(k => opt(k, NS.ENERGY_TYPES[k].label, st.energyType)).join(''));
        set('#rbSIe', opt('HF', 'E(HF) = …', st.energyFormat) + opt('E_DFT', 'E(DFT) = …', st.energyFormat) + opt('PLAIN', 'Plain', st.energyFormat));
        set('#rbSIc', opt('atomic', 'Atomic number (6)', st.coordFormat) + opt('symbol', 'Symbol (C)', st.coordFormat));
        const rd = $('#rbDec'); if (rd && doc.activeElement !== rd) { rd.value = st.decimals; rd.placeholder = 'auto (' + unitInfo().digits + ')'; }
        const ck = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
        ck('#rbY', st.showYAxis !== false); ck('#rbX', st.showXAxis !== false); ck('#rbGrid', st.gridLines); ck('#rbVals', st.showValues); ck('#rbNames', st.showTypes); ck('#rbRefLine', st.showRefLine);
        const ln = $('#rbLine'); if (ln) ln.value = st.lineStyle;
        const sz = $('#rbSize'); if (sz && doc.activeElement !== sz) sz.value = st.dotSize;
        const mc = $('#rbMin'), tc = $('#rbTs');
        if (mc && doc.activeElement !== mc) mc.value = hexOk(st.minColor || (isDark() ? '#2dd4bf' : '#1d4ed8'));
        if (tc && doc.activeElement !== tc) tc.value = hexOk(st.tsColor || (isDark() ? '#fb923c' : '#b45309'));
    }

    const isec = (title, body) => `<section class="isec"><h4>${title}</h4>${body}</section>`;
    const irow = (k, v, cls) => `<div class="ir"><span>${k}</span><div class="iv${cls ? ' ' + cls : ''}">${v}</div></div>`;
    const sw = (k, label, on) => `<label class="ir sw"><span>${label}</span><input type="checkbox" data-set="${k}"${on ? ' checked' : ''}><i></i></label>`;
    const CORR = { G: 'thermalGibbsCorr', H: 'thermalEnthalpyCorr', E0: 'zpeCorr' };
    const electrons = sp => { const z = sp.atoms.reduce((a, x) => a + (x.atomicNum || 0), 0); return sp.charge === null ? z : z - sp.charge; };
    function levelOf(sp) {
        const r = String(sp.route || '').trim();
        if (!r) return '';
        const toks = r.split(/\s+/);
        if (sp.program === 'Gaussian') { const t = toks.find(x => x.includes('/') && !/^(opt|freq|scrf|empiricaldispersion|geom|guess)/i.test(x)); return t ? t.replace(/\s+/g, '') : ''; }
        const skip = /^(opt|freq|sp|ts|numfreq|anfreq|tightscf|verytightscf|normalprint|miniprint|nopop|keepdens|rijcosx|d3bj|d3zero|defgrid\d|printbasis|moread|noautostart)$/i;
        const t = toks.filter(x => !skip.test(x));
        return t.length >= 2 ? t[0] + '/' + t[1] : (t[0] || '');
    }

    function renderParents() {
        const box = $('#vpParents'); if (!box) return;
        const sp = active();
        const profile = currentProfile();
        const st = sp && sp.role !== 'balance' ? NS.stageOf(profile, sp) : null;
        if (!st || st.status !== 'ok' || st.rel === null) { box.hidden = true; box.innerHTML = ''; return; }
        const graph = stageGraph(profile);
        const par = graph.parents[st.key] || [];
        const label = k => { const x = graph.plotted.find(q => q.key === k); return x ? x.label : k; };
        const others = graph.plotted.filter(q => q.key !== st.key && !par.includes(q.key));
        box.hidden = false;
        box.innerHTML = `<span class="cf-l">Comes from</span>`
            + (par.map(k => `<span class="pchip"><i class="dot"></i>${esc(label(k))}<button type="button" data-pr-rm="${esc(st.key)}|${esc(k)}" aria-label="Remove ${esc(label(k))}">×</button></span>`).join('') || '<span class="muted">start</span>')
            + (others.length ? `<span class="addwrap">+ Add<select class="addsel" data-pr-add="${esc(st.key)}" aria-label="Add a species this one comes from"><option value=""></option>${others.map(q => opt(q.key, q.label, '')).join('')}</select></span>` : '');
    }

    function renderPathPanel(profile) {
        const box = $('#pathList'); if (!box) return;
        const g = stageGraph(profile);
        if (!g.plotted.length) { box.innerHTML = '<p class="files-empty">Load logs to set the pathway.</p>'; return; }
        const label = k => { const x = g.plotted.find(q => q.key === k); return x ? x.label : k; };
        box.innerHTML = g.plotted.map(st => {
            const par = g.parents[st.key] || [];
            const others = g.plotted.filter(q => q.key !== st.key && !par.includes(q.key));
            return `<div class="prow"><div class="pn"><i class="dot${st.isTS ? ' ts' : ''}"></i>${esc(st.label)}</div><div class="pc"><span class="cf-l">from</span>`
                + (par.map(k => `<span class="pchip"><i class="dot"></i>${esc(label(k))}<button type="button" data-pr-rm="${esc(st.key)}|${esc(k)}" aria-label="Remove ${esc(label(k))}">×</button></span>`).join('') || '<span class="muted">start</span>')
                + (others.length ? `<span class="addwrap">+ Add<select class="addsel" data-pr-add="${esc(st.key)}" aria-label="Add a species ${esc(st.label)} comes from"><option value=""></option>${others.map(q => opt(q.key, q.label, '')).join('')}</select></span>` : '')
                + '</div></div>';
        }).join('');
    }

    function renderEdgeList() {
        const box = $('#edgeList'); if (!box) return;
        const edges = state.edges || [];
        const sig = edges.map(e => e.id).join('|') + '#' + state.settings.lineStyle;
        if (sig === state.edgeSig && box.innerHTML) return;
        state.edgeSig = sig;
        const sty = ['solid', 'dashed', 'dotted'];
        box.innerHTML = edges.map(e => {
            const st = state.edgeStyles[e.id] || {};
            return `<div class="erow" data-edge="${esc(e.id)}"><span class="en">${esc(e.label)}${e.main ? ' <em>(main)</em>' : ''}</span>
                <input type="color" data-ps-edge="color" value="${hexOk(st.color || e.defColor)}" aria-label="Line colour">
                <input type="number" data-ps-edge="width" min="0.5" max="8" step="0.5" value="${st.width || 2.2}" aria-label="Line width">
                <select data-ps-edge="style" aria-label="Line style">${sty.map(v => opt(v, v[0].toUpperCase() + v.slice(1), st.style || state.settings.lineStyle)).join('')}</select></div>`;
        }).join('') || '<p class="files-empty">No lines yet.</p>';
    }

    function renderProps() {
        syncRibbon();
        renderParents();
        const s = state.settings;
        const sp = active();
        $('#propFor').textContent = '';
        const type = typeInfo(), sym = type.symbol.replace(/^Δ/, '');
        const profile = currentProfile();
        let h = '';
        if (!sp) h += isec('Structure', '<p class="empty-note">Select a structure in the Project Explorer.</p>');
        else {
            const st = sp.role === 'balance' ? null : NS.stageOf(profile, sp);
            const f = unitInfo().factor, d = digits();
            const ok = st && st.status === 'ok' && st.rel !== null;
            h += isec('Structure', `
                <div class="ir"><span>Name</span><input class="fld" id="fName" value="${esc(sp.title)}" maxlength="60" aria-label="Structure name"></div>
                <div class="ir"><span>Role</span><select class="fld" data-set="role">${opt('stage', 'Profile Stage', sp.role === 'balance' ? 'balance' : 'stage')}${opt('balance', 'Balancing species', sp.role === 'balance' ? 'balance' : 'stage')}</select></div>
                <div class="ir"><span>Stage</span><input class="fld" id="fStage" value="${esc(sp.stageLabel || '')}" placeholder="${esc(sp.title)}" maxlength="60" aria-label="Stage name"></div>
                ${irow('Files', esc(sp.fileName), 'mono sm')}`);
            const nim = sp.imaginaryFreqs.length;
            const corrKey = CORR[s.energyType];
            const num = v => (v === null || v === undefined ? 'N/A' : Number(v).toFixed(6));
            const eLbl = s.energyFormat === 'E_DFT' ? 'E(sp) DFT' : 'E(sp) HF';
            h += isec('Properties', `
                ${irow('Type', nim ? `Transition state · ${nim} imag.` : (sp.role === 'balance' ? 'Balancing species' : 'Minimum'), nim ? 'ts' : '')}
                ${irow('Composition', `${esc(sub(sp.formula || ''))} · ${electrons(sp)} e⁻ · charge ${sp.charge === null ? '?' : sp.charge}, mult. ${sp.multiplicity === null ? '?' : sp.multiplicity}`)}
                ${irow('Program', esc(sp.program))}
                ${irow(eLbl, num(sp.elecEnergy), 'mono')}
                ${corrKey ? irow(sym + ' corr.', num(sp[corrKey]), 'mono') : ''}
                ${irow(sym + ' (Hartree)', num(sp[type.key]), 'mono')}
                ${sp.role === 'balance' ? '' : irow(`${type.symbol} vs ${profile.ref ? esc(profile.ref.label) : 'ref'}`, ok ? `${signed(st.rel * f, d)} ${esc(unitInfo().label)}` : 'N/A', 'mono gold')}`);
            if (sp.warnings.length) h += `<div class="warnbox">${sp.warnings.map(esc).join('<br>')}</div>`;
            if (st && ok) {
                const graph = stageGraph(profile);
                const par = graph.parents[st.key] || [];
                const label = k => { const x = graph.plotted.find(q => q.key === k); return x ? x.label : k; };
                const others = graph.plotted.filter(q => q.key !== st.key && !par.includes(q.key));
                h += isec('Comes from', `<div class="chips">${par.map(k => `<span class="pchip"><i class="dot"></i>${esc(label(k))}<button type="button" data-pr-rm="${esc(st.key)}|${esc(k)}" aria-label="Remove">×</button></span>`).join('') || '<span class="muted">start of pathway</span>'}
                    ${others.length ? `<span class="addwrap">+ Add<select class="addsel" data-pr-add="${esc(st.key)}" aria-label="Add parent"><option value=""></option>${others.map(q => opt(q.key, q.label, '')).join('')}</select></span>` : ''}</div>`);
            }
        }
        h += isec('Appearance · Profile', `
            ${sw('showTypes', 'Names at points', s.showTypes)}
            ${sw('showValues', 'Show values', s.showValues)}
            ${sw('showRefLine', 'Reference line', s.showRefLine)}
            <div class="ir"><span>Ball size</span><input class="fld rng" type="range" min="3" max="14" step="0.5" data-set="dotSize" value="${esc(s.dotSize)}"></div>
            <div class="ir"><span>Minima / TS colour</span><span class="cols"><input type="color" data-set="minColor" value="${hexOk(s.minColor || (isDark() ? '#2dd4bf' : '#1d4ed8'))}" aria-label="Minima colour"><input type="color" data-set="tsColor" value="${hexOk(s.tsColor || (isDark() ? '#fb923c' : '#b45309'))}" aria-label="Transition state colour"></span></div>
            <div class="ir"><span>Path line style</span><select class="fld" data-set="lineStyle">${opt('solid', 'Solid', s.lineStyle)}${opt('dashed', 'Dashed', s.lineStyle)}${opt('dotted', 'Dotted', s.lineStyle)}</select></div>`);
        $('#propBody').innerHTML = h;
    }

    let profTimer = 0;
    function renderBottom() {
        const profile = currentProfile();
        const f = unitInfo().factor, d = digits(), type = typeInfo();
        const has = state.files.length > 0;

        // --- energy profile
        const body = $('#profBody');
        if (!has) state.edges = [];
        if (!has) {
            body.innerHTML = '<p class="none">Load frequency + single-point logs to see the energy profile.</p>';
            $('#profNote').textContent = '';
        } else {
            const h = Math.max(190, body.clientHeight - 8);
            const built = profileSVG(profile, state.settings.theme === 'light' ? 'light' : 'dark', h, Math.max(0, body.clientWidth - 8) || undefined);
            state.edges = built.edges || [];
            if (!built.svg) body.innerHTML = '<p class="none">No stage has a complete energy yet. Load each frequency log together with its single-point (sp) log.</p>';
            else {
                body.innerHTML = built.svg;
                const svg = body.querySelector('svg');
                const st = NS.stageOf(profile, active() || {});
                if (svg && st) {
                    const g = Array.from(svg.querySelectorAll('g[data-key]')).find(el => el.getAttribute('data-key') === st.key);
                    const c = g && g.querySelector('circle');
                    if (c) {
                        c.setAttribute('stroke', '#f5921e'); c.setAttribute('stroke-width', '3');
                    }
                }
            }
            $('#profNote').innerHTML = `<span class="chip">${esc(type.symbol)}, ${esc(unitInfo().label)}</span>` + (profile.ref ? `<span class="chip">Reference: ${esc(profile.ref.label)}</span>` : '');
        }

        // --- energy table
        const stageOfSp = sp => NS.stageOf(profile, sp);
        const sym = type.symbol.replace(/^Δ/, ''), corrKey = CORR[state.settings.energyType];
        const n6 = v => (v === null || v === undefined ? 'N/A' : Number(v).toFixed(6));
        const rows = state.files.map((sp, i) => {
            const st = sp.role === 'balance' ? null : stageOfSp(sp);
            const ok = st && st.status === 'ok' && st.rel !== null;
            const kind = sp.role === 'balance' ? 'bal' : sp.imaginaryFreqCount > 0 ? 'TS' : 'min';
            const rel = ok ? signed(st.rel * f, d) : (sp.role === 'balance' ? '—' : 'N/A');
            const bal = sp.role === 'balance' ? 'balancing species' : (st && st.balance && st.balance.length ? esc(NS.balanceText(st.balance)) : '—');
            return `<tr data-id="${esc(sp.id)}" draggable="true" title="Drag to reorder" class="${sp.id === state.activeId ? 's' : ''}${sp.role === 'balance' ? ' bal' : ''}">
                <td class="n">${i + 1}</td><td class="nm">${esc(st ? st.label : sp.title)}</td><td><span class="tp ${kind}">${kind}</span></td><td class="n">${sp.imaginaryFreqCount || 0}</td>
                <td class="n">${n6(sp.elecEnergy)}</td><td class="n">${corrKey ? n6(sp[corrKey]) : '—'}</td><td class="n">${n6(sp[type.key])}</td><td class="n bl">${bal}</td><td class="n dg${kind === 'TS' ? ' ts' : ''}">${rel}</td></tr>`;
        }).join('');
        $('#tblBody').innerHTML = has
            ? `<table class="tbl"><thead><tr><th class="n">#</th><th>Structure</th><th>Type</th><th class="n">Nimag</th><th class="n">E(sp) (Eh)</th><th class="n">${corrKey ? esc(sym) + ' corr.' : '—'}</th><th class="n">${esc(sym)} (Eh)</th><th class="n">Balancing</th><th class="n">${esc(type.symbol)} (${esc(unitInfo().label)})</th></tr></thead><tbody>${rows}</tbody></table>`
            : '<p class="files-empty">No data yet.</p>';
        const stat = { 'no-energy': 'missing energy (load the sp and freq logs)', 'unbalanced': 'cannot be balanced with the available balancing species', 'balance-no-energy': 'a balancing species has no energy' };
        const bsym = type.symbol.replace(/^Δ/, '');
        const brow = (profile.stages || []).map(st => {
            const ok = st.status === 'ok', isRef = profile.ref === st;
            return `<tr><td class="nm">${esc(st.label)}${st.isTS ? ' <span class="tp TS">TS</span>' : ''}${isRef ? ' <span class="tp min">ref</span>' : ''}</td><td>${st.members.map(m => esc(m.title)).join(' + ')}</td><td>${esc(NS.formulaText(st.comp))} · ${st.comp.electrons} e⁻</td><td class="n">${n6(st.raw)}</td><td>${ok ? esc(NS.balanceText(st.balance) || '—') : `<span class="wtx">${esc(stat[st.status] || '')}</span>`}</td><td class="n">${ok ? n6(st.value) : '—'}</td><td class="n dg">${ok ? signed(st.rel * f, d) : '—'}</td></tr>`;
        }).join('');
        $('#balBody').innerHTML = has && brow ? `<table class="tbl"><thead><tr><th>Stage</th><th>Species</th><th>Composition</th><th class="n">Σ ${esc(bsym)} species (Eh)</th><th>Balancing added</th><th class="n">Balanced ${esc(bsym)} (Eh)</th><th class="n">${esc(type.symbol)} (${esc(unitInfo().label)})</th></tr></thead><tbody>${brow}</tbody></table>` : '';
        $('#tblNote').textContent = has ? `${state.files.length} file${state.files.length === 1 ? '' : 's'}` : '';
        renderDock(profile);
        renderPathPanel(profile);
        renderEdgeList();
    }

    function renderPaths(profile) {
        const f = unitInfo().factor, d = digits(), edges = pathEdges(profile);
        $('#pathNote').textContent = edges.length ? `${edges.length} step${edges.length === 1 ? '' : 's'}` : '';
        $('#pathBody').innerHTML = edges.length
            ? `<table class="tbl"><thead><tr><th>From</th><th>To</th><th class="n">${esc(unitInfo().label)}</th></tr></thead><tbody>${edges.map(e => `<tr><td class="nm">${esc(e.from.label)}</td><td class="nm">${esc(e.to.label)}</td><td class="n dg">${signed(e.d * f, d)}</td></tr>`).join('')}</tbody></table>`
            : '<p class="files-empty">No pathway yet. Load logs and set each stage\'s "Comes from" in the Inspector.</p>';
    }

    function renderDock(profile) {
        const sp = active(), f = unitInfo().factor, d = digits();
        // SI text
        $('#siName').textContent = sp ? sp.title : '';
        $('#siBody').textContent = sp ? NS.singleSIText(sp, siOpts()) : 'Select a structure to see its supporting-information text.';
        // messages
        const msgs = [];
        state.files.forEach(x => x.warnings.forEach(w => msgs.push({ t: x.title, w })));
        // checks
        const files = state.files, stage = files.filter(x => x.role !== 'balance');
        const paired = files.filter(x => x.logIds && x.logIds.length === 2).length;
        const tsN = files.filter(x => x.imaginaryFreqCount > 0), badTs = tsN.filter(x => x.imaginaryFreqCount !== 1);
        const items = [];
        if (files.length) {
            items.push([paired === files.length, `${paired} / ${files.length} structures paired (freq + sp)`]);
            items.push([!badTs.length, tsN.length ? (badTs.length ? `${badTs.map(x => x.title).join(', ')}: not exactly 1 imaginary frequency` : `${tsN.length} transition state${tsN.length === 1 ? '' : 's'}, 1 imaginary freq. each`) : 'No transition states found']);
            const unresolved = (profile.stages || []).filter(st => st.status !== 'ok');
            if (unresolved.length) items.push([false, `${unresolved.length} stage${unresolved.length === 1 ? '' : 's'} without a complete energy: ${unresolved.map(st => st.label).join(', ')}`]);
            (profile.stages || []).filter(st => st.balance && st.balance.length).forEach(st => items.push([true, `${st.label} balanced: ${NS.balanceText(st.balance)}`]));
        }
        $('#checksBody').innerHTML = items.length ? items.map(i => `<li class="${i[0] ? 'ok' : 'warn'}"><i></i>${esc(i[1])}</li>`).join('') : '<li class="muted">Nothing to check yet.</li>';
        const notes = items.filter(i => !i[0]).map(i => ({ t: 'Check', w: i[1] }));
        const all = msgs.concat(notes);
        $('#msgCount').textContent = String(all.length);
        $('#msgCount').classList.toggle('zero', !all.length);
        $('#msgBody').innerHTML = all.length ? all.map(m => `<div class="mrow"><i class="dot bad"></i><b>${esc(m.t)}</b> ${esc(m.w)}</div>`).join('') : '<p class="files-empty">No messages. All files parsed cleanly.</p>';
        // status bar + viewport header
        const plotted = (profile.stages || []).filter(st => st.status === 'ok' && st.rel !== null);
        const low = plotted.length ? plotted.reduce((a, b) => (b.rel < a.rel ? b : a)) : null;
        $('#statLow').textContent = low ? `Lowest ${typeInfo().symbol}: ${low.label} (${signed(low.rel * f, d)} ${unitInfo().label})` : '';
        const wn = files.filter(x => x.warnings.length).length;
        const sw = $('#statWarn'); sw.hidden = !wn; sw.textContent = `⚠ ${wn} structure${wn === 1 ? '' : 's'} with warnings`;
        $('#statRef').textContent = profile.ref ? `Reference: ${profile.ref.label}` : '';
        $('#statUnit').textContent = unitInfo().label;
        $('#statCount').textContent = `${state.logs.length} file${state.logs.length === 1 ? '' : 's'} · ${files.length} structure${files.length === 1 ? '' : 's'}${tsN.length ? ' · ' + tsN.length + ' TS' : ''}`;
        $('#tabStructName').textContent = sp ? `${sp.title} · Structure` : 'Structure';
        $('#docTitle').textContent = `${state.projName || 'Untitled'}.logidft — LogiDFT`;
        renderPaths(profile);
    }

    function renderFiles() {
        const box = $('#filesBody');
        if (!state.logs.length) { box.innerHTML = '<p class="files-empty">No files loaded. Use File ▸ Open log files, or drop them anywhere on this window.</p>'; $('#filesNote').textContent = ''; return; }
        $('#filesNote').textContent = `${state.logs.length} log file${state.logs.length === 1 ? '' : 's'}`;
        const rows = state.logs.map(l => `<tr><td>${esc(l.fileName)}</td><td>${esc(l.program)}</td><td>${l.jobType === 'sp' ? 'single point' : 'frequency'}</td><td class="n">${l.atoms.length}</td><td class="n">${l.elecEnergy === null || l.elecEnergy === undefined ? 'N/A' : l.elecEnergy.toFixed(6)}</td><td>${l.terminatedNormally === false ? '⚠ not terminated' : 'ok'}</td><td><button type="button" class="mini" data-rmlog="${esc(l.id)}">Remove</button></td></tr>`).join('');
        box.innerHTML = `<table class="tbl"><thead><tr><th>File</th><th>Program</th><th>Job</th><th class="n">Atoms</th><th class="n">E (Eh)</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
    }

    function moveSpecies(id, targetId, after) {
        const arr = state.files, i = arr.findIndex(f => f.id === id);
        if (i < 0 || id === targetId) return;
        const m = arr.splice(i, 1)[0];
        const j = arr.findIndex(f => f.id === targetId);
        if (j < 0) { arr.splice(i, 0, m); return; }
        arr.splice(after ? j + 1 : j, 0, m);
        renderAll();
    }

    function initDrag() {
        let dragId = '';
        const rowOf = e => e.target.closest('#outliner .row[data-id], #tblBody tr[data-id]');
        const clear = () => $$('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
        doc.addEventListener('dragstart', e => { const r = rowOf(e); if (!r) return; dragId = r.dataset.id; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', dragId); } catch (x) { /* ignore */ } });
        doc.addEventListener('dragover', e => {
            if (!dragId) return;
            const r = rowOf(e); if (!r) return;
            e.preventDefault();
            const b = r.getBoundingClientRect(), after = e.clientY > b.top + b.height / 2;
            clear(); r.classList.add(after ? 'drop-after' : 'drop-before');
        });
        doc.addEventListener('drop', e => {
            if (!dragId) return;
            const r = rowOf(e); if (!r) return;
            e.preventDefault();
            const b = r.getBoundingClientRect(), after = e.clientY > b.top + b.height / 2;
            const id = dragId; dragId = ''; clear();
            moveSpecies(id, r.dataset.id, after);
        });
        doc.addEventListener('dragend', () => { dragId = ''; clear(); });
    }

    function renderSelection() { // cheap update when only the active species changes
        renderOutliner();
        renderProps();
        renderBottom();
        showActive();
    }

    // ------------------------------------------------------------------ 3D viewport

    function overlayHTML(sp) {
        if (!sp) return '';
        const E = sp.elecEnergy, G = sp.sumElecThermalG;
        let h = `<b>Perspective</b><br>(1) Collection | <span>${esc(sp.title)}</span><br><span class="mono">`;
        h += `E = ${E === null ? 'N/A' : E.toFixed(6) + ' Eh'} &nbsp;·&nbsp; G = ${G === null ? 'N/A' : G.toFixed(6) + ' Eh'}</span>`;
        if (sp.imaginaryFreqs.length) h += `<br>Imaginary frequency: <span>${(-Math.abs(sp.imaginaryFreqs[0])).toFixed(1)} cm⁻¹</span>`;
        return h;
    }

    function disposeViewer() {
        if (state.viewer) { try { state.viewer.destroy(); } catch (e) { /* ignore */ } state.viewer = null; }
        $('#mol').innerHTML = '';
        setMeasureTag('');
        const vb = $('#vibBtn');
        vb.setAttribute('aria-pressed', 'false');
    }

    function setMeasureTag(text) {
        const t = $('#measureTag');
        t.textContent = text || '';
        t.hidden = !text;
    }

    function showActive() {
        const sp = active();
        $('#ov').innerHTML = overlayHTML(sp);
        $('#ov').classList.toggle('off', !state.settings.overlays);
        $('#vibBtn').hidden = $('#vibSaveBtn').hidden = !(sp && sp.imaginaryModes && sp.imaginaryModes.length);
        syncHeader();
        vpHeader(sp);
        if (state.viewer && state.viewer.file === sp) return;
        disposeViewer();
        $('#vpMsg').hidden = true;
        if (!sp || !sp.atoms.length) return;
        if (!root.$3Dmol) {
            if (state.retry++ < 8) { setTimeout(showActive, 800); return; }
            const m = $('#vpMsg');
            m.textContent = 'The 3D library could not be loaded. Check your internet connection and reload. The energy profile and table still work.';
            m.hidden = false;
            return;
        }
        state.retry = 0;
        try {
            state.viewer = new NS.MolViewer(sp, $('#mol'), state.view, {
                onReadout: text => setMeasureTag(text),
                onVibrationChange: on => { $('#vibBtn').setAttribute('aria-pressed', String(on)); }
            });
        } catch (err) {
            console.error(err);
            const m = $('#vpMsg');
            m.textContent = 'Could not start the 3D viewer: ' + err.message;
            m.hidden = false;
        }
    }

    function vpHeader(sp) {
        $('#vpTitle').textContent = sp ? sp.title : 'Viewport';
        const t = $('#vpChipType'), c = $('#vpChipComp'), l = $('#vpChipLot');
        t.hidden = c.hidden = !sp;
        l.hidden = true;
        const eb = $('#vpEditBtn'); if (eb) eb.hidden = !sp;
        const wb = $('#vpWarnBtn'), wv = $('#vpWarn'), wl = sp ? sp.warnings : [];
        if (wb) { wb.hidden = !wl.length; wb.textContent = `⚠ ${wl.length}`; }
        if (wv) { wv.hidden = !wl.length; wv.innerHTML = wl.map(w => `<div>⚠ ${esc(w)}</div>`).join(''); }
        const bb = $('#vpBalBtn');
        if (bb) { bb.hidden = !sp; bb.setAttribute('aria-pressed', String(!!sp && sp.role === 'balance')); }
        if (!sp) return;
        t.className = 'chip' + (sp.imaginaryFreqs.length ? ' ts' : '');
        t.textContent = sp.imaginaryFreqs.length ? `Transition state · ν = −${Math.abs(sp.imaginaryFreqs[0]).toFixed(1)} cm⁻¹` : 'Minimum';
        if (sp.role === 'balance' && !sp.imaginaryFreqs.length) t.hidden = true;
        c.textContent = `${sub(sp.formula || '')} · ${electrons(sp)} e⁻`;
        const lv = levelOf(sp);
        l.textContent = lv; l.hidden = !lv;
    }

    function syncHeader() {
        const v = state.view;
        $$('#styleSeg [data-style]').forEach(b => b.classList.toggle('on', b.dataset.style === v.style));
        $('#labelsSel').value = v.labels;
        const ss = $('#styleSel'); if (ss) ss.value = v.style;
        const bs = $('#bgSel'); if (bs) bs.value = state.settings.vpBg;
        $('#measureBtn').setAttribute('aria-pressed', String(v.measure));
        $('#hideHBtn').setAttribute('aria-pressed', String(v.hideH));
        $('#overlayBtn').setAttribute('aria-pressed', String(state.settings.overlays));
        $$('#toolbar [data-tool]').forEach(b => {
            const t = b.dataset.tool;
            const on = t === 'select' ? !v.measure : t === 'measure' ? v.measure : t === 'spin' ? v.spin : t === 'hideh' ? v.hideH : t === 'labels' ? v.labels !== 'none' : t === 'vib' ? !!(state.viewer && state.viewer.vibrating) : false;
            b.classList.toggle('on', on);
        });
        const vib = $('#toolbar [data-tool=vib]');
        const sp = active();
        if (vib) vib.disabled = !(sp && sp.imaginaryModes && sp.imaginaryModes.length);
    }

    function setView(prop, value) {
        state.view[prop] = value;
        if (prop === 'style' || prop === 'labels' || prop === 'hideH') {
            state.settings[prop] = value; save();
        }
        if (state.viewer) state.viewer.set(prop, value);
        if (prop === 'measure' && !value) setMeasureTag('');
        syncHeader();
    }

    function toggleVib() {
        if (!state.viewer || !state.viewer.hasVibration()) { toast('Only transition states with an imaginary mode can be animated.', 'info'); return; }
        state.viewer.toggleVibration();
        syncHeader();
        if (state.settings.ptab === 'display') renderProps();
    }


    // ---- save the transition-state animation as GIF / MP4
    let vibBusy = false, vibBgTouched = false;
    // transparent backgrounds only exist in GIF; MP4 / WebM video cannot be see-through
    function syncVibFormat() {
        const gif = $('#vibFmt').value === 'gif', sel = $('#vibBg');
        Array.from(sel.options).forEach(o => { if (o.hasAttribute('data-gif-only')) o.disabled = !gif; });
        if (!gif && sel.selectedOptions[0] && sel.selectedOptions[0].hasAttribute('data-gif-only')) sel.value = sel.value === 'tdark' ? 'black' : 'white';
    }
    function openVibSave() {
        const sp = active();
        if (!state.viewer || !sp || !state.viewer.hasVibration()) { toast('Only transition states with an imaginary mode can be saved as an animation.', 'info'); return; }
        $('#vibInfo').textContent = `${sp.title} · imaginary mode ${sp.imaginaryModes[0].freq.toFixed(1)} cm⁻¹`;
        $('#vibMsg').textContent = ''; $('#vibProg').hidden = true; $('#vibGo').disabled = false;
        if (!vibBgTouched) $('#vibBg').value = state.settings.vpBg === 'light' ? 'white' : 'black';   // start from the viewer's own look
        syncVibFormat();
        const d = $('#vibDlg'); if (d.showModal) d.showModal();
    }
    async function recordVideo(frames, fps, cycles) {
        if (!root.MediaRecorder) throw new Error('This browser cannot record video; use GIF instead.');
        const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
        const mime = types.find(t => root.MediaRecorder.isTypeSupported && root.MediaRecorder.isTypeSupported(t));
        if (!mime) throw new Error('This browser cannot record video; use GIF instead.');
        const cv = doc.createElement('canvas'); cv.width = frames[0].width; cv.height = frames[0].height;
        const ctx = cv.getContext('2d');
        const rec = new root.MediaRecorder(cv.captureStream(fps), { mimeType: mime, videoBitsPerSecond: 8e6 });
        const chunks = []; rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
        const done = new Promise(res => { rec.onstop = res; });
        rec.start();
        const total = frames.length * cycles, step = 1000 / fps, t0 = performance.now();
        for (let i = 0; i < total; i++) {
            ctx.putImageData(new ImageData(frames[i % frames.length].data, cv.width, cv.height), 0, 0);
            const wait = t0 + (i + 1) * step - performance.now();
            await new Promise(r => setTimeout(r, Math.max(0, wait)));
        }
        rec.stop(); await done;
        return { blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: mime.indexOf('mp4') >= 0 ? 'mp4' : 'webm' };
    }
    async function saveVibration() {
        if (vibBusy) return;
        const sp = active(); if (!state.viewer || !sp) return;
        vibBusy = true;
        const fmt = $('#vibFmt').value, width = Number($('#vibSize').value), amp = Number($('#vibAmp').value), bgKey = $('#vibBg').value, fit = $('#vibFit').checked;
        const bar = $('#vibBar'), msg = $('#vibMsg');
        $('#vibGo').disabled = true; $('#vibProg').hidden = false; bar.style.width = '0%'; msg.textContent = 'Rendering frames…';
        const name = (sp.title || 'TS').replace(/[^\w.-]+/g, '_') + '_imag-mode';
        try {
            const frames = await state.viewer.captureVibration({ frames: 60, amp, width, bg: bgKey, fit, onProgress: p => { bar.style.width = Math.round(p * (fmt === 'gif' ? 70 : 100)) + '%'; } });
            if (fmt === 'gif') {
                msg.textContent = 'Encoding GIF…'; await new Promise(r => setTimeout(r, 20));
                const bytes = NS.encodeGIF(frames, { delay: 30 });
                bar.style.width = '100%';
                download(new Blob([bytes], { type: 'image/gif' }), name + '.gif');
            } else {
                msg.textContent = 'Recording video…';
                const r = await recordVideo(frames, 30, 3);
                download(r.blob, name + '.' + r.ext);
                if (r.ext !== 'mp4') toast('This browser can only write WebM video, so the file is .webm.', 'info');
            }
            const d = $('#vibDlg'); if (d.close) d.close();
            toast('Animation saved.', 'success');
        } catch (e) {
            msg.textContent = (e && e.message) || 'Could not save the animation.';
        } finally { vibBusy = false; $('#vibGo').disabled = false; }
    }

    function exportPNG() {
        if (!state.viewer) { toast('No structure to save.', 'error'); return; }
        const url = state.viewer.pngDataURL();
        const img = new Image();
        img.onload = () => {
            const c = doc.createElement('canvas');
            c.width = img.width; c.height = img.height;
            const x = c.getContext('2d');
            x.fillStyle = '#2e2e2e'; x.fillRect(0, 0, c.width, c.height);
            x.drawImage(img, 0, 0);
            c.toBlob(b => download(b, `${active().title.replace(/[^\w.-]+/g, '_')}.png`), 'image/png');
        };
        img.src = url;
    }

    // ------------------------------------------------------------------ files & projects

    async function handleFiles(list) {
        list = Array.from(list || []);
        const proj = list.find(f => /\.logidft$/i.test(f.name));
        if (proj) { await openProject(proj); list = list.filter(f => f !== proj); }
        if (!list.length) return;
        toast(`Parsing ${list.length} file${list.length > 1 ? 's' : ''}…`);
        const added = [], failed = [], rejected = [], dup = [];
        const seen = new Set(state.logs.map(l => `${l.fileName}|${l.fileSize}`));
        for (const file of list) {
            const k = `${file.name}|${file.size}`;
            if (seen.has(k)) { dup.push(file.name); continue; }
            try {
                const parsed = NS.parseDFTLog(file.name, await readFileText(file));
                if (parsed.program === 'Unknown') rejected.push(file.name);
                else { parsed.fileSize = file.size; added.push(parsed); seen.add(k); }
            } catch (err) { console.error(err); failed.push(file.name); }
            await new Promise(r => setTimeout(r, 0));
        }
        const notes = [];
        if (rejected.length) notes.push(`Not a Gaussian or ORCA log, skipped: ${rejected.join(', ')}.`);
        if (dup.length) notes.push(`Already loaded: ${dup.join(', ')}.`);
        if (failed.length) notes.push(`Could not read: ${failed.join(', ')}.`);
        if (added.length) {
            const had = state.files.length;
            state.logs.push(...added);
            rebuildSpecies();
            if (!had) { const f = state.files.find(x => x.role !== 'balance') || state.files[0]; if (f) state.activeId = f.id; }
            renderAll();
            if (state.settings.ws === 'files') setWs('structures');
            const paired = state.files.filter(f => f.freqFileName && f.spFileName).length;
            toast([`Loaded ${added.length} log file(s) → ${state.files.length} structure(s), ${paired} paired (freq + sp).`].concat(notes).join(' '), notes.length ? 'info' : 'success');
        } else if (notes.length) toast(notes.join(' '), rejected.length || failed.length ? 'error' : 'info');
    }

    async function loadSample() {
        state.projName = 'Demo_Reaction';
        const files = NS.buildSampleLogs().map(s => new File([s.text], s.fileName, { type: 'text/plain' }));
        await handleFiles(files);
    }

    function printReport() {
        if (!state.files.length) { toast('Nothing to report yet.', 'error'); return; }
        const b = profileSVG(currentProfile(), 'light');
        const rows = $('#tblBody').innerHTML;
        const html = `<!doctype html><meta charset="utf-8"><title>LogiDFT report</title><style>body{font:12px/1.4 Arial,sans-serif;color:#111;margin:24px}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 6px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 7px;text-align:left}td.n,th.n{text-align:right}svg{max-width:100%;height:auto}pre{font-size:10px;white-space:pre-wrap}</style>
            <h1>LogiDFT report</h1><div>${esc(state.projName || 'Untitled')} &middot; ${esc(new Date().toLocaleString())} &middot; ${esc(unitInfo().label)}</div>
            <h2>Energy profile</h2>${b.svg || ''}<h2>Energy table</h2>${rows}<h2>Supporting information</h2><pre>${esc(NS.allSIText(state.files, siOpts(), '-'))}</pre>`;
        const fr = doc.createElement('iframe');
        fr.style.cssText = 'position:fixed;left:-9999px;width:900px;height:600px';
        doc.body.appendChild(fr);
        fr.onload = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { toast('Printing is not available in this browser.', 'error'); } setTimeout(() => fr.remove(), 4000); };
        fr.srcdoc = html;
    }

    function clearAll() {
        if (state.files.length && !root.confirm('Close all loaded files?')) return;
        disposeViewer();
        state.projName = '';
        state.logs = []; state.files = []; state.activeId = ''; state.settings.refId = ''; state.parents = {}; state.edgeStyles = {};
        renderAll();
        setWs('files');
    }

    function removeSpecies(id) {
        const sp = state.files.find(f => f.id === id);
        if (!sp) return;
        const drop = new Set(sp.logIds);
        state.logs = state.logs.filter(l => !drop.has(l.id));
        if (state.activeId === id) state.activeId = '';
        rebuildSpecies();
        renderAll();
    }

    function removeLog(id) {
        state.logs = state.logs.filter(l => l.id !== id);
        rebuildSpecies();
        renderAll();
    }

    function saveProject() {
        if (!state.files.length) { toast('Load some log files first.', 'info'); return; }
        const keys = ['coordFormat', 'energyFormat', 'unit', 'energyType', 'showValues', 'gridLines', 'lineStyle', 'showRefLine', 'showTypes', 'dotSize', 'minColor', 'tsColor', 'showYAxis', 'showXAxis', 'refId'];
        const settings = {};
        keys.forEach(k => { settings[k] = state.settings[k]; });
        const project = {
            app: 'LogiDFT', format: PROJECT_FORMAT, savedAt: new Date().toISOString(), logs: state.logs,
            species: state.files.map(f => ({ key: f.key, title: f.title, role: f.role, stageLabel: f.stageLabel })),
            parents: state.parents, edgeStyles: state.edgeStyles, settings
        };
        downloadText(JSON.stringify(project), `LogiDFT_project_${stamp()}.logidft`, 'application/json');
        toast(`Saved project with ${state.files.length} structure(s).`, 'success');
    }

    function validateProject(p) {
        const bad = m => { throw new Error(m); };
        if (!p || typeof p !== 'object' || p.app !== 'LogiDFT' || !Array.isArray(p.logs)) bad('This is not a LogiDFT project file.');
        if (p.format !== PROJECT_FORMAT) bad('This project was saved by a different version of LogiDFT.');
        if (!p.logs.length || p.logs.length > 500) bad('The project has no log files, or too many.');
        const ids = new Set();
        const num = v => typeof v === 'number' && isFinite(v);
        const logs = p.logs.map(l => {
            if (!l || typeof l !== 'object' || typeof l.fileName !== 'string' || typeof l.id !== 'string' || ids.has(l.id)) bad('The project file is damaged.');
            ids.add(l.id);
            if (l.program !== 'Gaussian' && l.program !== 'ORCA') bad('The project file is damaged.');
            if (!Array.isArray(l.atoms) || l.atoms.length > 5000 || !l.atoms.every(a => a && typeof a.symbol === 'string' && num(a.x) && num(a.y) && num(a.z))) bad('The project file is damaged.');
            if (!Array.isArray(l.warnings)) l.warnings = [];
            return l;
        });
        const species = (Array.isArray(p.species) ? p.species : []).filter(x => x && typeof x.key === 'string').map(x => ({
            key: x.key, title: typeof x.title === 'string' ? x.title.slice(0, 200) : '',
            role: x.role === 'balance' ? 'balance' : 'stage', stageLabel: typeof x.stageLabel === 'string' ? x.stageLabel.slice(0, 200) : ''
        }));
        const st = p.settings && typeof p.settings === 'object' ? p.settings : {};
        const hex = v => (typeof v === 'string' && (v === '' || /^#[0-9a-f]{6}$/i.test(v))) ? v : '';
        const settings = {};
        if (st.coordFormat === 'atomic' || st.coordFormat === 'symbol') settings.coordFormat = st.coordFormat;
        if (['HF', 'E_DFT', 'PLAIN'].includes(st.energyFormat)) settings.energyFormat = st.energyFormat;
        if (NS.UNITS[st.unit]) settings.unit = st.unit;
        if (NS.ENERGY_TYPES[st.energyType]) settings.energyType = st.energyType;
        ['showValues', 'gridLines', 'showRefLine', 'showTypes', 'showYAxis', 'showXAxis'].forEach(k => { if (typeof st[k] === 'boolean') settings[k] = st[k]; });
        if (['solid', 'dashed', 'dotted'].includes(st.lineStyle)) settings.lineStyle = st.lineStyle;
        if (num(st.dotSize)) settings.dotSize = Math.max(3, Math.min(14, st.dotSize));
        settings.minColor = hex(st.minColor); settings.tsColor = hex(st.tsColor);
        settings.refId = typeof st.refId === 'string' ? st.refId.slice(0, 200) : '';
        const parents = {};
        if (p.parents && typeof p.parents === 'object') Object.keys(p.parents).forEach(k => { if (Array.isArray(p.parents[k])) parents[k] = p.parents[k].filter(v => typeof v === 'string'); });
        const edgeStyles = {};
        if (p.edgeStyles && typeof p.edgeStyles === 'object') Object.keys(p.edgeStyles).forEach(k => {
            const e = p.edgeStyles[k]; if (!e || typeof e !== 'object') return;
            const o = {};
            if (typeof e.color === 'string' && /^#[0-9a-f]{6}$/i.test(e.color)) o.color = e.color;
            if (num(e.width)) o.width = Math.max(0.5, Math.min(8, e.width));
            if (['solid', 'dashed', 'dotted'].includes(e.style)) o.style = e.style;
            edgeStyles[k] = o;
        });
        return { logs, species, settings, parents, edgeStyles };
    }

    async function openProject(file) {
        if (file && file.name) state.projName = file.name.replace(/\.[^.]+$/, '');
        if (!file) return;
        if (file.size > 30 * 1024 * 1024) { toast('That file is too large to be a LogiDFT project.', 'error'); return; }
        if (state.files.length && !root.confirm('Opening a project replaces the files that are loaded now. Continue?')) return;
        let proj;
        try { proj = validateProject(JSON.parse(await readFileText(file))); }
        catch (err) { toast(err instanceof SyntaxError ? 'This is not a LogiDFT project file.' : err.message, 'error'); return; }
        disposeViewer();
        state.logs = proj.logs;
        state.files = proj.species;
        state.activeId = '';
        rebuildSpecies();
        state.parents = proj.parents; state.edgeStyles = proj.edgeStyles;
        Object.assign(state.settings, proj.settings);
        save();
        renderAll();
        if (state.settings.ws === 'files') setWs('structures');
        toast(`Opened project: ${state.files.length} structure(s).`, 'success');
    }

    // ------------------------------------------------------------------ workspaces, menus, actions

    function setDock(k) {
        state.dock = k;
        $('#bottom').dataset.dock = k;
        $$('#dockTabs [data-dock]').forEach(b => b.classList.toggle('on', b.dataset.dock === k));
    }

    function setWs(name) {
        state.settings.ws = name; save();
        $('#app').dataset.ws = name;
        $('#main').dataset.ws = name;
        setDock(name === 'table' ? 'table' : 'si');
        $$('.rb[data-ws]').forEach(b => b.classList.toggle('on', b.dataset.ws === name));
        $$('#wsTabs [data-ws]').forEach(b => { const on = b.dataset.ws === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
        root.requestAnimationFrame(() => {
            renderBottom();
            if (state.viewer) state.viewer.resize();
            else showActive();
        });
    }

    function select(id) {
        if (!id || id === state.activeId) return;
        state.activeId = id;
        renderSelection();
    }

    function step(delta) {
        const list = state.files;
        if (!list.length) return;
        const i = list.findIndex(f => f.id === state.activeId);
        select(list[(i + delta + list.length) % list.length].id);
    }

    function closeMenus() { $$('.menu.open').forEach(m => m.classList.remove('open')); }

    const DO = {
        'open-logs': () => $('#fileInput').click(),
        'open-project': () => $('#projInput').click(),
        'save-project': saveProject,
        'sample': loadSample,
        'new': clearAll,
        'parents-reset': () => { state.parents = {}; state.edgeStyles = {}; state.edgeSig = ''; renderProps(); renderBottom(); toast('Pathway reset to sequential order.', 'ok'); },
        'download-si': () => { if (!state.files.length) { toast('No files loaded.', 'error'); return; } downloadText(NS.allSIText(state.files, siOpts(), '='), `DFT_Supporting_Information_${stamp()}.txt`, 'text/plain'); },
        'add-folder': () => $('#dirInput').click(),
        'reparse': () => { if (!state.logs.length) { toast('No files loaded yet.', 'error'); return; } rebuildSpecies(); renderAll(); toast(`Re-parsed ${state.logs.length} log file(s) → ${state.files.length} structure(s).`, 'ok'); },
        'pair-logs': () => { if (!state.logs.length) { toast('No files loaded yet.', 'error'); return; } rebuildSpecies(); renderAll(); const n = state.files.filter(x => x.logIds && x.logIds.length === 2).length; toast(`${n} of ${state.files.length} structures paired (freq + sp).`, n === state.files.length ? 'ok' : 'info'); },
        'tree-toggle': () => { const open = Object.keys(state.tree).some(k => state.tree[k]); ['st', 'pa', 'bal', 'log'].forEach(k => { state.tree[k] = !open; }); renderOutliner(); },
        'howto': () => root.open('downloads/LogiDFT_2.0_How_to_Use.pdf', '_blank', 'noopener'),
        'close-app': () => { root.location.href = 'logidft.html'; },
        'minimize': () => { $('#ribbon').classList.toggle('collapsed'); root.requestAnimationFrame(() => { renderBottom(); if (state.viewer) state.viewer.resize(); }); },
        'report': printReport,
        'clear': clearAll,
        'role-toggle': () => { const sp = active(); if (!sp) return; sp.role = sp.role === 'balance' ? 'stage' : 'balance'; renderAll(); },
        'remove-active': () => { const sp = active(); if (sp) removeSpecies(sp.id); },
        'copy-si': () => { const sp = active(); if (!sp) { toast('No structure selected.', 'error'); return; } copyText(NS.singleSIText(sp, siOpts()), `Copied SI text for ${sp.title}`); },
        'copy-si-all': () => { if (!state.files.length) { toast('No files loaded.', 'error'); return; } copyText(NS.allSIText(state.files, siOpts(), '-'), `Copied SI text for ${state.files.length} structure(s)`); },
        'frame': () => { if (state.viewer) state.viewer.resetView(); },
        'toggle-spin': () => setView('spin', !state.view.spin),
        'toggle-hideh': () => setView('hideH', !state.view.hideH),
        'ws-files': () => setWs('files'), 'ws-structures': () => setWs('structures'), 'ws-table': () => setWs('table'), 'ws-si': () => setWs('si'), 'ws-pathways': () => setWs('pathways'), 'ws-profile': () => setWs('profile'),
        'fullscreen': () => { if (doc.fullscreenElement) doc.exitFullscreen(); else if (doc.documentElement.requestFullscreen) doc.documentElement.requestFullscreen().catch(() => {}); },
        'export-png': exportPNG,
        'export-xyz': () => { const sp = active(); if (sp) downloadText(NS.toXYZ(sp), `${sp.title.replace(/[^\w.-]+/g, '_')}.xyz`, 'chemical/x-xyz'); },
        'export-profile-svg': () => { const b = profileSVG(currentProfile(), 'light'); if (!b.svg) { toast('Nothing to export yet.', 'error'); return; } downloadText(b.svg, `LogiDFT_profile_${stamp()}.svg`, 'image/svg+xml'); },
        'export-profile-png': async () => { const b = profileSVG(currentProfile(), 'light'); if (!b.svg) { toast('Nothing to export yet.', 'error'); return; } const blob = await NS.svgToPngBlob(b.svg, 2); if (blob) download(blob, `LogiDFT_profile_${stamp()}.png`); else toast('Could not render the PNG.', 'error'); },
        'export-csv': () => { if (!state.files.length) { toast('Nothing to export yet.', 'error'); return; } downloadText(NS.buildCSV(state.files, currentProfile(), state.settings.unit, typeInfo().symbol), `LogiDFT_energies_${stamp()}.csv`, 'text/csv'); },
        'copy-xyz': () => { const sp = active(); if (!sp) { toast('No structure selected.', 'error'); return; } copyText(NS.toXYZ(sp), `Copied XYZ coordinates of ${sp.title}`); },
        'edit-struct': () => { const sp = active(); if (!sp) return; $('#eName').value = sp.title; $('#eStage').value = sp.stageLabel || ''; const d = $('#editDlg'); d.returnValue = ''; if (d.showModal) d.showModal(); $('#eName').focus(); },
        'cancel-edit': () => { const d = $('#editDlg'); if (d.close) d.close('cancel'); },
        'privacy': () => { const d = $('#privDlg'); if (d.showModal) d.showModal(); },
        'about': () => { const d = $('#aboutDlg'); if (d.showModal) d.showModal(); },
        'show-warnings': () => { setWs('structures'); setDock('msg'); },
        'vp-full': () => { const vp = $('#vp'), on = !vp.classList.contains('full'); vp.classList.toggle('full', on); doc.body.classList.toggle('vp-full', on); $('#vpFullBtn').setAttribute('aria-pressed', String(on)); root.requestAnimationFrame(() => { if (state.viewer) state.viewer.resize(); }); },
        'reset-appearance': () => { Object.assign(state.settings, { lineStyle: 'solid', gridLines: true, showValues: true, showTypes: true, showRefLine: true, showYAxis: true, showXAxis: true, dotSize: 6.5, minColor: '', tsColor: '' }); state.edgeStyles = {}; state.edgeSig = ''; save(); syncRibbon(); renderBottom(); toast('Profile appearance reset to the defaults.', 'ok'); },
        'copy-tsv': () => { if (!state.files.length) { toast('Nothing to copy yet.', 'error'); return; } copyText(NS.buildTSV(state.files, currentProfile(), state.settings.unit, typeInfo().symbol), 'Copied the energy table. Paste it into Excel.'); },
        'reset-colors': () => { state.settings.minColor = ''; state.settings.tsColor = ''; save(); renderProps(); renderBottom(); },
        'vib-save': openVibSave, 'vib-go': saveVibration, 'vib-cancel': () => { if (!vibBusy) { const d = $('#vibDlg'); if (d.close) d.close(); } },
        'min-dock': () => toggleMin('dock'), 'min-prof': () => toggleMin('prof'), 'min-path': () => toggleMin('path'),
        'vt-tool': () => toggleRegion('tool'), 'vt-out': () => toggleRegion('out'), 'vt-props': () => toggleRegion('props'), 'vt-prof': () => toggleRegion('prof'), 'vt-table': () => toggleRegion('table'),
        'layout-reset': resetLayout,
        'theme': toggleTheme,
        'help': () => { const d = $('#helpDlg'); if (d.showModal) d.showModal(); }
    };

    const TOOLS = {
        select: () => setView('measure', false),
        measure: () => setView('measure', !state.view.measure),
        spin: () => setView('spin', !state.view.spin),
        frame: DO.frame,
        labels: () => { const order = ['none', 'symbol', 'number', 'both']; setView('labels', order[(order.indexOf(state.view.labels) + 1) % 4]); if (state.settings.ptab === 'display') renderProps(); },
        hideh: () => setView('hideH', !state.view.hideH),
        vib: toggleVib,
        png: exportPNG
    };

    function onSetting(el) {
        const k = el.dataset.set;
        const s = state.settings;
        if (k === 'role') { const sp = active(); if (sp) { sp.role = (el.type === 'checkbox' ? el.checked : el.value === 'balance') ? 'balance' : 'stage'; renderAll(); } return; }
        if (k === 'overlays') { s.overlays = el.checked; save(); showActive(); return; }
        if (el.type === 'checkbox') s[k] = el.checked;
        else if (k === 'dotSize') s[k] = Number(el.value);
        else if (k === 'decimals') s[k] = el.value === '' ? '' : String(Math.max(0, Math.min(6, parseInt(el.value, 10) || 0)));
        else s[k] = el.value;
        if (k !== 'refId') save();
        if (el.type === 'range' || el.type === 'color') { renderBottom(); return; }
        renderOutliner(); renderBottom();
        if (k === 'unit' || k === 'energyType' || k === 'refId') renderProps();
    }

    function onViewControl(el) {
        const d = el.dataset;
        if (d.view) { setView(d.view, el.value); return; }
        const k = d.set;
        if (k === 'v-labels') setView('labels', el.checked ? (state.view.labels === 'none' ? 'symbol' : state.view.labels) : 'none');
        else if (k === 'v-hydrogens') setView('hideH', !el.checked);
        else if (k === 'v-spin') setView('spin', el.checked);
        else if (k === 'v-measure') setView('measure', el.checked);
        else if (k === 'v-vib') toggleVib();
    }

    function bind() {
        // menus
        const menus = $('#menus');
        menus.addEventListener('click', e => {
            const btn = e.target.closest('button.m');
            if (btn) { const menu = btn.parentElement; const was = menu.classList.contains('open'); closeMenus(); if (!was) menu.classList.add('open'); return; }
        });
        menus.addEventListener('mouseover', e => {
            const menu = e.target.closest('.menu');
            if (menu && $('.menu.open') && !menu.classList.contains('open')) { closeMenus(); menu.classList.add('open'); }
        });
        doc.addEventListener('click', e => { if (!e.target.closest('.menu')) closeMenus(); });

        // delegated actions
        doc.addEventListener('click', e => {
            const d = e.target.closest('[data-do]');
            if (d) { closeMenus(); const fn = DO[d.dataset.do]; if (fn) fn(); return; }
            const rm = e.target.closest('[data-rm]');
            if (rm) { e.stopPropagation(); removeSpecies(rm.dataset.rm); return; }
            const rl = e.target.closest('[data-rmlog]');
            if (rl) { removeLog(rl.dataset.rmlog); return; }
            const row = e.target.closest('#outliner .row, #tblBody tr[data-id]');
            if (row) { select(row.dataset.id); return; }
            const pt = e.target.closest('#profBody g[data-key]');
            if (pt) { const st = currentProfile().stages.find(s => s.key === pt.getAttribute('data-key')); if (st && st.members[0]) select(st.members[0].id); return; }
            const tool = e.target.closest('#toolbar [data-tool]');
            if (tool) { const fn = TOOLS[tool.dataset.tool]; if (fn) fn(); return; }
            const ws = e.target.closest('#wsTabs [data-ws]');
            if (ws) { setWs(ws.dataset.ws); return; }
            const dk = e.target.closest('#dockTabs [data-dock]');
            if (dk) { setDock(dk.dataset.dock); return; }
            const tg = e.target.closest('[data-tg]');
            if (tg) { state.tree[tg.dataset.tg] = !state.tree[tg.dataset.tg]; renderOutliner(); return; }
            const pr = e.target.closest('[data-pr-rm]');
            if (pr) { const [k, p] = pr.dataset.prRm.split('|'); const g = stageGraph(currentProfile()); state.parents[k] = (g.parents[k] || []).filter(x => x !== p); renderProps(); renderBottom(); return; }
            const st = e.target.closest('#styleSeg [data-style]');
            if (st) { setView('style', st.dataset.style); return; }
            const gh = e.target.closest('.grp > h4');
            if (gh) { const g = gh.parentElement; g.classList.toggle('closed'); state.collapsed = state.collapsed || {}; state.collapsed[g.dataset.grp] = g.classList.contains('closed'); return; }
            if (e.target.closest('#measureBtn')) { setView('measure', !state.view.measure); return; }
            if (e.target.closest('#hideHBtn')) { setView('hideH', !state.view.hideH); return; }
            if (e.target.closest('#vibBtn')) { toggleVib(); return; }
            if (e.target.closest('#overlayBtn')) { state.settings.overlays = !state.settings.overlays; save(); showActive(); return; }
        });
        const edgeInput = e => {
            const t = e.target.closest('[data-ps-edge]'); if (!t) return;
            const id = t.closest('[data-edge]').dataset.edge;
            const st = state.edgeStyles[id] = state.edgeStyles[id] || {};
            const k = t.dataset.psEdge;
            st[k] = k === 'width' ? Math.max(0.5, Math.min(8, Number(t.value) || 2.2)) : t.value;
            renderBottom();
        };
        $('#edgeList').addEventListener('input', edgeInput);
        $('#edgeList').addEventListener('change', edgeInput);
        $('#pathList').addEventListener('change', e => {
            const el = e.target;
            if (el.dataset.prAdd !== undefined && el.value) { const k = el.dataset.prAdd, g = stageGraph(currentProfile()); state.parents[k] = (g.parents[k] || []).concat(el.value); renderProps(); renderBottom(); }
        });
        $('#vpParents').addEventListener('change', e => {
            const el = e.target;
            if (el.dataset.prAdd !== undefined && el.value) { const k = el.dataset.prAdd, g = stageGraph(currentProfile()); state.parents[k] = (g.parents[k] || []).concat(el.value); renderProps(); renderBottom(); }
        });
        const tbar = $('#topbar');
        const onCtl = e => { const el = e.target; if (el.dataset && el.dataset.set) onSetting(el); };
        tbar.addEventListener('change', onCtl);
        tbar.addEventListener('input', e => { const t = e.target.type; if (t === 'range' || t === 'color') onCtl(e); });
        $('#styleSel').addEventListener('change', e => setView('style', e.target.value));
        $('#bgSel').addEventListener('change', e => { state.settings.vpBg = e.target.value; save(); applyVpBg(); });
        $('#labelsSel').addEventListener('change', e => setView('labels', e.target.value));
        $('#filterIn').addEventListener('input', e => { state.filter = e.target.value; renderOutliner(); });
        $('#sortSel').addEventListener('change', e => {
            const mode = e.target.value; e.target.value = '';
            const num = k => (x, y) => (x[k] == null) - (y[k] == null) || (x[k] - y[k]);
            if (mode === 'name') state.files.sort((x, y) => x.title.localeCompare(y.title, undefined, { numeric: true }));
            else if (mode === 'g') state.files.sort(num('sumElecThermalG'));
            else if (mode === 'e') state.files.sort(num('elecEnergy'));
            else return;
            state.files.forEach((f, i) => { f._ord = i; });
            renderAll();
            toast('Sorted. The energy profile follows this order (drag rows to fine-tune).', 'ok');
        });
        $('#editDlg').addEventListener('close', e => {
            const d = e.target; if (d.returnValue !== 'ok') return;
            const sp = active(); if (!sp) return;
            const v = $('#eName').value.trim(); if (v) sp.title = v;
            sp.stageLabel = $('#eStage').value.trim();
            renderAll();
        });
        $('#vibFmt').addEventListener('change', syncVibFormat);
        $('#vibBg').addEventListener('change', () => { vibBgTouched = true; });
        $('#outliner').addEventListener('dblclick', e => { const r = e.target.closest('.row'); if (r) { select(r.dataset.id); DO['edit-struct'](); } });
        doc.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#vp').classList.contains('full')) DO['vp-full'](); });

        const pb = $('#propBody');
        const onPropChange = e => {
            const el = e.target;
            if (el.id === 'fName') { const sp = active(); const v = el.value.trim(); if (sp && v) { sp.title = v; renderAll(); } return; }
            if (el.id === 'fStage') { const sp = active(); if (sp) { sp.stageLabel = el.value.trim(); renderAll(); } return; }
            if (el.dataset.view || (el.dataset.set && /^v-/.test(el.dataset.set))) { onViewControl(el); return; }
            if (el.dataset.prAdd !== undefined) { if (el.value) { const k = el.dataset.prAdd, g = stageGraph(currentProfile()); state.parents[k] = (g.parents[k] || []).concat(el.value); renderProps(); renderBottom(); } return; }
            if (el.dataset.set) onSetting(el);
        };
        pb.addEventListener('change', onPropChange);
        pb.addEventListener('input', e => { if (e.target.type === 'range' || e.target.type === 'color') onSetting(e.target); });

        // files
        $('#fileInput').addEventListener('change', e => { handleFiles(e.target.files); e.target.value = ''; });
        $('#dirInput').addEventListener('change', e => { handleFiles(Array.from(e.target.files).filter(f => /\.(log|out|txt)$/i.test(f.name))); e.target.value = ''; });
        $('#projInput').addEventListener('change', e => { openProject(e.target.files[0]); e.target.value = ''; });

        // drag & drop anywhere
        let depth = 0;
        const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
        doc.addEventListener('dragenter', e => { if (!inBuilder() && hasFiles(e)) { depth++; $('#veil').hidden = false; e.preventDefault(); } });
        doc.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
        doc.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) $('#veil').hidden = true; });
        doc.addEventListener('drop', e => { if (inBuilder() || !hasFiles(e)) return; e.preventDefault(); depth = 0; $('#veil').hidden = true; handleFiles(e.dataTransfer.files); });

        // keyboard
        doc.addEventListener('keydown', e => {
            if (inBuilder()) return;
            if (e.key === 'Escape') { closeMenus(); if (state.view.measure) setView('measure', false); return; }
            const mod = e.ctrlKey || e.metaKey;
            if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
            if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); $('#fileInput').click(); return; }
            const tag = (e.target.tagName || '').toLowerCase();
            if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.target.isContentEditable || mod || e.altKey) return;
            const k = e.key.toLowerCase();
            if (k === 'arrowdown') { e.preventDefault(); step(1); }
            else if (k === 'arrowup') { e.preventDefault(); step(-1); }
            else if (k === 'm') TOOLS.measure();
            else if (k === 'l') TOOLS.labels();
            else if (k === 'h') TOOLS.hideh();
            else if (k === 'v') TOOLS.vib();
            else if (k === 't') toggleRegion('tool');
            else if (k === 'o') toggleRegion('out');
            else if (k === 'p') toggleRegion('props');
            else if (k === 'g') toggleRegion('prof');
            else if (k === 'e') toggleRegion('table');
            else if (k === 'home') DO.frame();
            else if (k === 'delete') DO['remove-active']();
        });

        // sizing
        const redraw = () => { clearTimeout(profTimer); profTimer = setTimeout(() => { renderBottom(); if (state.viewer) state.viewer.resize(); }, 120); };
        root.addEventListener('resize', redraw);
        if (root.ResizeObserver) { try { new root.ResizeObserver(() => { if (state.viewer) state.viewer.resize(); }).observe($('#mol')); } catch (e) { /* ignore */ } }
    }


    // ------------------------------------------------------------------ layout: splitters + region toggles

    const REGIONS = ['tool', 'out', 'props', 'prof', 'table'];
    const SIZE_DEF = { sw: 320, bh: 270, tw: 480, ew: 270 };
    const hiddenSet = () => new Set(String(state.settings.hidden || '').split(',').filter(Boolean));

    function applyLayout() {
        const s = state.settings, m = $('#main'), hid = hiddenSet();
        m.style.setProperty('--sw', s.sw + 'px');
        m.style.setProperty('--bh', s.bh + 'px');
        m.style.setProperty('--tw', s.tw + 'px');
        m.style.setProperty('--ew', (s.ew || 270) + 'px');
        REGIONS.forEach(r => m.classList.toggle('hide-' + r, hid.has(r)));
        if (!applyLayout.minDone) { applyLayout.minDone = true; restoreMin(); }
        m.style.setProperty('--ec', hid.has('out') ? '0px' : 'var(--ew)');
        m.style.setProperty('--sc', hid.has('props') ? '0px' : 'var(--sw)');
        $$('#vtog [data-vt]').forEach(b => b.setAttribute('aria-pressed', String(!hid.has(b.dataset.vt))));
    }

    // collapse the profile / bottom dock to their header strip (the header icon stays, so it can always be reopened)
    function toggleMin(k) {
        const m = $('#main'); const on = m.classList.toggle('min-' + k);
        try { localStorage.setItem('logidft.min.' + k, on ? '1' : ''); } catch (e) { /* ignore */ }
        $$('[data-do=min-' + k + ']').forEach(b => b.setAttribute('aria-pressed', String(on)));
        setTimeout(() => root.dispatchEvent(new Event('resize')), 30);
    }
    function restoreMin() {
        ['dock', 'prof', 'path'].forEach(k => { let v = ''; try { v = localStorage.getItem('logidft.min.' + k); } catch (e) { /* ignore */ } if (v) $('#main').classList.add('min-' + k); });
    }

    function toggleRegion(r) {
        const hid = hiddenSet();
        if (hid.has(r)) hid.delete(r); else hid.add(r);
        state.settings.hidden = Array.from(hid).join(',');
        save(); applyLayout();
        root.requestAnimationFrame(() => { renderBottom(); if (state.viewer) state.viewer.resize(); });
    }

    function resetLayout() {
        Object.assign(state.settings, SIZE_DEF, { hidden: '' });
        save(); applyLayout();
        root.requestAnimationFrame(() => { renderBottom(); if (state.viewer) state.viewer.resize(); });
    }

    function initSplitters() {
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), v));
        doc.addEventListener('dblclick', e => {
            const h = e.target.closest('.rz');
            if (!h) return;
            state.settings[h.dataset.rz] = SIZE_DEF[h.dataset.rz];
            save(); applyLayout(); renderBottom(); if (state.viewer) state.viewer.resize();
        });
        doc.addEventListener('pointerdown', e => {
            const h = e.target.closest('.rz');
            if (!h || e.button > 0) return;
            e.preventDefault();
            const kind = h.dataset.rz, m = $('#main').getBoundingClientRect();
            h.setPointerCapture(e.pointerId);
            h.classList.add('drag'); doc.body.classList.add('rzing');
            let raf = 0;
            const move = ev => {
                const s = state.settings;
                if (kind === 'sw') s.sw = Math.round(clamp(m.right - 3 - ev.clientX, 240, Math.min(620, m.width - 520)));
                else if (kind === 'bh') s.bh = Math.round(clamp(m.bottom - 3 - ev.clientY, 110, m.height - 260));
                else if (kind === 'tw') { const b = $('#split').getBoundingClientRect(); s.tw = Math.round(clamp(b.right - ev.clientX, 240, b.width - 300)); }
                else if (kind === 'ew') s.ew = Math.round(clamp(ev.clientX - m.left - 3, 180, 480));
                applyLayout();
                if (!raf) raf = root.requestAnimationFrame(() => { raf = 0; renderBottom(); if (state.viewer) state.viewer.resize(); });
            };
            const up = () => {
                h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
                h.classList.remove('drag'); doc.body.classList.remove('rzing');
                save(); renderBottom(); if (state.viewer) state.viewer.resize();
            };
            h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
        });
        $('#vtog').addEventListener('click', e => { const b = e.target.closest('[data-vt]'); if (b) toggleRegion(b.dataset.vt); });
    }

    function applyTheme() {
        const light = state.settings.theme === 'light';
        if (light) doc.documentElement.setAttribute('data-theme', 'light'); else doc.documentElement.removeAttribute('data-theme');
        applyVpBg();
    }

    function applyVpBg() {
        const light = state.settings.vpBg === 'light';
        const vp = $('#vp'); if (vp) vp.classList.toggle('bglight', light);
        state.view.bg = light ? 'blenderlight' : 'blender';
        if (state.viewer) state.viewer.set('bg', state.view.bg);
    }

    function toggleTheme() {
        state.settings.theme = state.settings.theme === 'light' ? 'dark' : 'light';
        state.settings.vpBg = state.settings.theme === 'light' ? 'light' : 'dark';
        save(); applyTheme(); renderBottom(); syncHeader();
    }

    function init() {
        bind();
        initDrag();
        initSplitters();
        applyTheme();
        applyLayout();
        setWs(state.settings.ws);
        renderAll();
    }

    NS.BL = { state, handleFiles, loadSample, select };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(window);
