/**
 * KiloCal — Lightweight Interactive SVG Charts (Zero External Dependencies)
 * Renders:
 *  1) Weight & Trend (EMA) chart + optional Goal Weight line
 *  2) Calorie Intake bars (color-coded deficit/surplus) + Adaptive Maintenance line + optional target line
 *  3) Custom Modular Metric chart (e.g. Hip, Waist, Steps)
 */
(function (global) {
  'use strict';

  const KC = (global.KiloCal = global.KiloCal || {});
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => node.setAttribute(k, String(attrs[k])));
    }
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function filterByRange(series, range) {
    if (!series.length || range === 'all') return series;
    const days = Number(range) || 30;
    const latestDate = series[series.length - 1].date;
    const cutoff = KC.Calc.addDays(latestDate, -(days - 1));
    return series.filter((p) => p.date >= cutoff);
  }

  function showTooltip(event, html) {
    const tip = document.getElementById('chart-tooltip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.classList.remove('hidden');

    const pad = 12;
    let x = event.clientX + pad;
    let y = event.clientY + pad;
    const rect = tip.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - 8) x = event.clientX - rect.width - pad;
    if (y + rect.height > window.innerHeight - 8) y = event.clientY - rect.height - pad;
    tip.style.left = Math.max(8, x) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  }

  function hideTooltip() {
    const tip = document.getElementById('chart-tooltip');
    if (tip) tip.classList.add('hidden');
  }

  function renderWeightChart(container, series, range, goalWeight) {
    container.innerHTML = '';
    const pts = filterByRange(series, range).filter((p) => p.weight !== null || p.trendWeight !== null);

    if (pts.length < 2) {
      container.innerHTML = '<div class="chart-empty">Log at least 2 days of weight to see your trend chart.</div>';
      return { deltaText: '' };
    }

    const W = 480;
    const H = 220;
    const pad = { top: 14, right: 14, bottom: 26, left: 42 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const vals = [];
    pts.forEach((p) => {
      if (p.weight !== null) vals.push(p.weight);
      if (p.trendWeight !== null) vals.push(p.trendWeight);
    });
    if (typeof goalWeight === 'number' && Number.isFinite(goalWeight)) {
      vals.push(goalWeight);
    }

    let minY = Math.min.apply(null, vals);
    let maxY = Math.max.apply(null, vals);
    if (maxY - minY < 1) {
      minY -= 0.5;
      maxY += 0.5;
    } else {
      const margin = (maxY - minY) * 0.12;
      minY -= margin;
      maxY += margin;
    }

    const xOf = (i) => pad.left + (pts.length === 1 ? plotW / 2 : (i / (pts.length - 1)) * plotW);
    const yOf = (v) => pad.top + ((maxY - v) / (maxY - minY)) * plotH;

    const svg = el('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });

    // Horizontal grid lines (4 ticks)
    for (let t = 0; t <= 3; t++) {
      const v = minY + ((maxY - minY) * t) / 3;
      const y = yOf(v);
      svg.appendChild(el('line', { x1: pad.left, y1: y, x2: W - pad.right, y2: y, class: 'chart-grid-line' }));
      svg.appendChild(el('text', { x: pad.left - 6, y: y + 3, 'text-anchor': 'end', class: 'chart-axis-text' }, v.toFixed(1)));
    }

    // X-axis labels (first, middle, last)
    const labelIdx = [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
    labelIdx.forEach((idx, pos) => {
      const anchor = pos === 0 ? 'start' : pos === 2 ? 'end' : 'middle';
      svg.appendChild(el('text', {
        x: xOf(idx),
        y: H - 6,
        'text-anchor': anchor,
        class: 'chart-axis-text'
      }, KC.Calc.shortDateLabel(pts[idx].date)));
    });

    // Optional Goal Weight dashed line
    if (typeof goalWeight === 'number' && Number.isFinite(goalWeight)) {
      const gy = yOf(goalWeight);
      svg.appendChild(el('line', {
        x1: pad.left, y1: gy, x2: W - pad.right, y2: gy,
        stroke: 'var(--deficit)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4', opacity: 0.85
      }));
    }

    // Trend weight path
    const trendD = pts
      .map((p, i) => (p.trendWeight !== null ? `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p.trendWeight).toFixed(1)}` : ''))
      .filter(Boolean)
      .join(' ');
    if (trendD) {
      svg.appendChild(el('path', {
        d: trendD, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      }));
    }

    // Scale weight dots + interactive hover targets
    pts.forEach((p, i) => {
      const cx = xOf(i);
      if (p.weight !== null) {
        svg.appendChild(el('circle', {
          cx, cy: yOf(p.weight), r: 3.2,
          fill: 'var(--text-muted)', opacity: 0.65
        }));
      }

      const hit = el('rect', {
        x: Math.max(pad.left, cx - plotW / (pts.length * 2)),
        y: pad.top,
        width: Math.max(8, plotW / pts.length),
        height: plotH,
        fill: 'transparent',
        style: 'cursor: crosshair'
      });

      hit.addEventListener('mousemove', (ev) => {
        const html = `
          <div class="tooltip-date">${KC.Calc.shortDateLabel(p.date)}</div>
          <div class="tooltip-row"><span>Scale</span><strong>${p.weight !== null ? p.weight.toFixed(1) + ' kg' : '—'}</strong></div>
          <div class="tooltip-row"><span>Trend</span><strong>${p.trendWeight !== null ? p.trendWeight.toFixed(1) + ' kg' : '—'}</strong></div>
        `;
        showTooltip(ev, html);
      });
      hit.addEventListener('mouseleave', hideTooltip);
      svg.appendChild(hit);
    });

    container.appendChild(svg);

    const firstT = pts[0].trendWeight;
    const lastT = pts[pts.length - 1].trendWeight;
    const delta = firstT !== null && lastT !== null ? lastT - firstT : null;
    const deltaText = delta !== null
      ? `${delta > 0 ? '+' : ''}${delta.toFixed(1)} kg in range`
      : '';
    return { deltaText };
  }

  function renderKcalChart(container, series, range, targetKcal) {
    container.innerHTML = '';
    const pts = filterByRange(series, range).filter((p) => p.kcal !== null);

    if (pts.length < 1) {
      container.innerHTML = '<div class="chart-empty">Log your daily calories to see intake vs. maintenance.</div>';
      return { avgText: '' };
    }

    const W = 480;
    const H = 220;
    const pad = { top: 14, right: 14, bottom: 26, left: 46 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const vals = [0];
    pts.forEach((p) => {
      vals.push(p.kcal);
      if (p.estMaintenance !== null) vals.push(p.estMaintenance);
    });
    if (typeof targetKcal === 'number' && Number.isFinite(targetKcal)) {
      vals.push(targetKcal);
    }

    const maxY = Math.max(1500, Math.ceil((Math.max.apply(null, vals) * 1.12) / 250) * 250);
    const minY = 0;

    const slotW = plotW / pts.length;
    const barW = Math.max(3, Math.min(22, slotW * 0.68));
    const xCenter = (i) => pad.left + slotW * i + slotW / 2;
    const yOf = (v) => pad.top + ((maxY - v) / (maxY - minY)) * plotH;

    const svg = el('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });

    // Grid lines
    for (let t = 0; t <= 3; t++) {
      const v = Math.round((maxY * t) / 3);
      const y = yOf(v);
      svg.appendChild(el('line', { x1: pad.left, y1: y, x2: W - pad.right, y2: y, class: 'chart-grid-line' }));
      svg.appendChild(el('text', { x: pad.left - 6, y: y + 3, 'text-anchor': 'end', class: 'chart-axis-text' }, v));
    }

    // X-axis labels
    const labelIdx = pts.length === 1 ? [0] : [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
    labelIdx.forEach((idx, pos) => {
      const anchor = pos === 0 ? 'start' : pos === labelIdx.length - 1 ? 'end' : 'middle';
      svg.appendChild(el('text', {
        x: xCenter(idx),
        y: H - 6,
        'text-anchor': anchor,
        class: 'chart-axis-text'
      }, KC.Calc.shortDateLabel(pts[idx].date)));
    });

    // Bars
    pts.forEach((p, i) => {
      const cx = xCenter(i);
      const y = yOf(p.kcal);
      const h = Math.max(1, yOf(0) - y);
      const isSurplus = p.estMaintenance !== null && p.kcal > p.estMaintenance;
      const fill = p.estMaintenance === null ? 'var(--accent)' : (isSurplus ? 'var(--surplus)' : 'var(--deficit)');

      const bar = el('rect', {
        x: (cx - barW / 2).toFixed(1),
        y: y.toFixed(1),
        width: barW.toFixed(1),
        height: h.toFixed(1),
        rx: Math.min(3, barW / 3),
        fill,
        opacity: 0.85,
        style: 'cursor: crosshair'
      });

      bar.addEventListener('mousemove', (ev) => {
        const balText = p.balance !== null ? KC.Calc.formatSignedKcal(p.balance) : '—';
        const html = `
          <div class="tooltip-date">${KC.Calc.shortDateLabel(p.date)}</div>
          <div class="tooltip-row"><span>Intake</span><strong>${p.kcal.toLocaleString()} kcal</strong></div>
          <div class="tooltip-row"><span>Maintenance</span><strong>${p.estMaintenance ? p.estMaintenance.toLocaleString() + ' kcal' : '—'}</strong></div>
          <div class="tooltip-row"><span>Balance</span><strong>${balText}</strong></div>
        `;
        showTooltip(ev, html);
      });
      bar.addEventListener('mouseleave', hideTooltip);
      svg.appendChild(bar);
    });

    // Optional daily target dashed line
    if (typeof targetKcal === 'number' && Number.isFinite(targetKcal)) {
      const ty = yOf(targetKcal);
      svg.appendChild(el('line', {
        x1: pad.left, y1: ty, x2: W - pad.right, y2: ty,
        stroke: 'var(--text)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none'
      }));
    }

    // Adaptive Maintenance Line
    const tdeePts = pts
      .map((p, i) => (p.estMaintenance !== null ? { x: xCenter(i), y: yOf(p.estMaintenance) } : null))
      .filter(Boolean);

    if (tdeePts.length >= 2) {
      const d = tdeePts.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
      svg.appendChild(el('path', {
        d, fill: 'none', stroke: 'var(--tdee-line)', 'stroke-width': 2.2, 'stroke-linecap': 'round'
      }));
    } else if (tdeePts.length === 1) {
      svg.appendChild(el('line', {
        x1: pad.left, y1: tdeePts[0].y, x2: W - pad.right, y2: tdeePts[0].y,
        stroke: 'var(--tdee-line)', 'stroke-width': 2, 'stroke-dasharray': '4 3'
      }));
    }

    container.appendChild(svg);

    const avg = Math.round(pts.reduce((s, p) => s + p.kcal, 0) / pts.length);
    return { avgText: `Avg ${avg.toLocaleString()} kcal/d` };
  }

  function renderCustomMetricChart(container, series, range, metric) {
    container.innerHTML = '';
    const pts = filterByRange(series, range).filter((p) => p.custom && typeof p.custom[metric.id] === 'number');

    if (pts.length < 2) {
      container.innerHTML = `<div class="chart-empty">Log at least 2 entries for ${escapeHtml(metric.name)} to view its chart.</div>`;
      return { metaText: '' };
    }

    const W = 960;
    const H = 200;
    const pad = { top: 14, right: 16, bottom: 26, left: 46 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const vals = pts.map((p) => p.custom[metric.id]);
    let minY = Math.min.apply(null, vals);
    let maxY = Math.max.apply(null, vals);
    if (maxY === minY) { minY -= 1; maxY += 1; }
    else {
      const m = (maxY - minY) * 0.12;
      minY -= m;
      maxY += m;
    }

    const xOf = (i) => pad.left + (i / (pts.length - 1)) * plotW;
    const yOf = (v) => pad.top + ((maxY - v) / (maxY - minY)) * plotH;

    const svg = el('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });

    for (let t = 0; t <= 3; t++) {
      const v = minY + ((maxY - minY) * t) / 3;
      const y = yOf(v);
      svg.appendChild(el('line', { x1: pad.left, y1: y, x2: W - pad.right, y2: y, class: 'chart-grid-line' }));
      svg.appendChild(el('text', { x: pad.left - 6, y: y + 3, 'text-anchor': 'end', class: 'chart-axis-text' }, v.toFixed(metric.decimals)));
    }

    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p.custom[metric.id]).toFixed(1)}`).join(' ');
    svg.appendChild(el('path', { d, fill: 'none', stroke: 'var(--custom-line)', 'stroke-width': 2.4 }));

    pts.forEach((p, i) => {
      const val = p.custom[metric.id];
      const dot = el('circle', { cx: xOf(i), cy: yOf(val), r: 4, fill: 'var(--custom-line)', style: 'cursor: crosshair' });
      dot.addEventListener('mousemove', (ev) => {
        showTooltip(ev, `
          <div class="tooltip-date">${KC.Calc.shortDateLabel(p.date)}</div>
          <div class="tooltip-row"><span>${escapeHtml(metric.name)}</span><strong>${val.toFixed(metric.decimals)} ${escapeHtml(metric.unit)}</strong></div>
        `);
      });
      dot.addEventListener('mouseleave', hideTooltip);
      svg.appendChild(dot);
    });

    container.appendChild(svg);

    const delta = vals[vals.length - 1] - vals[0];
    return {
      metaText: `${delta > 0 ? '+' : ''}${delta.toFixed(metric.decimals)} ${metric.unit} in range`
    };
  }

  KC.Charts = {
    renderWeightChart,
    renderKcalChart,
    renderCustomMetricChart
  };
})(window);
