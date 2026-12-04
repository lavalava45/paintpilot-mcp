import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createGuardTools } from '../src/tools/guard-tools.js';
import { constructionOwnershipPlan, normalizeConstructionModel, expandConstructionPass } from '../src/core/object-construction.js';
import { normalizeSceneOwnershipPlan, sceneComponentScopeIssue } from '../src/core/scene-ownership-plan.js';
import { compileGuardCycle } from '../src/core/guard/cycle-compiler.js';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { parseProtectedLayerContract, protectedLayerTargetError, assertProtectedLayerReplacementClass } from '../src/core/visual-microplan.js';
import { collectCompactEdgeBindingViolations } from '../src/core/guard/compact-edge-bindings.js';
import * as intentCompiler from '../src/core/guard/next-pass-compiler.js';

import { parsePaintingIntent, normalizeGuardActionIds } from '../src/core/guard/painting-intent.js';
import {
  NextPassCompilerError,
  compilePaintingIntentToNextPass,
  consolidateCompatibleActions,
  resolvePlannerBinding,
} from '../src/core/guard/next-pass-compiler.js';

function existingOwnerContext() {
  return {
    stage: 'FORM',
    scale: 'medium',
    painting_profile: 'nontrivial_painting',
    logical_layer_owners: [
      {
        hypothesis_id: 'coat-owner',
        hypothesis: 'Main coat mass',
        layer_id: 17,
        layer_name: 'Coat',
        rollback_value: 'low',
        physical_role: 'opaque-mass',
        opacity_role: 'opaque',
        construction_tier: 'primary',
        geometry_binding: {
          scene_geometry_model_id: 'scene-geometry',
          scene_geometry_revision: 3,
          owner_id: 'coat-owner',
        },
        camera_binding: { scene_camera_model_id: 'camera', scene_camera_revision: 2 },
        attention_binding: { hierarchy_revision: 4, zone_id: 'hero', dimensions: ['detail'] },
      },
      {
        hypothesis_id: 'background-owner',
        layer_id: 9,
        layer_name: 'Background',
      },
    ],
    brush_roles: [
      {
        role_id: 'fur-form',
        material_roles: ['fur'],
        visual_intents: ['directional-mass'],
      },
    ],
    art_director: {
      directive_id: 'directive-7',
      current_task_id: 'task-coat',
      tasks: [{
        task_id: 'task-coat',
        status: 'active',
        allowed_scales: ['medium', 'small'],
        allowed_global_changes: ['local-tone'],
      }],
    },
  };
}

function existingOwnerIntent() {
  return parsePaintingIntent({
    request_key: 'coat-refine-01',
    problem_id: 'coat-material',
    document_id: 42,
    goal: 'Build directional fur structure on the coat.',
    target_owner_id: 'coat-owner',
    action: 'refine',
    visual_intent: 'directional-mass',
    preserve: ['background-owner'],
    actions: [
      {
        id: 'fur-a',
        tool: 'photoshop_paint_strokes',
        method_id: 'installed-brush',
        args: {
          opacity: 70,
          strokes: [{ points: [{ x: 20, y: 20 }, { x: 40, y: 30 }] }],
        },
      },
      {
        id: 'fur-b',
        tool: 'photoshop_paint_strokes',
        method_id: 'installed-brush',
        args: {
          opacity: 70,
          strokes: [{ points: [{ x: 50, y: 40 }, { x: 70, y: 55 }] }],
        },
      },
    ],
  });
}

