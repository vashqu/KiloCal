/**
 * KiloCal — Adaptive TDEE, Trend Weight (EMA), and Rolling Energy Balance Engine
 *
 * Physics reference: 1 kg of body mass change ≈ 7,700 kcal.
 * Maintenance (TDEE) ≈ Avg Daily Intake - (Trend Weight Change * 7700 / Span Days).
 *
 * Gaps are filled for calculation only; filled values are never stored or exported.
 * - Weight: interpolated linearly between two real weigh-ins, never extrapolated.
 * - Intake: mean of the same day type (weekday/weekend) over the previous 28 days,
 *   shrunk toward the overall mean of those days.
 * During the first ~10 days, smoothly blends with the user's initial prior TDEE so
 * short-term water fluctuations don't produce wild estimates.
 */
(function (global) {
  'use strict';

  const KC = (global.KiloCal = global.KiloCal || {});
  const KCAL_PER_KG = 7700;
  const EMA_ALPHA = 0.16; // Responsive ~11-day exponential smoothing
  const FILL_LOOKBACK_DAYS = 28;
  const FILL_SHRINK_DAYS = 2; // Weight of the overall mean, in equivalent days
  const MATURE_SPAN_DAYS = 12; // Weigh-in span at which an estimate needs no blending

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

  function isWeekend(dateStr) {
    const day = parseDate(dateStr).getDay();
    return day === 0 || day === 6;
  }

  const sum = (nums) => nums.reduce((a, b) => a + b, 0);

  // Daily trend weight for every date from the first weigh-in to the last one
  function trendByDate(entries, weighDates) {
    const out = {};
    let ema = null;
    weighDates.forEach((date, i) => {
      const w = entries[date].weight;
      if (i === 0) {
        ema = w;
      } else {
        const prevDate = weighDates[i - 1];
        const prevW = entries[prevDate].weight;
        const gap = daysBetween(prevDate, date);
        for (let k = 1; k <= gap; k++) {
          ema += EMA_ALPHA * (prevW + ((w - prevW) * k) / gap - ema);
          out[addDays(prevDate, k)] = ema;
        }
      }
      out[date] = ema;
    });
    return out;
  }

  // Estimated intake for an unlogged date, using only earlier logged days
  function estimateKcal(entries, date) {
    const all = [];
    const sameType = [];
    const weekend = isWeekend(date);
    for (let k = 1; k <= FILL_LOOKBACK_DAYS; k++) {
      const d = addDays(date, -k);
      const e = entries[d];
      if (!e || typeof e.kcal !== 'number') continue;
      all.push(e.kcal);
      if (isWeekend(d) === weekend) sameType.push(e.kcal);
    }
    if (!all.length) return null;
    const overall = sum(all) / all.length;
    return (sum(sameType) + FILL_SHRINK_DAYS * overall) / (sameType.length + FILL_SHRINK_DAYS);
  }

  // Average intake over every calendar day in [from, to], estimating unlogged days
  function averageIntake(entries, from, to) {
    const values = [];
    let logged = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const e = entries[d];
      if (e && typeof e.kcal === 'number') {
        values.push(e.kcal);
        logged++;
      } else {
        const est = estimateKcal(entries, d);
        if (est !== null) values.push(est);
      }
    }
    return { avg: values.length ? sum(values) / values.length : null, logged, days: values.length };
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
    const windowDays = Math.max(7, Number(settings.tdeeWindow) || 21);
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
          rolling7DaysTotal: 0,
          tdeeDaysLogged: 0,
          tdeeDaysTotal: 0,
          trendWeight: null,
          latestScaleWeight: null,
          weeklyWeightRate: null,
          weeklyWeightPct: null,
          paceSettled: false
        }
      };
    }

    // Step 1: Time-aware EMA trend weight, interpolating between weigh-ins
    const weighDates = dates.filter((d) => typeof entries[d].weight === 'number');
    const trend = trendByDate(entries, weighDates);

    const series = dates.map((date) => {
      const e = entries[date];
      return {
        date,
        weight: typeof e.weight === 'number' ? e.weight : null,
        trendWeight: date in trend ? Number(trend[date].toFixed(3)) : null,
        kcal: typeof e.kcal === 'number' ? e.kcal : null,
        custom: e.custom || {},
        estMaintenance: null,
        balance: null
      };
    });

    // Step 2: Compute adaptive maintenance (TDEE) at each point using rolling lookback
    const firstKcalDate = dates.find((d) => typeof entries[d].kcal === 'number');
    let lastEstimate = null;
    let matureEstimate = null;
    // How the newest estimate was made: 'initial' (prior only), 'building', 'high' or 'held'
    let tdeeConfidence = 'none';
    let tdeeSpanDays = 0;
    let intakeCoverage = { logged: 0, days: 0 };

    series.forEach((pt, idx) => {
      const minDate = addDays(pt.date, -windowDays);
      // Gather points in [minDate, pt.date]
      const winPts = [];
      for (let j = idx; j >= 0; j--) {
        if (series[j].date < minDate) break;
        winPts.push(series[j]);
      }
      winPts.reverse();

      // Only real weigh-ins may start or end the weight change
      const weightPts = winPts.filter((p) => p.weight !== null);
      const kcalCount = winPts.filter((p) => p.kcal !== null).length;
      const spanDays = weightPts.length >= 2
        ? daysBetween(weightPts[0].date, weightPts[weightPts.length - 1].date)
        : 0;

      // A morning weigh-in reflects food up to the day before, so intake runs from the first
      // weigh-in to the day before the last one. A half-logged today is therefore left out.
      let intake = null;
      if (spanDays >= 2 && firstKcalDate) {
        const from = weightPts[0].date > firstKcalDate ? weightPts[0].date : firstKcalDate;
        intake = averageIntake(entries, from, addDays(weightPts[weightPts.length - 1].date, -1));
      }

      if (intake && intake.logged >= 2) {
        const deltaKg = weightPts[weightPts.length - 1].trendWeight - weightPts[0].trendWeight;
        const rawObservedTdee = intake.avg - (deltaKg * KCAL_PER_KG) / spanDays;

        // Short weigh-in spans are noisy: blend with the last full-span estimate,
        // or with the user's prior during the first days
        let tdee = rawObservedTdee;
        const anchor = matureEstimate !== null ? matureEstimate : priorTdee;
        if (anchor && spanDays < MATURE_SPAN_DAYS) {
          const observedWeight = Math.min(1, Math.max(0, (spanDays - 1) / (MATURE_SPAN_DAYS - 1)));
          tdee = anchor * (1 - observedWeight) + rawObservedTdee * observedWeight;
        }

        // Guardrail clamp for extreme outliers
        tdee = Math.max(800, Math.min(7000, Math.round(tdee)));
        pt.estMaintenance = tdee;
        lastEstimate = tdee;
        if (spanDays >= MATURE_SPAN_DAYS) matureEstimate = tdee;
        tdeeConfidence = spanDays >= MATURE_SPAN_DAYS ? 'high' : 'building';
        tdeeSpanDays = spanDays;
        intakeCoverage = intake;
      } else if (lastEstimate !== null) {
        // Too few recent weigh-ins or calories: hold the last estimate
        pt.estMaintenance = lastEstimate;
        tdeeConfidence = 'held';
      } else if (priorTdee && kcalCount >= 1) {
        // Fallback to prior on Day 1-2 if configured
        pt.estMaintenance = Math.round(priorTdee);
        tdeeConfidence = 'initial';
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
    // If user hasn't logged in the last 7 calendar days, use the last 7 days ending at latestDate
    const endDate = latestDate < addDays(refDate, -6) ? latestDate : refDate;
    const startDate = addDays(endDate, -6);
    // Days after the latest entry are not gaps yet, so they are not estimated
    const fillEnd = endDate < latestDate ? endDate : latestDate;
    const week = firstKcalDate
      ? averageIntake(entries, startDate > firstKcalDate ? startDate : firstKcalDate, fillEnd)
      : { avg: null, logged: 0, days: 0 };
    const rolling7AvgKcal = week.logged ? Math.round(week.avg) : null;

    // Latest TDEE
    let currentTdee = null;
    for (let i = series.length - 1; i >= 0; i--) {
      if (series[i].estMaintenance !== null) {
        currentTdee = series[i].estMaintenance;
        break;
      }
    }

    const rolling7AvgBalance = (rolling7AvgKcal !== null && currentTdee !== null)
      ? Math.round(rolling7AvgKcal - currentTdee)
      : null;
    const rolling7TotalBalance = rolling7AvgBalance !== null ? rolling7AvgBalance * 7 : null;

    // Trend weight & weekly weight change rate
    const weightSeries = series.filter((p) => p.weight !== null);
    const latestWeightPt = weightSeries.length ? weightSeries[weightSeries.length - 1] : null;
    let weeklyWeightRate = null;
    let weeklyWeightPct = null;
    let paceSettled = false;
    if (weightSeries.length >= 2) {
      // Measured over the adaptive window, because a single week is mostly water noise
      const windowStart = addDays(latestWeightPt.date, -windowDays);
      const refPt = weightSeries.find((p) => p.date >= windowStart);
      const span = daysBetween(refPt.date, latestWeightPt.date);
      if (span >= 2) {
        const rate = ((latestWeightPt.trendWeight - refPt.trendWeight) / span) * 7;
        weeklyWeightRate = Number(rate.toFixed(2));
        weeklyWeightPct = Number(((rate / latestWeightPt.trendWeight) * 100).toFixed(1));
        paceSettled = span >= MATURE_SPAN_DAYS;
      }
    }

    return {
      series,
      byDate,
      latest,
      summary: {
        currentTdee,
        tdeeConfidence,
        tdeeWindowUsed: tdeeSpanDays,
        rolling7AvgKcal,
        rolling7AvgBalance,
        rolling7TotalBalance,
        rolling7DaysCount: week.logged,
        rolling7DaysTotal: week.days,
        tdeeDaysLogged: intakeCoverage.logged,
        tdeeDaysTotal: intakeCoverage.days,
        trendWeight: latestWeightPt ? Number(latestWeightPt.trendWeight.toFixed(1)) : null,
        latestScaleWeight: latestWeightPt ? latestWeightPt.weight : null,
        weeklyWeightRate,
        weeklyWeightPct,
        paceSettled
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
