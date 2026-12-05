import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { confirmedPaintTargets } from '../src/core/guard/cycle.js';

const source = readFileSync(new URL('../uxp-plugin/main.js', import.meta.url), 'utf8')
  .replace(/\npollLoop\(\);\s*$/, '\n');

it('footprint revalidation distinguishes intentional local style changes from native brush drift and conflicting identity', async () => {
  const baseline = { currentToolOptions: { brush: { diameter: 25, dtipsHardness: 48, sampledData: 'tip' }, opacity: 40, flow: 38, useTexture: true } };
  let native: any = structuredClone(baseline);
  const binding = { requested_preset: 'Round Watercolor', profile_id: 'profile', raw_options: baseline };
  const api: any = runInNewContext(source + '\n({ assertFootprintConfiguration })', {
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app: { currentTool: { id: 'paintbrushTool' } }, constants: {}, core: {},
        action: { batchPlay: async () => [structuredClone(native)] } } : {},
  });
  await expect(api.assertFootprintConfiguration(binding, false)).resolves.toEqual({ size: 25, opacity: 40, flow: 38 });
  native.currentToolOptions.brush.diameter = 12;
  native.currentToolOptions.opacity = 80;
  await expect(api.assertFootprintConfiguration(binding, true)).resolves.toEqual({ size: 12, opacity: 80, flow: 38 });
  await expect(api.assertFootprintConfiguration(binding, false)).rejects.toThrow('brush_footprint_configuration_changed');
  native.currentToolOptions.useTexture = false;
  await expect(api.assertFootprintConfiguration(binding, true)).rejects.toThrow('brush_footprint_configuration_changed');
  native = structuredClone(baseline);
  native.currentToolOptions.presetName = 'Wrong Brush';
  await expect(api.assertFootprintConfiguration(binding, true)).rejects.toThrow('brush_footprint_configuration_conflict');
});

it('regression: native PENCIL readiness rejects invisible or missing tool style and accepts observed positive settings', async () => {
  const options: any = { brush: { diameter: 2 }, opacity: 0 };
  const api: any = runInNewContext(source + '\n({ preflightStrokeToolsModal })', {
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app: {}, core: {}, constants: {}, action: {
        batchPlay: async (commands: any[]) => commands[0]._obj === 'get' ? [{ currentToolOptions: options }] : [{}],
      } } : {},
  });
  await expect(api.preflightStrokeToolsModal([{ tool: 'PENCIL' }])).rejects.toThrow('positive native diameter/opacity');
  options.opacity = 90;
  expect(await api.preflightStrokeToolsModal([{ tool: 'PENCIL' }])).toMatchObject([{ tool: 'PENCIL' }]);
  delete options.brush;
  await expect(api.preflightStrokeToolsModal([{ tool: 'PENCIL' }])).rejects.toThrow('positive native diameter/opacity');
});

it.each([false, true])('regression: native outline replaces only its pinned component in one transaction, abort=%s', async fail => {
  const events: string[] = [];
  const layer = { id: 7 };
  const doc = { id: 42, activeLayers: [layer], layers: [layer], selection: {
    selectAll: async () => { events.push('select-all'); }, deselect: async () => {},
  }, pathItems: { add: async () => ({}) } };
  const baseline = { size: 20, opacity: 100, flow: 100 };
  let style = { ...baseline };
  const api: any = runInNewContext(source + `
    readSessionDescriptors = async () => ({ documentCount: 1, documentDescriptor: { documentID: 42, width: 100, height: 100, resolution: 72 } });
    validatePaintTargetDescriptor = () => {};
    makeUxpRegionSubPath = value => value;
    preflightStrokeToolsModal = async () => [];
    snapshotBrushSettings = async () => ({ settings: { ...harness.style() } });
    applyBrushSettingsModal = async value => harness.apply(value);
    currentForegroundRgb = () => ({ red: 1, green: 2, blue: 3 });
    setForegroundColorModal = value => harness.events.push('color:' + value.red);
    strokeNamedPathModal = async () => { harness.events.push('stroke'); if (harness.fail) throw new Error('outline draw failed'); };
    ({ paintRegions });`, {
    harness: { events, fail, style: () => style, apply: (value: any) => { style = { ...style, ...value };
      events.push('style:' + style.size); return { settings: style, observed_fields: ['size', 'opacity', 'flow'] }; } },
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app: { activeDocument: doc, documents: [doc] }, constants: { ToolType: { BRUSH: 'brush' } },
        action: { batchPlay: async (commands: any[]) => commands.map(c => {
          events.push(c._obj); if (c._obj === 'get') return { id: 7, name: 'Independent component' }; return {};
        }) }, core: { executeAsModal: async (fn: any) => fn({ hostControl: {
          suspendHistory: async () => { events.push('suspend'); return 1; },
          resumeHistory: async (_id: number, commit: boolean) => { events.push(commit ? 'commit' : 'abort'); },
        } }) } } : {},
  });
  const request = { document_id: 42, replace_contents: true, regions: [{ layerId: 7, render_mode: 'outline',
    stroke_size: 2, opacity: 75, stroke_flow: 80, color: { red: 70, green: 50, blue: 30 },
    contours: [{ points: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }] }] }] };
  if (fail) await expect(api.paintRegions(request)).rejects.toThrow('outline draw failed');
  else expect(await api.paintRegions(request)).toMatchObject({ ok: true, painted_regions: [{ render_mode: 'outline', layer_id: 7 }] });
  expect(events.filter(e => e === 'suspend')).toHaveLength(1);
  expect(events).toContain(fail ? 'abort' : 'commit');
  expect(events).not.toContain('fill');
  expect(events).toContain('stroke');
  expect(events.indexOf('select-all')).toBeLessThan(events.indexOf('stroke'));
  expect(events).toContain('color:1');
  expect(style).toEqual(baseline);
  const wrong = structuredClone(request); wrong.regions[0].layerId = 8;
  await expect(api.paintRegions(wrong)).rejects.toThrow('paint_target_layer_unverified');
});