describe('NextPassCompiler', () => {
  it.each(['simple_graphic', 'nontrivial_painting'].flatMap(profile =>
    [false, true].flatMap(sameEdge => [false, true].map(sameBounds => ({ profile, sameEdge, sameBounds })))))
  ('preserves eyelid/cheek intent through compilation: $profile edge=$sameEdge bounds=$sameBounds', ({ profile, sameEdge, sameBounds }) => {
    const base = existingOwnerIntent();
    const a = { left: 10, top: 10, right: 90, bottom: 90 };
    const b = sameBounds ? { ...a } : { left: 30, top: 30, right: 100, bottom: 100 };
    const edges = [{ boundary_id: 'upper-eyelid', region_a: 'upper-eyelid', region_b: 'eye', class: 'hard' },
      ...(!sameEdge ? [{ boundary_id: 'cheek-fur', region_a: 'cheek', region_b: 'fur', class: 'soft' }] : [])];
    const raw = { ...base, edges, actions: base.actions!.map((action, index) => ({ ...action,
      id: index ? 'second-mark' : 'first-mark',
      edge_boundary_ids: [index && !sameEdge ? 'cheek-fur' : 'upper-eyelid'],
      args: { ...action.args, clip_bounds: index ? b : a },
    })) };
    const original = structuredClone(raw);
    const result = compilePaintingIntentToNextPass(raw as any, { compactPassContext: () => ({ ...existingOwnerContext(), painting_profile: profile }) });
    const expected = raw.actions.map(action => ({ ...action, args: { ...action.args, layer_id: 17 } }));
    const packages = sameEdge && sameBounds ? [{ ...expected[0], args: { ...expected[0].args,
      strokes: [...(expected[0].args.strokes as any[]), ...(expected[1].args.strokes as any[])] } }] : expected;
    expect(result.next_pass.actions).toEqual(packages);
    expect(collectCompactEdgeBindingViolations(result.next_pass.edges, result.next_pass.actions as any[]).violations).toEqual([]);
    expect(result.next_pass.protected_layer_ids).toContain(9);
    expect(raw).toEqual(original);
    if (!sameEdge && !sameBounds) console.log('EDGE_PACKAGE_EVIDENCE', JSON.stringify({ profile, input: raw.actions, output: result.next_pass.actions, protected: result.next_pass.protected_layer_ids }));
  });
  it('preserves Simple adjacent hard/soft edge actions, bounds, owner, order and input', () => {
    const base = existingOwnerIntent();
    const raw = { ...base, edges: [
      { boundary_id: 'a', region_a: 'coat', region_b: 'cheek', class: 'hard' },
      { boundary_id: 'b', region_a: 'coat', region_b: 'neck', class: 'soft' },
    ], actions: base.actions!.map((action, index) => ({ ...action,
      edge_boundary_ids: [index ? 'b' : 'a'],
      args: { ...action.args, clip_bounds: { left: index * 40, top: 0, right: index * 40 + 40, bottom: 80 } },
    })) };
    const saved = structuredClone(raw);
    const context = { compactPassContext: () => ({ ...existingOwnerContext(), painting_profile: 'simple_graphic' }) };
    const result = compilePaintingIntentToNextPass(raw as any, context).next_pass;
    const actions = result.actions as any[];
    expect(actions.map(action => [action.id, action.edge_boundary_ids, action.args.clip_bounds, action.args.layer_id])).toEqual(
      raw.actions.map(action => [action.id, action.edge_boundary_ids, action.args.clip_bounds, 17]));
    expect(result.protected_layer_ids).toContain(9);
    expect(raw).toEqual(saved);
  });
  it.each([false, true])('retries preflight exactly once if consolidation loses an authored edge (retry fails=%s)', async retryFails => {
    const raw = { ...existingOwnerIntent(), edges: [{ boundary_id: 'coat-edge', region_a: 'coat', region_b: 'background', class: 'hard' }],
      actions: existingOwnerIntent().actions!.map(action => ({ ...action, edge_boundary_ids: ['coat-edge'] })) };
    const state = { painting_profile: 'simple_graphic', stage: 'FORM', scale: 'medium', document_incarnation_id: 'fixture-42',
      logical_layer_owners: [{ hypothesis_id: 'coat-owner', layer_id: 17, layer_name: 'Coat', rollback_value: 'low' },
        { hypothesis_id: 'background-owner', layer_id: 9, layer_name: 'Background' }] };
    const store = { compactPassContext: () => state, collectClosePreviousErrors: () => [], collectPreflightErrors: () => [] } as any;
    const registry = new ToolRegistry();
    const dispatch = vi.fn(async () => { throw new Error('Unexpected Photoshop dispatch'); });
    for (const name of ['photoshop_paint_strokes', 'photoshop_execute_visual_microplan', 'photoshop_get_preview'])
      registry.register(name, { tool: { name, inputSchema: { type: 'object' } }, handler: dispatch });
    const actual = intentCompiler.compilePaintingIntentToNextPass;
    const spy = vi.spyOn(intentCompiler, 'compilePaintingIntentToNextPass').mockImplementation((...args) => {
      const compiled = actual(...args);
      if (!args[3] && compiled.unmerged_actions) delete (compiled.next_pass.actions as any[])[0].edge_boundary_ids;
      if (args[3] && retryFails) for (const action of compiled.next_pass.actions as any[]) delete action.edge_boundary_ids;
      return compiled;
    });
    try {
      const cycle = await compileGuardCycle({ painting_intent: raw }, store, registry);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[1][3]).toBe(true);
      expect(cycle.normalizations.map(row => row.code)).toContain('consolidation_reverted');
      if (retryFails) {
        expect(cycle.violations.map(row => row.code)).toEqual(expect.arrayContaining(['compact_edge_intent_unbound', 'consolidation_retry_failed']));
        expect(cycle.rejection).toBeDefined();
        expect(dispatch).not.toHaveBeenCalled();
        return;
      }
      expect(cycle.violations, JSON.stringify(cycle.violations)).toEqual([]);
      expect((cycle.nextOperation?.args as any).protected_layer_ids).toContain(9);
      const steps = (cycle.nextOperation?.args as any).steps.filter((step: any) => step.tool === 'photoshop_paint_strokes');
      expect(steps.map((step: any) => step.id)).toEqual(['fur-a', 'fur-b']);
      expect(steps.every((step: any) => step.args.layer_id === 17 && step.edge_boundary_ids.includes('coat-edge'))).toBe(true);
      expect(dispatch).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  it('preserves an explicitly selected coat layer 17 and protects background 9', () => {
    const intent = existingOwnerIntent();
    const result = compilePaintingIntentToNextPass(intent, { compactPassContext: existingOwnerContext });
    expect(result.next_pass.logical_layer).toMatchObject({ layer_id: 17 });
    expect(result.next_pass.protected_layer_ids).toEqual([9]);
    expect((result.next_pass.actions as any[]).every(action => action.args.layer_id === 17)).toBe(true);
    expect(() => compilePaintingIntentToNextPass({ ...intent, preserve: ['coat-owner', 'background-owner'] }, { compactPassContext: existingOwnerContext }))
      .toThrow(/explicitly protected/);
  });
  it('does not merge referenced action results or differing authored metadata', () => {
    const a = { id: 'a', tool: 'photoshop_paint_strokes', args: { strokes: [{ x: 1 }] }, description: 'first' };
    const b = { ...a, id: 'b', description: 'second' };
    expect(consolidateCompatibleActions([a, b])).toEqual([a, b]);
    const c = { ...a, id: 'c' };
    const d = { id: 'd', tool: 'photoshop_set_layer_opacity', args: { layer_id: '$steps.c.layer_id', opacity: 50 } };
    expect(consolidateCompatibleActions([a, c, d])).toEqual([a, c, d]);
  });
  it('resolves one explicit rollback assessment for both layer contracts and rejects disagreement', () => {
    const intent = existingOwnerIntent();
    const store = { compactPassContext: existingOwnerContext };
    const defaults = compilePaintingIntentToNextPass(intent, store).next_pass;
    const logical = { ...(defaults.logical_layer as Record<string, unknown>), rollback_value: 'high' };
    const separation = { ...(defaults.layer_separation_check as Record<string, unknown>), rollback_value: 'high' };
    for (const explicit of [{ logical_layer: logical }, { layer_separation_check: separation }]) {
      const resolved = compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent, ...explicit }), store).next_pass;
      expect(resolved).toMatchObject({ logical_layer: { hypothesis_id: 'coat-owner', layer_id: 17,
        rollback_value: 'high' }, layer_separation_check: { rollback_value: 'high' } });
    }
    const normalized = compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent, logical_layer: logical,
      layer_separation_check: { ...separation, rollback_value: ' HIGH ' } }), store).next_pass;
    expect(normalized).toMatchObject({ logical_layer: { rollback_value: 'high' },
      layer_separation_check: { rollback_value: 'high' } });
    expect(() => compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent, logical_layer: logical,
      layer_separation_check: { ...separation, rollback_value: 'low' } }), store)).toThrow(/Explicit rollback values disagree/);
  });

  it('accepts a redundant create_layer only for a new construction owner, preserving an explicit create/rebuild conflict', () => {
    const construction = { model_id: 'room-construction-v1', part_id: 'coat-owner',
      color: { red: 120, green: 80, blue: 40 } };
    const redundant = parsePaintingIntent({ ...existingOwnerIntent(), actions: [
      { tool: 'photoshop_create_layer', args: { document_id: 42 } },
    ], construction });
    expect(() => compilePaintingIntentToNextPass(redundant, { compactPassContext: existingOwnerContext })).toThrow(/Choose exactly one/);
    const newContext = () => ({ ...existingOwnerContext(), logical_layer_owners: [], painting_profile: 'simple_graphic',
      scene_ownership_plan: { plan_id: 'new-scene', units: [{ semantic_id: 'coat', owner_id: 'coat-owner', role: 'Main coat mass' }] } });
    const result = compilePaintingIntentToNextPass(redundant, { compactPassContext: newContext });
    expect(result.next_pass.construction).toEqual(construction);
    expect(result.next_pass.actions).toBeUndefined();
    expect(result.diagnostics.map(row => row.code)).toContain('intent_redundant_construction_layer_removed');
    const placed = parsePaintingIntent({ ...redundant, actions: [
      { tool: 'photoshop_create_layer', args: { above_layer_id: 77 } },
    ] });
    expect(() => compilePaintingIntentToNextPass(placed, { compactPassContext: existingOwnerContext }))
      .toThrow(/Choose exactly one/);
  });
  it.each(['simple_graphic', 'nontrivial_painting'])('compiles valid protected-layer contracts for replace and erase in %s', painting_profile => {
    for (const action of ['replace', 'erase']) {
      const pass = compilePaintingIntentToNextPass(parsePaintingIntent({ ...existingOwnerIntent(), action }),
        { compactPassContext: () => ({ ...existingOwnerContext(), painting_profile }) }).next_pass;
      const { protectedLayerIds, replaceProtectedLayerIds } = parseProtectedLayerContract(pass);
      assertProtectedLayerReplacementClass(replaceProtectedLayerIds, pass.action_class);
      expect(pass.action_class).toBe(action.toUpperCase());
      expect(protectedLayerTargetError(17, protectedLayerIds, replaceProtectedLayerIds)).toBeNull();
      expect(protectedLayerTargetError(9, protectedLayerIds, replaceProtectedLayerIds)).toContain('protected layer 9');
    }
  });
  it.each(['clip_bounds', 'replacement_bounds'])('preserves nested %s and merges only equal geometry bounds', field => {
    const bounds = { left: 0, top: 0, right: 20, bottom: 20 };
    const make = (id: string, value: object) => ({ id, tool: 'photoshop_paint_regions', method_id: 'region-block-in',
      args: { [field]: value, regions: [{ id }] } });
    const a = make('a', bounds);
    const b = make('b', { bottom: 20, right: 20, top: 0, left: 0 });
    expect(consolidateCompatibleActions([a, b])).toEqual([{ ...a, args: { ...a.args, regions: [{ id: 'a' }, { id: 'b' }] } }]);
    const c = make('c', { ...bounds, left: 80, right: 100 });
    expect(consolidateCompatibleActions([a, c])).toEqual([a, c]);
  });
  it('keeps authored edge bindings attached to their own geometry', () => {
    const make = (id: string) => ({ id, tool: 'photoshop_paint_regions', method_id: 'region-block-in',
      edge_boundary_ids: [id], args: { regions: [{ id }] } });
    const actions = [make('a'), make('b')];
    const edges = ['a', 'b'].map(boundary_id => ({ boundary_id, region_a: boundary_id, region_b: 'background', class: 'hard' }));
    const merged = consolidateCompatibleActions(actions);
    expect(merged).toEqual(actions);
    expect(collectCompactEdgeBindingViolations(edges, merged).violations).toEqual([]);
  });
  it.each([['photoshop_paint_regions', 'regions', 32], ['photoshop_paint_strokes', 'strokes', 250], ['photoshop_paint_dabs', 'dabs', 5000]] as const)(
    'respects the %s public collection limit and order', (tool, key, limit) => {
      const make = (id: string, count: number) => ({ id, tool, args: { [key]: Array.from({ length: count }, (_, i) => ({ id, i })) } });
      const a = make('a', limit / 2), b = make('b', limit / 2);
      expect(consolidateCompatibleActions([a, b])).toEqual([{ ...a, args: { [key]: [...a.args[key], ...b.args[key]] } }]);
      const c = make('c', limit / 2 + 1);
      expect(consolidateCompatibleActions([c, b])).toEqual([c, b]);
    });
  it('does not collapse two destructive region rebuild transactions into one', () => {
    const a = { id: 'a', tool: 'photoshop_paint_regions', args: { replace_contents: true, regions: [{ id: 'a' }] } };
    const b = { ...a, id: 'b', args: { ...a.args, regions: [{ id: 'b' }] } };
    expect(consolidateCompatibleActions([a, b])).toEqual([a, b]);
  });
  it.each([['photoshop_paint_regions', 'regions'], ['photoshop_paint_strokes', 'strokes'], ['photoshop_paint_dabs', 'dabs']] as const)(
    'copies only transferred %s geometry, without cloning accumulated marks or sharing mutable data', (tool, key) => {
      const make = (id: string, left = 0) => ({
        id, tool, method_id: 'method', edge_boundary_ids: ['edge'], description: 'metadata',
        args: { clip_bounds: { left, right: 100, top: 0, bottom: 100 },
          settings: [{ color: { red: 10, green: 20, blue: 30 } }],
          [key]: [{ points: [{ x: 1, y: 2 }], id }] },
      });
      const input = [make('a'), make('b'), make('c'), make('d', 10), make('e', 10)];
      const original = structuredClone(input);
      const clone = structuredClone;
      const copied: unknown[] = [];
      let accumulator: unknown;
      const spy = vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
        copied.push(value);
        const result = clone(value, options);
        if (value === input[0]) accumulator = (result as typeof input[0]).args[key];
        return result;
      });
      let output: ReturnType<typeof consolidateCompatibleActions>;
      try {
        output = consolidateCompatibleActions(input);
      } finally {
        spy.mockRestore();
      }
      expect(copied).toHaveLength(5);
      expect(copied[0]).toBe(input[0]);
      expect(copied[1]).toBe(input[1].args[key]);
      expect(copied[2]).toBe(input[2].args[key]);
      expect(copied[3]).toBe(input[3]);
      expect(copied[4]).toBe(input[4].args[key]);
      expect(output).toEqual([
        { ...original[0], args: { ...original[0].args, [key]: original.slice(0, 3).flatMap(a => a.args[key]) } },
        { ...original[3], args: { ...original[3].args, [key]: original.slice(3).flatMap(a => a.args[key]) } },
      ]);
      const args = output[0].args as typeof input[0]['args'];
      expect(args[key]).toBe(accumulator);
      args[key][1].points[0].x = 999;
      args.settings[0].color.red = 99;
      args.clip_bounds.left = 99;
      (output[0].edge_boundary_ids as string[]).push('new-edge');
      expect(input).toEqual(original);
      input[2].args[key][0].points[0].y = 999;
      expect(args[key][2].points[0].y).toBe(2);
    });
  it('compares nested objects and array order, but does not serialize the excluded geometry', () => {
    const geometry = [{ points: [{ x: 1, y: 2 }] }];
    const make = (id: string, settings: unknown) => ({
      id, tool: 'photoshop_paint_strokes', args: { strokes: geometry, settings },
    });
    const a = make('a', [{ x: 1, y: { red: 3, blue: 4 } }, 2]);
    const b = make('b', [{ y: { blue: 4, red: 3 }, x: 1 }, 2]);
    const c = make('c', [2, { x: 1, y: { red: 3, blue: 4 } }]);
    const d = make('d', [2, { x: 1, y: { red: 3, blue: 5 } }]);
    const stringify = JSON.stringify;
    const serialized: string[] = [];
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((...args: Parameters<typeof JSON.stringify>) => {
      const result = Reflect.apply(stringify, JSON, args);
      if (typeof result === 'string') serialized.push(result);
      return result;
    }) as typeof JSON.stringify);
    let output: ReturnType<typeof consolidateCompatibleActions>;
    try {
      output = consolidateCompatibleActions([a, b, c, d]);
    } finally {
      spy.mockRestore();
    }
    expect(output.map(row => row.id)).toEqual(['a', 'c', 'd']);
    expect(serialized.length).toBeGreaterThan(0);
    expect(serialized.every(value => !value.includes('"points"') && !value.includes('"strokes"'))).toBe(true);
  });
  it('preserves a first package and all unsupported/mixed/incompatible action boundaries without input aliases', () => {
    const make = (id: string, key: 'strokes' | 'dabs' | 'regions', method_id = 'method') => ({
      id, tool: 'photoshop_paint_' + key, method_id,
      edge_boundary_ids: ['edge'], metadata: { notes: ['same artistic contract'] },
      args: { [key]: [{ id, points: [{ x: 1, y: 2 }] }], settings: { options: [{ size: 5 }] } },
    });
    const a = make('a', 'strokes');
    const b = make('b', 'strokes');
    const c = make('c', 'dabs');
    const d = make('d', 'regions');
    const e = make('e', 'regions');
    const unsupported = { id: 'unsupported', tool: 'photoshop_fill_layer', args: { color: { red: 1 }, strokes: [{ id: 'not-geometry' }] } };
    const f = make('f', 'regions');
    const g = make('g', 'regions', 'other-method');
    const invalid = { id: 'invalid', tool: 'photoshop_paint_regions', args: { regions: { invalid: true } } };
    const noArgs = { id: 'no-args', tool: 'photoshop_create_layer' };
    const h = make('h', 'regions', 'other-method');
    const input = [a, b, c, d, e, unsupported, f, g, invalid, noArgs, h];
    const before = structuredClone(input);
    const objects = new Set<object>();
    const freeze = (value: unknown) => {
      if (!value || typeof value !== 'object' || objects.has(value)) return;
      objects.add(value);
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    };
    freeze(input);
    const isolated = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      expect(objects.has(value)).toBe(false);
      Object.values(value).forEach(isolated);
    };
    const first = consolidateCompatibleActions([a]);
    expect(first).toEqual([a]);
    isolated(first);
    const output = consolidateCompatibleActions(input);
    expect(output).toEqual([
      { ...a, args: { ...a.args, strokes: [...a.args.strokes, ...b.args.strokes] } },
      c,
      { ...d, args: { ...d.args, regions: [...d.args.regions, ...e.args.regions] } },
      unsupported, f, g, invalid, noArgs, h,
    ]);
    isolated(output);
    expect(input).toEqual(before);
  });
  it('unified admission inherits task scale and BOTH correction links without inventing unrelated intent', () => {
    const context: any = existingOwnerContext();
    context.scale = 'global';
    Object.assign(context.art_director, { status: 'active', review_due: false });
    Object.assign(context.art_director.tasks[0], { allowed_scales: ['medium'],
      allowed_global_changes: ['depth-structure'], construction_plan: { representation_strategy: 'Rebuild an owned component' },
      correction_target: { problem_id: 'scene-debt', region_bounds: { left: 0, top: 0, right: 200, bottom: 200 } } });
    context.critic_correction = { problem_id: 'component-defect', component_ids: ['coat-owner'],
      allowed_change_domains: ['large-value'] };
    const intent = parsePaintingIntent({ ...existingOwnerIntent(), visual_intent: 'mass', impact_class: 'construct',
      region_bounds: { left: 10, top: 10, right: 150, bottom: 150 } });
    const compiled = compilePaintingIntentToNextPass(intent, { compactPassContext: () => context }).next_pass;
    expect(compiled).toMatchObject({ scale: 'medium', addresses_problem_ids: ['scene-debt', 'component-defect'],
      change_domains: ['depth-structure'] });
    const parentOnly = compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent,
      addresses_problem_id: 'scene-debt' }), { compactPassContext: () => context }).next_pass;
    expect(parentOnly.addresses_problem_ids).toEqual(['scene-debt', 'component-defect']);
    const other = compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent,
      addresses_problem_id: 'different-artistic-choice' }), { compactPassContext: () => context }).next_pass;
    expect(other.addresses_problem_ids).toEqual(['different-artistic-choice', 'scene-debt']);
    expect(compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent, scale: 'global' }),
      { compactPassContext: () => context }).next_pass.scale).toBe('global');
    context.art_director.tasks[0].allowed_scales = ['medium', 'small'];
    expect(() => compilePaintingIntentToNextPass(intent, { compactPassContext: () => context }))
      .toThrow(/Choose painting_intent.scale/);
    context.art_director.tasks[0].allowed_scales = ['medium'];
    context.critic_correction.component_ids = ['another-owner'];
    expect(compilePaintingIntentToNextPass(parsePaintingIntent({ ...intent, addresses_problem_id: 'scene-debt' }),
      { compactPassContext: () => context }).next_pass.addresses_problem_ids).toEqual(['scene-debt']);
  });
  it('unified admission derives technical brush fit for a novel purpose and respects working scale', () => {
    const context: any = existingOwnerContext();
    context.brush_roles[0].working_scale = 'medium';
    const intent = parsePaintingIntent({ ...existingOwnerIntent(), visual_intent: 'mass',
      preferred_brush_role: 'fur-form', brush_use_reason: 'Test the dry brush on a bounded new planar form.' });
    expect(compilePaintingIntentToNextPass(intent, { compactPassContext: () => context }).next_pass)
      .toMatchObject({ brush_role: 'fur-form', material_role: 'fur' });
    const implicit = parsePaintingIntent({ ...existingOwnerIntent(), scale: 'small' });
    const wrongScale = compilePaintingIntentToNextPass(implicit, { compactPassContext: () => context }).next_pass;
    expect(wrongScale.brush_role).toBeUndefined();
    expect(wrongScale.material_role).toBeUndefined();
  });

  it('preserves a novel brush-purpose explanation from PaintingIntent through next_pass', () => {
    const intent = parsePaintingIntent({ ...existingOwnerIntent(),
      preferred_brush_role: 'fur-form', brush_use_reason: 'The installed dry marks can carry the chosen planar form at this size.' });
    const compiled = compilePaintingIntentToNextPass(intent, { compactPassContext: existingOwnerContext });
    expect(compiled.next_pass).toMatchObject({
      brush_role: 'fur-form',
      brush_use_reason: 'The installed dry marks can carry the chosen planar form at this size.',
    });
  });
  it('inherits the bounded correction parent and planned semantics while preserving explicit overrides', () => {
    const context:any=existingOwnerContext();
    Object.assign(context.art_director,{status:'active',review_due:false});
    Object.assign(context.art_director.tasks[0],{allowed_global_changes:['depth-structure','silhouette'],
      construction_plan:{representation_strategy:'Rebuild the chair support'},
      correction_target:{problem_id:'cumulative-trend-primitive-footprint-repeating',region_bounds:{left:0,top:0,right:200,bottom:200}}});
    const intent=parsePaintingIntent({...existingOwnerIntent(),visual_intent:'mass',impact_class:'construct',
      region_bounds:{left:10,top:10,right:180,bottom:180},addresses_primary_mismatch:true});
    const compiled=compilePaintingIntentToNextPass(intent,{compactPassContext:()=>context});
    expect(compiled.next_pass).toMatchObject({problem_id:'coat-material',
      addresses_problem_id:'cumulative-trend-primitive-footprint-repeating',change_domains:['depth-structure','silhouette']});
    expect(compiled.diagnostics.map(d=>d.code)).toContain('intent_bounded_correction_inherited');
    const explicit=parsePaintingIntent({...intent,addresses_problem_id:'different-parent',change_domains:['large-value']});
    expect(compilePaintingIntentToNextPass(explicit,{compactPassContext:()=>context}).next_pass)
      .toMatchObject({addresses_problem_id:'different-parent',change_domains:['large-value']});
    for (const change of [{impact_class:'texture',visual_intent:'texture'},
      {region_bounds:{left:0,top:0,right:300,bottom:300}}, {scale:'small'}]) {
      const rejected=compilePaintingIntentToNextPass(parsePaintingIntent({...intent,...change}),{compactPassContext:()=>context});
      expect(rejected.next_pass.change_domains).toBeUndefined();
      expect(rejected.next_pass.addresses_problem_id).toBe('coat-material');
    }
    context.art_director.review_due=true;
    expect(compilePaintingIntentToNextPass(intent,{compactPassContext:()=>context}).next_pass.change_domains).toBeUndefined();
    expect(parsePaintingIntent({...intent,change_domains:['made-up-domain']}).change_domains)
      .toEqual(['made-up-domain']);
  });
  it('preserves localized artistic commentary independently of the technical goal', () => {
    const intent = parsePaintingIntent({ ...existingOwnerIntent(), artistic_commentary: '  Хочу связать шерсть с объёмом тела направленными мазками.  ' });
    const compiled = compilePaintingIntentToNextPass(intent, { compactPassContext: () => existingOwnerContext() });
    expect(compiled.next_pass.goal).toBe(intent.goal);
    expect(compiled.next_pass.artistic_commentary).toBe('Хочу связать шерсть с объёмом тела направленными мазками.');
  });
  it('retains distinct task identity and multiple explicit defect links through Painter compilation', () => {
    const context: any = existingOwnerContext();
    context.art_director.status = 'active';
    context.art_director.review_due = false;
    Object.assign(context.art_director.tasks[0], { construction_plan: { representation_strategy: 'Rebuild intermediate depth' },
      correction_target: { problem_id: 'global-primitive', region_bounds: { left: 0, top: 0, right: 200, bottom: 200 } },
      allowed_global_changes: ['depth-structure'] });
    const parsed = parsePaintingIntent({ ...existingOwnerIntent(), scale: 'medium', visual_intent: 'mass',
      impact_class: 'construct', region_bounds: { left: 20, top: 20, right: 100, bottom: 100 },
      addresses_problem_id: 'critic-previous', addresses_problem_ids: ['critic-previous'] });
    expect(parsed.addresses_problem_ids).toEqual(['critic-previous']);
    const compiled = compilePaintingIntentToNextPass(parsed, { compactPassContext: () => context });
    expect(compiled.next_pass).toMatchObject({ problem_id: 'coat-material',
      addresses_problem_id: 'critic-previous',
      addresses_problem_ids: ['critic-previous', 'global-primitive'] });
    expect(compiled.next_pass.addresses_primary_mismatch).toBeUndefined();
    expect(() => parsePaintingIntent({ ...existingOwnerIntent(), addresses_problem_ids: [' ', 4] })).toThrow(/problem_link_invalid|nonempty defect/);
  });
  it('inherits an existing owner, injects its physical layer, preserves planner context, and batches compatible actions', () => {
    const context = existingOwnerContext();
    const compiled = compilePaintingIntentToNextPass(existingOwnerIntent(), {
      compactPassContext: () => context,
    });

    expect(compiled.next_pass).toMatchObject({
      request_key: 'coat-refine-01',
      problem_id: 'coat-material',
      document_id: 42,
      stage: 'FORM',
      scale: 'medium',
      action_class: 'ADD',
      material_role: 'fur',
      brush_role: 'fur-form',
      protected_layer_ids: [9],
      logical_layer: {
        decision: 'continue-logical-layer',
        hypothesis_id: 'coat-owner',
        layer_id: 17,
        layer_name: 'Coat',
        physical_role: 'opaque-mass',
        opacity_role: 'opaque',
        construction_tier: 'primary',
        geometry_binding: context.logical_layer_owners[0].geometry_binding,
        camera_binding: context.logical_layer_owners[0].camera_binding,
        attention_binding: context.logical_layer_owners[0].attention_binding,
      },
    });

    const actions = compiled.next_pass.actions as Array<Record<string, any>>;
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: 'fur-a',
      tool: 'photoshop_paint_strokes',
      method_id: 'installed-brush',
      args: { layer_id: 17, opacity: 70 },
    });
    expect(actions[0].args.strokes).toHaveLength(2);

    expect(resolvePlannerBinding(compiled.context)).toEqual({
      planner_directive_id: 'directive-7',
      planner_task_id: 'task-coat',
      allowed_scales: ['medium', 'small'],
      allowed_global_changes: ['local-tone'],
    });
    expect(compiled.diagnostics.map(item => item.code)).toEqual(expect.arrayContaining([
      'intent_stage_inherited',
      'intent_scale_inherited',
      'intent_owner_layer_injected',
      'intent_material_role_inherited',
      'intent_brush_role_inherited',
    ]));
  });

  it('creates a predeclared owner without forcing a construction role or artistic physical stack', () => {
    const context = {
      painting_profile: 'nontrivial_painting',
      stage: 'SHAPE',
      scale: 'global',
      logical_layer_owners: [],
      scene_ownership_plan: {
        plan_id: 'scene-plan',
        units: [{ semantic_id: 'tower', owner_id: 'tower-owner', role: 'Primary tower mass' }],
      },
    };
    const raw = {
      request_key: 'tower-create',
      problem_id: 'tower-structure',
      document_id: 42,
      goal: 'Create the primary tower mass.',
      target_owner_id: 'tower-owner',
      action: 'add',
      visual_intent: 'mass',
      actions: [
        { id: 'tower-layer', tool: 'photoshop_create_layer', args: { name: 'Tower' } },
        {
          id: 'tower-region',
          tool: 'photoshop_paint_regions',
          method_id: 'region-block-in',
          args: { regions: [{ contours: [{ points: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 40, y: 60 }] }] }] },
        },
      ],
    };

    const withoutRole = compilePaintingIntentToNextPass(parsePaintingIntent(raw), { compactPassContext: () => context });
    expect(withoutRole.next_pass.construction_role).toBeUndefined();
    expect(withoutRole.next_pass.logical_layer).toMatchObject({
      decision: 'create-new', hypothesis_id: 'tower-owner', layer_name: 'Tower',
    });
    expect((withoutRole.next_pass.logical_layer as any).physical_role).toBeUndefined();
    expect((withoutRole.next_pass.actions as any[])[1].args.regions[0].layer_id)
      .toBe('$steps.tower-layer.details.layerId');

    const accepted = compilePaintingIntentToNextPass(
      parsePaintingIntent({ ...raw, construction_role: 'structured-mass' }),
      { compactPassContext: () => context }
    );
    expect(accepted.next_pass).toMatchObject({
      construction_role: 'structured-mass',
      layer_separation_check: {
        change_kind: 'new-object',
        substantial: true,
        rollback_value: 'moderate',
        independent_adjustment_expected: true,
      },
      logical_layer: {
        decision: 'create-new',
        hypothesis_id: 'tower-owner',
        hypothesis: 'Primary tower mass',
        layer_name: 'Tower',
      },
    });
    expect((accepted.next_pass.logical_layer as any).physical_role).toBeUndefined();
    const foreign = parsePaintingIntent({ ...raw, actions: [
      raw.actions[0],
      { ...raw.actions[1], args: { regions: [{
        layer_id: 999,
        contours: [{ points: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 40, y: 60 }] }],
      }] } },
    ] });
    expect(() => compilePaintingIntentToNextPass(foreign, { compactPassContext: () => context }))
      .toThrow(/created physical layer/);
    const selected = compilePaintingIntentToNextPass(parsePaintingIntent({ ...raw,
      preferred_method_id: 'my-own-brush-method',
      actions: [raw.actions[0], { ...raw.actions[1], method_id: 'my-own-brush-method' }],
    }), { compactPassContext: () => context }).next_pass;
    expect(selected.preferred_method_id).toBe('my-own-brush-method');
    expect((selected.actions as any[])[1].method_id).toBe('my-own-brush-method');
    expect((accepted.next_pass.actions as any[])[1].args.regions[0].layer_id)
      .toBe('$steps.tower-layer.details.layerId');
    const implicit = compilePaintingIntentToNextPass(
      parsePaintingIntent({ ...raw, construction_role: 'structured-mass',
        actions: raw.actions.map(({ id, ...action }) => action) }),
      { compactPassContext: () => context }
    );
    const steps = implicit.next_pass.actions as any[];
    expect(steps[0].id).toBe('guard_action_1');
    const collision = [{ tool: 'paint', args: { layer_id: '$steps.guard_action_1.details.layerId' } },
      { id: 'guard_action_1', tool: 'create' }];
    expect(normalizeGuardActionIds(collision)).toEqual([
      { ...collision[0], id: 'guard_action_1_' }, collision[1],
    ]);
    expect(collision[0]).not.toHaveProperty('id');
    expect(steps[1].args.regions[0].layer_id).toBe('$steps.guard_action_1.details.layerId');
  });

  it('is deterministic for identical PaintingIntent and durable context', () => {
    const context = existingOwnerContext();
    const intent = existingOwnerIntent();
    const store = { compactPassContext: () => structuredClone(context) };

    const first = compilePaintingIntentToNextPass(intent, store);
    const second = compilePaintingIntentToNextPass(intent, store);

    expect(second.next_pass).toEqual(first.next_pass);
    expect(second.diagnostics).toEqual(first.diagnostics);
    expect(second.context).toEqual(first.context);
  });
});

