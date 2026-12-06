# Home Page Overrides

> **PROJECT:** MeetSignal
> **Generated:** 2026-12-06 14:08:54
> **Page Type:** Landing / Marketing

> ⚠️ **IMPORTANT:** Rules in this file **override** the Master file (`design-system/MASTER.md`).
> Only deviations from the Master are documented here. For all other rules, refer to the Master.

---

## Page-Specific Rules

### Layout Overrides

- **Max Width:** 1400px or full-width
- **Grid:** 12-column grid for data flexibility
- **Sections:** Hero (product + live preview or status) > Key metrics/indicators > How it works > CTA (Start trial / Contact)

### Spacing Overrides

- **Content Density:** High — optimize for information display

### Typography Overrides

- **Heading / UI Font:** `Plus Jakarta Sans` (from `ui-ux-pro-max` `--domain typography` "Friendly SaaS" pairing)
- **Monospace Telemetry Font:** `Fira Code` (from `ui-ux-pro-max` `--domain typography` "Dashboard Data" pairing)
- **CSS Import:**
  ```css
  @import url('https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap');
  ```

### Color Overrides

- **Strategy:** Dark or neutral. Status colors (green/amber/red). Data-dense but scannable.

### Component Overrides

- Avoid: No feedback after submit
- Avoid: Auto-play high-resolution loops without pause or captions
- Avoid: Announce a bare number or make every badge a competing live region

---

## Page-Specific Components

- No unique components for this page

---

## Recommendations

- Effects: Real-time chart animations, alert pulse/glow, status indicator blink animation, smooth data stream updates, loading effect
- Forms: Show loading then success/error state
- Sustainability: Prefer click-to-play; provide pause and captions; stop off-screen and honor reduced motion
- Accessibility: Use one appropriate atomic status message such as 3 items in cart
- CTA Placement: Primary CTA in nav + After metrics