// Execute the real region mutation and its native response checks, not a
// replacement implementation of the path being audited.
function regionFixture(failure: string, replace = false, outline = false,
  sequence?: Array<{ layerId: number; render_mode: 'outline' | 'fill' }>) {
  const events: string[] = [];
  const batchCalls: string[][] = [];
  const doc = { id: 42, activeLayers: [{ id: 9 }], layers: [{ id: 9 }, { id: 17 }],
    selection: { bounds: (failure === 'selection-noop-stale' ? { left: 40, top: 40, right: 60, bottom: 60 } : null) as null | { left: number; top: number; right: number; bottom: number },
      selectAll: async () => { events.push('select-all'); doc.selection.bounds = { left: 0, top: 0, right: 100, bottom: 100 }; },
      deselect: async () => { doc.selection.bounds = null; } },
    pathItems: { add: async () => {
      events.push('path:add');
      if (failure === 'path-layer-drift') doc.activeLayers = [{ id: 9 }];
      return {};
    } } };
  const app = { activeDocument: doc, documents: [doc] };
  let style = { size: 20, opacity: 100, flow: 100 };
  const api = runInNewContext(source + `
    readSessionDescriptors = harness.descriptors;
    validatePaintTargetDescriptor = () => {};
    makeUxpRegionSubPath = value => value;
    preflightStrokeToolsModal = async () => [];
    snapshotBrushSettings = async () => ({ settings: { ...harness.style() } });
    applyBrushSettingsModal = async value => harness.apply(value);
    currentForegroundRgb = harness.readColor;
    setForegroundColorModal = () => {};
    strokeNamedPathModal = async () => harness.stroke();
    ({ paintRegions });`, {
    harness: {
      descriptors: async () => {
        if (failure === 'document-changed-before-capture') app.activeDocument = { ...doc, id: 43 };
        return { documentCount: 1, documentDescriptor: { documentID: 42, width: 100, height: 100, resolution: 72 } };
      },
      readColor: () => {
        if (failure === 'foreground-read-failure') throw new Error('foreground read failed');
        return { red: 1, green: 2, blue: 3 };
      },
      style: () => style,
      apply: (value: Partial<typeof style>) => {
        style = { ...style, ...value };
        events.push('style');
        return { settings: style, observed_fields: ['size', 'opacity', 'flow'] };
      },
      stroke: () => { events.push('stroke:' + doc.activeLayers[0].id); },
    },
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app, constants: { ToolType: { BRUSH: 'brush' } },
        action: { batchPlay: async (commands: any[]) => {
          batchCalls.push(commands.map(c => c._obj === 'select' && c._target?.[0]?._ref === 'layer' ? 'select:layer' : c._obj));
          if (failure === 'select-empty' && commands[0]?._obj === 'select' && commands[0]?._target?.[0]?._id === 17) {
            doc.activeLayers = [{ id: 17 }];
            return [];
          }
          return commands.map(c => {
          if (c._obj === 'get' && c._target?.[0]?._ref === 'historyState') {
            const index = events.includes('commit') ? 6 : 5;
            return { count: index, itemIndex: index };
          }
          if (c._obj === 'get') return { name: 'Target', id: c._target?.[0]?._id };
          if (c._obj === 'select' && c._target?.[0]?._ref === 'layer') {
            const id = c._target[0]._id;
            events.push('select:' + id);
            if (id === 17 && failure === 'select-error') return { _obj: 'error' };
            if (id !== 17 || failure !== 'select-noop') doc.activeLayers = [{ id }];
            return {};
          }
          if (c._obj === 'delete' && !c._target) events.push('clear:' + doc.activeLayers[0].id);
          if (c._obj === 'set') {
            events.push('set');
            if (!failure.startsWith('selection-noop')) doc.selection.bounds = { left: 10, top: 10, right: 30, bottom: 30 };
          }
          if (c._obj === 'fill') events.push('fill:' + doc.activeLayers[0].id);
          if (c._obj === failure) return { _obj: 'error' };
          return {};
        }); } }, core: { executeAsModal: async (fn: any) => {
          if (failure === 'document-changed') app.activeDocument = { ...doc, id: 43 };
          return fn({ hostControl: {
          suspendHistory: async () => { events.push('suspend'); return 1; },
          resumeHistory: async (_id: number, commit: boolean) => { events.push(commit ? 'commit' : 'abort');
            if (failure === 'commit-lost') throw new Error('commit response lost'); },
        } }); } } } : {},
  });
  const request = { document_id: 42, replace_contents: replace, regions: (sequence ?? [{ layerId: 17, render_mode: outline ? 'outline' : 'fill' }]).map((region, index) => ({
    ...region, id: 'region-' + index, opacity: 75,
    ...(region.render_mode === 'outline' ? { stroke_size: 2, stroke_flow: 80 } : {}),
    color: { red: 70, green: 50, blue: 30 },
    contours: [{ points: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }] }] })) };
  return { run: () => api.paintRegions(request), events, doc, batchCalls };
}

