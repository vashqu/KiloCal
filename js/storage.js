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
      version: 2,
      entries: {},        // { "YYYY-MM-DD": { weight: number|null, kcal: number|null, custom: { [id]: number } } }
      weeklyArchive: [],  // [ { weekStart, weekEnd, avgWeight, trendWeightEnd, avgKcal, daysLogged, customAvgs } ]
      metrics: [],        // Custom modular metrics
      settings: {
        theme: null,          // 'light' | 'dark' | null (auto)
        goalEnabled: true,
        targetBalance: -400,  // kcal/day (-400 = deficit)
        goalWeight: null,     // kg or null
        priorTdee: 2250,      // initial stabilizing prior (kcal)
        tdeeWindow: 21,       // rolling lookback window (days)
        compactAfterDays: 365 // 0 = only if > 2 MB
      }
    };
  }

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  function numberMap(obj) {
    const out = {};
    if (isObject(obj)) {
      Object.keys(obj).forEach((k) => {
        if (numOrNull(obj[k]) !== null) out[k] = obj[k];
      });
    }
    return out;
  }

  // Stored and imported data is untrusted: keep only well-formed values.
  function cleanEntries(entries) {
    const out = {};
    if (isObject(entries)) {
      Object.keys(entries).forEach((date) => {
        const e = entries[date];
        if (!DATE_RE.test(date) || !isObject(e)) return;
        out[date] = { weight: numOrNull(e.weight), kcal: numOrNull(e.kcal), custom: numberMap(e.custom) };
      });
    }
    return out;
  }

  function cleanStats(stats) {
    const src = isObject(stats) ? stats : {};
    return { sum: numOrNull(src.sum) || 0, count: numOrNull(src.count) || 0 };
  }

  // `base` holds totals from records archived before per-day values were kept
  function cleanBase(base) {
    const custom = {};
    if (isObject(base.custom)) {
      Object.keys(base.custom).forEach((k) => { custom[k] = cleanStats(base.custom[k]); });
    }
    return {
      days: numOrNull(base.days) || 0,
      weight: cleanStats(base.weight),
      kcal: cleanStats(base.kcal),
      custom
    };
  }

  // Older records only stored averages, so their per-value counts are assumed to equal daysLogged
  function baseFromAverages(w) {
    const days = numOrNull(w.daysLogged) || 0;
    const stats = (avg) => (numOrNull(avg) !== null ? { sum: avg * days, count: days } : { sum: 0, count: 0 });
    const custom = {};
    const avgs = numberMap(w.customAvgs);
    Object.keys(avgs).forEach((k) => { custom[k] = stats(avgs[k]); });
    return { days, weight: stats(w.avgWeight), kcal: stats(w.avgKcal), custom };
  }

  function summarizeWeek(weekStart, base, days) {
    const dayList = Object.keys(days).sort().map((d) => days[d]);
    const average = (baseStats, values, digits) => {
      const nums = values.filter((v) => typeof v === 'number');
      const count = (baseStats ? baseStats.count : 0) + nums.length;
      if (!count) return null;
      const sum = nums.reduce((a, b) => a + b, baseStats ? baseStats.sum : 0);
      return Number((sum / count).toFixed(digits));
    };

    const keys = new Set(Object.keys(base ? base.custom : {}));
    dayList.forEach((d) => Object.keys(d.custom).forEach((k) => keys.add(k)));
    const customAvgs = {};
    keys.forEach((k) => {
      const avg = average(base && base.custom[k], dayList.map((d) => d.custom[k]), 2);
      if (avg !== null) customAvgs[k] = avg;
    });

    const record = {
      weekStart,
      weekEnd: KC.Calc.addDays(weekStart, 6),
      avgWeight: average(base && base.weight, dayList.map((d) => d.weight), 2),
      avgKcal: average(base && base.kcal, dayList.map((d) => d.kcal), 0),
      daysLogged: (base ? base.days : 0) + dayList.length,
      customAvgs,
      days
    };
    if (base) record.base = base;
    return record;
  }

  function cleanArchive(archive) {
    if (!Array.isArray(archive)) return [];
    return archive
      .filter((w) => isObject(w) && DATE_RE.test(w.weekStart))
      .map((w) => {
        let base = null;
        if (isObject(w.base)) base = cleanBase(w.base);
        else if (!isObject(w.days)) base = baseFromAverages(w);
        return summarizeWeek(w.weekStart, base, cleanEntries(w.days));
      });
  }

  // Combine two archives without dropping weeks or days; `incoming` wins on conflicts
  function mergeArchives(current, incoming) {
    const map = {};
    cleanArchive(current).forEach((w) => { map[w.weekStart] = w; });
    cleanArchive(incoming).forEach((w) => {
      const prev = map[w.weekStart];
      map[w.weekStart] = prev
        ? summarizeWeek(w.weekStart, w.base || prev.base || null, Object.assign({}, prev.days, w.days))
        : w;
    });
    return Object.values(map).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  }

  function cleanMetrics(metrics) {
    if (!Array.isArray(metrics)) return [];
    return metrics
      .filter((m) => isObject(m) && m.id && m.name)
      .map((m) => {
        const decimals = Number.isInteger(m.decimals) && m.decimals >= 0 && m.decimals <= 6 ? m.decimals : 1;
        return {
          id: String(m.id),
          name: String(m.name),
          unit: String(m.unit || ''),
          step: String(m.step || (decimals === 0 ? '1' : '0.1')),
          decimals,
          active: m.active !== false
        };
      });
  }

  // Version 1 saved the old 14-day default with every log. Drop it once so the 21-day
  // default applies; a 14-day window chosen after that is kept.
  function savedSettings(data) {
    const settings = Object.assign({}, data.settings);
    if (!(data.version >= 2) && settings.tdeeWindow === 14) delete settings.tdeeWindow;
    return settings;
  }

  function readStored() {
    try {
      return global.localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      console.warn('KiloCal: localStorage is not readable.', e);
      return null;
    }
  }

  function load() {
    try {
      const raw = readStored();
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        version: base.version,
        entries: cleanEntries(parsed.entries),
        weeklyArchive: cleanArchive(parsed.weeklyArchive),
        metrics: cleanMetrics(parsed.metrics),
        settings: Object.assign({}, base.settings, savedSettings(parsed))
      };
    } catch (e) {
      console.warn('KiloCal: Failed to read localStorage, starting fresh.', e);
      return defaultState();
    }
  }

  // Returns false if the browser refused the write (storage blocked or full)
  function save(state) {
    // Run lightweight age/size auto-compaction before persisting
    autoCompactIfNeeded(state);
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      console.warn('KiloCal: Failed to write localStorage.', e);
      return false;
    }
  }

  function getUsageStats() {
    const raw = readStored() || '';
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
      if (!buckets[ws]) buckets[ws] = {};
      buckets[ws][dateStr] = state.entries[dateStr];
    });

    const existingMap = {};
    (state.weeklyArchive || []).forEach((w) => {
      existingMap[w.weekStart] = w;
    });

    Object.keys(buckets).forEach((ws) => {
      const prev = existingMap[ws];
      let base = null;
      if (prev) base = prev.base || (prev.days ? null : baseFromAverages(prev));
      const days = Object.assign({}, prev && prev.days, cleanEntries(buckets[ws]));
      existingMap[ws] = summarizeWeek(ws, base, days);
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

  // CSV is split on commas without quoting, so headers must not contain them
  const csvSafe = (s) => String(s).replace(/[,"\r\n]+/g, ' ').trim();
  const csvHeader = (m) => csvSafe(m.id) + (m.unit ? ' [' + csvSafe(m.unit) + ']' : '');

  function exportCSV(state) {
    const customMetrics = state.metrics || [];
    const headers = ['date', 'weight_kg', 'intake_kcal'].concat(
      customMetrics.map(csvHeader)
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
      const imported = cleanEntries(parsed.entries);
      merged.entries = Object.assign({}, currentState.entries, imported);
      merged.weeklyArchive = mergeArchives(currentState.weeklyArchive, parsed.weeklyArchive);
      // Keep metrics that only exist locally so their logged values stay visible
      const metricMap = new Map();
      cleanMetrics(currentState.metrics).concat(cleanMetrics(parsed.metrics))
        .forEach((m) => metricMap.set(m.id, m));
      merged.metrics = Array.from(metricMap.values());
      merged.settings = Object.assign({}, merged.settings, currentState.settings, savedSettings(parsed));
      return { state: merged, importedCount: Object.keys(imported).length };
    }

    // CSV Import
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) throw new Error('CSV file has no data rows.');
    const rawHeaders = lines[0].replace(/^﻿/, '').split(',').map((h) => h.trim().replace(/^"(.*)"$/, '$1'));
    const headers = rawHeaders.map((h) => h.toLowerCase());
    const findColumn = (exact, fallback) => {
      const i = headers.indexOf(exact);
      return i !== -1 ? i : headers.findIndex(fallback);
    };
    const dateIdx = headers.indexOf('date');
    const weightIdx = findColumn('weight_kg', (h) => h.startsWith('weight'));
    const kcalIdx = findColumn('intake_kcal', (h) => /(^|[^a-z])(kcal|cals?|calories)($|[^a-z])/.test(h));

    if (dateIdx === -1) throw new Error('CSV must include a "date" column (YYYY-MM-DD).');

    let count = 0;
    const nextState = JSON.parse(JSON.stringify(currentState));
    const rows = lines.slice(1).map((line) => line.split(',').map((c) => c.trim()));
    const toNumber = (v) => {
      const n = v === undefined || v === '' ? NaN : Number(v);
      return Number.isFinite(n) ? n : null;
    };

    // Every other column with numeric values is a custom measurement
    const customColumns = [];
    rawHeaders.forEach((header, idx) => {
      if (!header || idx === dateIdx || idx === weightIdx || idx === kcalIdx) return;
      if (!rows.some((cols) => toNumber(cols[idx]) !== null)) return;

      const lower = headers[idx];
      // Match current headers ("id [unit]") and ones from earlier exports ("id_unit")
      const matches = (m) => [csvHeader(m), m.id + (m.unit ? '_' + m.unit : ''), m.id]
        .some((h) => h.toLowerCase() === lower);
      let metric = nextState.metrics.find(matches);
      if (!metric) {
        const preset = Object.values(KC.Metrics.PRESETS).find(matches);
        const bracket = header.match(/^(.*?)\s*\[(.*)\]$/);
        if (preset) metric = KC.Metrics.getPreset(preset.id);
        else if (bracket) metric = KC.Metrics.createMetric(bracket[1], bracket[2], { id: bracket[1] });
        else metric = KC.Metrics.createMetric(header, '', { id: header });
        const sameId = nextState.metrics.find((m) => m.id === metric.id);
        if (sameId) metric = sameId;
        else nextState.metrics.push(metric);
      }
      customColumns.push({ idx, id: metric.id });
    });

    rows.forEach((cols) => {
      const dateStr = cols[dateIdx];
      if (!DATE_RE.test(dateStr)) return;

      const weight = weightIdx >= 0 ? toNumber(cols[weightIdx]) : null;
      const kcal = kcalIdx >= 0 ? toNumber(cols[kcalIdx]) : null;
      const custom = {};
      customColumns.forEach((c) => {
        const v = toNumber(cols[c.idx]);
        if (v !== null) custom[c.id] = v;
      });
      if (weight === null && kcal === null && Object.keys(custom).length === 0) return;

      const prev = nextState.entries[dateStr] || { weight: null, kcal: null, custom: {} };
      nextState.entries[dateStr] = {
        weight: weight !== null ? weight : prev.weight,
        kcal: kcal !== null ? Math.round(kcal) : prev.kcal,
        custom: Object.assign({}, prev.custom, custom)
      };
      count++;
    });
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
