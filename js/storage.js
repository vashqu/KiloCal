/**
 * KiloCal — Local Storage, Auto-Compaction, and JSON/CSV Export & Import
 */
(function (global) {
  'use strict';

  const KC = (global.KiloCal = global.KiloCal || {});
  const STORAGE_KEY = 'kilocal_v1_state';
  const MAX_LOCALSTORAGE_BYTES = 5 * 1024 * 1024; // ~5 MB typical browser quota
  const AUTO_COMPACT_BYTE_THRESHOLD = 2 * 1024 * 1024; // 2 MB safety ceiling

  function defaultState() {
    return {
      version: 1,
      entries: {},        // { "YYYY-MM-DD": { weight: number|null, kcal: number|null, custom: { [id]: number } } }
      weeklyArchive: [],  // [ { weekStart, weekEnd, avgWeight, trendWeightEnd, avgKcal, daysLogged, customAvgs } ]
      metrics: [],        // Custom modular metrics
      settings: {
        theme: null,          // 'light' | 'dark' | null (auto)
        goalEnabled: true,
        targetBalance: -400,  // kcal/day (-400 = deficit)
        goalWeight: null,     // kg or null
        priorTdee: 2250,      // initial stabilizing prior (kcal)
        tdeeWindow: 14,       // rolling lookback window (days)
        compactAfterDays: 365 // 0 = only if > 2 MB
      }
    };
  }

  function load() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        version: 1,
        entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
        weeklyArchive: Array.isArray(parsed.weeklyArchive) ? parsed.weeklyArchive : [],
        metrics: Array.isArray(parsed.metrics) ? parsed.metrics : [],
        settings: Object.assign({}, base.settings, parsed.settings || {})
      };
    } catch (e) {
      console.warn('KiloCal: Failed to read localStorage, starting fresh.', e);
      return defaultState();
    }
  }

  function save(state) {
    // Run lightweight age/size auto-compaction before persisting
    autoCompactIfNeeded(state);
    const json = JSON.stringify(state);
    global.localStorage.setItem(STORAGE_KEY, json);
    return json.length * 2; // approximate UTF-16 bytes in localStorage
  }

  function getUsageStats() {
    const raw = global.localStorage.getItem(STORAGE_KEY) || '';
    const bytes = raw.length * 2;
    const kb = bytes / 1024;
    const pct = Math.min(100, (bytes / MAX_LOCALSTORAGE_BYTES) * 100);
    return { bytes, kb, pct, maxKb: Math.round(MAX_LOCALSTORAGE_BYTES / 1024) };
  }

  function getWeekStart(dateStr) {
    const d = KC.Calc.parseDate(dateStr);
    const day = d.getDay(); // 0=Sun..6=Sat
    const diff = (day === 0 ? -6 : 1 - day); // Monday start for clean archive buckets
    d.setDate(d.getDate() + diff);
    return KC.Calc.formatDate(d);
  }

  /**
   * Compact daily entries strictly older than `keepDays` into weekly summary records.
   * Preserves averages & custom metric averages while freeing daily entry space.
   * Never compacts the most recent 60 days so adaptive TDEE always has full daily resolution.
   */
  function compactOlderThan(state, keepDays) {
    const safeKeep = Math.max(60, Number(keepDays) || 365);
    const cutoff = KC.Calc.addDays(KC.Calc.todayStr(), -safeKeep);
    const dates = Object.keys(state.entries).sort();
    const toArchive = dates.filter((d) => d < cutoff);

    if (toArchive.length === 0) return 0;

    // Group by ISO week (Monday start)
    const buckets = {};
    toArchive.forEach((dateStr) => {
      const ws = getWeekStart(dateStr);
      if (!buckets[ws]) buckets[ws] = [];
      buckets[ws].push({ date: dateStr, entry: state.entries[dateStr] });
    });

    const existingMap = {};
    (state.weeklyArchive || []).forEach((w) => {
      existingMap[w.weekStart] = w;
    });

    Object.keys(buckets).forEach((ws) => {
      const rows = buckets[ws];
      const weights = rows.map((r) => r.entry.weight).filter((v) => typeof v === 'number');
      const kcals = rows.map((r) => r.entry.kcal).filter((v) => typeof v === 'number');

      const customSums = {};
      const customCounts = {};
      rows.forEach((r) => {
        const c = r.entry.custom || {};
        Object.keys(c).forEach((k) => {
          if (typeof c[k] === 'number') {
            customSums[k] = (customSums[k] || 0) + c[k];
            customCounts[k] = (customCounts[k] || 0) + 1;
          }
        });
      });

      const customAvgs = {};
      Object.keys(customSums).forEach((k) => {
        customAvgs[k] = Number((customSums[k] / customCounts[k]).toFixed(2));
      });

      existingMap[ws] = {
        weekStart: ws,
        weekEnd: KC.Calc.addDays(ws, 6),
        avgWeight: weights.length ? Number((weights.reduce((a, b) => a + b, 0) / weights.length).toFixed(2)) : null,
        avgKcal: kcals.length ? Math.round(kcals.reduce((a, b) => a + b, 0) / kcals.length) : null,
        daysLogged: rows.length,
        customAvgs
      };
    });

    toArchive.forEach((d) => delete state.entries[d]);
    state.weeklyArchive = Object.values(existingMap).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    return toArchive.length;
  }

  function autoCompactIfNeeded(state) {
    const keepDays = Number(state.settings.compactAfterDays) || 0;
    if (keepDays > 0) {
      compactOlderThan(state, keepDays);
    }
    const approxBytes = JSON.stringify(state).length * 2;
    if (approxBytes > AUTO_COMPACT_BYTE_THRESHOLD) {
      compactOlderThan(state, 180);
    }
  }

  // Export helpers
  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportJSON(state) {
    const filename = 'kilocal-backup-' + KC.Calc.todayStr() + '.json';
    downloadFile(filename, JSON.stringify(state, null, 2), 'application/json');
  }

  function exportCSV(state) {
    const customMetrics = state.metrics || [];
    const headers = ['date', 'weight_kg', 'intake_kcal'].concat(
      customMetrics.map((m) => m.id + (m.unit ? '_' + m.unit : ''))
    );
    const dates = Object.keys(state.entries).sort();
    const lines = [headers.join(',')];

    dates.forEach((d) => {
      const e = state.entries[d];
      const row = [
        d,
        typeof e.weight === 'number' ? e.weight : '',
        typeof e.kcal === 'number' ? e.kcal : ''
      ];
      customMetrics.forEach((m) => {
        const val = e.custom && typeof e.custom[m.id] === 'number' ? e.custom[m.id] : '';
        row.push(val);
      });
      lines.push(row.join(','));
    });

    const filename = 'kilocal-log-' + KC.Calc.todayStr() + '.csv';
    downloadFile(filename, lines.join('\n'), 'text/csv;charset=utf-8');
  }

  function importFileText(text, filename, currentState) {
    const isJson = filename.toLowerCase().endsWith('.json') || text.trim().startsWith('{');
    if (isJson) {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed.entries !== 'object') {
        throw new Error('Invalid KiloCal JSON backup.');
      }
      const merged = defaultState();
      merged.entries = Object.assign({}, currentState.entries, parsed.entries);
      merged.weeklyArchive = Array.isArray(parsed.weeklyArchive) ? parsed.weeklyArchive : currentState.weeklyArchive;
      merged.metrics = Array.isArray(parsed.metrics) ? parsed.metrics : currentState.metrics;
      merged.settings = Object.assign({}, merged.settings, currentState.settings, parsed.settings || {});
      return { state: merged, importedCount: Object.keys(parsed.entries).length };
    }

    // CSV Import
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) throw new Error('CSV file has no data rows.');
    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
    const dateIdx = headers.findIndex((h) => h === 'date');
    const weightIdx = headers.findIndex((h) => h.startsWith('weight'));
    const kcalIdx = headers.findIndex((h) => h.includes('kcal') || h.includes('cal'));

    if (dateIdx === -1) throw new Error('CSV must include a "date" column (YYYY-MM-DD).');

    let count = 0;
    const nextState = JSON.parse(JSON.stringify(currentState));

    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim());
      const dateStr = cols[dateIdx];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

      const weight = weightIdx >= 0 && cols[weightIdx] !== '' ? parseFloat(cols[weightIdx]) : null;
      const kcal = kcalIdx >= 0 && cols[kcalIdx] !== '' ? parseFloat(cols[kcalIdx]) : null;
      if (weight === null && kcal === null) continue;

      const prev = nextState.entries[dateStr] || { weight: null, kcal: null, custom: {} };
      nextState.entries[dateStr] = {
        weight: Number.isFinite(weight) ? weight : prev.weight,
        kcal: Number.isFinite(kcal) ? Math.round(kcal) : prev.kcal,
        custom: prev.custom || {}
      };
      count++;
    }
    return { state: nextState, importedCount: count };
  }

  /**
   * Generates 30 days of realistic weight & calorie data (true TDEE ~2450, mild ~400 kcal deficit)
   * so users can immediately explore KiloCal's charts and adaptive math.
   */
  function generateSampleData(currentState) {
    const next = JSON.parse(JSON.stringify(currentState));
    const today = KC.Calc.todayStr();
    const trueTdee = 2450;
    let trueWeight = 81.2;

    // Deterministic pseudo-random fluctuations so it looks realistic
    const noise = [0.2, -0.3, 0.4, 0.1, -0.4, 0.3, -0.1, 0.5, -0.2, -0.3, 0.2, 0.4, -0.2, 0.1, -0.3,
      0.2, -0.1, 0.3, -0.4, 0.1, 0.3, -0.2, -0.1, 0.2, -0.3, 0.4, -0.1, 0.2, -0.2, 0.0];
    const kcalOffsets = [-450, -380, -500, -420, -200, 120, -350, -480, -410, -390, -520, -430, 80, -300,
      -460, -400, -490, -370, -440, 150, -280, -470, -420, -390, -510, -360, 50, -410, -450, -380];

    for (let i = 29; i >= 0; i--) {
      const idx = 29 - i;
      const dateStr = KC.Calc.addDays(today, -i);
      const kcal = Math.round(trueTdee + kcalOffsets[idx]);
      trueWeight += (kcal - trueTdee) / 7700;
      const scaleWeight = Number((trueWeight + noise[idx]).toFixed(1));
      next.entries[dateStr] = {
        weight: scaleWeight,
        kcal,
        custom: {}
      };
    }

    next.settings.goalEnabled = true;
    next.settings.targetBalance = -400;
    next.settings.goalWeight = 78.0;
    next.settings.priorTdee = 2350;
    return next;
  }

  KC.Storage = {
    defaultState,
    load,
    save,
    getUsageStats,
    compactOlderThan,
    exportJSON,
    exportCSV,
    importFileText,
    generateSampleData
  };
})(window);
