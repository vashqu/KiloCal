/**
 * KiloCal — Main Application Controller
 */
(function (global) {
  'use strict';

  const KC = (global.KiloCal = global.KiloCal || {});

  let state = null;
  let analysis = null;
  let selectedDate = null;
  let chartRange = '30';
  let historyTab = 'daily'; // 'daily' | 'weekly'
  let selectedCustomChartId = '';

  const MIN_TARGET_KCAL = 1000;
  const MAX_LOSS_PCT_PER_WEEK = 1; // Faster loss raises the risk of losing muscle

  const $ = (id) => document.getElementById(id);

  function init() {
    state = KC.Storage.load();
    selectedDate = KC.Calc.todayStr();
    applyTheme(state.settings.theme);
    bindEvents();
    renderCustomEntryInputs();
    loadDateIntoForm(selectedDate);
    refreshAll();
  }

  /* ---------------- Persistence ---------------- */
  function persist() {
    const ok = KC.Storage.save(state);
    if (!ok) {
      alert('KiloCal could not save. Browser storage may be blocked or full. Your latest changes will be lost when this page closes, so use Data → Export JSON to keep a copy.');
    }
    return ok;
  }

  /* ---------------- Theme ---------------- */
  function getEffectiveTheme() {
    if (state.settings.theme === 'dark' || state.settings.theme === 'light') {
      return state.settings.theme;
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(pref) {
    const theme = pref || getEffectiveTheme();
    document.documentElement.setAttribute('data-theme', theme);
    const icon = $('theme-icon');
    if (icon) icon.textContent = theme === 'dark' ? '☀' : '☾';
  }

  function toggleTheme() {
    const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark';
    state.settings.theme = next;
    applyTheme(next);
    persist();
  }

  /* ---------------- Entry Form ---------------- */
  function renderCustomEntryInputs() {
    const wrap = $('custom-entry-fields');
    wrap.innerHTML = '';
    const activeMetrics = KC.Metrics.getActiveCustomMetrics(state);
    activeMetrics.forEach((m) => {
      const label = document.createElement('label');
      label.className = 'field';
      label.innerHTML = `
        <span class="field-label">${escapeHtml(m.name)} ${m.unit ? `<small>(${escapeHtml(m.unit)})</small>` : ''}</span>
        <input data-custom-id="${escapeHtml(m.id)}" type="number" step="${escapeHtml(m.step)}" placeholder="Optional" inputmode="decimal" />
      `;
      wrap.appendChild(label);
    });
  }

  function loadDateIntoForm(dateStr) {
    selectedDate = dateStr;
    $('entry-date').value = dateStr;
    const entry = state.entries[dateStr];

    $('entry-weight').value = entry && typeof entry.weight === 'number' ? entry.weight : '';
    $('entry-kcal').value = entry && typeof entry.kcal === 'number' ? entry.kcal : '';

    document.querySelectorAll('#custom-entry-fields input[data-custom-id]').forEach((inp) => {
      const id = inp.getAttribute('data-custom-id');
      const val = entry && entry.custom && typeof entry.custom[id] === 'number' ? entry.custom[id] : '';
      inp.value = val;
    });

    $('entry-delete').classList.toggle('hidden', !entry);
    updateSelectedDayKpi();
  }

  function saveCurrentEntry(ev) {
    ev.preventDefault();
    const dateStr = $('entry-date').value;
    if (!dateStr) return;

    const wRaw = $('entry-weight').value.trim();
    const kRaw = $('entry-kcal').value.trim();
    const weight = wRaw !== '' ? parseFloat(wRaw) : null;
    const kcal = kRaw !== '' ? Math.round(parseFloat(kRaw)) : null;

    const custom = {};
    let hasCustom = false;
    document.querySelectorAll('#custom-entry-fields input[data-custom-id]').forEach((inp) => {
      const valStr = inp.value.trim();
      if (valStr !== '') {
        const num = parseFloat(valStr);
        if (Number.isFinite(num)) {
          custom[inp.getAttribute('data-custom-id')] = num;
          hasCustom = true;
        }
      }
    });

    if (weight === null && kcal === null && !hasCustom) {
      flashFeedback('Enter at least weight, calories, or a measurement.');
      return;
    }

    // Preserve any hidden/inactive custom metrics already logged on that date
    const existingCustom = (state.entries[dateStr] && state.entries[dateStr].custom) || {};
    const mergedCustom = Object.assign({}, existingCustom, custom);
    // Remove active custom keys that were explicitly cleared
    document.querySelectorAll('#custom-entry-fields input[data-custom-id]').forEach((inp) => {
      if (inp.value.trim() === '') delete mergedCustom[inp.getAttribute('data-custom-id')];
    });

    state.entries[dateStr] = {
      weight: Number.isFinite(weight) ? weight : null,
      kcal: Number.isFinite(kcal) ? kcal : null,
      custom: mergedCustom
    };

    const saved = persist();
    selectedDate = dateStr;
    refreshAll();
    loadDateIntoForm(dateStr);
    flashFeedback(!saved ? 'Not saved to browser storage.' : `Saved entry for ${KC.Calc.shortDateLabel(dateStr)}.`);
  }

  function deleteCurrentEntry() {
    if (!state.entries[selectedDate]) return;
    delete state.entries[selectedDate];
    const saved = persist();
    refreshAll();
    loadDateIntoForm(selectedDate);
    flashFeedback(!saved ? 'Deletion not saved to browser storage.' : `Deleted entry for ${KC.Calc.shortDateLabel(selectedDate)}.`);
  }

  let feedbackTimer = null;
  function flashFeedback(msg) {
    const el = $('entry-feedback');
    el.textContent = msg;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { el.textContent = ''; }, 3000);
  }

  /* ---------------- Main Render ---------------- */
  function refreshAll() {
    analysis = KC.Calc.analyze(state);
    const hasEntries = analysis.series.length > 0;
    $('empty-banner').classList.toggle('hidden', hasEntries);

    renderKpis();
    renderGoalStrip();
    renderCharts();
    renderHistory();
    renderStorageInfo();
  }

  function renderKpis() {
    const s = analysis.summary;

    // 1. Maintenance (TDEE)
    const tdeeEl = $('kpi-tdee');
    const tdeeSub = $('kpi-tdee-sub');
    const tdeeBadge = $('kpi-tdee-badge');
    if (s.currentTdee !== null) {
      tdeeEl.textContent = s.currentTdee.toLocaleString() + ' kcal';
      if (s.tdeeConfidence === 'high') {
        tdeeBadge.textContent = `${s.tdeeWindowUsed}d adaptive`;
        tdeeSub.textContent = `Intake logged ${s.tdeeDaysLogged}/${s.tdeeDaysTotal} days`;
      } else if (s.tdeeConfidence === 'building') {
        tdeeBadge.textContent = 'Refining';
        tdeeSub.textContent = `Blended with earlier estimate (${s.tdeeWindowUsed}d of weigh-ins)`;
      } else if (s.tdeeConfidence === 'held') {
        tdeeBadge.textContent = 'On hold';
        tdeeSub.textContent = 'Log weight & calories to update';
      } else {
        tdeeBadge.textContent = 'Initial';
        tdeeSub.textContent = 'Starting guess; needs weight & calories';
      }
    } else {
      tdeeEl.textContent = '—';
      tdeeBadge.textContent = 'Adaptive';
      tdeeSub.textContent = 'Log weight & calories to calculate';
    }

    // 2. Rolling 7-Day Avg Balance
    const weekEl = $('kpi-week-balance');
    const weekSub = $('kpi-week-sub');
    const weekBadge = $('kpi-week-badge');
    weekEl.className = 'kpi-value';
    weekBadge.className = 'badge';

    if (s.rolling7AvgBalance !== null) {
      weekEl.textContent = KC.Calc.formatSignedKcal(s.rolling7AvgBalance) + '/d';
      const isDeficit = s.rolling7AvgBalance <= 0;
      weekEl.classList.add(isDeficit ? 'text-deficit' : 'text-surplus');
      weekBadge.classList.add(isDeficit ? 'badge-deficit' : 'badge-surplus');
      weekBadge.textContent = isDeficit ? 'Deficit' : 'Surplus';
      weekSub.textContent = `${KC.Calc.formatSignedKcal(s.rolling7TotalBalance)} / wk · ${s.rolling7DaysCount}/${s.rolling7DaysTotal}d logged`;
    } else {
      weekEl.textContent = '—';
      weekBadge.textContent = 'Rolling 7d';
      weekSub.textContent = 'Avg intake vs. maintenance';
    }

    // 3. Selected Day Balance
    updateSelectedDayKpi();

    // 4. Trend Weight
    const trendEl = $('kpi-trend-weight');
    const trendSub = $('kpi-trend-sub');
    const trendBadge = $('kpi-trend-badge');
    if (s.trendWeight !== null) {
      trendEl.textContent = s.trendWeight.toFixed(1) + ' kg';
      const tooFast = s.paceSettled && s.weeklyWeightPct < -MAX_LOSS_PCT_PER_WEEK;
      trendBadge.className = tooFast ? 'badge badge-surplus' : 'badge';
      if (s.weeklyWeightRate !== null) {
        const sign = s.weeklyWeightRate > 0 ? '+' : '';
        trendBadge.textContent = `${sign}${s.weeklyWeightRate.toFixed(2)} kg/wk · ${Math.abs(s.weeklyWeightPct).toFixed(1)}%`;
      } else {
        trendBadge.textContent = 'Smoothed';
      }
      const scaleDiff = s.latestScaleWeight !== null
        ? (s.latestScaleWeight - s.trendWeight)
        : null;
      trendSub.textContent = s.latestScaleWeight !== null
        ? `Scale: ${s.latestScaleWeight.toFixed(1)} kg (${scaleDiff >= 0 ? '+' : ''}${scaleDiff.toFixed(1)} vs trend)`
        : 'Exponential moving average';
      if (tooFast) trendSub.textContent = `Over ${MAX_LOSS_PCT_PER_WEEK}%/wk can cost muscle`;
    } else {
      trendEl.textContent = '—';
      trendBadge.className = 'badge';
      trendBadge.textContent = 'Smoothed';
      trendSub.textContent = 'Reduces daily scale noise';
    }
  }

  function updateSelectedDayKpi() {
    const dayEl = $('kpi-day-balance');
    const daySub = $('kpi-day-sub');
    const dayBadge = $('kpi-day-badge');
    dayEl.className = 'kpi-value';
    dayBadge.className = 'badge';

    const label = selectedDate === KC.Calc.todayStr() ? 'Today' : KC.Calc.shortDateLabel(selectedDate);
    const pt = analysis && analysis.byDate[selectedDate];

    if (pt && pt.balance !== null) {
      dayEl.textContent = KC.Calc.formatSignedKcal(pt.balance);
      const isDeficit = pt.balance <= 0;
      dayEl.classList.add(isDeficit ? 'text-deficit' : 'text-surplus');
      dayBadge.classList.add(isDeficit ? 'badge-deficit' : 'badge-surplus');
      dayBadge.textContent = `${label} · ${isDeficit ? 'Deficit' : 'Surplus'}`;
      daySub.textContent = `${pt.kcal.toLocaleString()} eaten vs ${pt.estMaintenance.toLocaleString()} maint`;
    } else if (pt && pt.kcal !== null) {
      dayEl.textContent = pt.kcal.toLocaleString() + ' kcal';
      dayBadge.textContent = label;
      daySub.textContent = 'Maintenance calculating…';
    } else {
      dayEl.textContent = '—';
      dayBadge.textContent = label;
      daySub.textContent = 'No calories logged for this day';
    }
  }

  // Daily target after the minimum is applied, and the balance that target really gives
  function getTarget() {
    const wanted = Number(state.settings.targetBalance) || 0;
    const tdee = analysis.summary.currentTdee;
    if (tdee === null) return { kcal: null, balance: wanted, atMinimum: false };
    const kcal = Math.max(MIN_TARGET_KCAL, Math.round(tdee + wanted));
    return { kcal, balance: kcal - tdee, atMinimum: tdee + wanted < MIN_TARGET_KCAL };
  }

  function renderGoalStrip() {
    const strip = $('goal-strip');
    const cfg = state.settings;
    const s = analysis.summary;

    if (!cfg.goalEnabled) {
      strip.classList.add('hidden');
      return;
    }
    strip.classList.remove('hidden');

    const target = getTarget();
    const targetBal = target.balance;
    $('goal-target-kcal').textContent = target.kcal !== null
      ? target.kcal.toLocaleString() + ' kcal/day' + (target.atMinimum ? ' (minimum)' : '')
      : '—';

    const kgPerWeek = (targetBal * 7) / KC.Calc.KCAL_PER_KG;
    $('goal-target-pace').textContent = `${targetBal > 0 ? '+' : ''}${targetBal} kcal/d (${kgPerWeek > 0 ? '+' : ''}${kgPerWeek.toFixed(2)} kg/wk)`;

    $('goal-actual-intake').textContent = s.rolling7AvgKcal !== null
      ? s.rolling7AvgKcal.toLocaleString() + ' kcal/day'
      : '—';

    const etaWrap = $('goal-eta-wrap');
    if (typeof cfg.goalWeight === 'number' && Number.isFinite(cfg.goalWeight) && s.trendWeight !== null) {
      etaWrap.classList.remove('hidden');
      const remaining = cfg.goalWeight - s.trendWeight;
      // Use the real pace once there is enough data, and the planned one until then
      const pace = s.paceSettled ? s.weeklyWeightRate : kgPerWeek;
      $('goal-eta-label').textContent = s.paceSettled ? 'Goal ETA (current pace)' : 'Goal ETA (target pace)';
      if (Math.abs(remaining) < 0.15) {
        $('goal-eta').textContent = 'Goal reached!';
      } else if ((remaining < 0 && pace < -0.05) || (remaining > 0 && pace > 0.05)) {
        const weeks = Math.abs(remaining / pace);
        const etaDate = KC.Calc.addDays(KC.Calc.todayStr(), Math.round(weeks * 7));
        $('goal-eta').textContent = `~${weeks.toFixed(1)} wks (${KC.Calc.shortDateLabel(etaDate)})`;
      } else {
        $('goal-eta').textContent = `${remaining > 0 ? '+' : ''}${remaining.toFixed(1)} kg to go${s.paceSettled ? ' (stalled)' : ''}`;
      }
    } else {
      etaWrap.classList.add('hidden');
    }
  }

  function renderCharts() {
    const goalW = state.settings.goalEnabled ? state.settings.goalWeight : null;
    $('legend-goal-wrap').classList.toggle('hidden', !(typeof goalW === 'number' && Number.isFinite(goalW)));

    const wRes = KC.Charts.renderWeightChart($('chart-weight'), analysis.series, chartRange, goalW);
    $('chart-weight-delta').textContent = wRes.deltaText;

    const targetKcal = state.settings.goalEnabled ? getTarget().kcal : null;
    $('legend-target-wrap').classList.toggle('hidden', targetKcal === null);
    const kRes = KC.Charts.renderKcalChart($('chart-kcal'), analysis.series, chartRange, targetKcal);
    $('chart-kcal-avg').textContent = kRes.avgText;

    // Custom metrics chart dropdown
    const customMetrics = state.metrics || [];
    const select = $('custom-chart-select');
    select.classList.toggle('hidden', customMetrics.length === 0);

    const prevVal = selectedCustomChartId;
    select.innerHTML = '<option value="">Custom metric chart…</option>';
    customMetrics.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.name}${m.unit ? ' (' + m.unit + ')' : ''}`;
      if (m.id === prevVal) opt.selected = true;
      select.appendChild(opt);
    });

    const selectedMetric = customMetrics.find((m) => m.id === selectedCustomChartId);
    const customCard = $('custom-chart-card');
    if (selectedMetric) {
      customCard.classList.remove('hidden');
      $('custom-chart-title').textContent = `${selectedMetric.name}${selectedMetric.unit ? ' (' + selectedMetric.unit + ')' : ''}`;
      const cRes = KC.Charts.renderCustomMetricChart($('chart-custom'), analysis.series, chartRange, selectedMetric);
      $('custom-chart-meta').textContent = cRes.metaText;
    } else {
      customCard.classList.add('hidden');
    }
  }

  function renderHistory() {
    const thead = $('history-thead');
    const tbody = $('history-tbody');
    const activeMetrics = KC.Metrics.getActiveCustomMetrics(state);

    if (historyTab === 'daily') {
      const rows = analysis.series.slice().reverse();
      $('history-count').textContent = `${rows.length} daily ${rows.length === 1 ? 'entry' : 'entries'}`;

      thead.innerHTML = `<tr>
        <th>Date</th>
        <th>Weight</th>
        <th>Trend</th>
        <th>Intake</th>
        <th>Maint.</th>
        <th>Balance</th>
        ${activeMetrics.map((m) => `<th>${escapeHtml(m.name)}</th>`).join('')}
        <th></th>
      </tr>`;

      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${7 + activeMetrics.length}" style="text-align:center;color:var(--text-muted);padding:20px;">No daily logs yet.</td></tr>`;
        return;
      }

      tbody.innerHTML = rows.map((p) => {
        const balCls = p.balance === null ? '' : (p.balance <= 0 ? 'text-deficit' : 'text-surplus');
        return `<tr>
          <td><strong>${escapeHtml(p.date)}</strong></td>
          <td>${p.weight !== null ? p.weight.toFixed(1) + ' kg' : '—'}</td>
          <td>${p.trendWeight !== null ? p.trendWeight.toFixed(1) + ' kg' : '—'}</td>
          <td>${p.kcal !== null ? p.kcal.toLocaleString() : '—'}</td>
          <td>${p.estMaintenance !== null ? p.estMaintenance.toLocaleString() : '—'}</td>
          <td class="${balCls}">${p.balance !== null ? KC.Calc.formatSignedKcal(p.balance) : '—'}</td>
          ${activeMetrics.map((m) => {
            const v = p.custom && typeof p.custom[m.id] === 'number' ? p.custom[m.id].toFixed(m.decimals) + (m.unit ? ' ' + m.unit : '') : '—';
            return `<td>${escapeHtml(v)}</td>`;
          }).join('')}
          <td><button class="row-action" data-edit-date="${escapeHtml(p.date)}" type="button">Edit</button></td>
        </tr>`;
      }).join('');
    } else {
      // Weekly Archive view
      const weeks = (state.weeklyArchive || []).slice().reverse();
      $('history-count').textContent = `${weeks.length} archived ${weeks.length === 1 ? 'week' : 'weeks'}`;

      thead.innerHTML = `<tr>
        <th>Week</th>
        <th>Days Logged</th>
        <th>Avg Weight</th>
        <th>Avg Intake</th>
        ${activeMetrics.map((m) => `<th>Avg ${escapeHtml(m.name)}</th>`).join('')}
      </tr>`;

      if (weeks.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${4 + activeMetrics.length}" style="text-align:center;color:var(--text-muted);padding:20px;">No archived weeks yet. Older daily logs are compacted here automatically when needed.</td></tr>`;
        return;
      }

      tbody.innerHTML = weeks.map((w) => `<tr>
        <td><strong>${escapeHtml(w.weekStart)}</strong> → ${escapeHtml(w.weekEnd)}</td>
        <td>${escapeHtml(w.daysLogged)}d</td>
        <td>${w.avgWeight !== null ? w.avgWeight.toFixed(1) + ' kg' : '—'}</td>
        <td>${w.avgKcal !== null ? w.avgKcal.toLocaleString() + ' kcal' : '—'}</td>
        ${activeMetrics.map((m) => {
          const v = w.customAvgs && typeof w.customAvgs[m.id] === 'number' ? w.customAvgs[m.id].toFixed(m.decimals) + (m.unit ? ' ' + m.unit : '') : '—';
          return `<td>${escapeHtml(v)}</td>`;
        }).join('')}
      </tr>`).join('');
    }
  }

  function renderStorageInfo() {
    const stats = KC.Storage.getUsageStats();
    const kbText = stats.kb < 1 ? `${stats.bytes} B` : `${stats.kb.toFixed(1)} KB`;
    $('footer-storage').textContent = `${kbText} local storage`;
    $('storage-usage-text').textContent = `${stats.kb.toFixed(1)} KB / ~${stats.maxKb.toLocaleString()} KB`;
    $('storage-bar-fill').style.width = `${Math.max(1, stats.pct).toFixed(1)}%`;
  }

  /* ---------------- Modals ---------------- */
  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  function openGoalModal() {
    const s = state.settings;
    $('setting-goal-enabled').checked = !!s.goalEnabled;
    $('setting-target-balance').value = s.targetBalance ?? -400;
    $('setting-goal-weight').value = s.goalWeight ?? '';
    $('setting-prior-tdee').value = s.priorTdee ?? 2250;
    $('setting-tdee-window').value = String(s.tdeeWindow || 21);
    openModal('modal-goal');
  }

  function saveGoalSettings(ev) {
    ev.preventDefault();
    state.settings.goalEnabled = $('setting-goal-enabled').checked;
    state.settings.targetBalance = parseInt($('setting-target-balance').value, 10) || 0;
    const gw = $('setting-goal-weight').value.trim();
    state.settings.goalWeight = gw !== '' ? parseFloat(gw) : null;
    const prior = parseInt($('setting-prior-tdee').value, 10);
    state.settings.priorTdee = Number.isFinite(prior) ? prior : 2250;
    state.settings.tdeeWindow = parseInt($('setting-tdee-window').value, 10) || 21;

    persist();
    closeModal('modal-goal');
    refreshAll();
  }

  function renderMetricsModalList() {
    const list = $('metrics-list');
    const metrics = state.metrics || [];
    if (metrics.length === 0) {
      list.innerHTML = '<p class="field-hint">No custom measurements added yet. Try a quick preset above (like Hip or Waist) or create your own.</p>';
      return;
    }

    list.innerHTML = metrics.map((m) => `
      <div class="metric-item">
        <div class="metric-item-info">
          <input type="checkbox" data-toggle-metric="${escapeHtml(m.id)}" ${m.active !== false ? 'checked' : ''} />
          <strong>${escapeHtml(m.name)}</strong>
          ${m.unit ? `<span class="badge">${escapeHtml(m.unit)}</span>` : ''}
        </div>
        <button class="btn btn-danger-ghost" style="height:28px;font-size:12px;padding:0 9px;" data-remove-metric="${escapeHtml(m.id)}" type="button">Remove</button>
      </div>
    `).join('');
  }

  function addMetricToState(metricObj) {
    if (!metricObj || !metricObj.name) return;
    if ((state.metrics || []).some((m) => m.id === metricObj.id)) {
      flashFeedback(`"${metricObj.name}" is already added.`);
      return;
    }
    state.metrics.push(metricObj);
    persist();
    renderCustomEntryInputs();
    loadDateIntoForm(selectedDate);
    renderMetricsModalList();
    refreshAll();
  }

  function openDataModal() {
    $('setting-compact-days').value = String(state.settings.compactAfterDays ?? 365);
    renderStorageInfo();
    openModal('modal-data');
  }

  /* ---------------- Event Wiring ---------------- */
  function bindEvents() {
    $('btn-theme').addEventListener('click', toggleTheme);
    $('entry-form').addEventListener('submit', saveCurrentEntry);
    $('entry-delete').addEventListener('click', deleteCurrentEntry);

    $('entry-date').addEventListener('change', (e) => {
      if (e.target.value) loadDateIntoForm(e.target.value);
    });
    $('date-prev').addEventListener('click', () => loadDateIntoForm(KC.Calc.addDays(selectedDate, -1)));
    $('date-next').addEventListener('click', () => loadDateIntoForm(KC.Calc.addDays(selectedDate, 1)));
    $('date-today').addEventListener('click', () => loadDateIntoForm(KC.Calc.todayStr()));

    // Modals open/close
    $('btn-goal').addEventListener('click', openGoalModal);
    $('goal-edit-inline').addEventListener('click', openGoalModal);
    $('goal-form').addEventListener('submit', saveGoalSettings);

    $('btn-metrics').addEventListener('click', () => {
      renderMetricsModalList();
      openModal('modal-metrics');
    });

    $('btn-data').addEventListener('click', openDataModal);

    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close')));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
      }
    });

    // Modular metrics presets & custom form
    document.querySelectorAll('.chip[data-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const preset = KC.Metrics.getPreset(chip.getAttribute('data-preset'));
        if (preset) addMetricToState(preset);
      });
    });

    $('add-metric-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('new-metric-name').value.trim();
      const unit = $('new-metric-unit').value.trim();
      if (!name) return;
      addMetricToState(KC.Metrics.createMetric(name, unit));
      $('new-metric-name').value = '';
      $('new-metric-unit').value = '';
    });

    $('metrics-list').addEventListener('click', (e) => {
      const remId = e.target.getAttribute('data-remove-metric');
      if (remId) {
        state.metrics = state.metrics.filter((m) => m.id !== remId);
        if (selectedCustomChartId === remId) selectedCustomChartId = '';
        persist();
        renderCustomEntryInputs();
        loadDateIntoForm(selectedDate);
        renderMetricsModalList();
        refreshAll();
      }
    });

    $('metrics-list').addEventListener('change', (e) => {
      const togId = e.target.getAttribute('data-toggle-metric');
      if (togId) {
        const m = state.metrics.find((x) => x.id === togId);
        if (m) m.active = e.target.checked;
        persist();
        renderCustomEntryInputs();
        loadDateIntoForm(selectedDate);
        refreshAll();
      }
    });

    // Chart timeframe & custom metric select
    document.querySelectorAll('.seg-btn[data-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.seg-btn[data-range]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        chartRange = btn.getAttribute('data-range');
        renderCharts();
      });
    });

    $('custom-chart-select').addEventListener('change', (e) => {
      selectedCustomChartId = e.target.value;
      renderCharts();
    });

    // History tabs & edit button
    $('tab-daily').addEventListener('click', () => {
      historyTab = 'daily';
      $('tab-daily').classList.add('active');
      $('tab-weekly').classList.remove('active');
      renderHistory();
    });
    $('tab-weekly').addEventListener('click', () => {
      historyTab = 'weekly';
      $('tab-weekly').classList.add('active');
      $('tab-daily').classList.remove('active');
      renderHistory();
    });

    $('history-tbody').addEventListener('click', (e) => {
      const editDate = e.target.getAttribute('data-edit-date');
      if (editDate) {
        loadDateIntoForm(editDate);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        $('entry-weight').focus();
      }
    });

    // Data, Compaction & Sample Data
    $('setting-compact-days').addEventListener('change', (e) => {
      state.settings.compactAfterDays = parseInt(e.target.value, 10) || 0;
      persist();
      renderStorageInfo();
    });

    $('btn-compact-now').addEventListener('click', () => {
      const keep = Number(state.settings.compactAfterDays) || 0;
      if (keep === 0) {
        alert('Daily logs are set to be kept forever, so nothing was compacted. Choose a retention period first.');
        return;
      }
      const compacted = KC.Storage.compactOlderThan(state, keep);
      if (!persist()) {
        refreshAll();
        return;
      }
      refreshAll();
      alert(compacted > 0
        ? `Compacted ${compacted} older daily entries into weekly archive summaries.`
        : `No daily entries older than ${Math.max(60, keep)} days to compact.`);
    });

    $('btn-export-json').addEventListener('click', () => KC.Storage.exportJSON(state));
    $('btn-export-csv').addEventListener('click', () => KC.Storage.exportCSV(state));

    $('input-import-file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const res = KC.Storage.importFileText(String(reader.result || ''), file.name, state);
          state = res.state;
          const saved = persist();
          renderCustomEntryInputs();
          loadDateIntoForm(selectedDate);
          refreshAll();
          closeModal('modal-data');
          flashFeedback(!saved ? 'Import not saved to browser storage.' : `Imported ${res.importedCount} entries from ${file.name}.`);
        } catch (err) {
          alert('Import failed: ' + err.message);
        } finally {
          e.target.value = '';
        }
      };
      reader.readAsText(file);
    });

    const loadSample = () => {
      if (Object.keys(state.entries).length > 0
        && !confirm('Sample data will replace your logs from the last 30 days and your goal settings. This cannot be undone. Export a backup first if you want to keep them.\n\nLoad sample data anyway?')) return;
      state = KC.Storage.generateSampleData(state);
      const saved = persist();
      loadDateIntoForm(KC.Calc.todayStr());
      refreshAll();
      closeModal('modal-data');
      flashFeedback(saved ? 'Loaded 30-day sample dataset.' : 'Sample data not saved to browser storage.');
    };
    $('btn-load-sample').addEventListener('click', loadSample);
    $('btn-sample-modal').addEventListener('click', loadSample);

    $('btn-clear-all').addEventListener('click', () => {
      if (!confirm('Clear all KiloCal logs and archived weeks? Export a backup first if you want to keep your data.')) return;
      state = KC.Storage.defaultState();
      const saved = persist();
      renderCustomEntryInputs();
      loadDateIntoForm(KC.Calc.todayStr());
      refreshAll();
      closeModal('modal-data');
      flashFeedback(saved ? 'All data cleared.' : 'Cleared data was not saved to browser storage.');
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