it.each([false, true])('outline selects the verified target exactly once per drawing region; rebuild=%s', async replace => {
  const f = regionFixture('', replace, true);
  expect(await f.run()).toMatchObject({ ok: true, painted_regions: [{ layer_id: 17, render_mode: 'outline' }] });
  expect(f.events.filter(e => /^(select:|clear:|path:add|stroke:|commit)/.test(e))).toEqual([
    ...(replace ? ['select:17', 'clear:17'] : []),
    'select:17', 'path:add', 'stroke:17', 'select:9', 'commit',
  ]);
  expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
});

it.each(['select-error', 'select-noop', 'document-changed'])('outline retains fail-closed selection and document identity: %s', async failure => {
  const f = regionFixture(failure, false, true);
  await expect(f.run()).rejects.toThrow(failure === 'document-changed' ? 'paint_regions_document_changed' : 'paint_target_layer_unverified');
  expect(f.events.filter(e => /^(path:add|stroke:|clear:|commit)/.test(e))).toEqual([]);
  expect(f.events.filter(e => e === 'suspend' || e === 'abort')).toEqual(failure === 'document-changed' ? [] : ['suspend', 'abort']);
  expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
});

it('outline refuses a document switch between descriptor read and DOM capture, before mutation', async () => {
  const f = regionFixture('document-changed-before-capture', false, true);
  await expect(f.run()).rejects.toThrow('paint_regions_document_changed');
  expect(f.batchCalls).toEqual([]);
  expect(f.events).toEqual([]);
});

it('outline refuses layer drift during path creation, before stroking', async () => {
  const f = regionFixture('path-layer-drift', false, true);
  await expect(f.run()).rejects.toThrow('paint_target_layer_unverified');
  expect(f.events).toContain('path:add');
  expect(f.events.filter(e => e.startsWith('stroke:'))).toEqual([]);
  expect(f.events.filter(e => e === 'commit' || e === 'abort')).toEqual(['abort']);
});

it.each(['selection-noop', 'selection-noop-stale'])('fill rejects an acknowledged path selection that leaves no actual selection: %s', async failure => {
  const f = regionFixture(failure);
  await expect(f.run()).rejects.toThrow('paint_region_selection_failed');
  expect(f.events).toContain('set');
  expect(f.events.filter(e => e.startsWith('fill:'))).toEqual([]);
  expect(f.events.filter(e => e === 'commit' || e === 'abort')).toEqual(['abort']);
});

it('outline foreground snapshot failure occurs before History suspension', async () => {
  const f = regionFixture('foreground-read-failure', false, true);
  await expect(f.run()).rejects.toThrow('foreground read failed');
  expect(f.events.filter(e => /^(suspend|select:|path:add|stroke:|commit|abort)/.test(e))).toEqual([]);
});

it.each([
  [[9, 'outline']],
  [[17, 'outline']],
  Array.from({ length: 32 }, () => [9, 'outline']),
  [[17, 'outline'], [17, 'outline'], [9, 'outline'], [17, 'outline']],
  [[9, 'fill'], [17, 'outline'], [17, 'fill'], [9, 'outline'], [9, 'fill']],
])('region sequence preserves verified targets and counts native batchPlay calls: %j', async (...rows) => {
  const sequence = rows.map(([layerId, render_mode]) => ({ layerId: Number(layerId), render_mode: render_mode as 'outline' | 'fill' }));
  const f = regionFixture('', false, false, sequence);
  const result = await f.run();
  expect(result.painted_regions.map((row: any) => [row.layer_id, row.render_mode])).toEqual(sequence.map(r => [r.layerId, r.render_mode]));
  expect(f.events.filter(e => /^(select:|stroke:|fill:)/.test(e))).toEqual([
    ...sequence.flatMap(r => ['select:' + r.layerId, (r.render_mode === 'outline' ? 'stroke:' : 'fill:') + r.layerId]),
    'select:9',
  ]);
  const fills = sequence.filter(r => r.render_mode === 'fill').length;
  expect(f.batchCalls.filter(batch => batch.includes('select:layer'))).toHaveLength(sequence.length + 1);
  // Two bounded History cursor reads per batch, not per region.
  expect(f.batchCalls).toHaveLength(sequence.length * 3 + fills * 2 + 3);
  expect(result).toMatchObject({ history_steps: 1, history_evidence: 'uxp_modal_native_history_cursor', history_committed: true });
  expect(f.events.filter(e => e === 'suspend' || e === 'commit' || e === 'abort')).toEqual(['suspend', 'commit']);
  expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
});

it.each(['select-error', 'select-noop', 'select-empty'])('a later outline selection failure rolls back the batch: %s', async failure => {
  const f = regionFixture(failure, false, false, [
    { layerId: 9, render_mode: 'outline' },
    { layerId: 17, render_mode: 'outline' },
    { layerId: 9, render_mode: 'fill' },
  ]);
  await expect(f.run()).rejects.toThrow('paint_target_layer_unverified');
  expect(f.events.filter(e => /^(stroke:|fill:)/.test(e))).toEqual(['stroke:9']);
  expect(f.events.filter(e => e === 'commit' || e === 'abort')).toEqual(['abort']);
  expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
});

