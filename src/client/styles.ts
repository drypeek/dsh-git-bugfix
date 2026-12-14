export const STYLE = `
.bf-root { position: relative; z-index: 2; display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
.bf-head { position: sticky; top: 0; z-index: 3; display: flex; flex-direction: column; gap: 8px; padding: 10px 20px 10px 24px; background: var(--dsw-alias-bg-base); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-scroll { position: relative; z-index: 2; flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px 20px 28px 24px; }
.bf-list { display: flex; flex-direction: column; gap: 10px; width: 100%; }
.bf-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.bf-row--between { justify-content: space-between; }
.bf-row--tight { gap: 8px; }
.bf-import-group { display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
.bf-title { font-size: 15px; font-weight: 600; }
.bf-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.bf-inline-note { margin-left: 2px; }
.bf-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; padding: 1px 6px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.bf-break { word-break: break-all; }
.bf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 12px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.bf-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
@media (hover: hover) {
  .bf-btn:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
@media (hover: hover) {
  .bf-btn--primary:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); }
}
.bf-btn--soft { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
@media (hover: hover) {
  .bf-btn--soft:hover:not(.bf-btn--disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--ghost { border-color: transparent; background: transparent; }
@media (hover: hover) {
  .bf-btn--ghost:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--danger { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); }
@media (hover: hover) {
  .bf-btn--danger:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent)); }
}
.bf-btn--danger-solid { background: var(--dsw-alias-state-error-primary); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
@media (hover: hover) {
  .bf-btn--danger-solid:hover:not(.bf-btn--disabled) { filter: brightness(0.92); }
}
.bf-btn--disabled, .bf-btn:disabled { opacity: .55; cursor: default; }
.bf-toast { align-self: flex-start; padding: 6px 12px; border-radius: var(--dsw-radius-sm, 8px); font-size: 12px; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: var(--dsw-alias-label-primary); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent); }
.bf-banner { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--dsw-radius-md, 10px); font-size: 12px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bf-banner--warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.bf-banner--stale { flex-direction: row; align-items: center; justify-content: space-between; border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.bf-banner--error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); flex-direction: row; align-items: flex-start; justify-content: space-between; gap: 12px; }
.bf-banner-title { font-weight: 600; }
.bf-banner-text { color: var(--dsw-alias-label-secondary); }
.bf-banner-line { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.bf-banner-files-wrap { display: flex; flex-direction: column; gap: 5px; }
.bf-banner-files { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bf-banner-files--scroll { max-height: 140px; overflow: auto; padding-right: 4px; }
.bf-file-chip { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; padding: 2px 8px; border-radius: var(--dsw-radius-sm, 6px); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (hover: hover) { .bf-file-chip:hover { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-brand-primary); } }
.bf-banner-pre { margin: 0; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; word-break: break-word; font-size: 11px; max-height: 160px; overflow: auto; }
.bf-banner-close { border: 0; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; white-space: nowrap; }
.bf-banner-close:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-settings-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: var(--dsw-radius-md, 10px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); max-height: 52vh; overflow: auto; }
.bf-settings-panel--required { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); }
.bf-settings-head { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.bf-settings-title { font-size: 13px; font-weight: 600; }
.bf-settings-required { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.bf-settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px 16px; }
.bf-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; min-width: 0; }
.bf-field--wide { grid-column: 1 / -1; }
.bf-field--inline { flex-direction: row; align-items: center; flex-wrap: wrap; gap: 6px; }
.bf-field-label { font-weight: 500; color: var(--dsw-alias-label-primary); }
.bf-field-hint { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bf-field-preview { color: var(--dsw-alias-label-secondary); font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
.bf-field-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.bf-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.bf-check--small { color: var(--dsw-alias-label-secondary); }
.bf-number { width: 64px; height: 28px; padding: 0 6px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-select { height: 28px; padding: 0 8px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-select--small { max-width: 150px; }
.bf-textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; font-family: inherit; line-height: 1.5; resize: vertical; }
.bf-search { height: 28px; width: 210px; padding: 0 10px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-search:focus-visible, .bf-select:focus-visible, .bf-number:focus-visible, .bf-textarea:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-settings-actions { display: flex; gap: 8px; }
.bf-filters { gap: 12px; }
.bf-counts { gap: 6px; }
.bf-count { padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; font-size: 12px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); cursor: pointer; }
.bf-count:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-count--done, .bf-count--merged { color: var(--dsw-alias-label-primary); }
.bf-count--question { color: var(--dsw-alias-label-primary); }
.bf-count--pending, .bf-count--conflict { color: var(--dsw-alias-label-primary); }
.bf-count--failed { color: var(--dsw-alias-label-primary); }
.bf-count--idle { color: var(--dsw-alias-label-primary); }
.bf-progress { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 10px); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.bf-progress-text { font-size: 12px; font-weight: 500; }
.bf-progress-bar { height: 4px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
.bf-progress-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width .3s ease; }
.bf-progress-hint { font-size: 11px; }
.bf-bug { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-left-width: 4px; }
.bf-bug--compact { padding: 7px 12px; gap: 0; }
.bf-bug-compact-row { flex-wrap: nowrap; gap: 10px; }
.bf-bug-toggle { cursor: pointer; user-select: none; }
.bf-bug-toggle:hover .bf-collapse-icon { color: var(--dsw-alias-label-primary); }
.bf-collapse-icon { font-size: 11px; line-height: 1; color: var(--dsw-alias-label-tertiary); width: 12px; text-align: center; flex: 0 0 auto; }
.bf-collapse-hint { font-size: 11px; }
.bf-bug-compact-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
.bf-bug-title--compact { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bf-bug--idle { border-left-color: var(--dsw-alias-border-l2); }
.bf-bug--done { border-left-color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 4%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--applied, .bf-bug--merged { border-left-color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--question, .bf-bug--conflict, .bf-bug--pending { border-left-color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--failed { border-left-color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--running { border-left-color: var(--dsw-alias-brand-primary); animation: bf-pulse 1.6s ease-in-out infinite; }
@keyframes bf-pulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-brand-primary) 0%, transparent); }
  50% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
}
.bf-bug-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.bf-bug-titleline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.bf-bug-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; padding: 1px 7px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); }
.bf-bug-actions { flex-shrink: 0; }
.bf-bug-title { margin: 0; font-size: 13px; line-height: 1.55; font-weight: 500; word-break: break-word; }
.bf-bug-meta { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bf-ellipsis { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-bug-summary { font-size: 12px; color: var(--dsw-alias-label-primary); padding: 6px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 65%, transparent); border-left: 3px solid var(--dsw-alias-border-l2); white-space: pre-wrap; word-break: break-word; }
.bf-bug-brief { display: flex; flex-direction: column; gap: 3px; }
.bf-brief-row { line-height: 1.45; }
.bf-question { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 25%, transparent); }
.bf-question-title { font-weight: 600; font-size: 12px; }
.bf-question-body { font-size: 12px; max-height: 220px; overflow: auto; word-break: break-word; }
.bf-guidance { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.bf-thumbs { display: flex; flex-wrap: wrap; gap: 8px; }
.bf-thumb { position: relative; width: 72px; height: 72px; border-radius: var(--dsw-radius-sm, 6px); overflow: hidden; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.bf-thumb-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.bf-thumb-remove { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; border-radius: 50%; border: 0; background: rgba(0,0,0,0.65); color: #fff; font-size: 12px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.bf-bug-note { font-size: 12px; padding: 6px 10px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow: auto; }
.bf-bug-note--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.bf-bug-note--conflict, .bf-bug-note--pending { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.bf-badge { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border: 1px solid transparent; }
.bf-badge--running { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); }
.bf-badge--done { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent); }
.bf-badge--applied, .bf-badge--merged { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 22%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, transparent); }
.bf-badge--question, .bf-badge--conflict, .bf-badge--pending { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 20%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.bf-badge--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); }
.bf-badge--done .bf-badge-glyph, .bf-badge--applied .bf-badge-glyph, .bf-badge--merged .bf-badge-glyph { color: var(--dsw-alias-state-success-primary); }
.bf-badge--question .bf-badge-glyph, .bf-badge--conflict .bf-badge-glyph, .bf-badge--pending .bf-badge-glyph { color: var(--dsw-alias-state-warn-primary); }
.bf-badge--failed .bf-badge-glyph { color: var(--dsw-alias-state-error-primary); }
.bf-badge--running .bf-badge-glyph { color: var(--dsw-alias-brand-primary); }
.bf-badge-glyph { font-size: 12px; line-height: 1; font-weight: 700; }
.bf-spinner { display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid currentColor; border-right-color: transparent; animation: bf-spin .9s linear infinite; color: var(--dsw-alias-brand-primary); }
@keyframes bf-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bf-spinner { animation-duration: 2.4s; } .bf-progress-fill { transition: none; } }
.bf-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--dsw-radius-sm, 5px); font-size: 11px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.bf-tag--danger { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.bf-tag--success { color: var(--dsw-alias-label-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); }
.bf-tag--muted { opacity: .65; }
.bf-files { display: flex; flex-direction: column; gap: 5px; }
.bf-files-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.bf-file-list { display: flex; flex-direction: column; gap: 2px; max-height: 240px; overflow: auto; padding: 4px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); }
.bf-file { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 26px; padding: 2px 8px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-primary); font-size: 12px; text-align: left; cursor: pointer; }
@media (hover: hover) { .bf-file:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); } }
.bf-file:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: -2px; }
.bf-file:disabled { cursor: default; }
.bf-file-path { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.bf-file-add { color: var(--dsw-alias-state-success-primary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bf-file-del { color: var(--dsw-alias-state-error-primary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bf-detail-toggle { align-self: flex-start; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font-size: 12px; cursor: pointer; padding: 2px 4px; margin-left: -4px; border-radius: var(--dsw-radius-sm, 4px); }
.bf-detail-toggle:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.bf-detail { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-2); font-size: 12px; }
.bf-detail-row { display: flex; gap: 10px; align-items: flex-start; }
.bf-detail-label { flex: 0 0 84px; color: var(--dsw-alias-label-secondary); }
.bf-detail-value { flex: 1 1 auto; min-width: 0; word-break: break-word; }
.bf-pre { white-space: pre-wrap; word-break: break-word; }
.bf-link { color: var(--dsw-alias-brand-primary); word-break: break-all; }
.bf-empty { display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: center; min-height: 240px; padding: 24px; text-align: center; }
.bf-empty-title { font-size: 14px; font-weight: 600; }
.bf-empty-detail { max-width: 520px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.bf-empty-path { display: flex; gap: 6px; align-items: center; font-size: 12px; }
.bf-integration { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 10px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bf-integration--active { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-integration-title { font-size: 12px; font-weight: 600; }
.bf-integration-hint { font-size: 11px; }
/* Hide the conversation composer while this management view is mounted. */
[data-conversation-content]:has([data-bugfix-view]) [data-composer-seat] { display: none !important; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] { overflow: hidden; scrollbar-gutter: auto; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] > [data-slot='conversation.session'] { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] > [data-slot='conversation.session'] > * { display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden; }
@media (max-width: 900px) {
  .bf-bug-head { flex-direction: column; align-items: stretch; }
  .bf-bug-actions { justify-content: flex-end; }
  .bf-search { width: 100%; }
}
`

