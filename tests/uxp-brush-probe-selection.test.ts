import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../uxp-plugin/main.js', import.meta.url), 'utf8')
  .replace(/\npollLoop\(\);\s*$/, '\n');

function brushProbeHarness(observedPreset: string | null, names = ['Square Charcoal'], closeFails = false,
  options: { missingBaseline?: boolean; noEffect?: boolean; hiddenComposite?: boolean; loseIdentity?: boolean; restoreMismatch?: boolean; discardModalResult?: boolean; closeThrows?: boolean; closeLeavesSheet?: boolean; closeSwitchesToForeign?: boolean; restorePreset?: 'throws' | 'unknown' | 'lost'; restoreColor?: 'throws' | 'ignored'; emptyWorkspace?: boolean; driftConfiguration?: boolean; transientDrift?: 'dab' | 'stroke'; binary?: boolean; colorResetsStyle?: boolean } = {}) {
  const counts = { dabs: 0, strokes: 0, previews: 0, closes: 0 };
  const original = { id: 1, path: 'original.psd', saved: true, activeLayers: [{ id: 2 }], selection: { bounds: null } };
  const layer = { id: 7, boundsNoEffects: { left: 0, top: 0, right: 0, bottom: 0 } };
  const sheet = { id: 42, layers: [layer] };
  const foreign = { id: 99, path: 'unrelated.psd', saved: true };
  const initialOptions = { ...(options.missingBaseline ? {} : { presetName: 'Original Brush' }),
    brush: { diameter: 45, hardness: 0, ...(options.binary ? { sampledData: new Uint8Array([0, 255, 1, 128]).buffer } : {}) }, opacity: 20, flow: 70 };
  let rawOptions: Record<string, unknown> = structuredClone(initialOptions);
  let optionWrites = 0;
  let colorWrites = 0;
  let modalDepth = 0;
  const initialColor = { red: 12, green: 34, blue: 56 };
  const app: any = { activeDocument: options.emptyWorkspace ? null : original, documents: options.emptyWorkspace ? [] : [original], currentTool: { id: 'paintbrushTool' },
    foregroundColor: { rgb: { ...initialColor } } };
  const createSheet = () => { app.activeDocument = sheet; app.documents.push(sheet); return { document: { id: 42 } }; };
  const mark = () => {
    if (!options.noEffect) layer.boundsNoEffects = { left: 0, top: 0, right: 1, bottom: 1 };
    app.foregroundColor = { rgb: { red: 35, green: 35, blue: 35 } };
  };
  const select = (name: string) => {
    if (name === 'Original Brush' && options.restorePreset === 'throws') throw new Error('original select rejected');
    if (name === 'Original Brush' && options.restorePreset) {
      rawOptions = { brush: { diameter: 32 } };
      return { ok: true, preset: options.restorePreset === 'lost' ? name : null };
    }
    const preset = name === 'Original Brush' ? name : observedPreset;
    rawOptions = { ...(preset ? { presetName: preset } : {}), brush: { diameter: 32 } };
    return { ok: true, preset, settings: { size: 32 } };
  };
  const phaseModules = new Set([
    './p1-document-ops', './p1-selection-ops', './p1-layer-ops',
    './p2-adjustment-ops', './p2-filter-ops', './p2-text-export-ops',
    './p3-utility-ops', './p3-document-data-ops', './p3-layer-advanced-ops',
  ]);
  const probe = runInNewContext(source + `
    createDocumentMutation = async (_params, lifecycle) => core.executeAsModal(async () => {
      await lifecycle.beforeCreate();
      const created = globalThis.createSheet();
      lifecycle.created(created.document.id, documentInstanceWitness(created.document.id));
      return created;
    }).then(() => ({ document: { id: 42 } }));
    createLayerMutation = async () => ({ layer: { id: 7 } });
    snapshotBrushPresets = async () => ({ presets: globalThis.names, truncated: false });
    selectBrushPreset = async ({name}, boundary, capture) => {
      let result;
      await core.executeAsModal(async () => {
        boundary?.();
        result = globalThis.select(name);
        if (capture) capture(await snapshotBrushOptionsRaw({ synchronousExecution: true }));
      });
      return result;
    };
    setForegroundColorModal = color => globalThis.restoreColor(color);
    const probeMark = async (params, kind, boundary, configuration) => {
      boundary?.();
      const restore = globalThis.transientChange(kind);
      try {
        await assertFootprintConfiguration(params.footprint_binding ?? configuration, true);
        globalThis.counts[kind === 'dab' ? 'dabs' : 'strokes'] += 1;
        globalThis.mark();
        return { footprint_configuration_verified: !!params.footprint_binding,
          footprint_pixel_evidence: { protocol: 'photoshop.footprint.target_pixels.v1', target_status: 'changed', target_changed_pixels: 1, component_size: 8 } };
      } finally { restore(); }
    };
    paintDabsBatch = async (params, boundary, configuration) => probeMark(params, 'dab', boundary, configuration);
    paintStrokesBatch = async (params, boundary, configuration) => { const result = await probeMark(params, 'stroke', boundary, configuration); globalThis.maybeLoseIdentity(); return result; };
    capturePreview = async () => { globalThis.counts.previews += 1; return { path: 'probe.jpg' }; };
    ({ probeMediaBrush });
  `, {
    names: [...names, 'Original Brush'],
    createSheet, select, mark,
    transientChange: (kind: string) => {
      const previous = structuredClone(rawOptions);
      if (options.transientDrift === kind) rawOptions.useTexture = true;
      return () => { rawOptions = previous; };
    },
    restoreColor: (color: typeof initialColor) => {
      colorWrites++;
      if (options.restoreColor === 'throws') throw new Error('foreground restore rejected');
      if (options.restoreColor !== 'ignored') app.foregroundColor = { rgb: color };
      if (options.colorResetsStyle) { rawOptions.opacity = 100; rawOptions.flow = 100; }
    },
    maybeLoseIdentity: () => { if (options.loseIdentity) delete rawOptions.presetName; if (options.driftConfiguration) rawOptions.flow = 15; },
    counts,
    require: (name: string) => {
      if (name === 'uxp') return {
        entrypoints: { setup() {} },
        storage: { localFileSystem: {}, types: {} },
      };
      if (name === 'photoshop') return {
        action: { batchPlay: async (commands: any[], batchOptions: any) => {
          if (modalDepth && batchOptions?.modalBehavior === 'fail') throw new Error('The command failed because Photoshop is in a modal state');
          return commands.map(command => {
          if (command._obj === 'get') return { currentToolOptions: structuredClone(rawOptions) };
          if (command._obj === 'set') {
            optionWrites++;
            const restored = structuredClone(command.to);
            if (options.binary) {
              expect(restored.brush.sampledData).toEqual({ _rawData: 'base64', _data: 'AP8BgA==' });
              restored.brush.sampledData = Uint8Array.from(Buffer.from(restored.brush.sampledData._data, 'base64')).buffer;
            }
            if (!options.restoreMismatch) rawOptions = restored;
            return {};
          }
          if (command._obj === 'close') {
            counts.closes += 1;
            if (options.closeThrows) throw new Error('native close rejected');
            if (options.closeSwitchesToForeign) {
              app.documents.push(foreign);
              app.activeDocument = foreign;
              return { _obj: 'error' };
            }
            if (closeFails) return { _obj: 'error' };
            if (options.closeLeavesSheet) return {};
            app.documents = options.emptyWorkspace ? [] : [original]; app.activeDocument = options.emptyWorkspace ? null : original;
          }
          if (command._obj === 'select' && command._target?.[0]?._ref === 'document') {
            const target = app.documents.find((doc: any) => doc.id === command._target[0]._id);
            if (!target) return { _obj: 'error' };
            app.activeDocument = target;
          }
          return {};
        }); } },
        core: { executeAsModal: async (fn: () => Promise<unknown>) => {
          if (modalDepth) throw new Error('nested modal');
          modalDepth++;
          try {
            const value = await fn();
            return options.discardModalResult ? undefined : value;
          } finally { modalDepth--; }
        } },
        app,
        imaging: { getPixels: async (request: any) => {
          const target = request.layerID === 7;
          const width = target ? 1 : 960, height = target ? 1 : 820;
          const components = target ? 4 : 3;
          const bytes = new Uint8Array(width * height * components).fill(255);
          if (target) bytes[3] = 1; // A single, extremely subtle mark is still real.
          if (!target && layer.boundsNoEffects.right && !options.hiddenComposite) bytes[0] = 254;
          return { level: 0, sourceBounds: { left: 0, top: 0, right: width, bottom: height },
            imageData: { width, height, components, getData: async () => bytes, dispose() {} } };
        } },
        constants: {},
      };
      if (phaseModules.has(name)) return {};
      throw new Error(`Unexpected require: ${name}`);
    },
    fetch: async () => ({ ok: true }),
    setTimeout,
    clearTimeout,
  }) as { probeMediaBrush(params: { preset_name: string; occurrence_index: number; footprint_only?: boolean }): Promise<Record<string, unknown>> };
  return { probe, counts, state: () => ({ document: app.activeDocument?.id ?? null, rawOptions, color: app.foregroundColor.rgb }),
    initialOptions, initialColor, documentIds: () => app.documents.map((doc: any) => doc.id),
    recoveryWrites: () => ({ options: optionWrites, color: colorWrites }) };
}