it('replays the rejected tiger declaration through compact input without losing ownership or artist choices', () => {
  const saved=JSON.parse(readFileSync(new URL('./fixtures/tiger-initial-contract-20261011.json',import.meta.url),'utf8'));
  const plan=structuredClone(saved.scene_ownership_plan);
  for(const unit of plan.units)unit.edit_axes=['visibility','color','position','rollback'];
  const raw={request_key:saved.request_key,problem_id:saved.problem_id,document_id:saved.document_id,
    goal:saved.goal,target_owner_id:'tiger-core',action:'add',visual_intent:saved.visual_intent,
    scale:saved.scale,construction_role:saved.construction_role,material_role:'tiger-fur-base',
    actions:saved.actions,logical_layer:saved.logical_layer,scene_ownership_plan:plan,
    scene_geometry_model:{model_id:'artist-scene',revision:1}};
  const state={painting_profile:'nontrivial_painting',logical_layer_owners:[]};
  const parsed=parsePaintingIntent(raw),compiled=compilePaintingIntentToNextPass(parsed,{compactPassContext:()=>state});
  expect(compiled.next_pass.scene_ownership_plan).toEqual(plan);
  expect(compiled.next_pass.logical_layer).toEqual(saved.logical_layer);
  expect(compiled.next_pass.scene_geometry_model).toEqual(raw.scene_geometry_model);
  expect(compiled.next_pass.material_role).toBe('tiger-fur-base');
  expect(sceneComponentScopeIssue(normalizeSceneOwnershipPlan(compiled.next_pass.scene_ownership_plan),'tiger-core')).toBeUndefined();
  expect(state).not.toHaveProperty('scene_ownership_plan'); // compilation is not persistence
  plan.units[0].owner_id='mutated-after-parse';
  expect((compiled.next_pass.scene_ownership_plan as any).units[0].owner_id).not.toBe('mutated-after-parse');
});

