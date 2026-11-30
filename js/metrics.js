/**
 * KiloCal — Modular Measurements Registry
 * Core metrics (weight, kcal) are built-in. Additional measurements (hip, waist, etc.)
 * can be registered dynamically and immediately integrate into the form, table, and charts.
 */
(function (global) {
  'use strict';

  const KC = (global.KiloCal = global.KiloCal || {});

  const PRESETS = {
    hip: { id: 'hip', name: 'Hip', unit: 'cm', step: '0.1', decimals: 1 },
    waist: { id: 'waist', name: 'Waist', unit: 'cm', step: '0.1', decimals: 1 },
    chest: { id: 'chest', name: 'Chest', unit: 'cm', step: '0.1', decimals: 1 },
    protein: { id: 'protein', name: 'Protein', unit: 'g', step: '1', decimals: 0 },
    steps: { id: 'steps', name: 'Steps', unit: 'steps', step: '100', decimals: 0 }
  };

  function slugify(name) {
    return String(name || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'metric_' + Date.now();
  }

  function createMetric(name, unit, options) {
    const cleanName = String(name || '').trim();
    const cleanUnit = String(unit || '').trim();
    const opts = options || {};
    const id = opts.id || slugify(cleanName);
    const decimals = typeof opts.decimals === 'number' ? opts.decimals : (cleanUnit === 'steps' || cleanUnit === 'g' ? 0 : 1);
    const step = opts.step || (decimals === 0 ? '1' : '0.1');
    return {
      id,
      name: cleanName,
      unit: cleanUnit,
      step,
      decimals,
      active: true
    };
  }

  function getPreset(key) {
    const p = PRESETS[key];
    return p ? Object.assign({ active: true }, p) : null;
  }

  function getActiveCustomMetrics(state) {
    return (state.metrics || []).filter((m) => m && m.active !== false);
  }

  KC.Metrics = {
    PRESETS,
    slugify,
    createMetric,
    getPreset,
    getActiveCustomMetrics
  };
})(window);
