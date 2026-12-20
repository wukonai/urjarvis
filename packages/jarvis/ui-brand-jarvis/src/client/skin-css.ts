/**
 * URJARVIS 3-skin CSS sheet (`obsidian`, `editorial-ivory`, `classic`) plus hero/composer craft polish.
 * Overrides `--dsw-*` tokens cleanly and respects macOS vibrancy layers (`html[data-platform='darwin']`)
 * as well as light/dark mode toggles.
 */

export const JARVIS_SKIN_CSS = `
/* ── Shared Accent Variables (Defaults to Obsidian) ─────────────────────────────────────── */
body[data-urjarvis-skin] {
  --jvs-accent: #f97316;
  --jvs-accent-hover: #ea580c;
  --jvs-accent-fg: #ffffff;
  --jvs-accent-text: #fb923c;
  --jvs-accent-soft: rgba(249, 115, 22, 0.14);
  --jvs-accent-border: rgba(249, 115, 22, 0.45);
  --jvs-grid-line: var(--dsw-alias-border-l1, rgba(245, 239, 230, 0.05));
  --jvs-grid-glow: rgba(249, 115, 22, 0.045);
}

/* ── 1. Obsidian: 曜石工坊 Obsidian Studio ─────────────────────────────────────────────── */
body[data-ds-dark-theme][data-urjarvis-skin="obsidian"] {
  --dsw-alias-bg-base: #11100e;
  --dsw-alias-bg-document-preview: #141210;
  --dsw-alias-bg-layer-1: #171513;
  --dsw-alias-bg-layer-2: #1e1b18;
  --dsw-alias-bg-layer-3: #27231f;
  --dsw-alias-card-fill: #161412;
  --dsw-alias-card-fill-hover: #1e1b18;
  --dsw-alias-border-l1: rgba(245, 239, 230, 0.06);
  --dsw-alias-border-l2: rgba(245, 239, 230, 0.11);
  --dsw-alias-border-l2-darkmode-thin: rgba(245, 239, 230, 0.07);
  --dsw-alias-border-l3: rgba(245, 239, 230, 0.16);
  --dsw-alias-border-l4: rgba(245, 239, 230, 0.22);
  --dsw-alias-label-primary: #f3efe8;
  --dsw-alias-label-primary-dimmed: #e5dfd5;
  --dsw-alias-label-secondary: #a89f94;
  --dsw-alias-label-tertiary: #797268;
  --dsw-alias-label-caption: #6c655c;
  --dsw-alias-button-info-fill: #f97316;
  --dsw-alias-button-info-hover: #ea580c;
  --dsw-alias-link: #fb923c;
  --dsw-alias-toast-action: #fb923c;
  --dsw-alias-state-business-primary: #f97316;
  --dsw-alias-state-business-tertiary: rgba(249, 115, 22, 0.14);
  --dsw-alias-trajectory-accent: #f97316;
  --dsw-alias-interactive-bg-hover: rgba(255, 248, 238, 0.06);
  --dsw-alias-interactive-bg-active: rgba(249, 115, 22, 0.14);
  --dsw-alias-interactive-bg-hover-solid: #211d1a;
  --dsw-specific-sidebar-fill: #0b0a09;
  --dsw-specific-sidebar-nav-item-active: rgba(249, 115, 22, 0.13);
  --dsw-specific-sidebar-nav-item-active-accent: rgba(249, 115, 22, 0.18);
  --dsw-specific-input-major: #181614;
  --dsw-specific-login-input: #141210;
  --dsw-specific-selector: #1f1c19;
  --dsw-specific-bubble: #1c1916;
  --dsw-specific-bubble-highlight: #29241f;
  --dsw-specific-tip: #1c1916;
  --dsw-menu-surface-fill: rgba(26, 23, 20, 0.94);
  --dsw-alias-menu-group-header-fill: rgba(26, 23, 20, 0.98);
  --dsw-specific-menu: var(--dsw-menu-surface-fill);
}

html[data-platform='darwin'] body[data-ds-dark-theme][data-urjarvis-skin="obsidian"] {
  --dsw-specific-menu: rgba(26, 23, 20, 0.95);
  --dsw-specific-sidebar-tint: color-mix(in srgb, #0b0a09 86%, transparent);
  --dsw-specific-sidebar-wash-top: rgba(249, 115, 22, 0.045);
  --dsw-specific-sidebar-wash-bottom: rgba(20, 17, 14, 0.12);
}

body:not([data-ds-dark-theme])[data-urjarvis-skin="obsidian"] {
  --jvs-accent: #ea580c;
  --jvs-accent-hover: #c2410c;
  --jvs-accent-fg: #ffffff;
  --jvs-accent-text: #c2410c;
  --jvs-accent-soft: rgba(234, 88, 12, 0.10);
  --jvs-accent-border: rgba(234, 88, 12, 0.42);
  --jvs-grid-line: rgba(28, 24, 20, 0.032);
  --dsw-alias-bg-base: #f7f4ef;
  --dsw-alias-bg-document-preview: #efeae2;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #f2ede5;
  --dsw-alias-bg-layer-3: #e8e1d6;
  --dsw-alias-card-fill: #ffffff;
  --dsw-alias-card-fill-hover: #f5f0e8;
  --dsw-alias-border-l1: rgba(28, 24, 20, 0.06);
  --dsw-alias-border-l2: rgba(28, 24, 20, 0.10);
  --dsw-alias-border-l3: rgba(28, 24, 20, 0.14);
  --dsw-alias-label-primary: #1c1917;
  --dsw-alias-label-secondary: #57534e;
  --dsw-alias-label-tertiary: #78716c;
  --dsw-alias-button-info-fill: #ea580c;
  --dsw-alias-button-info-hover: #c2410c;
  --dsw-alias-link: #c2410c;
  --dsw-alias-toast-action: #ea580c;
  --dsw-alias-state-business-primary: #ea580c;
  --dsw-alias-state-business-tertiary: rgba(234, 88, 12, 0.10);
  --dsw-alias-interactive-bg-hover: rgba(28, 24, 20, 0.05);
  --dsw-alias-interactive-bg-active: rgba(234, 88, 12, 0.10);
  --dsw-specific-sidebar-fill: #efeae2;
  --dsw-specific-sidebar-nav-item-active: rgba(234, 88, 12, 0.10);
  --dsw-specific-sidebar-nav-item-active-accent: rgba(234, 88, 12, 0.14);
  --dsw-specific-input-major: #ffffff;
  --dsw-specific-selector: #f2ede5;
  --dsw-specific-bubble: #f4efe7;
  --dsw-specific-bubble-highlight: #eae2d6;
}

/* ── 2. Editorial Ivory: 象牙画廊（恒定明亮画廊风格） ──────────────────────────────────── */
body[data-urjarvis-skin="editorial-ivory"] {
  color-scheme: light;
  --jvs-accent: #dc2626;
  --jvs-accent-hover: #b91c1c;
  --jvs-accent-fg: #ffffff;
  --jvs-accent-text: #b91c1c;
  --jvs-accent-soft: rgba(220, 38, 38, 0.10);
  --jvs-accent-border: rgba(220, 38, 38, 0.42);
  --jvs-grid-line: rgba(28, 25, 23, 0.032);
  --jvs-grid-glow: rgba(220, 38, 38, 0.035);
  --dsw-alias-bg-base: #faf7f1;
  --dsw-alias-bg-document-preview: #efeae0;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #f3eee4;
  --dsw-alias-bg-layer-3: #e9e2d5;
  --dsw-alias-card-fill: #ffffff;
  --dsw-alias-card-fill-hover: #f7f3eb;
  --dsw-alias-border-l1: rgba(28, 25, 23, 0.06);
  --dsw-alias-border-l2: rgba(28, 25, 23, 0.10);
  --dsw-alias-border-l2-darkmode-thin: rgba(28, 25, 23, 0.10);
  --dsw-alias-border-l3: rgba(28, 25, 23, 0.14);
  --dsw-alias-border-l4: rgba(28, 25, 23, 0.20);
  --dsw-alias-label-primary: #1b1917;
  --dsw-alias-label-primary-dimmed: #292524;
  --dsw-alias-label-secondary: #57534e;
  --dsw-alias-label-tertiary: #78716c;
  --dsw-alias-label-caption: #8a8179;
  --dsw-alias-label-primary-inverted: #ffffff;
  --dsw-alias-button-info-fill: #dc2626;
  --dsw-alias-button-info-hover: #b91c1c;
  --dsw-alias-link: #b91c1c;
  --dsw-alias-toast-action: #dc2626;
  --dsw-alias-state-business-primary: #dc2626;
  --dsw-alias-state-business-tertiary: rgba(220, 38, 38, 0.10);
  --dsw-alias-trajectory-accent: #dc2626;
  --dsw-alias-interactive-bg-hover: rgba(28, 25, 23, 0.05);
  --dsw-alias-interactive-bg-active: rgba(220, 38, 38, 0.09);
  --dsw-alias-interactive-bg-hover-solid: #efeae0;
  --dsw-specific-sidebar-fill: #f2ece2;
  --dsw-specific-sidebar-nav-item-active: rgba(220, 38, 38, 0.10);
  --dsw-specific-sidebar-nav-item-active-accent: rgba(220, 38, 38, 0.14);
  --dsw-specific-input-major: #ffffff;
  --dsw-specific-login-input: #f7f3eb;
  --dsw-specific-selector: #f3eee4;
  --dsw-specific-bubble: #f4efe6;
  --dsw-specific-bubble-highlight: #e9e0d2;
  --dsw-specific-tip: #f3eee4;
  --dsw-menu-surface-fill: rgba(252, 249, 243, 0.96);
  --dsw-alias-menu-group-header-fill: rgba(250, 247, 241, 0.98);
  --dsw-specific-menu: var(--dsw-menu-surface-fill);
}

html[data-platform='darwin'] body[data-urjarvis-skin="editorial-ivory"] {
  --dsw-specific-menu: rgba(252, 249, 243, 0.96);
  --dsw-specific-sidebar-tint: color-mix(in srgb, #f2ece2 92%, transparent);
  --dsw-specific-sidebar-wash-top: rgba(220, 38, 38, 0.03);
  --dsw-specific-sidebar-wash-bottom: rgba(28, 25, 23, 0.03);
}

/* ── 3. Studio Chrome & Composer Craft Polish (Active on Obsidian & Editorial Ivory) ──────── */
body[data-urjarvis-skin]:not([data-urjarvis-skin="classic"]) [data-content-phase="hero"] {
  background-image:
    radial-gradient(ellipse 72% 48% at 50% 0%, var(--jvs-grid-glow), transparent 72%),
    linear-gradient(to right, var(--jvs-grid-line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--jvs-grid-line) 1px, transparent 1px);
  background-size: 100% 100%, 48px 48px, 48px 48px;
  background-position: 0 0, -1px -1px, -1px -1px;
}

body[data-urjarvis-skin]:not([data-urjarvis-skin="classic"]) [data-composer-card] {
  border-color: var(--dsw-alias-border-l2) !important;
  box-shadow: inset 0 1px 0 rgba(255, 248, 238, 0.05), 0 12px 32px -18px rgba(0, 0, 0, 0.52) !important;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

body[data-urjarvis-skin="editorial-ivory"] [data-composer-card],
body:not([data-ds-dark-theme])[data-urjarvis-skin]:not([data-urjarvis-skin="classic"]) [data-composer-card] {
  box-shadow: 0 8px 24px -14px rgba(28, 24, 20, 0.14) !important;
}

body[data-urjarvis-skin]:not([data-urjarvis-skin="classic"]) [data-composer-card]:focus-within {
  border-color: var(--jvs-accent-border) !important;
}

body[data-urjarvis-skin]:not([data-urjarvis-skin="classic"]) [data-urjarvis-brand="name"] {
  letter-spacing: -0.025em;
  font-weight: 600;
}

/* Visible keyboard focus for skin cards without relying on a global button reset. */
[data-urjarvis-skin-option]:focus-visible {
  outline: 2px solid var(--jvs-accent, #f97316);
  outline-offset: 2px;
}
`