export const DIFF_STYLE = `
.bf-diff-root { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 12px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
.bf-diff-head { display: flex; align-items: flex-start; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-diff-titleblock { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 auto; }
.bf-diff-context { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-diff-title { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-diff-stat { margin-left: auto; white-space: nowrap; }
.bf-diff-status { padding: 16px; color: var(--dsw-alias-label-secondary); }
.bf-diff-status--error { color: var(--dsw-alias-state-error-primary); }
.bf-diff-body { flex: 1 1 auto; min-height: 0; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--dsh-code-font-size, 12px); line-height: 1.55; }
.bf-diff-hunk { border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-diff-hunk-head { padding: 3px 10px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); font-size: 11px; }
.bf-diff-line { display: grid; grid-template-columns: 44px 44px minmax(0, 1fr); align-items: stretch; }
.bf-diff-no { padding: 0 6px; text-align: right; color: var(--dsw-alias-label-secondary); opacity: .75; user-select: none; font-variant-numeric: tabular-nums; }
.bf-diff-code { padding: 0 10px; white-space: pre-wrap; word-break: break-word; }
.bf-diff-line--add { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.bf-diff-line--del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.bf-diff-line--marker { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, transparent); font-weight: 600; }
.bf-diff-line--ctx .bf-diff-code { color: var(--dsw-alias-label-secondary); }
`