it('compiles generic first construction through the real cycle with no dummy actions or dispatch', async () => {
  const model=JSON.parse(readFileSync(new URL('../examples/object-construction/crane.json',import.meta.url),'utf8'));
  const plan:any=constructionOwnershipPlan(normalizeConstructionModel(model));
  for(const unit of plan.units)unit.edit_axes=['visibility','position','rollback'];
  const owner=model.parts[0].id,raw:any={request_key:'generic-first-part',problem_id:'generic-structure',document_id:42,
    goal:'Build the first independently editable part from chosen proportions.',action:'add',visual_intent:'mass',
    target_owner_id:owner,construction_role:'structured-mass',material_role:'metal',scale:'medium',
    scene_ownership_plan:plan,construction:{model,part_id:owner,color:{red:70,green:90,blue:60}}};
  const state:any={painting_profile:'simple_graphic',logical_layer_owners:[]};
  const store:any={compactPassContext:()=>state,collectClosePreviousErrors:()=>[],collectPreflightErrors:()=>[]};
  const compiled=compilePaintingIntentToNextPass(parsePaintingIntent(raw),store);
  expect(compiled.next_pass).not.toHaveProperty('actions');
  const expanded=expandConstructionPass(compiled.next_pass,state,()=>null);
  expect(expanded.pass.actions.some((a:any)=>a.tool==='photoshop_paint_regions')).toBe(true);
  const registry=new ToolRegistry();let dispatches=0;
  for(const name of ['photoshop_create_layer','photoshop_paint_regions','photoshop_execute_visual_microplan','photoshop_get_preview'])
    registry.register(name,{tool:{name,inputSchema:{type:'object'}},handler:async()=>{dispatches++;throw new Error('No Photoshop dispatch');}});
  const cycle=await compileGuardCycle({painting_intent:raw},store,registry);
  expect(cycle.violations,JSON.stringify(cycle.violations)).toEqual([]);
  expect(cycle.nextOperation?.construction_provenance).toMatchObject({part_id:owner,pixel_geometry_verified:false});
  const named = { ...raw, logical_layer: { hypothesis_id: owner, decision: 'create-new',
    layer_name: '  Author chosen silhouette  ', rollback_value: ' HIGH ' } };
  const namedIntent = await compileGuardCycle({ painting_intent: named }, store, registry);
  const namedPass = compilePaintingIntentToNextPass(parsePaintingIntent(named), store).next_pass;
  const namedDirect = await compileGuardCycle({ next_pass: namedPass }, store, registry);
  for (const result of [namedIntent, namedDirect]) {
    expect(result.violations, JSON.stringify(result.violations)).toEqual([]);
    expect((result.nextOperation?.args as any).logical_layer).toMatchObject({ hypothesis_id: owner,
      layer_name: 'Author chosen silhouette', rollback_value: 'high' });
    expect((result.nextOperation?.args as any).layer_separation_check.rollback_value).toBe('high');
  }
  const conflictLayer = await compileGuardCycle({ painting_intent: { ...named,
    logical_layer: { ...named.logical_layer, layer_id: 17 } } }, store, registry);
  expect(conflictLayer.violations.length).toBeGreaterThan(0);
  expect(dispatches).toBe(0);
  const linksInput = { ...raw,
    addresses_problem_id: 'director-global-defect',
    addresses_problem_ids: ['critic-previous-form'] };
  const linkedCycle = await compileGuardCycle({ painting_intent: linksInput }, store, registry);
  expect(linkedCycle.violations, JSON.stringify(linkedCycle.violations)).toEqual([]);
  expect(linkedCycle.nextOperation?.problem_id).toBe('generic-structure');
  expect((linkedCycle.nextOperation?.args as any).addresses_problem_ids)
    .toEqual(['director-global-defect', 'critic-previous-form']);
  expect((linkedCycle.nextOperation?.args as any).addresses_primary_mismatch).toBeUndefined();
  const linkedPass = compilePaintingIntentToNextPass(parsePaintingIntent(linksInput), store).next_pass;
  const passthrough = await compileGuardCycle({ next_pass: linkedPass }, store, registry);
  expect(passthrough.violations, JSON.stringify(passthrough.violations)).toEqual([]);
  const invalidLight = await compileGuardCycle({ next_pass: {
    ...linkedPass, scene_lighting_color_model: { model_id: 'incomplete-model' },
    color_gradient_preflight: { scene_model_id: 'incomplete-model' },
  } }, store, registry);
  expect(invalidLight.violations.map(item => item.code)).toContain('scene_lighting_color_model_invalid');
  expect(invalidLight.violations.map(item => item.code)).not.toContain('color_gradient_preflight_scene_model_missing');
  expect((passthrough.nextOperation?.args as any).addresses_problem_ids)
    .toEqual(['director-global-defect', 'critic-previous-form']);
  const invalid = await compileGuardCycle({ next_pass: {
    ...linkedPass, addresses_problem_ids: ['director-global-defect', ''],
  } }, store, registry);
  expect(invalid.violations.map(item => item.code)).toContain('problem_links_invalid');
  expect(dispatches).toBe(0);
  expect((cycle.nextOperation?.scene_ownership_plan as any).units.every((u:any)=>u.edit_axes?.length)).toBe(true);
  expect(dispatches).toBe(0);
  // Addition is allowed; remapping an established unit is not.
  const durable:any=structuredClone(plan);durable.units.pop();durable.objects[0].component_semantic_ids=durable.units.map((u:any)=>u.semantic_id);
  expect(compilePaintingIntentToNextPass(parsePaintingIntent(raw),{compactPassContext:()=>({...state,scene_ownership_plan:durable})}).next_pass.scene_ownership_plan).toEqual(plan);
  const conflict=structuredClone(raw);conflict.scene_ownership_plan.units[0].owner_id='other-owner';
  expect(()=>compilePaintingIntentToNextPass(parsePaintingIntent(conflict),{compactPassContext:()=>({...state,scene_ownership_plan:plan})})).toThrow('scene_ownership_plan_conflict');
});