describe('UXP native media-brush probe identity', () => {
  it('waits for the actual callback and host release; rejects a concurrent or cancelled scope without publishing a result', async () => {
    let owner = false;
    let cancelled = false;
    let releaseWork!: () => void;
    let releaseHost!: () => void;
    let entered!: () => void;
    let callbackDone!: () => void;
    const work = new Promise<void>(resolve => { releaseWork = resolve; });
    const host = new Promise<void>(resolve => { releaseHost = resolve; });
    const entry = new Promise<void>(resolve => { entered = resolve; });
    const done = new Promise<void>(resolve => { callbackDone = resolve; });
    const api = runInNewContext(source + '\n({ executeModalWithResult })', {
      require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
        : name === 'photoshop' ? { app: {}, constants: {}, action: {}, core: {
          executeAsModal: async (fn: any) => {
            if (owner) throw new Error('modal busy');
            owner = true;
            try { await fn({ get isCancelled() { return cancelled; } }); callbackDone(); await host; }
            finally { owner = false; }
          } } } : {},
    });
    let completed = false;
    const first = api.executeModalWithResult(async () => { entered(); await work; expect(owner).toBe(true); return 42; }, {})
      .then((value: unknown) => { completed = true; return value; });
    await entry;
    await expect(api.executeModalWithResult(() => { throw new Error('must not enter'); }, {})).rejects.toThrow('modal busy');
    expect(owner).toBe(true);
    releaseWork();
    await done;
    expect(owner).toBe(true);
    expect(completed).toBe(false);
    releaseHost();
    await expect(first).resolves.toBe(42);
    expect(owner).toBe(false);
    cancelled = true;
    await expect(api.executeModalWithResult(() => { throw new Error('must not enter'); }, {})).rejects.toThrow('uxp_modal_cancelled');
    expect(owner).toBe(false);
    cancelled = false;
    await expect(api.executeModalWithResult(() => { throw new Error('native failure'); }, {})).rejects.toThrow('native failure');
    expect(owner).toBe(false);
    await expect(api.executeModalWithResult(() => 43, {})).resolves.toBe(43);
  });
  it('preserves exact byte-view offsets in the native setter and raw readback', async () => {
    const backing = new Uint8Array([99, 0, 255, 1, 88]);
    let native = { brush: { diameter: 32, sampledData: backing.subarray(1, 4) }, opacity: 20, flow: 70 };
    let writes = 0;
    const api = runInNewContext(source + '\n({ applyBrushSettingsModal, snapshotBrushOptionsRaw })', {
      require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
        : name === 'photoshop' ? { app: { currentTool: { id: 'paintbrushTool' } }, constants: {}, core: {},
          action: { batchPlay: async (commands: any[]) => commands.map(command => {
            if (command._obj === 'get') return { currentToolOptions: native };
            if (command._obj === 'set') {
              expect(command.to.brush.sampledData).toEqual({ _rawData: 'base64', _data: 'AP8B' });
              native = { ...command.to, brush: { ...command.to.brush, sampledData: backing.subarray(1, 4) } };
              writes++;
            }
            return {};
          }) } } : {},
    });
    await expect(api.applyBrushSettingsModal({ opacity: 57 })).resolves.toMatchObject({ settings: { opacity: 57 } });
    expect(writes).toBe(1);
    expect(await api.snapshotBrushOptionsRaw()).toMatchObject({ currentToolOptions: { brush: { sampledData: { _rawData: 'base64', _data: 'AP8B' } } } });
    expect(Array.from(backing)).toEqual([99, 0, 255, 1, 88]);
  });
  it.each([false, true])('restores binary brush data losslessly after foreground resets style (footprint=%s)', async footprint_only => {
    const h = brushProbeHarness('Square Charcoal', undefined, false,
      { binary: true, colorResetsStyle: true, emptyWorkspace: footprint_only });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only }))
      .resolves.toMatchObject({ operation: 'probe_media_brush' });
    expect(h.state()).toEqual({ document: footprint_only ? null : 1, rawOptions: h.initialOptions, color: h.initialColor });
    expect(h.recoveryWrites()).toEqual({ options: 1, color: 1 });
  });
  it('keeps a failed mark distinct from verified cleanup and restoration', async () => {
    const h = brushProbeHarness('Square Charcoal', undefined, false, { emptyWorkspace: true, transientDrift: 'dab' });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }))
      .rejects.toMatchObject({ brushProbeFinalization: { cleanup_verified: true, restoration: { empty_workspace_verified: true } } });
    expect(h.documentIds()).toEqual([]);
    const failed = brushProbeHarness('Square Charcoal', undefined, false, { emptyWorkspace: true, transientDrift: 'dab', restoreMismatch: true });
    const error = await failed.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }).catch(e => e);
    expect(error.message).toContain('brush_footprint_restore_readback_mismatch');
    expect(error.brushProbeFinalization).toBeUndefined();
  });
  it.each(['strokes', 'dabs'] as const)('production %s rejects transient native drift after path creation on any mark', async kind => {
    for (const driftAt of [0, 1, 2, -1, -2, -3, -4, -5, -6]) {
      // Zero is the positive control; one and two exercise the first and later path.
      const baseline = { currentToolOptions: { brush: { diameter: 25 }, opacity: 40, flow: 70, useTexture: true } };
      let native = structuredClone(baseline);
      let paths = 0;
      let pixels = 0;
      let modalDepth = 0;
      let cancelled = false;
      const draws: boolean[] = [];
      const history: boolean[] = [];
      const layer = { id: 7, name: 'Disposable test layer', opacity: 100, fillOpacity: 100, blendMode: 'normal',
        boundsNoEffects: { left: 10, top: 10, right: 11, bottom: 11 } };
      const doc = { id: 42, layers: [layer], activeLayers: [layer], pathItems: { add: async () => {
        if (++paths === driftAt) native.currentToolOptions.useTexture = false;
        if (driftAt === -5 && paths === 2) cancelled = true;
        return {};
      } } };
      const app = { activeDocument: doc, documents: [doc], currentTool: { id: 'paintbrushTool' } };
      const api = runInNewContext(source + `
        preparePaintTarget = async () => harness.target;
        snapshotBrushPresets = async () => ({ presets: ['Round Watercolor'], truncated: false });
        preflightStrokeToolsModal = async () => [];
        currentForegroundRgb = () => harness.color();
        makeUxpStrokeSubPath = value => value;
        makeUxpDabSubPath = value => value;
        strokeNamedPathModal = async () => harness.draw();
        deleteNamedPathModal = async () => harness.restore();
        ({ paintStrokesBatch, paintDabsBatch });`, {
        harness: { target: { doc, targetLayerId: 7, originalLayerId: 7, targetDescriptor: layer, width: 100, height: 100, resolution: 72 },
          color: () => { if (driftAt === -6) throw new Error('native color getter failed'); return { red: 0, green: 0, blue: 0 }; },
          draw: () => { draws.push(native.currentToolOptions.useTexture); if (driftAt !== -1) pixels++; },
          restore: () => { native = structuredClone(baseline); } },
        require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
          : name === 'photoshop' ? { app, constants: { ToolType: { BRUSH: 'brush' } },
            action: { batchPlay: async (_commands: unknown, options: any) => {
              if (modalDepth && options?.modalBehavior === 'fail') throw new Error('The command failed because Photoshop is in a modal state');
              return [structuredClone(native)];
            } },
            imaging: { getPixels: async () => ({ level: 0, sourceBounds: layer.boundsNoEffects,
              imageData: { width: 1, height: 1, components: 4, componentSize: driftAt === -3 ? 16 : 8,
                getData: async () => driftAt === -4 ? new Uint16Array([255 - pixels, 255, 255, 255]) : new Uint8Array([255 - pixels, 255, 255, 255]), dispose() {} } }) },
            core: { executeAsModal: async (fn: any) => {
              if (modalDepth) throw new Error('nested modal');
              modalDepth++;
              try { await fn({ get isCancelled() { return cancelled; }, hostControl: {
              suspendHistory: async () => 1,
              resumeHistory: async (_id: number, commit: boolean) => { history.push(commit); if (!commit) pixels = 0; if (driftAt === -2) throw new Error('history response lost'); },
              } }); return undefined; } finally { modalDepth--; }
            } } } : {},
      });
      const marks = Array.from({ length: 2 }, () => ({ points: [{ x: 10, y: 10 }, { x: 20, y: 20 }] }));
      const footprint_binding = { profile_id: 'fixture-profile', requested_preset: 'Round Watercolor', raw_options: baseline };
      const result = kind === 'strokes' ? api.paintStrokesBatch({ strokes: marks, footprint_binding })
        : api.paintDabsBatch({ groups: marks, footprint_binding });
      if (!driftAt) {
        await expect(result).resolves.toMatchObject({ ok: true, footprint_configuration_verified: true, history_committed: true,
          footprint_pixel_evidence: { target_status: 'changed', target_changed_pixels: 1 } });
        expect(draws).toEqual([true, true]);
        expect(history).toEqual([true]);
        expect(pixels).toBe(2);
      } else if (driftAt === -1) {
        await expect(result).resolves.toMatchObject({ ok: false, history_committed: false,
          footprint_pixel_evidence: { target_status: 'no-effect', target_changed_pixels: 0 } });
        expect(draws).toEqual([true, true]);
        expect(history).toEqual([false]);
      } else if (driftAt === -2) {
        await expect(result).rejects.toThrow('history response lost');
        expect(history).toEqual([true]);
      } else if (driftAt === -3 || driftAt === -4) {
        await expect(result).rejects.toThrow('brush_footprint_target_pixel_readback_unavailable');
        expect(draws).toEqual([]);
        expect(history).toEqual([false]);
      } else if (driftAt === -5) {
        await expect(result).rejects.toThrow('uxp_modal_cancelled');
        expect(draws).toEqual([true]);
        expect(history).toEqual([false]);
        expect(pixels).toBe(0);
      } else if (driftAt === -6) {
        await expect(result).rejects.toThrow('native color getter failed');
        expect(draws).toEqual([]);
        expect(history).toEqual([]);
      } else {
        await expect(result).rejects.toThrow('brush_footprint_configuration_changed');
        expect(draws).toEqual(Array(driftAt - 1).fill(true));
        expect(history).toEqual([false]);
        expect(pixels).toBe(0);
      }
      expect(native).toEqual(baseline);
      expect(modalDepth).toBe(0);
    }
  });
  it.each(['dab', 'stroke'] as const)('rejects transient configuration drift immediately before a probe %s even if restored afterward', async transientDrift => {
    const h = brushProbeHarness(null, undefined, false, { missingBaseline: true, emptyWorkspace: true, transientDrift });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }))
      .rejects.toThrow('brush_footprint_configuration_changed');
    expect(h.counts).toEqual({ dabs: transientDrift === 'dab' ? 0 : 1, strokes: 0, previews: 0, closes: 1 });
    expect(h.state()).toEqual({ document: null, rawOptions: h.initialOptions, color: h.initialColor });
    expect(h.documentIds()).toEqual([]);
  });
  it.each(['dab', 'stroke'] as const)('rejects transient configuration drift in a strict identity probe %s without certifying the wrong marks', async transientDrift => {
    const h = brushProbeHarness('Square Charcoal', undefined, false, { transientDrift });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('brush_footprint_configuration_changed');
    expect(h.counts).toEqual({ dabs: transientDrift === 'dab' ? 0 : 1, strokes: 0, previews: 0, closes: 1 });
    expect(h.state()).toEqual({ document: 1, rawOptions: h.initialOptions, color: h.initialColor });
    expect(h.documentIds()).toEqual([1]);
  });
  it('measures a nameless footprint on an empty workspace without certifying identity, restoring raw configuration and color', async () => {
    const h = brushProbeHarness(null, undefined, false, { missingBaseline: true, emptyWorkspace: true });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }))
      .resolves.toMatchObject({ footprint_only: true, preset_identity_verified: false,
        configuration_evidence: { stable_after_dabs: true, stable_after_strokes: true, raw_options: { currentToolOptions: { brush: { diameter: 32 } } } },
        restoration: { observed_configuration_verified: true, preset_identity_verified: false, empty_workspace_verified: true, color_verified: true },
        pixel_evidence: { target_status: 'changed', composite_status: 'changed' } });
    expect(h.state()).toEqual({ document: null, rawOptions: h.initialOptions, color: h.initialColor });
    expect(h.documentIds()).toEqual([]);
  });
  it('does not permit footprint experimentation on an open artwork or accept configuration drift', async () => {
    const busy = brushProbeHarness(null);
    await expect(busy.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }))
      .rejects.toThrow('brush_footprint_requires_empty_workspace');
    expect(busy.counts).toEqual({ dabs: 0, strokes: 0, previews: 0, closes: 0 });
    const drift = brushProbeHarness(null, undefined, false, { missingBaseline: true, emptyWorkspace: true, driftConfiguration: true });
    await expect(drift.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }))
      .resolves.toMatchObject({ configuration_evidence: { stable_after_dabs: true, stable_after_strokes: false } });
    expect(drift.documentIds()).toEqual([]);
    const unrestored = brushProbeHarness(null, undefined, false, { missingBaseline: true, emptyWorkspace: true, restoreMismatch: true });
    await expect(unrestored.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0, footprint_only: true }))
      .rejects.toThrow('brush_footprint_restore_readback_mismatch');
    expect(unrestored.counts.closes).toBe(1);
  });
  it('measures nameless selection on a disposable sheet but explicitly rejects identity attribution', async () => {
    const { probe, counts } = brushProbeHarness(null);
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .resolves.toMatchObject({ preset_identity_verified: false, observed_preset: null });
    expect(counts).toEqual({ dabs: 1, strokes: 1, previews: 1, closes: 1 });
  });

  it('rejects a different named preset before painting', async () => {
    const { probe, counts } = brushProbeHarness('Different Brush');
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('brush_probe_preset_unverified');
    expect(counts).toEqual({ dabs: 0, strokes: 0, previews: 0, closes: 1 });
  });

  it('paints only after confirming the actual selected native preset', async () => {
    const { probe, counts, state, initialOptions, initialColor } = brushProbeHarness('Square Charcoal');
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .resolves.toMatchObject({ operation: 'probe_media_brush', preset_name: 'Square Charcoal', preset_identity_verified: true,
        restoration: { verified: true, document_id: 1, preset: 'Original Brush' },
        pixel_evidence: { target_status: 'changed', target_nontransparent_pixels_after: 1,
          composite_status: 'changed', composite_changed_pixels: 1 } });
    expect(counts).toEqual({ dabs: 1, strokes: 1, previews: 1, closes: 1 });
    expect(state()).toEqual({ document: 1, rawOptions: initialOptions, color: initialColor });
  });
  it('rejects duplicate exact names before creating or painting a probe', async () => {
    const { probe, counts } = brushProbeHarness('Square Charcoal', ['Square Charcoal', 'Square Charcoal']);
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('brush_probe_preset_identity_ambiguous');
    expect(counts).toEqual({ dabs: 0, strokes: 0, previews: 0, closes: 0 });
  });
  it('restores the original document, raw brush options and color when disposal fails without retrying close', async () => {
    const { probe, counts, state, initialOptions, initialColor, documentIds } = brushProbeHarness('Square Charcoal', ['Square Charcoal'], true);
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('brush_probe_cleanup_failed');
    expect(counts).toEqual({ dabs: 1, strokes: 1, previews: 1, closes: 1 });
    expect(state()).toEqual({ document: 1, rawOptions: initialOptions, color: initialColor });
    expect(documentIds()).toEqual([1, 42]);
  });
  it('restores the baseline after a thrown or unverified close without repeating the operation', async () => {
    for (const [options, error] of [
      [{ closeThrows: true }, 'native close rejected'],
      [{ closeLeavesSheet: true }, 'brush_probe_cleanup_unverified'],
    ] as const) {
      const { probe, counts, state, initialOptions, initialColor, documentIds } =
        brushProbeHarness('Square Charcoal', undefined, false, options);
      await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 })).rejects.toThrow(error);
      expect(counts.closes).toBe(1);
      expect(state()).toEqual({ document: 1, rawOptions: initialOptions, color: initialColor });
      expect(documentIds()).toEqual([1, 42]);
    }
  });
  it('does not switch away from an unrelated active document during failed cleanup', async () => {
    const { probe, counts, state, documentIds } = brushProbeHarness('Square Charcoal', undefined, false, { closeSwitchesToForeign: true });
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow(/brush_probe_cleanup_failed.*brush_probe_original_document_not_restored/);
    expect(counts.closes).toBe(1);
    expect(state()).toMatchObject({ document: 99, rawOptions: { presetName: 'Square Charcoal' },
      color: { red: 35, green: 35, blue: 35 } });
    expect(documentIds()).toEqual([1, 42, 99]);
  });
  it('measures native pixel evidence when executeAsModal discards callback results', async () => {
    const { probe, counts, state, initialOptions, initialColor } = brushProbeHarness('Square Charcoal', undefined, false, { discardModalResult: true });
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 })).resolves.toMatchObject({
      preset_identity_verified: true, restoration: { verified: true },
      pixel_evidence: { target_status: 'changed', target_nontransparent_pixels_before: 0,
        target_nontransparent_pixels_after: 1, composite_status: 'changed', composite_changed_pixels: 1 },
    });
    expect(counts).toEqual({ dabs: 1, strokes: 1, previews: 1, closes: 1 });
    expect(state()).toEqual({ document: 1, rawOptions: initialOptions, color: initialColor });
  });
  it.each(['throws', 'unknown', 'lost'] as const)('restores color without applying raw options when original preset recovery is %s', async restorePreset => {
    const h = brushProbeHarness('Square Charcoal', undefined, false, { restorePreset });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow(restorePreset === 'throws' ? 'original select rejected' : 'brush_probe_original_preset_not_restored');
    expect(h.state()).toEqual({ document: 1, rawOptions: restorePreset === 'throws'
      ? { presetName: 'Square Charcoal', brush: { diameter: 32 } } : { brush: { diameter: 32 } }, color: h.initialColor });
    expect(h.recoveryWrites()).toEqual({ options: 0, color: 1 });
    expect(h.documentIds()).toEqual([1]);
  });
  it.each(['throws', 'ignored'] as const)('retains independent preset and color failures when color recovery is %s', async restoreColor => {
    const h = brushProbeHarness('Square Charcoal', undefined, false, { restorePreset: 'unknown', restoreColor });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow(new RegExp('brush_probe_original_preset_not_restored.*' +
        (restoreColor === 'throws' ? 'foreground restore rejected' : 'brush_probe_original_color_readback_mismatch')));
    expect(h.state()).toEqual({ document: 1, rawOptions: { brush: { diameter: 32 } }, color: { red: 35, green: 35, blue: 35 } });
    expect(h.recoveryWrites()).toEqual({ options: 0, color: 1 });
  });
  it('retains successful brush recovery when color recovery fails', async () => {
    const h = brushProbeHarness('Square Charcoal', undefined, false, { restoreColor: 'throws' });
    await expect(h.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('foreground restore rejected');
    expect(h.state()).toEqual({ document: 1, rawOptions: h.initialOptions, color: { red: 35, green: 35, blue: 35 } });
    expect(h.recoveryWrites()).toEqual({ options: 1, color: 1 });
  });
  it('refuses an unknown original preset without creating a sheet or changing anything', async () => {
    const { probe, counts, state, initialOptions, initialColor } = brushProbeHarness('Square Charcoal', undefined, false, { missingBaseline: true });
    await expect(probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('brush_probe_baseline_unverified');
    expect(counts).toEqual({ dabs: 0, strokes: 0, previews: 0, closes: 0 });
    expect(state()).toEqual({ document: 1, rawOptions: initialOptions, color: initialColor });
  });
  it('keeps a completed but empty or hidden probe distinct from an actual visible mark', async () => {
    const empty = brushProbeHarness('Square Charcoal', undefined, false, { noEffect: true });
    await expect(empty.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .resolves.toMatchObject({ pixel_evidence: { target_status: 'no-effect', composite_status: 'no-effect' } });
    const hidden = brushProbeHarness('Square Charcoal', undefined, false, { hiddenComposite: true });
    await expect(hidden.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .resolves.toMatchObject({ pixel_evidence: { target_status: 'changed', composite_status: 'no-effect' } });
  });
  it('does not certify a preset lost during the stroke batch or silently accept failed restoration', async () => {
    const lost = brushProbeHarness('Square Charcoal', undefined, false, { loseIdentity: true });
    await expect(lost.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .resolves.toMatchObject({ preset_identity_verified: false, identity_readback: { after_strokes: null } });
    const failed = brushProbeHarness('Square Charcoal', undefined, false, { restoreMismatch: true });
    await expect(failed.probe.probeMediaBrush({ preset_name: 'Square Charcoal', occurrence_index: 0 }))
      .rejects.toThrow('brush_probe_original_state_readback_mismatch');
  });
});