it.each([false, true])('region fill/rebuild rejects native selection error or no-op before changing any pixels, rebuild=%s', async replace => {
  for (const failure of ['select-error', 'select-noop']) {
    const f = regionFixture(failure, replace);
    await expect(f.run()).rejects.toThrow('paint_target_layer_unverified');
    expect(f.events.filter(e => /^(fill|clear|set)/.test(e))).toEqual([]);
    expect(f.events.filter(e => e === 'abort' || e === 'commit')).toEqual(['abort']);
    expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
  }
});

it.each(['set', 'fill'])('region fill does not certify native %s rejection', async failure => {
  const f = regionFixture(failure);
  await expect(f.run()).rejects.toThrow(failure === 'set' ? 'paint_region_selection_failed' : 'paint_region_fill_failed');
  expect(f.events.filter(e => e.startsWith('fill:'))).toEqual(failure === 'set' ? [] : ['fill:17']);
  expect(f.events.filter(e => e === 'abort' || e === 'commit')).toEqual(['abort']);
  expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
});

it('region fill commits only the selected target and never repeats ambiguous History finalization', async () => {
  const f = regionFixture('');
  expect(await f.run()).toMatchObject({ ok: true, painted_regions: [{ layer_id: 17 }] });
  expect(f.events.filter(e => e.startsWith('fill:'))).toEqual(['fill:17']);
  expect(f.events.filter(e => e === 'abort' || e === 'commit')).toEqual(['commit']);
  expect(f.doc.activeLayers).toEqual([{ id: 9 }]);
  const lost = regionFixture('commit-lost');
  await expect(lost.run()).rejects.toThrow('commit response lost');
  expect(lost.events.filter(e => e === 'abort' || e === 'commit')).toEqual(['commit']);
});

it('returns the native brush preset readback instead of echoing a requested but unapplied preset', async () => {
  const commands: any[] = [];
  const observed = { preset: 'Old Hard Brush', settings: { hardness: 100 } };
  const api: any = runInNewContext(source + `
    snapshotBrushSettings = async () => harness.observed;
    ({ selectBrushPreset });`, {
    harness: { observed },
    require: (name: string) => name === 'uxp'
      ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop'
        ? {
          action: { batchPlay: async (actions: any[]) => { commands.push(...actions); return actions.map(() => ({})); } },
          app: {}, constants: {},
          core: { executeAsModal: async (callback: () => Promise<unknown>) => callback() },
        }
        : {},
  });
  const result = await api.selectBrushPreset({ name: 'Soft Round Brush' });
  expect(commands.filter(command => command._obj === 'select' && command._target?.[0]?._ref === 'brush'))
    .toHaveLength(1);
  expect(commands.filter(command => command._obj === 'get')).toHaveLength(1);
  expect(result).toMatchObject({ ok: true, preset: 'Old Hard Brush', settings: { hardness: 100 } });
  observed.preset = 'Soft Round Brush';
  expect(await api.selectBrushPreset({ name: 'Soft Round Brush' }))
    .toMatchObject({ preset: 'Soft Round Brush' });
});

it('writes dtipsHardness on the native brush descriptor and verifies size, hardness and spacing', async () => {
  let toolOptions: any = { brush: {
    _obj: 'brush', diameter: { _unit: 'pixelsUnit', _value: 52 },
    dtipsHardness: 100, spacing: { _unit: 'percentUnit', _value: 2 },
  }, opacity: 75, flow: 55 };
  let written: any;
  const api: any = runInNewContext(source + '\n({ applyBrushSettingsModal })', {
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app: {}, constants: {}, core: {}, action: {
        batchPlay: async (commands: any[]) => commands.map(command => {
          if (command._obj === 'get') return { currentToolOptions: toolOptions };
          if (command._obj === 'set') { written = command.to; toolOptions = command.to; }
          return {};
        }),
      } } : {},
  });
  const result = await api.applyBrushSettingsModal({ size: 12, hardness: 65, spacing: 19 }, { activateBrushTool: false });
  expect(written.brush.dtipsHardness).toBe(65);
  expect(written.brush.hardness).toBeUndefined();
  expect(result.settings).toMatchObject({ size: 12, hardness: 65, spacing: 19 });
  expect(result.observed_fields).toEqual(expect.arrayContaining(['size', 'hardness', 'spacing']));
  expect(result.setter_diagnostics.native_before).toMatchObject({
    brush_obj: 'brush', diameter: { type: 'unit', unit: 'pixelsUnit' },
    dtipsHardness: { type: 'number' }, spacing: { type: 'unit', unit: 'percentUnit' },
  });
  expect(result.setter_diagnostics.native_after).toMatchObject({
    diameter: { type: 'unit', unit: 'pixelsUnit' }, spacing: { type: 'unit', unit: 'percentUnit' },
  });
});

