# KiloCal

A lightweight, fast, browser-only daily weight and calorie tracker that calculates your **adaptive maintenance calories (TDEE)**, daily deficit/surplus, and rolling 7-day energy balance — with a modular measurement system for tracking additional body or habit metrics.

**Zero dependencies, no build step, 100% local.** Just open `index.html` in your browser.

---

## Quick Start

1. Double-click `index.html` (or drag it into Chrome, Safari, Firefox, or Edge).
2. Log your daily **Weight (kg)** and **Intake (kcal)** and press **Save**.
3. *(Optional)* Click **Load 30-day sample data** to preview charts and adaptive calculations immediately. If you already have logs, it asks first, because it replaces the last 30 days.

---

## What Is Measured

### 1. Core Daily Inputs
| Metric | Unit | Description |
| :--- | :--- | :--- |
| **Scale Weight** | `kg` | Your daily raw scale reading. |
| **Calorie Intake** | `kcal` | Total calories eaten for the day. |

### 2. Calculated Metrics
| Metric | Unit | How It Works |
| :--- | :--- | :--- |
| **Trend Weight (EMA)** | `kg` | Exponential moving average (`α = 0.16`) that smooths out daily water, salt, and digestion fluctuations. |
| **Maintenance (Adaptive TDEE)** | `kcal/day` | Estimated daily calories to stay the same weight, calculated over a rolling lookback window (21 days by default, or 14 / 28): `Avg Intake − (ΔTrend Weight × 7,700 / Span Days)`, measured between real weigh-ins. Intake counts up to the day before the last weigh-in, so a half-logged today does not affect it. Smoothly blends with an optional initial prior during your first ~10 days. |
| **Selected Day Balance** | `kcal` | `Intake − Maintenance` for the selected date (negative = deficit, positive = surplus). |
| **7-Day Avg Balance** | `kcal/day` | Rolling 7-day average daily deficit or surplus (`7d Avg Intake − Maintenance`), plus total 7-day net kcal. |
| **Weekly Weight Rate** | `kg/week`, `%` | Trend weight change over the lookback window, normalized to a 7-day pace and shown as a percentage of body weight. Losing more than 1% per week is flagged. |
| **Daily Calorie Target & ETA** | `kcal/day`, `weeks` | *(Goal Mode)* Recommended daily intake (`Maintenance + Target Daily Balance`, never below 1,000 kcal) and estimated time to reach your optional Goal Weight at your current pace (target pace until there are 12 days of weigh-ins). |

### Missing Days
Estimates are used in calculations only; they are never saved or exported.

* **Weight:** interpolated linearly between two real weigh-ins. The trend is not extended past the latest weigh-in, and maintenance holds its last estimate when there are too few recent weigh-ins.
* **Intake:** estimated from the previous 28 days as `(sum of same day type + 2 × overall mean) / (count of same day type + 2)`, where day type is weekday or weekend. Unlogged days have no daily balance.

### 3. Modular Custom Measurements
Click **Metrics** in the top bar to enable presets or create your own measurements at any time. Active measurements automatically appear in the daily entry form, history table, CSV/JSON exports, and custom chart selector.

* **Built-in Presets:** `Hip (cm)`, `Waist (cm)`, `Chest (cm)`, `Protein (g)`, `Steps`
* **Custom Metrics:** Any name and unit (e.g., `Thigh (cm)`, `Sleep (hrs)`, `Body Fat (%)`)

---

## What’s Built

* **Quick Daily Logging:** Date stepper (`<`, `>`, `Today`), keyboard-friendly inputs, and one-click editing or deletion from the history log.
* **Interactive SVG Charts:**
  * **Weight & Trend:** Daily scale dots, smooth EMA trend line, and optional dashed goal weight line.
  * **Calories vs. Maintenance:** Deficit/surplus color-coded daily intake bars overlaid with your adaptive maintenance line and dashed daily target.
  * **Custom Metric Chart:** Dedicated trend line for any custom measurement you add.
  * Includes hover tooltips and `14D`, `30D`, `90D`, and `All` timeframe toggles.
* **Goal Mode:** Configure target daily deficit/surplus, optional goal weight, initial maintenance prior, and adaptive lookback window (`14`, `21`, or `28` days; default `21`).
* **Light & Dark Mode:** Follows your system theme by default with a persistent manual toggle.
* **Local Storage & Auto-Compaction:**
  * All data stays in browser `localStorage` (~100 bytes per daily entry; 10 years ≈ 365 KB).
  * **Auto-Compaction** rolls daily logs older than your chosen retention window (default 365 days, or automatically if storage exceeds 2 MB) into lightweight **Weekly Archive** summaries while always preserving recent daily entries for accurate TDEE calculations.
* **Backup & Restore:** One-click **JSON** (full state) and **CSV** (spreadsheet-ready) export and import.

---

## Project Structure

```text
KiloCal/
├── index.html      # App layout, KPI cards, charts, history, and modals
├── styles.css      # Responsive light & dark theme styling
├── README.md       # Documentation
└── js/
    ├── metrics.js  # Modular measurements registry & presets
    ├── storage.js  # localStorage persistence, auto-compaction, JSON/CSV export & import
    ├── calc.js     # Time-aware EMA trend weight & adaptive TDEE engine
    ├── charts.js   # Zero-dependency interactive SVG chart renderers
    └── app.js      # Main UI controller and event wiring
```
