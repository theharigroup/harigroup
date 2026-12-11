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
        dotSize: 6.5, minColor: '', tsColor: '', overlays: true, ptab: 'species', ws: 'structures',
        style: 'ballstick', labels: 'none', hideH: false,
        sw: 330, bh: 290, tw: 330, oh: 0, hidden: '', theme: 'dark'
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
        retry: 0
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

    function profileSVG(profile, palette, height) {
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
            showYAxis: true, showXAxis: true, dotSize: Number(s.dotSize) || 6.5, minColor: s.minColor || (palette === 'dark' ? '#2dd4bf' : ''), tsColor: s.tsColor || (palette === 'dark' ? '#fb923c' : ''),
            edgeStyles: state.edgeStyles, height: height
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
        $('#statCount').textContent = `${state.logs.length} log file${state.logs.length === 1 ? '' : 's'} · ${n} structure${n === 1 ? '' : 's'}`;
        $('#projPill').textContent = n ? `${n} structure${n === 1 ? '' : 's'} loaded` : 'No project';
        $('#vpEmpty').hidden = n > 0;
        const has = n > 0;
        $$('#toolbar [data-tool]').forEach(b => { b.disabled = !has; });
    }

    function renderOutliner() {
        const profile = currentProfile();
        const f = unitInfo().factor, d = digits();
        const box = $('#outliner');
        const stageOfSp = sp => NS.stageOf(profile, sp);
        const row = sp => {
            const st = sp.role === 'balance' ? null : stageOfSp(sp);
            const ok = st && st.status === 'ok' && st.rel !== null;
            const val = sp.role === 'balance' ? 'bal' : ok ? signed(st.rel * f, d) : 'N/A';
            const label = sp.role === 'balance' ? sp.title : (st ? st.label : sp.title);
            const cls = ['row'];
            if (sp.id === state.activeId) cls.push('sel');
            if (sp.warnings.length) cls.push('warn');
            const dot = sp.role === 'balance' ? 'bal' : (!ok ? 'bad' : sp.imaginaryFreqCount > 0 ? 'ts' : '');
            return `<div class="${cls.join(' ')}" role="option" aria-selected="${sp.id === state.activeId}" data-id="${esc(sp.id)}" title="${esc(sp.fileName)}">
                <span class="dot ${dot}"></span><span class="nm">${esc(label)}</span>${sp.id === state.activeId ? '<span class="badge">active</span>' : ''}<em>${esc(val)}</em><button type="button" class="x" data-rm="${esc(sp.id)}" aria-label="Remove ${esc(sp.title)}">×</button></div>`;
        };
        const stagesSp = state.files.filter(sp => sp.role !== 'balance');
        const bal = state.files.filter(sp => sp.role === 'balance');
        let h = '';
        if (!state.files.length) h = '<p class="empty-note">No species yet. Drop log files onto the window.</p>';
        else {
            h += `<div class="coll"><i>▾</i>Scene Collection</div>${stagesSp.map(row).join('')}`;
            if (bal.length) h += `<div class="coll"><i>▾</i>Balancing species</div>${bal.map(row).join('')}`;
        }
        box.innerHTML = h;
        $('#outCount').textContent = `${state.files.length} species`;
    }

    function group(title, body, id) {
        const closed = state.collapsed && state.collapsed[id];
        return `<div class="grp${closed ? ' closed' : ''}" data-grp="${id}"><h4>${title}</h4><div class="gb">${body}</div></div>`;
    }
    const opt = (v, label, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(label)}</option>`;
    const chk = (k, label, on) => `<label class="chk"><input type="checkbox" data-set="${k}"${on ? ' checked' : ''}>${label}</label>`;

    const isDark = () => doc.documentElement.getAttribute('data-theme') !== 'light';

    function syncRibbon() {
        const ru = $('#rbUnit'), rr = $('#rbRef');
        if (ru) ru.innerHTML = Object.keys(NS.UNITS).map(k => opt(k, NS.UNITS[k].label, state.settings.unit)).join('');
        if (rr) {
            const prof = currentProfile(), stages = prof.stages || [], refKey = (prof.ref || {}).key || '';
            rr.innerHTML = stages.length ? stages.map(st => opt(st.key, st.label, refKey)).join('') : '<option>—</option>';
            rr.disabled = !stages.length;
        }
    }

    function renderProps() {
        syncRibbon();
        const s = state.settings;
        const sp = active();
        $$('#propTabs [data-ptab]').forEach(b => b.classList.toggle('on', b.dataset.ptab === s.ptab));
        $('#propFor').textContent = sp ? sp.title : '';
        let h = '';
        if (s.ptab === 'species') {
            if (!sp) h = '<p class="empty-note">Select a species in the Outliner.</p>';
            else {
                const profile = currentProfile();
                const st = NS.stageOf(profile, sp);
                h += group('Species', `
                    <div class="r"><span>Name</span><input class="fld" id="fStage" value="${esc(sp.stageLabel || '')}" placeholder="${esc(sp.title)}" maxlength="60" aria-label="Stage name"></div>
                    <div class="r"><span>Formula</span><div class="fld ro">${esc(sp.formula || '')}</div></div>
                    <div class="r"><span>Charge / mult.</span><div class="fld ro">${sp.charge === null ? '?' : sp.charge} / ${sp.multiplicity === null ? '?' : sp.multiplicity}</div></div>
                    <div class="r"><span>Atoms</span><div class="fld ro">${sp.atoms.length}</div></div>
                    <div class="r"><span>Program</span><div class="fld ro">${esc(sp.program)}</div></div>
                    <div class="r"><span>Imag. freq.</span><div class="fld ro">${sp.imaginaryFreqs.length ? sp.imaginaryFreqs.map(v => (-Math.abs(v)).toFixed(1) + ' cm⁻¹').join(', ') : 'none (minimum)'}</div></div>
                    <div class="r"><span>Files</span><div class="fld ro">${esc(sp.fileName)}</div></div>
                    ${chk('role', 'Balancing species (reagent / by-product)', sp.role === 'balance')}
                    <p class="hint">Balancing species are added or subtracted so every stage has the same atoms and charge as the reference.${st && st.balance && st.balance.length ? ' Balanced here with ' + esc(NS.balanceText(st.balance)) + '.' : ''}</p>`, 'sp');
                if (sp.warnings.length) h += `<div class="warnbox">${sp.warnings.map(esc).join('<br>')}</div>`;
                h += `<div class="btnrow"><button type="button" class="btn" data-do="copy-si">Copy SI text</button><button type="button" class="btn" data-do="export-xyz">Save XYZ</button></div>`;
            }
        } else if (s.ptab === 'output') {
            const stages = currentProfile().stages;
            const refKey = (currentProfile().ref || {}).key || '';
            h += group('Parsing &amp; Output', `
                <div class="r"><span>Energy</span><select class="fld" data-set="energyType">${Object.keys(NS.ENERGY_TYPES).map(k => opt(k, NS.ENERGY_TYPES[k].label, s.energyType)).join('')}</select></div>
                <div class="r"><span>Energy unit</span><select class="fld" data-set="unit">${Object.keys(NS.UNITS).map(k => opt(k, NS.UNITS[k].label, s.unit)).join('')}</select></div>
                <div class="r"><span>Reference</span><select class="fld" data-set="refId">${stages.length ? stages.map(st => opt(st.key, st.label, refKey)).join('') : '<option>—</option>'}</select></div>
                <div class="r"><span>Decimals</span><input class="fld" type="number" min="0" max="6" step="1" data-set="decimals" value="${esc(s.decimals)}" placeholder="auto (${unitInfo().digits})"></div>`, 'out');
            h += group('SI text', `
                <div class="r"><span>Energy lines</span><select class="fld" data-set="energyFormat">${opt('HF', 'E(HF) = …', s.energyFormat)}${opt('E_DFT', 'E(DFT) = …', s.energyFormat)}${opt('PLAIN', 'Plain', s.energyFormat)}</select></div>
                <div class="r"><span>Coordinates</span><select class="fld" data-set="coordFormat">${opt('atomic', 'Atomic number', s.coordFormat)}${opt('symbol', 'Element symbol', s.coordFormat)}</select></div>
                <div class="btnrow"><button type="button" class="btn" data-do="copy-si">Copy active</button><button type="button" class="btn" data-do="copy-si-all">Copy all</button></div>`, 'si');
        } else if (s.ptab === 'display') {
            const v = state.view;
            h += group('Display', `
                <div class="r"><span>Style</span><select class="fld" data-view="style">${opt('ballstick', 'Ball & Stick', v.style)}${opt('stick', 'Stick', v.style)}${opt('sphere', 'Spacefill', v.style)}${opt('wire', 'Wire', v.style)}</select></div>
                ${chk('v-labels', 'Atom labels', v.labels !== 'none')}
                ${chk('v-hydrogens', 'Show hydrogens', !v.hideH)}
                ${chk('v-spin', 'Auto-spin', v.spin)}
                ${chk('v-measure', 'Measure tool', v.measure)}
                ${sp && sp.imaginaryModes && sp.imaginaryModes.length ? chk('v-vib', 'Imaginary mode', !!(state.viewer && state.viewer.vibrating)) : ''}
                ${chk('overlays', 'Viewport overlays', s.overlays)}`, 'disp');
        } else {
            h += group('Energy Profile', `
                ${chk('showTypes', 'Names at points', s.showTypes)}
                ${chk('showValues', 'Values at points', s.showValues)}
                ${chk('gridLines', 'Grid lines', s.gridLines)}
                ${chk('showRefLine', 'Reference line', s.showRefLine)}
                <div class="r"><span>Lines</span><select class="fld" data-set="lineStyle">${opt('solid', 'Solid', s.lineStyle)}${opt('dashed', 'Dashed', s.lineStyle)}${opt('dotted', 'Dotted', s.lineStyle)}</select></div>
                <div class="r"><span>Dot size</span><input class="fld" type="range" min="3" max="14" step="0.5" data-set="dotSize" value="${esc(s.dotSize)}"></div>
                <div class="r"><span>Minima</span><input class="fld" type="color" data-set="minColor" value="${hexOk(s.minColor || (isDark() ? '#2dd4bf' : '#1d4ed8'))}"></div>
                <div class="r"><span>Transition states</span><input class="fld" type="color" data-set="tsColor" value="${hexOk(s.tsColor || (isDark() ? '#fb923c' : '#b45309'))}"></div>
                <div class="btnrow"><button type="button" class="btn" data-do="reset-colors">Reset colours</button></div>`, 'prof');
        }
        $('#propBody').innerHTML = h;
    }

    let profTimer = 0;
    function renderBottom() {
        const profile = currentProfile();
        const f = unitInfo().factor, d = digits(), type = typeInfo();
        const has = state.files.length > 0;

        // --- energy profile
        const body = $('#profBody');
        if (!has) {
            body.innerHTML = '<p class="none">Load frequency + single-point logs to see the energy profile.</p>';
            $('#profNote').textContent = '';
        } else {
            const h = Math.max(190, body.clientHeight - 8);
            const built = profileSVG(profile, state.settings.theme === 'light' ? 'light' : 'dark', h);
            if (!built.svg) body.innerHTML = '<p class="none">No stage has a complete energy yet. Load each frequency log together with its single-point (sp) log.</p>';
            else {
                body.innerHTML = built.svg;
                const svg = body.querySelector('svg');
                const st = NS.stageOf(profile, active() || {});
                if (svg && st) {
                    const g = Array.from(svg.querySelectorAll('g[data-key]')).find(el => el.getAttribute('data-key') === st.key);
                    const c = g && g.querySelector('circle');
                    if (c) {
                        const x = c.getAttribute('cx');
                        const H = svg.viewBox.baseVal.height;
                        svg.insertAdjacentHTML('afterbegin', `<g pointer-events="none"><line x1="${x}" y1="0" x2="${x}" y2="${H}" stroke="#f5921e" stroke-width="1.5"/><path d="M${x - 8} 0h16l-8 12z" fill="#f5921e"/></g>`);
                        c.setAttribute('stroke', '#f5921e'); c.setAttribute('stroke-width', '3');
                    }
                }
            }
            $('#profNote').textContent = `Relative ${type.symbol.replace(/^Δ/, '')}, ${unitInfo().label}` + (profile.ref ? ` · ref ${profile.ref.label}` : '');
        }

        // --- energy table
        const stageOfSp = sp => NS.stageOf(profile, sp);
        const rows = state.files.map(sp => {
            const st = sp.role === 'balance' ? null : stageOfSp(sp);
            const ok = st && st.status === 'ok' && st.rel !== null;
            const e = sp[type.key];
            return `<tr data-id="${esc(sp.id)}" class="${sp.id === state.activeId ? 's' : ''}${sp.role === 'balance' ? ' bal' : ''}">
                <td>${esc(st ? st.label : sp.title)}</td><td class="n">${e === null || e === undefined ? 'N/A' : e.toFixed(6)}</td><td class="n">${ok ? signed(st.rel * f, d) : (sp.role === 'balance' ? '—' : 'N/A')}</td></tr>`;
        }).join('');
        $('#tblBody').innerHTML = has
            ? `<table class="tbl"><thead><tr><th>Species</th><th class="n">${esc(type.symbol.replace(/^Δ/, ''))} (Eh)</th><th class="n">${esc(type.symbol)} (${esc(unitInfo().label)})</th></tr></thead><tbody>${rows}</tbody></table>`
            : '<p class="files-empty">No data yet.</p>';
        $('#tblNote').textContent = has ? `${state.files.length} file${state.files.length === 1 ? '' : 's'}` : '';
    }

    function renderFiles() {
        const box = $('#filesBody');
        if (!state.logs.length) { box.innerHTML = '<p class="files-empty">No files loaded. Use File ▸ Open log files, or drop them anywhere on this window.</p>'; $('#filesNote').textContent = ''; return; }
        $('#filesNote').textContent = `${state.logs.length} log file${state.logs.length === 1 ? '' : 's'}`;
        const rows = state.logs.map(l => `<tr><td>${esc(l.fileName)}</td><td>${esc(l.program)}</td><td>${l.jobType === 'sp' ? 'single point' : 'frequency'}</td><td class="n">${l.atoms.length}</td><td class="n">${l.elecEnergy === null || l.elecEnergy === undefined ? 'N/A' : l.elecEnergy.toFixed(6)}</td><td>${l.terminatedNormally === false ? '⚠ not terminated' : 'ok'}</td><td><button type="button" class="mini" data-rmlog="${esc(l.id)}">Remove</button></td></tr>`).join('');
        box.innerHTML = `<table class="tbl"><thead><tr><th>File</th><th>Program</th><th>Job</th><th class="n">Atoms</th><th class="n">E (Eh)</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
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
        $('#vibBtn').hidden = !(sp && sp.imaginaryModes && sp.imaginaryModes.length);
        syncHeader();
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

    function syncHeader() {
        const v = state.view;
        $$('#styleSeg [data-style]').forEach(b => b.classList.toggle('on', b.dataset.style === v.style));
        $('#labelsSel').value = v.labels;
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
        const files = NS.buildSampleLogs().map(s => new File([s.text], s.fileName, { type: 'text/plain' }));
        await handleFiles(files);
    }

    function clearAll() {
        if (state.files.length && !root.confirm('Close all loaded files?')) return;
        disposeViewer();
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
        const keys = ['coordFormat', 'energyFormat', 'unit', 'energyType', 'showValues', 'gridLines', 'lineStyle', 'showRefLine', 'showTypes', 'dotSize', 'minColor', 'tsColor', 'refId'];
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
        ['showValues', 'gridLines', 'showRefLine', 'showTypes'].forEach(k => { if (typeof st[k] === 'boolean') settings[k] = st[k]; });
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

    function setWs(name) {
        state.settings.ws = name; save();
        $('#app').dataset.ws = name;
        $('#main').dataset.ws = name;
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
        'clear': clearAll,
        'role-toggle': () => { const sp = active(); if (!sp) return; sp.role = sp.role === 'balance' ? 'stage' : 'balance'; renderAll(); },
        'remove-active': () => { const sp = active(); if (sp) removeSpecies(sp.id); },
        'copy-si': () => { const sp = active(); if (!sp) { toast('No structure selected.', 'error'); return; } copyText(NS.singleSIText(sp, siOpts()), `Copied SI text for ${sp.title}`); },
        'copy-si-all': () => { if (!state.files.length) { toast('No files loaded.', 'error'); return; } copyText(NS.allSIText(state.files, siOpts(), '-'), `Copied SI text for ${state.files.length} structure(s)`); },
        'frame': () => { if (state.viewer) state.viewer.resetView(); },
        'toggle-spin': () => setView('spin', !state.view.spin),
        'toggle-hideh': () => setView('hideH', !state.view.hideH),
        'ws-files': () => setWs('files'), 'ws-structures': () => setWs('structures'), 'ws-table': () => setWs('table'), 'ws-profile': () => setWs('profile'),
        'fullscreen': () => { if (doc.fullscreenElement) doc.exitFullscreen(); else if (doc.documentElement.requestFullscreen) doc.documentElement.requestFullscreen().catch(() => {}); },
        'export-png': exportPNG,
        'export-xyz': () => { const sp = active(); if (sp) downloadText(NS.toXYZ(sp), `${sp.title.replace(/[^\w.-]+/g, '_')}.xyz`, 'chemical/x-xyz'); },
        'export-profile-svg': () => { const b = profileSVG(currentProfile(), 'light'); if (!b.svg) { toast('Nothing to export yet.', 'error'); return; } downloadText(b.svg, `LogiDFT_profile_${stamp()}.svg`, 'image/svg+xml'); },
        'export-profile-png': async () => { const b = profileSVG(currentProfile(), 'light'); if (!b.svg) { toast('Nothing to export yet.', 'error'); return; } const blob = await NS.svgToPngBlob(b.svg, 2); if (blob) download(blob, `LogiDFT_profile_${stamp()}.png`); else toast('Could not render the PNG.', 'error'); },
        'export-csv': () => { if (!state.files.length) { toast('Nothing to export yet.', 'error'); return; } downloadText(NS.buildCSV(state.files, currentProfile(), state.settings.unit, typeInfo().symbol), `LogiDFT_energies_${stamp()}.csv`, 'text/csv'); },
        'copy-tsv': () => { if (!state.files.length) { toast('Nothing to copy yet.', 'error'); return; } copyText(NS.buildTSV(state.files, currentProfile(), state.settings.unit, typeInfo().symbol), 'Copied the energy table. Paste it into Excel.'); },
        'reset-colors': () => { state.settings.minColor = ''; state.settings.tsColor = ''; save(); renderProps(); renderBottom(); },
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
        if (k === 'role') { const sp = active(); if (sp) { sp.role = el.checked ? 'balance' : 'stage'; renderAll(); } return; }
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
            const pt2 = e.target.closest('#propTabs [data-ptab]');
            if (pt2) { state.settings.ptab = pt2.dataset.ptab; save(); renderProps(); return; }
            const st = e.target.closest('#styleSeg [data-style]');
            if (st) { setView('style', st.dataset.style); return; }
            const gh = e.target.closest('.grp > h4');
            if (gh) { const g = gh.parentElement; g.classList.toggle('closed'); state.collapsed = state.collapsed || {}; state.collapsed[g.dataset.grp] = g.classList.contains('closed'); return; }
            if (e.target.closest('#measureBtn')) { setView('measure', !state.view.measure); return; }
            if (e.target.closest('#hideHBtn')) { setView('hideH', !state.view.hideH); return; }
            if (e.target.closest('#vibBtn')) { toggleVib(); return; }
            if (e.target.closest('#overlayBtn')) { state.settings.overlays = !state.settings.overlays; save(); showActive(); return; }
        });
        const rib = $('#ribbon');
        if (rib) {
            $('#ribTabs').addEventListener('click', e => {
                const t = e.target.closest('[data-rt]'); if (!t) return;
                rib.dataset.rt = t.dataset.rt;
                $$('#ribTabs [data-rt]').forEach(b => b.classList.toggle('on', b === t));
            });
            rib.addEventListener('change', e => { const el = e.target; if (el.dataset && el.dataset.set) onSetting(el); });
        }
        $('#labelsSel').addEventListener('change', e => setView('labels', e.target.value));

        const pb = $('#propBody');
        const onPropChange = e => {
            const el = e.target;
            if (el.id === 'fStage') { const sp = active(); if (sp) { sp.stageLabel = el.value.trim(); renderAll(); } return; }
            if (el.dataset.view || (el.dataset.set && /^v-/.test(el.dataset.set))) { onViewControl(el); return; }
            if (el.dataset.set) onSetting(el);
        };
        pb.addEventListener('change', onPropChange);
        pb.addEventListener('input', e => { if (e.target.type === 'range' || e.target.type === 'color') onSetting(e.target); });

        // files
        $('#fileInput').addEventListener('change', e => { handleFiles(e.target.files); e.target.value = ''; });
        $('#projInput').addEventListener('change', e => { openProject(e.target.files[0]); e.target.value = ''; });

        // drag & drop anywhere
        let depth = 0;
        const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
        doc.addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; $('#veil').hidden = false; e.preventDefault(); } });
        doc.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
        doc.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) $('#veil').hidden = true; });
        doc.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; $('#veil').hidden = true; handleFiles(e.dataTransfer.files); });

        // keyboard
        doc.addEventListener('keydown', e => {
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
    const SIZE_DEF = { sw: 330, bh: 290, tw: 330, oh: 0 };
    const hiddenSet = () => new Set(String(state.settings.hidden || '').split(',').filter(Boolean));

    function applyLayout() {
        const s = state.settings, m = $('#main'), hid = hiddenSet();
        m.style.setProperty('--sw', s.sw + 'px');
        m.style.setProperty('--bh', s.bh + 'px');
        m.style.setProperty('--tw', s.tw + 'px');
        m.style.setProperty('--oh', s.oh > 0 ? s.oh + 'px' : '40%');
        REGIONS.forEach(r => m.classList.toggle('hide-' + r, hid.has(r)));
        const sideOff = hid.has('out') && hid.has('props'), botOff = hid.has('prof') && hid.has('table');
        m.classList.toggle('hide-side', sideOff);
        m.classList.toggle('hide-bottom', botOff);
        m.style.setProperty('--tc', hid.has('tool') ? '0px' : '44px');
        m.style.setProperty('--sc', sideOff ? '0px' : 'var(--sw)');
        m.style.setProperty('--br', botOff ? '0px' : 'var(--bh)');
        $$('#vtog [data-vt]').forEach(b => b.setAttribute('aria-pressed', String(!hid.has(b.dataset.vt))));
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
                if (kind === 'sw') s.sw = Math.round(clamp(m.right - 3 - ev.clientX, 200, Math.min(720, m.width - 420)));
                else if (kind === 'bh') s.bh = Math.round(clamp(m.bottom - 3 - ev.clientY, 110, m.height - 220));
                else if (kind === 'tw') { const b = $('#bottom').getBoundingClientRect(); s.tw = Math.round(clamp(b.right - ev.clientX, 180, b.width - 260)); }
                else if (kind === 'oh') { const sd = $('#side').getBoundingClientRect(); s.oh = Math.round(clamp(ev.clientY - sd.top, 60, sd.height - 110)); }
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
        state.view.bg = light ? 'blenderlight' : 'blender';
        if (state.viewer) state.viewer.set('bg', state.view.bg);
    }

    function toggleTheme() {
        state.settings.theme = state.settings.theme === 'light' ? 'dark' : 'light';
        save(); applyTheme(); renderBottom();
    }

    function init() {
        bind();
        initSplitters();
        applyTheme();
        applyLayout();
        setWs(state.settings.ws);
        renderAll();
    }

    NS.BL = { state, handleFiles, loadSample, select };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(window);