it('preserves the active watercolor tool and native unit-valued geometry instead of resetting the brush', async () => {
  const initial = { presetName: 'Watercolor Textured Surface', brush: {
    _obj: 'computedBrush', diameter: { _unit: 'pixelsUnit', _value: 45 },
    hardness: { _unit: 'percentUnit', _value: 0 },
    roundness: { _unit: 'percentUnit', _value: 100 },
    spacing: { _unit: 'percentUnit', _value: 25 },
  }, opacity: 20, flow: 70, useTexture: true, dualBrush: { useDualBrush: true }, wetEdges: true };
  let native = structuredClone(initial);
  let selects = 0;
  const api: any = runInNewContext(source + '\n({ preflightStrokeToolsModal, applyBrushSettingsModal })', {
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app: { currentTool: { id: 'paintbrushTool' } }, constants: {}, core: {},
        action: { batchPlay: async (commands: any[]) => commands.map(command => {
          if (command._obj === 'get') return { currentToolOptions: structuredClone(native) };
          if (command._obj === 'select') { selects++; native.presetName = 'Default'; }
          if (command._obj === 'set') native = structuredClone(command.to);
          return {};
        }) } } : {},
  });
  await expect(api.preflightStrokeToolsModal([{ tool: 'BRUSH' }])).resolves.toMatchObject([{ tool: 'BRUSH' }]);
  const readback = await api.applyBrushSettingsModal({ hardness: 25, roundness: 85 });
  expect(selects).toBe(0);
  expect(native).toMatchObject({ presetName: initial.presetName, useTexture: true, wetEdges: true,
    dualBrush: initial.dualBrush, brush: { hardness: { _unit: 'percentUnit', _value: 25 },
      roundness: { _unit: 'percentUnit', _value: 85 } } });
  expect(readback.settings).toMatchObject({ hardness: 25, roundness: 85 });
  expect(readback.observed_fields).toContain('roundness');
});

it('uses native brush-target geometry setter when paintbrushTool silently changes only opacity/flow', async () => {
  let toolOptions: any = { brush: { _obj: 'brush', diameter: 52, dtipsHardness: 48,
    spacing: { _unit: 'percentUnit', _value: 2 } }, opacity: 70, flow: 60 };
  const writes: any[] = [];
  const api: any = runInNewContext(source + '\n({ applyBrushSettingsModal })', {
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop' ? { app: {}, constants: {}, core: {}, action: {
        batchPlay: async (commands: any[]) => commands.map(command => {
          if (command._obj === 'get') return { currentToolOptions: structuredClone(toolOptions) };
          if (command._obj === 'set') {
            writes.push(command);
            if (command._target?.[0]?._ref === 'paintbrushTool') {
              toolOptions.opacity = command.to.opacity;
              toolOptions.flow = command.to.flow;
            } else if (command._target?.[0]?._ref === 'brush') {
              toolOptions.brush.diameter = command.to.diameter;
              toolOptions.brush.dtipsHardness = command.to.hardness;
              toolOptions.brush.spacing = command.to.spacing;
            }
          }
          return {};
        }),
      } } : {},
  });
  const result = await api.applyBrushSettingsModal({ size: 12, hardness: 65, spacing: 19, opacity: 73, flow: 62 }, { activateBrushTool: false });
  expect(writes.map(command => command._target?.[0]?._ref)).toEqual(['paintbrushTool', 'brush']);
  expect(writes[1].to).toMatchObject({ _obj: 'brush', diameter: 12, hardness: 65,
    spacing: { _unit: 'percentUnit', _value: 19 } });
  expect(result.settings).toMatchObject({ size: 12, hardness: 65, spacing: 19, opacity: 73, flow: 62 });
  expect(result.setter_diagnostics.geometry_recovery).toMatchObject({ attempted: true, verified: true });
});

