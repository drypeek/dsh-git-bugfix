export const WEB_STYLE = `
html, body, #root {
  margin: 0;
  padding: 0;
  height: 100%;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  background: #f5f7fa;
  color: #1f2329;
  box-sizing: border-box;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.sw-shell {
  display: flex;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  --dsw-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --dsw-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --dsw-bg: #f5f7fa;
  --dsw-surface: #ffffff;
  --dsw-surface-subtle: #f7f8fa;
  --dsw-border: #e5e7eb;
  --dsw-text: #1f2329;
  --dsw-text-muted: #646a73;
  --dsw-accent: #18181b;
  --dsw-accent-text: #ffffff;
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #f9fafb;
  --dsw-alias-bg-layer-2: #f3f4f6;
  --dsw-alias-border-l1: #e5e7eb;
  --dsw-alias-border-l2: #d1d5db;
  --dsw-alias-brand-primary: #18181b;
  --dsw-alias-button-primary-fill: #18181b;
  --dsw-alias-button-primary-hover: #27272a;
  --dsw-alias-interactive-bg-hover: #eef0f4;
  --dsw-alias-interactive-bg-hover-danger: rgba(220, 38, 38, 0.14);
  --dsw-alias-label-primary: #111827;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-label-secondary: #6b7280;
  --dsw-alias-label-tertiary: #9ca3af;
  --dsw-alias-state-business-primary: #2563eb;
  --dsw-alias-state-error-primary: #dc2626;
  --dsw-alias-state-success-primary: #16a34a;
  --dsw-alias-state-warn-primary: #d97706;
  --dsw-radius-sm: 6px;
  --dsw-radius-md: 10px;
  --dsh-code-font-size: 12px;
}
.sw-shell .bf-field--engine,
.sw-shell .bf-btn--shortcut {
  display: none;
}
.sw-sidebar {
  width: 260px;
  flex-shrink: 0;
  background: #f8f9fb;
  border-right: 1px solid #e5e7eb;
  display: flex;
  flex-direction: column;
  padding: 14px 12px;
  gap: 14px;
}
.sw-brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sw-brand-title {
  font-size: 15px;
  font-weight: 700;
  color: #111827;
}
.sw-lang-btn {
  border: 1px solid #d1d5db;
  background: #ffffff;
  color: #374151;
  border-radius: 6px;
  font-size: 11px;
  padding: 3px 8px;
  cursor: pointer;
}
.sw-lang-btn:hover {
  background: #f3f4f6;
}
.sw-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  color: #6b7280;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 0 4px;
}
.sw-add-btn {
  border: 1px solid #d1d5db;
  background: #ffffff;
  color: #111827;
  border-radius: 6px;
  font-size: 12px;
  padding: 3px 8px;
  cursor: pointer;
}
.sw-add-btn:hover {
  background: #eef2ff;
  border-color: #93c5fd;
}
.sw-engine-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  min-width: 0;
  overflow: hidden;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
}
.sw-engine-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.sw-engine-card-title {
  font-size: 11px;
  font-weight: 600;
  color: #6b7280;
  letter-spacing: 0.02em;
}
.sw-icon-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #e5e7eb;
  background: #f9fafb;
  color: #4b5563;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  padding: 0;
}
.sw-icon-btn:hover:not(:disabled) {
  background: #eef0f4;
  border-color: #d1d5db;
  color: #111827;
}
.sw-icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.sw-select {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 30px;
  line-height: 28px;
  padding: 0 24px 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  background: #ffffff;
  color: #111827;
  font-size: 12px;
  outline: none;
  cursor: pointer;
}
.sw-select:focus {
  border-color: #18181b;
}
.sw-select:disabled {
  background: #f3f4f6;
  color: #6b7280;
  cursor: not-allowed;
}
.sw-engine-model-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}
.sw-model-custom {
  display: flex;
  gap: 6px;
  align-items: center;
}
.sw-input--sm {
  height: 28px;
  font-size: 12px;
  padding: 0 8px;
}
.sw-btn--sm {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  flex-shrink: 0;
}
.sw-engine-hint {
  font-size: 11px;
  color: #6b7280;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.sw-repo-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sw-repo-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.12s ease;
}
.sw-repo-item:hover {
  background: #eef0f4;
}
.sw-repo-item--active {
  background: #ffffff;
  border-color: #d1d5db;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}
.sw-repo-meta {
  min-width: 0;
  flex: 1;
}
.sw-repo-name {
  font-size: 13px;
  font-weight: 600;
  color: #111827;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sw-repo-sub {
  font-size: 11px;
  color: #6b7280;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sw-repo-remove {
  border: none;
  background: transparent;
  color: #9ca3af;
  cursor: pointer;
  font-size: 14px;
  padding: 2px 5px;
  border-radius: 4px;
}
.sw-repo-remove:hover {
  color: #dc2626;
  background: #fee2e2;
}
.sw-main {
  flex: 1;
  min-width: 0;
  display: flex;
  overflow: hidden;
  background: #ffffff;
}
.sw-workbench {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow: auto;
}
.sw-diff-pane {
  width: 46%;
  min-width: 380px;
  max-width: 760px;
  border-left: 1px solid #e5e7eb;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  height: 100%;
}
.sw-diff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid #e5e7eb;
  background: #f9fafb;
  font-size: 12px;
  font-weight: 600;
  gap: 8px;
}
.sw-diff-file {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.sw-diff-body {
  flex: 1;
  overflow: auto;
}
.sw-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: #6b7280;
  gap: 12px;
  padding: 32px;
  text-align: center;
}
.sw-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.sw-modal {
  width: min(620px, 92vw);
  max-height: 82vh;
  background: #ffffff;
  border-radius: 12px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.18);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sw-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid #e5e7eb;
  font-size: 14px;
  font-weight: 600;
}
.sw-modal-body {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}
.sw-path-row {
  display: flex;
  gap: 8px;
}
.sw-input {
  flex: 1;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 13px;
}
.sw-dir-list {
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  max-height: 300px;
  overflow-y: auto;
}
.sw-dir-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 12px;
  border-bottom: 1px solid #f3f4f6;
  cursor: pointer;
  font-size: 13px;
}
.sw-dir-row:last-child {
  border-bottom: none;
}
.sw-dir-row:hover {
  background: #f3f4f6;
}
.sw-git-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: #dbeafe;
  color: #1d4ed8;
  font-weight: 600;
}
.sw-err {
  color: #dc2626;
  font-size: 12px;
}
.sw-primary-btn {
  border: none;
  background: #18181b;
  color: #ffffff;
  border-radius: 6px;
  padding: 7px 12px;
  font-size: 13px;
  cursor: pointer;
}
.sw-primary-btn:hover {
  background: #27272a;
}
.sw-secondary-btn {
  border: 1px solid #d1d5db;
  background: #ffffff;
  color: #374151;
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 12px;
  cursor: pointer;
}
.sw-sidebar-foot {
  border-top: 1px solid #e5e7eb;
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sw-quit-btn {
  width: 100%;
  border: 1px solid #e5e7eb;
  background: #ffffff;
  color: #4b5563;
  border-radius: 7px;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.12s ease;
}
.sw-quit-btn:hover {
  border-color: #fca5a5;
  background: #fef2f2;
  color: #dc2626;
}
.sw-quit-btn--danger {
  border-color: #dc2626;
  background: #dc2626;
  color: #ffffff;
}
.sw-quit-btn--danger:hover {
  background: #b91c1c;
  color: #ffffff;
}
.sw-quit-confirm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
.sw-execution-note {
  margin: 0 0 12px;
  padding: 9px 10px;
  border: 1px solid #dbeafe;
  border-radius: 8px;
  background: #eff6ff;
  color: #1e3a8a;
  font-size: 11px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.sw-execution-note-title {
  font-weight: 700;
  margin-bottom: 3px;
}
.sw-execution-note-line + .sw-execution-note-line {
  margin-top: 3px;
}
.sw-startup-error {
  margin: 8px 0;
  padding: 7px 8px;
  border-radius: 6px;
  background: #fef2f2;
}
.sw-stopped {
  height: 100vh;
  width: 100vw;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: #f5f7fa;
  text-align: center;
}
`;
