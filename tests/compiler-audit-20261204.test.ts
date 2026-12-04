import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { PhotoshopConnection } from '../src/platform/connection.js';
import { withOptionalDocumentId } from '../src/core/document-target.js';
import { createPaintingTools } from '../src/tools/painting-tools.js';
import { createLayerTools } from '../src/tools/layer-tools.js';
import { createStateTools } from '../src/tools/state-tools.js';
import { createFilterTools } from '../src/tools/filter-catalog.js';
import { createSelectionTools } from '../src/tools/selection-tools.js';
import { createVisualMicroPlanTools } from '../src/tools/visual-microplan-tools.js';
import { compileGuardCycle } from '../src/core/guard/cycle-compiler.js';
import { parseVisualMicroPlan } from '../src/core/visual-microplan.js';

const profiles = ['simple_graphic', 'nontrivial_painting'];
const owner = { hypothesis_id: 'existing-background', layer_id: 16, layer_name: 'Sky', hypothesis: 'Existing editable sky field',
  temporary: false, component_space: 'canvas', physical_role: 'optical-effect', opacity_role: 'effect-only',
  rollback_value: 'moderate', expected_independent_rollback: true };
const region = { left: 0, top: 0, right: 200, bottom: 150 };
const base = { request_key: 'audit-contract', problem_id: 'edge', document_id: 625,
  goal: 'Soften the existing sky edge.', stage: 'FORM', scale: 'local', region: 'sky edge',
  region_bounds: region, action_class: 'REFINE', visual_intent: 'soft-transition', impact_class: 'transition' };
const blur = { id: 'blur', tool: 'photoshop_apply_gaussian_blur', method_id: 'gaussian-blur',
  args: { layer_id: 16, radius: 3 } };
const gradient = { id: 'gradient', tool: 'photoshop_paint_color_gradient', method_id: 'continuous-color-field',
  args: { layer_id: 16, from: { x: 0, y: 0 }, to: { x: 200, y: 150 },
    stops: [{ position: 0, red: 20, green: 40, blue: 60 }, { position: 1, red: 90, green: 110, blue: 120 }] } };
function fixture(profile: string, context: Record<string, unknown> = {}) {
  const registry = new ToolRegistry();
  const connection = new PhotoshopConnection({ detector: { detect: async () => ({ version: 'test', path: 'test', isRunning: true }) } });
  let calls = 0;
  for (const d of [...createPaintingTools(connection), ...createLayerTools(connection), ...createStateTools(connection), ...createFilterTools(connection), ...createSelectionTools(connection)]) {
    registry.register(d.tool.name, { ...d, tool: withOptionalDocumentId(d.tool), handler: async () => { calls++; throw Error('No Photoshop dispatch in compiler test'); } });
  }
  for (const d of createVisualMicroPlanTools(registry)) registry.register(d.tool.name, d);
  let closed: any;
  const store = { compactPassContext: () => ({ painting_profile: profile, has_visual_frame: true,
    logical_layer_owners: [owner], ...context }), collectPreflightErrors: () => [],
    collectClosePreviousErrors: (input: unknown) => { closed = structuredClone(input); return []; } };
  return { registry, store, closed: () => closed, calls: () => calls,
    compile: (pass: Record<string, unknown>) => compileGuardCycle({ next_pass: pass }, store, registry) };
}
function accepted(result: Awaited<ReturnType<typeof compileGuardCycle>>) {
  expect(result.violations, JSON.stringify(result.violations)).toEqual([]);
  expect(result.rejection).toBeUndefined();
  expect(result.nextOperation).toBeDefined();
  return result.nextOperation!;
}

