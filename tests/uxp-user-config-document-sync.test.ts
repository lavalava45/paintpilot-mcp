import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../uxp-plugin/main.js', import.meta.url), 'utf8');

describe('UXP user-config active-document synchronization', () => {
  it('displays exact painting profile names and persists panel choice through the shared bridge endpoint', () => {
    const html = readFileSync(new URL('../uxp-plugin/index.html', import.meta.url), 'utf8');
    expect(html).toContain('id="userConfigPaintingProfile"');
    for (const value of ['auto', 'simple_graphic', 'nontrivial_painting']) {
      expect(html).toContain('value="' + value + '"');
      expect(source).toContain(value);
    }
    expect(source).toContain("updateUserConfigSetting('painting_profile', userConfigPaintingProfile.value)");
    expect(source).toContain('userConfigPaintingProfile.value = state.configured.painting_profile;');
    expect(source).toContain("body: JSON.stringify({ [field]: value })");
    expect(source).toContain("paintingProfileNextRun: ' · applies to next art run'");
  });
  it('refreshes effective presentation settings when the active Photoshop document changes', () => {
    expect(source).toContain('let lastUserConfigDocumentId = null;');
    expect(source).toContain('const activeDocumentId = numericValue(app.activeDocument?.id) ?? null;');
    expect(source).toContain('const activeDocumentChanged = activeDocumentId !== lastUserConfigDocumentId;');
    expect(source).toContain('if (connected && (!wasConnected || activeDocumentChanged)) {');
    expect(source).toContain('lastUserConfigDocumentId = activeDocumentId;');
    expect(source).toMatch(/activeDocumentChanged[\s\S]{0,500}refreshUserConfig\(\);/);
  });
  it('shows a verified bound profile separately from the next-run preference, and clears stale identity', () => {
    const doc = { id: 62 };
    const app = { activeDocument: doc, documents: [doc] };
    const elements = Object.fromEntries(['userConfigPaintingProfile', 'userConfigActiveProfile', 'userConfigStatus']
      .map(key => [key, { value: '', textContent: '', className: '', disabled: false }]));
    const panel = runInNewContext(source.replace(/\npollLoop\(\);\s*$/, '\n') +
      '\nbridgeUiConnected = true; ({ applyUserConfigState, documentInstanceWitness, setBridgeUiConnected });', {
      require(name: string) {
        if (name === 'uxp') return { entrypoints: { setup() {} }, host: { uiLocale: 'en' }, storage: {} };
        if (name === 'photoshop') return { app, action: {}, core: {}, constants: {} };
        return {};
      },
      document: { getElementById: (key: string) => elements[key] ?? null },
    });
    const state = { document_id: 62, configured: { painting_profile: 'simple_graphic' },
      active_run_painting_profile: 'nontrivial_painting', active_run_profile_locked: true,
      active_run_profile_status: 'bound', active_run_document_witness: panel.documentInstanceWitness(62).token };
    panel.applyUserConfigState(state);
    expect(elements.userConfigPaintingProfile.value).toBe('simple_graphic');
    expect(elements.userConfigActiveProfile.textContent).toBe('Active run: nontrivial_painting · locked by panel');
    panel.applyUserConfigState({ ...state, configured: { painting_profile: 'auto' }, active_run_profile_locked: false });
    expect(elements.userConfigActiveProfile.textContent).toContain('not panel-locked');
    expect(elements.userConfigPaintingProfile.value).toBe('auto');
    const replacement = { id: 62 };
    app.activeDocument = replacement;
    app.documents = [replacement];
    panel.applyUserConfigState(state);
    expect(elements.userConfigActiveProfile.textContent).toContain('not verified');
    panel.applyUserConfigState({ ...state, active_run_profile_status: 'none' });
    expect(elements.userConfigActiveProfile.textContent).toBe('No active art run');
    panel.setBridgeUiConnected(false);
    panel.applyUserConfigState(state);
    expect(elements.userConfigActiveProfile.textContent).toContain('not verified');
  });
});