function fixture(opacity = 100, flow = 100, useNativePathStroke = false, footprint = false) {
  const initial = { size: 40, opacity, flow, hardness: 65, use_pressure_opacity: true };
  let brush = { ...initial };
  let ignoreNativeStyleWrite = false;
  let ignoreNativeRestoreWrite = false;
  let omitNativeStyleEvidence = false;
  const rendered: typeof initial[] = [];
  const events: string[] = [];
  let failRestore = false;
  let pixel = 0;
  const emptyBounds = { left: 0, top: 0, right: 0, bottom: 0 };
  const resumeHistory = vi.fn(async (_id: number, commit: boolean) => { events.push(`history:${commit}`); if (footprint && !commit) { pixel = 0; layer.boundsNoEffects = emptyBounds; } });
  const apply = vi.fn(async (settings: Partial<typeof initial>) => {
    events.push(`brush:${settings.opacity}`);
    if (failRestore && settings.opacity === initial.opacity && settings.flow === initial.flow) {
      throw new Error('native_brush_restore_failed');
    }
    const restoringBaseline = settings.size === initial.size
      && settings.opacity === initial.opacity && settings.flow === initial.flow;
    if (!ignoreNativeStyleWrite && !(ignoreNativeRestoreWrite && restoringBaseline)) {
      brush = { ...brush, ...settings };
    }
    return { settings: { ...brush }, observed_fields: omitNativeStyleEvidence ? [] : ['size', 'opacity', 'flow'] };
  });
  let failDraw = false;
  let colorWrites = 0;
  let foreground = { red: 0, green: 0, blue: 255 };
  const group = { id: 8, kind: 'group', opacity: 60, fillOpacity: 100, blendMode: 'passthrough', layers: [] as unknown[] };
  const layer = { id: 9, opacity: 35, fillOpacity: 70, blendMode: 'normal', parent: group, boundsNoEffects: emptyBounds };
  group.layers.push(layer);
  const doc = { id: 42, layers: [group], activeLayers: [{ id: 9 }], pathItems: { add: vi.fn(async () => {}) } };
  const harness = {
    useNativePathStroke,
    target: { doc, targetLayerId: 9, targetDescriptor: { name: 'Body' }, originalLayerId: 9, resolution: 72, width: footprint ? 6000 : 100, height: footprint ? 4000 : 100 },
    raw: () => ({ currentToolOptions: { brush: { diameter: brush.size, dtipsHardness: brush.hardness }, opacity: brush.opacity, flow: brush.flow } }),
    snapshot: async () => ({ settings: { ...brush } }),
    apply,
    readColor: () => ({ ...foreground }),
    color: (value: typeof foreground) => { foreground = { ...value }; colorWrites++; brush.opacity = 1; brush.flow = 1; }, // accepted host quirk
    draw: async () => {
      if (failDraw) throw new Error('draw failed');
      rendered.push({ ...brush });
      if (footprint && brush.opacity > 0 && brush.flow > 0) { pixel++; layer.boundsNoEffects = { left: 5000, top: 3500, right: 5001, bottom: 3501 }; }
    },
  };
  const batchPlay = vi.fn(async (descriptors: any[]) => {
    return descriptors.map(descriptor => {
      const target = descriptor._target?.[0];
      if (descriptor._obj === 'select' && target?._ref === 'layer') {
        doc.activeLayers = [{ id: target._id }];
        if (target._id === 19) events.push('layer:restore');
      }
      return {};
    });
  });
  const api = runInNewContext(source + `
    preparePaintTarget = async () => harness.target;
    preflightStrokeToolsModal = async () => ({ ready: true });
    snapshotBrushSettings = harness.snapshot;
    snapshotBrushOptionsRaw = async () => harness.raw();
    snapshotBrushPresets = async () => ({ presets: ['Fine Fur'], truncated: false });
    applyBrushSettingsModal = harness.apply;
    currentForegroundRgb = harness.readColor;
    setForegroundColorModal = harness.color;
    if (!harness.useNativePathStroke) strokeNamedPathModal = harness.draw;
    deleteNamedPathModal = async () => {};
    makeUxpStrokeSubPath = value => value;
    makeUxpDabSubPath = value => value;
    ({ paintStrokesBatch, paintDabsBatch, paintTargetCompositing });`, {
    harness,
    require: (name: string) => name === 'uxp'
      ? { entrypoints: { setup() {} }, storage: {} }
      : name === 'photoshop'
        ? {
          action: { batchPlay }, app: footprint ? { activeDocument: doc, documents: [doc], currentTool: { id: 'paintbrushTool' } } : {},
          imaging: { getPixels: async ({sourceBounds}: any) => ({ level: 0, sourceBounds,
            imageData: { width: 1, height: 1, components: 4, componentSize: 8,
              getData: async () => new Uint8Array([1, 2, 3, pixel ? 255 : 0]), dispose() {} } }) },
          constants: { ToolType: { BRUSH: 'brush', PENCIL: 'pencil' }, LayerKind: { GROUP: 'group' } },
          core: { executeAsModal: async (fn: (context: unknown) => Promise<unknown>) => fn({
            hostControl: { suspendHistory: async () => 1, resumeHistory },
          }) },
        }
        : {},
  });
  const sample = { size: initial.size, opacity: initial.opacity, flow: initial.flow };
  const binding = { profile_id: 'fine-fur-profile', requested_preset: 'Fine Fur', raw_options: harness.raw(), sample_modes: { strokes: [sample], dabs: [sample] } };
  const paint = (kind: 'strokes' | 'dabs', overrides: Record<string, unknown>[]) =>
    kind === 'strokes'
      ? api.paintStrokesBatch({ strokes: overrides.map(style => ({ points: [{ x: 1, y: 1 }], ...style })), ...(footprint ? { footprint_binding: binding } : {}) })
      : api.paintDabsBatch({ groups: overrides.map(style => ({ points: [{ x: 1, y: 1 }], ...style })), ...(footprint ? { footprint_binding: binding } : {}) });
  return { paint, rendered, resumeHistory, apply, initial, layer, group, events,
    colorWrites: () => colorWrites, foreground: harness.readColor, draw: harness.draw,
    brush: () => brush, batchPlay, target: harness.target, fail: () => { failDraw = true; },
    failBrushRestore: () => { failRestore = true; },
    ignoreRestoreWrite: () => { ignoreNativeRestoreWrite = true; },
    ignoreStyleWrite: () => { ignoreNativeStyleWrite = true; },
    omitStyleEvidence: () => { omitNativeStyleEvidence = true; } };
}

