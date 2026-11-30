/**
 * KiloCal — Adaptive TDEE, Trend Weight (EMA), and Rolling Energy Balance Engine
 *
 * Physics reference: 1 kg of body mass change ≈ 7,700 kcal.
 * Maintenance (TDEE) ≈ Avg Daily Intake - (Trend Weight Change * 7700 / Span Days).
 * During the first ~10 days, smoothly blends with the user's initial prior TDEE so
 * short-term water fluctuations don't produce wild estimates.
 */
(function (global) {
  'use strict';

  const KC = (global.KiloCal = global.KiloCal || {});
  const KCAL_PER_KG = 7700;
  const EMA_ALPHA = 0.16; // Responsive ~11-day exponential smoothing

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatDate(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseDate(str) {
    const parts = str.split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function todayStr() {
    return formatDate(new Date());
  }

  function addDays(dateStr, delta) {
    const d = parseDate(dateStr);
    d.setDate(d.getDate() + delta);
    return formatDate(d);
  }

  function daysBetween(startStr, endStr) {
    const ms = parseDate(endStr) - parseDate(startStr);
    return Math.round(ms / 86400000);
  }

  function shortDateLabel(dateStr) {
    const d = parseDate(dateStr);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  /**
   * Builds a sorted daily timeline with:
   * - scaleWeight, trendWeight (time-aware EMA)
   * - kcal
   * - estMaintenance (rolling adaptive TDEE at each date)
   * - balance (kcal - estMaintenance)
   */
  function analyze(state) {
    const entries = state.entries || {};
    const settings = state.settings || {};
    const windowDays = Math.max(7, Number(settings.tdeeWindow) || 14);
    const priorTdee = Number(settings.priorTdee) || null;

    const dates = Object.keys(entries).sort();
    if (dates.length === 0) {
      return {
        series: [],
        byDate: {},
        latest: null,
        summary: {
          currentTdee: null,
          tdeeConfidence: 'none',
          tdeeWindowUsed: 0,
          rolling7AvgKcal: null,
          rolling7AvgBalance: null,
          rolling7TotalBalance: null,
          rolling7DaysCount: 0,
          trendWeight: null,
          latestScaleWeight: null,
          weeklyWeightRate: null
        }
      };
    }

    // Step 1: Compute time-aware EMA trend weight across logged weight entries
    const series = [];
    let ema = null;
    let lastWeightDate = null;

    dates.forEach((date) => {
      const e = entries[date];
      const w = typeof e.weight === 'number' ? e.weight : null;
      const kcal = typeof e.kcal === 'number' ? e.kcal : null;

      if (w !== null) {
        if (ema === null) {
          ema = w;
        } else {
          // Adjust smoothing factor for multi-day gaps so skipped days don't skew EMA
          const gap = Math.max(1, daysBetween(lastWeightDate, date));
          const effAlpha = 1 - Math.pow(1 - EMA_ALPHA, gap);
          ema = ema + effAlpha * (w - ema);
        }
        lastWeightDate = date;
      }

      series.push({
        date,
        weight: w,
        trendWeight: ema !== null ? Number(ema.toFixed(3)) : null,
        kcal,
        custom: e.custom || {},
        estMaintenance: null,
        balance: null
      });
    });

    // Step 2: Compute adaptive maintenance (TDEE) at each point using rolling lookback
    series.forEach((pt, idx) => {
      const minDate = addDays(pt.date, -windowDays);
      // Gather points in [minDate, pt.date]
      const winPts = [];
      for (let j = idx; j >= 0; j--) {
        if (series[j].date < minDate) break;
        winPts.push(series[j]);
      }
      winPts.reverse();

      const weightPts = winPts.filter((p) => p.trendWeight !== null);
      const kcalPts = winPts.filter((p) => p.kcal !== null);

      if (weightPts.length >= 2 && kcalPts.length >= 2) {
        const firstW = weightPts[0];
        const lastW = weightPts[weightPts.length - 1];
        const spanDays = daysBetween(firstW.date, lastW.date);

        if (spanDays >= 2) {
          const avgKcal = kcalPts.reduce((s, p) => s + p.kcal, 0) / kcalPts.length;
          const deltaKg = lastW.trendWeight - firstW.trendWeight;
          const impliedDailyBalance = (deltaKg * KCAL_PER_KG) / spanDays;
          const rawObservedTdee = avgKcal - impliedDailyBalance;

          // Smooth ramp-up: blend with priorTdee during early days (< 10 days span)
          // so Day 3 water noise never causes unrealistic spikes.
          let tdee = rawObservedTdee;
          if (priorTdee && spanDays < 12) {
            const observedWeight = Math.min(1, Math.max(0, (spanDays - 1) / 11));
            tdee = priorTdee * (1 - observedWeight) + rawObservedTdee * observedWeight;
          }

          // Guardrail clamp for extreme outliers
          tdee = Math.max(800, Math.min(7000, Math.round(tdee)));
          pt.estMaintenance = tdee;
        }
      } else if (priorTdee && kcalPts.length >= 1) {
        // Fallback to prior on Day 1-2 if configured
        pt.estMaintenance = Math.round(priorTdee);
      }

      if (pt.kcal !== null && pt.estMaintenance !== null) {
        pt.balance = Math.round(pt.kcal - pt.estMaintenance);
      }
    });

    const byDate = {};
    series.forEach((p) => { byDate[p.date] = p; });

    const latest = series[series.length - 1];
    const latestDate = latest.date;

    // Step 3: Rolling 7-day summary ending at latest logged date (or today if recent)
    const refDate = latestDate > todayStr() ? latestDate : todayStr();
    const sevenDaysAgo = addDays(refDate, -6);
    let last7 = series.filter((p) => p.date >= sevenDaysAgo && p.date <= refDate);
    // If user hasn't logged in the last 7 calendar days, use the last 7 days ending at latestDate
    if (last7.length === 0) {
      const fallbackStart = addDays(latestDate, -6);
      last7 = series.filter((p) => p.date >= fallbackStart && p.date <= latestDate);
    }

    const last7KcalPts = last7.filter((p) => p.kcal !== null);
    const rolling7AvgKcal = last7KcalPts.length
      ? Math.round(last7KcalPts.reduce((s, p) => s + p.kcal, 0) / last7KcalPts.length)
      : null;

    // Latest TDEE and confidence
    let currentTdee = null;
    for (let i = series.length - 1; i >= 0; i--) {
      if (series[i].estMaintenance !== null) {
        currentTdee = series[i].estMaintenance;
        break;
      }
    }

    const totalSpan = daysBetween(series[0].date, latestDate) + 1;
    let tdeeConfidence = 'none';
    if (currentTdee !== null) {
      if (totalSpan >= 14 && series.length >= 10) tdeeConfidence = 'high';
      else if (totalSpan >= 6 && series.length >= 4) tdeeConfidence = 'building';
      else tdeeConfidence = 'initial';
    }

    const rolling7AvgBalance = (rolling7AvgKcal !== null && currentTdee !== null)
      ? Math.round(rolling7AvgKcal - currentTdee)
      : null;
    const rolling7TotalBalance = rolling7AvgBalance !== null ? rolling7AvgBalance * 7 : null;

    // Trend weight & weekly weight change rate
    const weightSeries = series.filter((p) => p.trendWeight !== null);
    const latestWeightPt = weightSeries.length ? weightSeries[weightSeries.length - 1] : null;
    let weeklyWeightRate = null;
    if (weightSeries.length >= 2) {
      // Compare latest trend weight to ~7-14 days earlier
      const targetLookback = addDays(latestWeightPt.date, -7);
      let refPt = weightSeries[0];
      for (let i = weightSeries.length - 2; i >= 0; i--) {
        refPt = weightSeries[i];
        if (weightSeries[i].date <= targetLookback) break;
      }
      const span = daysBetween(refPt.date, latestWeightPt.date);
      if (span >= 2) {
        weeklyWeightRate = Number((((latestWeightPt.trendWeight - refPt.trendWeight) / span) * 7).toFixed(2));
      }
    }

    return {
      series,
      byDate,
      latest,
      summary: {
        currentTdee,
        tdeeConfidence,
        tdeeWindowUsed: Math.min(windowDays, totalSpan),
        rolling7AvgKcal,
        rolling7AvgBalance,
        rolling7TotalBalance,
        rolling7DaysCount: last7KcalPts.length,
        trendWeight: latestWeightPt ? Number(latestWeightPt.trendWeight.toFixed(1)) : null,
        latestScaleWeight: latestWeightPt ? latestWeightPt.weight : null,
        weeklyWeightRate
      }
    };
  }

  function formatSignedKcal(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    const rounded = Math.round(val);
    if (rounded === 0) return '0 kcal';
    return (rounded > 0 ? '+' : '') + rounded.toLocaleString() + ' kcal';
  }

  KC.Calc = {
    KCAL_PER_KG,
    formatDate,
    parseDate,
    todayStr,
    addDays,
    daysBetween,
    shortDateLabel,
    analyze,
    formatSignedKcal
  };
})(window);