it('retains typed methods across input forms and rejects lost fields or mixed ownership before execution', () => {
  const context=existingOwnerContext(),raw:any={...existingOwnerIntent(),actions:undefined,
    painterly:{owner_id:'coat-owner',form_field:{kind:'surface'}},scene_camera_imaging_model:{model_id:'camera'},
    scene_lighting_color_model:{model_id:'light'},imaging_preflight:{region:'coat'},cross_layer_correction:{mode:'correction'}};
  const compiled=compilePaintingIntentToNextPass(parsePaintingIntent(raw),{compactPassContext:()=>context});
  for(const field of ['painterly','scene_camera_imaging_model','scene_lighting_color_model','imaging_preflight','cross_layer_correction'])
    expect(compiled.next_pass[field]).toEqual(raw[field]);
  const schema:any=createGuardTools({} as any).find(t=>t.tool.name==='photoshop_guard_cycle_auto')!.tool.inputSchema;
  expect(schema.properties.painting_intent.properties.scene_ownership_plan.properties.units.items.properties.edit_axes)
    .toEqual(schema.properties.next_pass.properties.scene_ownership_plan.properties.units.items.properties.edit_axes);
  expect(()=>parsePaintingIntent({...raw,future_unpublished_field:{value:true}})).toThrow('was not discarded');
  expect(()=>parsePaintingIntent({...raw,scene_ownership_plan:[]})).toThrow('must be an object');
  expect(()=>parsePaintingIntent({...raw,geometry_preflight:{passed:true}})).toThrow('was not discarded');
  expect(()=>compilePaintingIntentToNextPass(parsePaintingIntent({...raw,actions:existingOwnerIntent().actions}),{compactPassContext:()=>context})).toThrow('exactly one');
  expect(()=>compilePaintingIntentToNextPass(parsePaintingIntent({...raw,logical_layer:{hypothesis_id:'foreign'}}),{compactPassContext:()=>context})).toThrow('must match target_owner_id');
  try{compilePaintingIntentToNextPass(parsePaintingIntent({...existingOwnerIntent(),target_owner_id:'unregistered'}),{compactPassContext:()=>context});throw new Error('Expected owner rejection');}
  catch(error:any){expect(error.message).toContain('A rejected earlier pass did not register its plan');}
});