describe.each(profiles)('December compiler audit: %s', profile => {
  it.each([false, true])('checks protection before direct blur return (local glow=%s)', async glow => {
    const f = fixture(profile);
    const pass = { ...base, actions: [blur], ...(glow ? { painterly_softening: {
      purpose: 'local-glow', owner_id: owner.hypothesis_id, revalidate_edges: true } } : {}) };
    expect(accepted(await f.compile({ ...pass, protected_layer_ids: [17] })).tool).toBe(blur.tool);
    const result = await f.compile({ ...pass, protected_layer_ids: [16] });
    expect(result.rejection?.isError).toBe(true);
    expect(result.violations.some(v => /protected layer 16/.test(v.message))).toBe(true);
  });
  it('rejects an explicitly excluded executed method but allows the identical unrestricted blur', async () => {
    const f = fixture(profile);
    const pass = { ...base, actions: [blur] };
    accepted(await f.compile({ ...pass, avoid_method_ids: [] }));
    const result = await f.compile({ ...pass, avoid_method_ids: ['gaussian-blur'] });
    expect(result.rejection?.isError).toBe(true);
    expect(result.violations).toEqual(expect.arrayContaining([expect.objectContaining({
      code: 'artistic_method_unavailable', message: expect.stringContaining('gaussian-blur') })]));
  });
  it('validates explicit protected layer exceptions without granting implicit replacement', async () => {
    const f = fixture(profile);
    const pass = { ...base, actions: [blur], protected_layer_ids: [16] };
    for (const override of [
      { replace_protected_layer_ids: [16] },
      { action_class: 'REPLACE', replace_protected_layer_ids: [17] },
      { protected_layer_ids: [16, 16] },
    ]) {
      expect((await f.compile({ ...pass, ...override })).rejection?.isError).toBe(true);
    }
    expect(accepted(await f.compile({ ...pass, action_class: 'REPLACE', replace_protected_layer_ids: [16] })).tool).toBe(blur.tool);
  });
  it('retains an explicitly authored soft-transition while deriving the gradient construction role', async () => {
    const op = accepted(await fixture(profile).compile({ ...base, actions: [gradient] }));
    const plan = parseVisualMicroPlan(op.args as Record<string, unknown>);
    expect(plan.paintStrategy).toMatchObject({ constructionRole: 'continuous-field', visualIntent: 'soft-transition' });
    expect(op.args).toMatchObject({ paint_strategy: { construction_role: 'continuous-field', visual_intent: 'soft-transition' } });
  });
  it('allocates preview IDs without colliding with authored IDs', async () => {
    const pass = { ...base, actions: [{ ...gradient, id: 'guard_before_preview' },
      { ...gradient, id: 'guard_after_preview' }] };
    const op = accepted(await fixture(profile).compile(pass));
    const plan = parseVisualMicroPlan(op.args as Record<string, unknown>);
    expect(new Set(plan.steps.map(s => s.id)).size).toBe(plan.steps.length);
    expect(plan.steps).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'guard_after_preview', tool: gradient.tool })]));
    expect(plan.steps).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'guard_before_preview', tool: gradient.tool })]));
    expect(plan.steps.at(-1)?.tool).toBe('photoshop_get_preview');
    expect(plan.steps[0]?.tool).toBe('photoshop_get_preview');
  });
});

