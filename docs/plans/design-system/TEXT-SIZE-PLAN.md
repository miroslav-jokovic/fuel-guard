# Text size — "everything is too small" (2026-11-30)

## 1. The complaint

Every person who looked at Silvicom 360 in November 2026 said the same thing: the text and the
controls are too small to see comfortably; they want it "zoomed in". The owner relayed it as a
general complaint, not about one page.

## 2. Measured on main, 2026-11-30

| Class | px at the browser default | Uses in `apps/web` + `packages/ui` |
|---|---|---|
| `text-sm` | 14 | 1,110 — the default for body, cells, buttons, inputs |
| `text-xs` | 12 | 798 — captions, badges, hints, KPI labels |
| `text-2xs` / `text-[11px]` | 11 | 68 |
| `text-base` | 16 | 61 |

Half the product's text was 12 px or less, mostly in muted ink. That density was chosen on purpose
(DESIGN-SYSTEM-CONTRACT §2.2) and suits a dispatcher on a 27-inch screen; it does not suit an office
on 1080p laptops. The sidebar had already been raised to 15 px for the same reason that morning
(SIDEBAR-REDESIGN-PLAN D-SB9) — one surface of a general problem.

The app is built in rem almost without exception (three arbitrary px sizes in the whole web app),
so the root font size moves text, padding, controls, icons, row heights and the sidebar together.

## 3. Decisions

- **D-TS1 — one root size, not a new type scale.** `html { font-size }` in `style.css`. Re-stepping
  the scale class by class would touch ~2,000 call sites and grow the words inside controls that stay
  the same size; the complaint was "texts *and* items". Percentages, so a browser whose own default
  font size was raised keeps that on top.
- **D-TS2 — the default is 112.5 %.** Body 15.75 px, captions 13.5 px, sidebar 306 px wide. The
  November 2026 look is kept one click away as *Compact*.
- **D-TS3 — canvas follows.** Chart.js draws in px. `chartFont()` (chartTheme.ts), the bar value
  labels (chartMarks.ts) and `BaseChart`'s height multiply by `textScale`, and `BaseChart` rebuilds
  when the size changes so a choice shows without a reload.
- **D-TS4 — a per-device choice in the account menu.** *Text size: Compact · Standard · Large*
  (100 / 112.5 / 125 %), beside Appearance, stored in localStorage for the reason the colour scheme
  is: the same person wants a different size on a laptop and at the desk.
- **D-TS5 — Standard is larger only at a desk (≥ 64rem, Tailwind `lg`).** Measured: at 112.5 % the
  applicant's form scrolled sideways at 320 px (329 px of content; `tapTargets.spec.ts`), and the
  phone pages are already built at touch sizes. Below 64rem Standard is 100 %; Large is honoured at
  every width because a person chose it.

## 4. Measured after, 2026-11-30 (built app, dev-bypass shell, no data)

- Root 16 / 18 / 20 px at Compact / Standard / Large; the choice applies at once and survives reload.
- Nine pages (home, fuel costs, drivers, vehicles, loads, follow-ups, maintenance, fleet report,
  settings) at 1366 and 1440: no page scrolls sideways at any size. At 1366 the content area is
  1094 → 1060 → 1026 px. Page actions fold into *More* earlier (Drivers at Standard) and the home
  dashboard is two card columns instead of three at 1366 — both are the layouts' own responsive
  steps, nothing cut off.
- `e2e:apply`: 110 passed. The shell spec measured the top bar as a fixed 64 px; it now reads 4rem
  off the page, as its title always said.

## 5. Open questions

- **Q-TS1 — is 112.5 % the right default?** Chosen as the smallest step people notice; Large is
  there for those who want more. Revisit after the office has used it on staging/production for a
  week — if most people pick Large, Large becomes the default.
- **Q-TS2 — charts with data were not looked at locally** (no API in the preview). First look on
  staging: Fleet report trend, home Fuel and Fleet MPG cards, a driver's and a truck's MPG chart.
- **Q-TS3 — the live map's labels** are MapLibre's own px and do not scale. Not raised by anyone;
  left alone until someone does.