describe('UXP painting opacity is local to each mark', () => {
  it.each(['strokes', 'dabs'] as const)('%s: reports actual default and 40-to-4 changed modes on a large initially empty target, without certifying both marks', async kind => {
    const f = fixture(40, 70, false, true);
    const result = await f.paint(kind, [{ size: 4, opacity: 0, flow: 25 }, {}]);
    expect(result).toMatchObject({ ok: true, history_committed: true, footprint_configuration_verified: true,
      executed_stroke_command_count: 2, individual_marks_verified: false,
      footprint_mode_evidence: { sample: { size: 40, opacity: 40, flow: 70 }, applied_ranges: {
        size: { min: 4, max: 40 }, opacity: { min: 0, max: 40 }, flow: { min: 25, max: 70 } }, mode_relation: 'changed', artistic_result: 'not-assessed' },
      footprint_pixel_evidence: { target_changed_pixels: 1, target_status: 'changed', document_width: 6000, document_height: 4000 } });
    expect(f.rendered).toHaveLength(2);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, true);
    expect(f.brush()).toEqual(f.initial);
  });
  it.each(['strokes', 'dabs'] as const)('%s: large empty target with no actual pixels rolls back', async kind => {
    const f = fixture(40, 70, false, true);
    const result = await f.paint(kind, [{ size: 4, opacity: 0 }, { flow: 0 }]);
    expect(result).toMatchObject({ ok: false, history_committed: false, executed_stroke_command_count: 2,
      footprint_pixel_evidence: { target_changed_pixels: 0, target_status: 'no-effect' } });
    expect(f.resumeHistory).toHaveBeenCalledTimes(1);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
    expect(f.layer.boundsNoEffects).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });
  it.each([{}, { size: 4 }, { opacity: 10 }, { flow: 20 }])('reports native mode separately from configuration: %j', async style => {
    const f = fixture(40, 70, false, true);
    const result = await f.paint('strokes', [style]);
    const expected = { size: 40, opacity: 40, flow: 70, ...style };
    expect(result.footprint_mode_evidence).toMatchObject({ sample: { size: 40, opacity: 40, flow: 70 },
      applied_ranges: Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, { min: value, max: value }])),
      mode_relation: Object.keys(style).length ? 'changed' : 'matches-sample', artistic_result: 'not-assessed' });
  });
  it.each(['strokes', 'dabs'] as const)('%s paint the pinned layer after a confirmed native layer switch', async kind => {
    const f = fixture();
    f.target.originalLayerId = 19;
    f.target.doc.activeLayers = [{ id: 19 }];
    f.batchPlay.mockImplementation(async (descriptors: any[]) => {
      const selected = descriptors[0]?._target?.[0];
      if (selected?._ref === 'layer') f.target.doc.activeLayers = [{ id: selected._id }];
      return [{}];
    });
    await f.paint(kind, [{}]);
    expect(f.rendered).toHaveLength(1);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, true);
  });

  it.each(['strokes', 'dabs'] as const)('%s refuse to paint when Photoshop rejects the target layer selection', async kind => {
    const f = fixture();
    f.target.originalLayerId = 19;
    (f.target.doc as any).activeLayers = [{ id: 19 }];
    f.batchPlay.mockResolvedValueOnce([{ _obj: 'error', message: 'native layer select failed' }]);
    await expect(f.paint(kind, [{}])).rejects.toThrow('paint_target_layer_unverified');
    expect(f.rendered).toHaveLength(0);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
  });

  it.each(['strokes', 'dabs'] as const)('%s refuse to paint when Photoshop silently retains the old active layer', async kind => {
    const f = fixture();
    f.target.originalLayerId = 19;
    (f.target.doc as any).activeLayers = [{ id: 19 }];
    f.batchPlay.mockResolvedValueOnce([{}]); // acknowledged select with no active-layer change
    await expect(f.paint(kind, [{}])).rejects.toThrow('paint_target_layer_unverified');
    expect(f.rendered).toHaveLength(0);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
  });

  it.each(['strokes', 'dabs'] as const)('%s refuse to draw when native brush setter silently retains old size', async kind => {
    const f = fixture();
    f.ignoreStyleWrite();
    await expect(f.paint(kind, [{ size: 12 }])).rejects.toThrow('paint_style_unverified:size:native_readback_mismatch');
    expect(f.rendered).toHaveLength(0);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
  });
  it.each(['strokes', 'dabs'] as const)('%s refuse to draw when native setter supplies no readback evidence', async kind => {
    const f = fixture();
    f.omitStyleEvidence();
    await expect(f.paint(kind, [{ opacity: 27 }])).rejects.toThrow('paint_style_unverified:size:native_readback_missing');
    expect(f.rendered).toHaveLength(0);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
  });
  it.each(['strokes', 'dabs'] as const)('%s accept native integer quantization of fractional opacity', async kind => {
    const f = fixture();
    await f.paint(kind, [{ opacity: 37.5 }]);
    expect(f.rendered).toHaveLength(1);
    expect(f.rendered[0].opacity).toBe(38);
  });
  it('avoids redundant native foreground/brush writes for consecutive same-color dabs without changing their rendering or History', async () => {
    const f = fixture();
    const same = { red: 90, green: 110, blue: 130 };
    await f.paint('dabs', Array.from({ length: 12 }, () => ({ color: same })));
    expect(f.colorWrites()).toBe(1);
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(f.rendered).toHaveLength(12);
    expect(f.rendered).toEqual(Array.from({ length: 12 }, () => f.initial));
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, true);
    expect(f.brush()).toEqual(f.initial);
  });
  it.each(['strokes', 'dabs'] as const)('%s restore a nonactive original layer once after a successful batch', async kind => {
    const f = fixture();
    f.target.originalLayerId = 19;
    f.target.doc.activeLayers = [{ id: 19 }];
    await f.paint(kind, [{}]);
    const layerRestores = f.batchPlay.mock.calls.filter(([actions]) =>
      actions[0]?._target?.[0]?._ref === 'layer'
      && actions[0]._target[0]._id === 19);
    expect(layerRestores).toHaveLength(1);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, true);
  });
  it.each(['strokes', 'dabs'] as const)('%s stroke the newly created native PathItem without looking it up again', async kind => {
    const f = fixture(100, 100, true);
    const lookup = vi.fn(() => { throw new Error('redundant_path_lookup'); });
    f.target.doc.pathItems.getByName = lookup;
    f.target.doc.pathItems.add.mockImplementation(async () => ({ strokePath: f.draw }));
    await f.paint(kind, [{}, {}]);
    expect(f.target.doc.pathItems.add).toHaveBeenCalledTimes(2);
    expect(lookup).not.toHaveBeenCalled();
    expect(f.rendered).toHaveLength(2);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, true);
  });
  it.each(['strokes', 'dabs'] as const)('%s restore omitted settings from the prepared baseline, including after a color write', async kind => {
    const f = fixture();
    await f.paint(kind, [
      { size: 12, opacity: 8, flow: 20, color: { red: 40, green: 50, blue: 60 } },
      { color: { red: 60, green: 50, blue: 40 } },
    ]);
    expect(f.rendered).toEqual([
      { ...f.initial, size: 12, opacity: 8, flow: 20 }, f.initial,
    ]);
    expect(f.brush()).toEqual(f.initial);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, true);
  });

  it.each(['strokes', 'dabs'] as const)('%s do not leak a final transparent override into the next call/AUTO chunk', async kind => {
    const f = fixture();
    await f.paint(kind, [{ opacity: 12, flow: 25 }]);
    expect(f.brush()).toEqual(f.initial);
    await f.paint(kind, [{}]);
    expect(f.rendered[1]).toEqual(f.initial);
  });

  it.each(['strokes', 'dabs'] as const)('%s preserve intentionally translucent brush and layer settings', async kind => {
    const f = fixture(45, 55);
    const result = await f.paint(kind, [{ opacity: 10 }, {}]);
    expect(f.rendered.map(row => [row.opacity, row.flow])).toEqual([[10, 55], [45, 55]]);
    expect(f.brush()).toEqual(f.initial);
    expect(result.paint_target).toEqual({
      layer_id: 9, opacity: 35, fill_opacity: 70, blend_mode: 'normal',
      parent_groups: [{ layer_id: 8, opacity: 60, fill_opacity: 100, blend_mode: 'passthrough' }],
    });
    expect(f.layer.opacity).toBe(35);
    expect(f.group.opacity).toBe(60);
  });

  it.each(['strokes', 'dabs'] as const)('%s roll back a failed batch and restore its brush overrides', async kind => {
    const f = fixture();
    f.fail();
    await expect(f.paint(kind, [{ opacity: 5, flow: 10 }])).rejects.toThrow('draw failed');
    expect(f.brush()).toEqual(f.initial);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
  });

  it.each(['strokes', 'dabs'] as const)('%s restore foreground after failed RGB marks even when History does not restore it', async kind => {
    const f = fixture();
    f.fail();
    const original = f.foreground();
    await expect(f.paint(kind, [{ color: { red: 255, green: 0, blue: 0 }, opacity: 5 }])).rejects.toThrow('draw failed');
    expect(f.foreground()).toEqual(original);
    expect(f.brush()).toEqual(f.initial);
    expect(f.resumeHistory).toHaveBeenCalledTimes(1);
    expect(f.resumeHistory).toHaveBeenLastCalledWith(1, false);
  });

  it.each(['strokes', 'dabs'] as const)('%s restore brush and original layer before aborting failed History', async kind => {
    const f = fixture();
    f.target.originalLayerId = 19;
    f.target.doc.activeLayers = [{ id: 19 }];
    f.fail();
    await expect(f.paint(kind, [{ opacity: 5, flow: 10 }])).rejects.toThrow('draw failed');
    const historyIndex = f.events.indexOf('history:false');
    expect(historyIndex).toBeGreaterThan(0);
    expect(f.events.indexOf(`brush:${f.initial.opacity}`)).toBeGreaterThan(-1);
    expect(f.events.indexOf(`brush:${f.initial.opacity}`)).toBeLessThan(historyIndex);
    expect(f.events.indexOf('layer:restore')).toBeLessThan(historyIndex);
  });

  it.each(['strokes', 'dabs'] as const)('%s report failed restoration and still release History', async kind => {
    const f = fixture();
    f.fail();
    f.failBrushRestore();
    await expect(f.paint(kind, [{ opacity: 5 }])).rejects.toThrow('paint_state_restore_failed');
    expect(f.events).toContain('history:false');
  });

  it.each(['strokes', 'dabs'] as const)('%s reject success when Photoshop silently ignores the brush restoration', async kind => {
    const f = fixture();
    f.ignoreRestoreWrite();
    await expect(f.paint(kind, [{ opacity: 5 }])).rejects.toThrow('paint_state_restore_failed');
    expect(f.rendered).toHaveLength(1);
    expect(f.brush().opacity).toBe(5);
    expect(f.events).toContain('history:false');
  });

  it('does not apply BRUSH settings to a PENCIL-only batch', async () => {
    const f = fixture();
    await f.paint('strokes', [{ tool: 'PENCIL' }]);
    expect(f.apply).not.toHaveBeenCalled();
  });

  it('retains actual compositing facts from direct, bundled and region receipts, without inferring coverage', () => {
    const text = (body: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });
    const target = { layer_id: 9, opacity: 35, fill_opacity: 70, blend_mode: 'normal' };
    expect(confirmedPaintTargets(text({ details: { paint_target: target } }))).toEqual([target]);
    expect(confirmedPaintTargets(text({ mutation_results: {
      body: { details: { paint_target: { ...target, opacity: 100 } } },
      glaze: text({ details: { painted_regions: [{ paint_target: target }] } }),
    } }))).toEqual([target]);
    expect(confirmedPaintTargets(text({ continuation_layers: [{ layer_id: 9, opacity_role: 'opaque' }] }))).toEqual([]);
  });
});