it('independently refuses a prepared Gaussian filter on a protected layer before selection or pixel dispatch', async () => {
  const f = fixture('simple_graphic');
  const { temporary: _temporary, ...logical } = owner;
  const pass = { ...base, scale: 'global', region: 'sky', region_bounds: undefined,
    logical_layer: { ...logical, decision: 'continue-logical-layer' },
    actions: [{ id: 'select', tool: 'photoshop_select_rectangle', args: { left: 10, top: 10, right: 60, bottom: 60 } }, blur] };
  const op = accepted(await f.compile({ ...pass, protected_layer_ids: [17] }));
  expect(op.tool).toBe('photoshop_execute_visual_microplan');
  const rejected = await f.compile({ ...pass, protected_layer_ids: [16] });
  expect(rejected.violations.some(v => /protected layer 16/.test(v.message))).toBe(true);
  const scratch = mkdtempSync(path.join(tmpdir(), 'compiler-audit-blur-'));
  try {
    const result = await createVisualMicroPlanTools(f.registry, scratch)[0]!.handler({
      ...(op.args as Record<string, unknown>), protected_layer_ids: [16] });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('protected_layer_violation');
    expect(f.calls()).toBe(0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it.each(['low', 'moderate', 'high'])('keeps authored canvas rollback value %s', async rollback => {
  const f = fixture('simple_graphic', { has_visual_frame: false, logical_layer_owners: [] });
  const pass = { ...base, stage: 'GLOBAL_BLOCK_IN', scale: 'global', region: 'whole-canvas', action_class: 'ADD',
    visual_intent: 'continuous-field', impact_class: 'construct',
    logical_layer: { decision: 'create-new', hypothesis_id: 'sky-owner', layer_name: 'Sky',
      hypothesis: 'Independently editable sky field', component_space: 'canvas', rollback_value: rollback,
      expected_independent_rollback: true },
    actions: [{ id: 'make', tool: 'photoshop_create_layer', args: { name: 'Sky' } },
      { ...gradient, args: { ...gradient.args, layer_id: '$steps.make.details.layerId' } }] };
  const op = accepted(await f.compile(pass));
  expect(op.args).toMatchObject({ logical_layer: { rollback_value: rollback }, layer_separation_check: { rollback_value: rollback } });
  expect(() => parseVisualMicroPlan(op.args as Record<string, unknown>)).not.toThrow();
  if (rollback !== 'moderate') {
    const conflict = await f.compile({ ...pass, layer_separation_check: { change_kind: 'new-plane', substantial: true,
      rollback_value: 'moderate', independent_adjustment_expected: true, reasons: ['Explicit conflict'] } });
    expect(conflict.violations.map(v => v.code)).toContain('canonical_layer_contract_conflict');
  }
});

it('preserves exact author-created step references even when both preview names are occupied', async () => {
  const f = fixture('simple_graphic', { has_visual_frame: false, logical_layer_owners: [] });
  const pass = { ...base, stage: 'GLOBAL_BLOCK_IN', action_class: 'ADD', visual_intent: 'continuous-field',
    impact_class: 'construct', logical_layer: { decision: 'create-new', hypothesis_id: 'sky-owner',
      layer_name: 'Sky', hypothesis: 'Editable sky field', component_space: 'canvas', rollback_value: 'moderate',
      expected_independent_rollback: true },
    actions: [{ id: 'guard_before_preview', tool: 'photoshop_create_layer', args: { name: 'Sky' } },
      { ...gradient, id: 'guard_after_preview', args: { ...gradient.args, layer_id: '$steps.guard_before_preview.details.layerId' } }] };
  const op = accepted(await f.compile(pass));
  const plan = parseVisualMicroPlan(op.args as Record<string, unknown>);
  expect(new Set(plan.steps.map(s => s.id)).size).toBe(plan.steps.length);
  expect(plan.steps.find(s => s.id === 'guard_after_preview')?.args.layer_id).toBe('$steps.guard_before_preview.details.layerId');
  expect(plan.steps.find(s => s.id === 'guard_before_preview')?.tool).toBe('photoshop_create_layer');
});

it('carries distribution intent through both public observation forms', async () => {
  const f = fixture('simple_graphic');
  for (const observation of [
    { observed: 'Organic clustered marks visible', target: 'resolved', action: 'accept' },
    { observed_change: 'Organic clustered marks visible', target_resolved: 'yes', verdict: 'improvement', disposition: 'accept' },
  ]) {
    const result = await compileGuardCycle({ previous_operation_id: 'reviewed', previous_observation: {
      ...observation, distribution_intent: 'organic-clustered' } }, f.store, f.registry);
    expect(f.closed().previous_visual_verdict.distribution_intent).toBe('organic-clustered');
    expect(result.input.previous_visual_verdict).toMatchObject({ distribution_intent: 'organic-clustered' });
  }
});

it.each(profiles)('does not borrow a current saved attention verdict for an explicitly older binding in %s', async profile => {
  const context = {
    art_director: { directive_id: 'attention', current_task_id: 'hero-task', tasks: [{ task_id: 'hero-task', perceptual_zone_ids: ['hero'] }],
      perceptual_hierarchy: { protocol: 'photoshop.guard.perceptual_hierarchy.v1', revision: 2, mode: 'ranked',
        zones: [{ id: 'hero', owner_ids: [owner.hypothesis_id], priority: 'primary', contrast_budget: 'high',
          detail_budget: 'high', edge_certainty: 'high', chroma_accent: 'allowed' }], ordering: ['hero'] } },
    attention_binding_states: [{ owner_id: owner.hypothesis_id, zone_id: 'hero', binding_revision: 2, current_revision: 2, stale: false }],
  };
  const f = fixture(profile, context);
  const pass = { ...base, affected_qualities: ['local contrast'], change_domains: ['local-tone'],
    actions: [gradient], logical_layer: { decision: 'continue-logical-layer', hypothesis_id: owner.hypothesis_id,
      layer_id: owner.layer_id, hypothesis: owner.hypothesis, expected_independent_rollback: true,
      attention_binding: { hierarchy_revision: 2, zone_id: 'hero', dimensions: ['contrast'] } } };
  accepted(await f.compile(pass));
  const stale = await f.compile({ ...pass, logical_layer: { ...pass.logical_layer,
    attention_binding: { ...pass.logical_layer.attention_binding, hierarchy_revision: 1 } } });
  expect(stale.violations.map(v => v.code)).toContain('attention_binding_stale');
  expect(stale.rejection?.isError).toBe(true);
  // An unchanged historical zone dependency remains admissible when the
  // projected freshness proof refers to this exact source and target revision.
  const sameHistoricalDependency = fixture(profile, { ...context,
    attention_binding_states: [{ owner_id: owner.hypothesis_id, zone_id: 'hero', binding_revision: 1, current_revision: 2, stale: false }] });
  accepted(await sameHistoricalDependency.compile({ ...pass, logical_layer: { ...pass.logical_layer,
    attention_binding: { ...pass.logical_layer.attention_binding, hierarchy_revision: 1 } } }));
});
