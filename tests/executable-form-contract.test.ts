import { expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import {
  normalizeConstructionModel,
  solveConstruction,
  validateRigidRevision,
  expandConstructionPass,
  CONSTRUCTION_MODEL_SCHEMA,
} from '../src/core/object-construction.js';
import { constructionExecutionIssue } from '../src/core/guard/construction-execution.js';
import { authoredFormField } from '../src/core/authored-form-field.js';
import { expandPainterlyPass, PAINTERLY_PASS_SCHEMA } from '../src/core/painterly-strokes.js';
import {
  documentArtisticDebt,
  bindPaintingCompletion,
  COMPLETION_CRITERIA,
  artisticContinuation,
  wholeBriefCompletionContract,
} from '../src/core/guard/document-artistic-debt.js';
import { SessionStore } from '../src/core/guard/session-store.js';
import { CHAT_CRITIC_CRITERIA, CHAT_CRITIC_PROTOCOL, CRITIC_CORRECTION_VERSION,
  SUPPORT_CONTACT_WEIGHT_REVIEW_VERSION, chatCriticRequest } from '../src/core/guard/chat-critic.js';
import { VISUAL_RELATIONSHIP_REVIEW_VERSION } from '../src/core/guard/visual-relationship-review.js';
import {
  applyDeterministicPassRepairs,
  classifyViolation,
} from '../src/core/guard/preflight-repair.js';
import { collectSchemaErrors } from '../src/core/guard/cycle-compiler.js';
import { compileGuardCycle } from '../src/core/guard/cycle-compiler.js';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { createGuardTools } from '../src/tools/guard-tools.js';
import { SCENE_FOUNDATION_VERSION } from '../src/core/guard/scene-foundation.js';

// Completion fixtures start after the separately tested early foundation.
function establishedFoundation(state: any) {
  state.document_id = 7;
  state.document_incarnation_id = 'fixture-instance';
  state.scene_foundation = { version: SCENE_FOUNDATION_VERSION, document_id: 7,
    document_incarnation_id: state.document_incarnation_id,
    brief_sha256: createHash('sha256').update(state.original_brief).digest('hex'),
    composition: { status: 'pass' }, technique: { status: 'pass' } };
}

function model() {
  return {
    model_id: 'arbitrary-object',
    revision: 1,
    basis: 'Chosen measured geometry, no inferred object template',
    objects: [{ id: 'object', subject_kind: 'custom-compound', rigid: true }],
    points: [
      ['a', 20, 20],
      ['b', 60, 20],
      ['c', 60, 60],
      ['d', 20, 60],
      ['e', 60, 30],
      ['f', 80, 30],
      ['g', 80, 45],
      ['h', 60, 45],
    ].map(([id, x, y]) => ({ id, object_id: 'object', position: [x, y], fixed: true })),
    parts: [
      { id: 'body', object_id: 'object', role: 'Main component', outline: ['a', 'b', 'c', 'd'] },
      {
        id: 'extension',
        object_id: 'object',
        role: 'Connected extension',
        outline: ['e', 'f', 'g', 'h'],
      },
    ],
    proportion_checks: [
      { id: 'relative-length', points: ['a', 'b', 'e', 'f'], min: 1.9, max: 2.1 },
    ],
    camera: { kind: 'orthographic', origin: [0, 0], scale: 1 },
  };
}
function form() {
  return {
    kind: 'ellipsoid',
    center: { x: 50, y: 50 },
    radius: { x: 42, y: 42 },
    light_direction: [-1, 0, 1],
    shadow_color: { red: 30, green: 20, blue: 40 },
    light_color: { red: 230, green: 210, blue: 160 },
  };
}

it('rejects bad chosen proportions and preserves every rigid part under one shared pose', () => {
  const original = normalizeConstructionModel(model());
  expect(collectSchemaErrors(model(), CONSTRUCTION_MODEL_SCHEMA)).toEqual([]);
  const changed = structuredClone(original);
  changed.revision++;
  changed.objects[0].rotation[2] = 10;
  expect(() => validateRigidRevision(original, changed)).not.toThrow();
  const wrong = structuredClone(changed);
  wrong.points.find((p) => p.id === 'f')!.position[0] += 20;
  expect(() => validateRigidRevision(original, wrong)).toThrow(/intrinsic shape/);
  expect(() => solveConstruction(wrong)).toThrow(/Measured ratio/);
  expect(() => validateRigidRevision(original, wrong, ['object'])).not.toThrow();
  expect(() => validateRigidRevision(original, wrong, ['unknown'])).toThrow();
});
it('generates owned replacement instead of accumulating the previous silhouette', async () => {
  const raw = {
    request_key: 'rebuild',
    document_id: 7,
    goal: 'Rebuild one connected component',
    construction: { model: model(), part_id: 'body', color: { red: 100, green: 70, blue: 50 } },
  };
  const context = {
    painting_profile: 'simple_graphic',
    construction_policy: 'enforced',
    logical_layer_owners: [{ hypothesis_id: 'body', layer_id: 9 }],
  };
  const result = expandConstructionPass(raw, context, () => null);
  expect(result.pass.action_class).toBe('REPLACE');
  expect(result.pass.actions[0]).toMatchObject({
    tool: 'photoshop_paint_regions',
    args: { replace_contents: true, regions: [{ layer_id: 9 }] },
  });
  const registry = new ToolRegistry();
  const dispatch = vi.fn();
  for (const name of [
    'photoshop_paint_regions',
    'photoshop_get_preview',
    'photoshop_execute_visual_microplan',
  ])
    registry.register(name, { tool: { name, inputSchema: { type: 'object' } }, handler: dispatch });
  const compiled = await compileGuardCycle(
    { next_pass: raw },
    {
      collectClosePreviousErrors: () => [],
      collectPreflightErrors: () => [],
      compactPassContext: () => context,
    },
    registry
  );
  expect(compiled.violations).toEqual([]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(compiled.nextOperation?.construction_provenance).toMatchObject({
    part_id: 'body',
    pixel_geometry_verified: false,
  });
});
it('enforces executable geometry for fresh compound owners and blocks stale/manual pose bypass', () => {
  const raw: any = {
    logical_layer: { hypothesis_id: 'body' },
    actions: [{ tool: 'photoshop_rotate_layer', args: { degrees: 6 } }],
  };
  const context: any = {
    construction_policy: 'enforced',
    scene_ownership_plan: {
      units: [{ owner_id: 'body', semantic_id: 'body' }],
      objects: [
        {
          object_id: 'anything',
          kind: 'compound-object',
          component_semantic_ids: ['body', 'extension'],
        },
      ],
    },
  };
  expect(constructionExecutionIssue(raw, context)?.code).toBe('construction_execution_required');
  context.construction_bindings = [{ owner_id: 'body', model_id: 'arbitrary-object', revision: 2 }];
  expect(constructionExecutionIssue(raw, context)?.code).toBe('construction_execution_required');
  raw.actions = [{ tool: 'photoshop_paint_strokes', args: {} }];
  expect(constructionExecutionIssue(raw, context)).toBeUndefined();
  context.construction_bindings[0].needs_rebuild = true;
  expect(constructionExecutionIssue(raw, context)?.code).toBe(
    'construction_component_rebuild_required'
  );
  expect(
    constructionExecutionIssue(
      { ...raw, construction: { part_id: 'body' } },
      context,
      normalizeConstructionModel(model())
    )
  ).toBeUndefined();
});
it('does not treat a pure solve or unmapped compound as an execution/proportion contract', () => {
  const input: any = model();
  delete input.proportion_checks;
  const raw = { construction: { part_id: 'body' } };
  expect(
    constructionExecutionIssue(
      raw,
      { construction_policy: 'enforced' },
      normalizeConstructionModel(input)
    )?.code
  ).toBe('construction_proportion_contract_required');
});
it('retains document-wide artistic debt after nonvisual saves without blocking technical closure', () => {
  const state: any = {
    last_critique: {
      target_resolved: 'no',
      primary_mismatch: 'wrong proportions',
      primitive_footprint: 'suspect',
    },
    visual_problems: { bad: { status: 'open' } },
  };
  expect(documentArtisticDebt(state, { visual: false })).toContain('unresolved_visual_target');
  const store: any = Object.create(SessionStore.prototype);
  store.documentNextRequiredAction = () => 'ready';
  store.paintingState = () => ({ documents: { 7: state } });
  store.constructionBindings = () => [];
  expect(store.closeOnlyNextRequiredAction(7)).toContain('wrong proportions');
  store.documentNextRequiredAction = () => 'reconcile uncertain operation';
  expect(store.closeOnlyNextRequiredAction(7)).toBe('reconcile uncertain operation');
  state.last_critique = { target_resolved: 'yes' };
  state.visual_problems.bad.status = 'resolved';
  store.documentNextRequiredAction = () => 'ready';
  expect(store.closeOnlyNextRequiredAction(7)).toBe('ready');
  store.constructionBindings = () => [
    {
      owner_id: 'extension',
      model_id: 'object',
      revision: 2,
      constructed: true,
      needs_rebuild: true,
    },
  ];
  expect(store.closeOnlyNextRequiredAction(7)).toContain('object@2/extension');
});
it('generates directional light/volume from explicit colors without a fake reference file', () => {
  const bounds = { left: 0, top: 0, right: 100, bottom: 100 };
  const field = authoredFormField(form(), bounds, 100);
  const at = (x: number, y: number) => field.data[(y * 100 + x) * 4];
  expect(at(25, 50)).toBeGreaterThan(at(75, 50));
  expect(new Set(field.data.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(50);
  expect(authoredFormField(form(), bounds, 100).sha256).toBe(field.sha256);
  expect(() => authoredFormField({ ...form(), light_direction: [0, 0, 0] }, bounds)).toThrow();
});
it('compiles reference-free strokes on exactly one existing owner with durable honest provenance', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'form-field-'));
  try {
    const file = path.join(dir, 'before.jpg');
    writeFileSync(
      file,
      jpeg.encode({ width: 100, height: 100, data: Buffer.alloc(40000, 0) }, 80).data
    );
    const raw: any = {
      document_id: 7,
      painterly: {
        owner_id: 'body',
        form_field: form(),
        reference_bounds: { left: 0, top: 0, right: 100, bottom: 100 },
        clip_contour: [
          { x: 5, y: 5 },
          { x: 95, y: 5 },
          { x: 95, y: 95 },
          { x: 5, y: 95 },
        ],
        clip_exclusions: [
          [
            { x: 40, y: 40 },
            { x: 60, y: 40 },
            { x: 60, y: 60 },
            { x: 40, y: 60 },
          ],
        ],
        brush_radii: [3],
        max_strokes: 3,
        max_length: 4,
        max_dimension: 100,
      },
    };
    expect(collectSchemaErrors(raw.painterly, PAINTERLY_PASS_SCHEMA)).toEqual([]);
    const generated = expandPainterlyPass(
      raw,
      {
        logical_layer_owners: [{ hypothesis_id: 'body', layer_id: 9 }],
        painterly_frame: {
          path: file,
          sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
          canvas_width: 100,
          canvas_height: 100,
        } as any,
      },
      () => null
    );
    expect(generated.provenance).toMatchObject({
      source_kind: 'authored-form-field',
      owner_id: 'body',
      layer_id: 9,
    });
    expect(generated.provenance).not.toHaveProperty('reference_path');
    expect(generated.pass.actions[0].args.strokes.length).toBeGreaterThan(0);
    expect(generated.pass.actions[0].args.layer_id).toBe(9);
    expect(() =>
      expandPainterlyPass(
        { ...raw, painterly: { ...raw.painterly, reference: { path: 'fake.jpg' } } },
        {
          logical_layer_owners: [{ hypothesis_id: 'body', layer_id: 9 }],
          painterly_frame: {
            path: file,
            sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
            canvas_width: 100,
            canvas_height: 100,
          } as any,
        },
        () => null
      )
    ).toThrow(/exactly one/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('repairs the actual missing nested preview/transform pin together without rewriting mutations', () => {
  const raw: any = {
    document_id: 7,
    logical_layer: { decision: 'continue-logical-layer', hypothesis_id: 'body' },
    actions: [
      {
        tool: 'photoshop_execute_visual_microplan',
        args: { steps: [{ id: 'turn', tool: 'photoshop_rotate_layer', args: { degrees: 6 } }] },
      },
    ],
  };
  const repaired = applyDeterministicPassRepairs(
    raw,
    [
      {
        scope: 'next_operation',
        code: 'invalid_visual_microplan',
        message: 'the final VisualMicroPlan step must be photoshop_get_preview',
      },
    ],
    { logical_layer_owners: [{ hypothesis_id: 'body', layer_id: 9 }] }
  );
  const steps: any = repaired.repaired_pass.actions[0].args.steps;
  expect(steps[0].args).toMatchObject({ degrees: 6, layer_id: 9 });
  expect(steps.at(-1).tool).toBe('photoshop_get_preview');
  expect(raw.actions[0].args.steps).toHaveLength(1);
  raw.actions[0].args.steps[0].args.layer_id = 99;
  const conflict = applyDeterministicPassRepairs(
    raw,
    [
      {
        scope: 'next_operation',
        code: 'invalid_visual_microplan',
        message: 'the final VisualMicroPlan step must be photoshop_get_preview',
      },
    ],
    { logical_layer_owners: [{ hypothesis_id: 'body', layer_id: 9 }] }
  );
  expect((conflict.repaired_pass.actions as any)[0].args.steps[0].args.layer_id).toBe(99);
  expect(
    classifyViolation({
      scope: 'next_operation',
      code: 'compact_actions_required',
      message: 'Missing actions',
    })
  ).toBe('CONTRACT_CORRECTION');
});
it('returns multiple exact contracts in one read-only call', async () => {
  const toolContract = vi.fn((name) => ({ tool_name: name, execution: 'not-executed' }));
  const definition = createGuardTools({ toolContract } as any).find(
    (d) => d.tool.name === 'photoshop_guard_capabilities'
  )!;
  const response = await definition.handler({
    tool_names: ['photoshop_rotate_layer', 'photoshop_move_layer'],
  });
  expect(JSON.parse((response.content[0] as any).text).contracts).toHaveLength(2);
  expect(toolContract).toHaveBeenCalledTimes(2);
});

async function nativeRebuild(clearFailure = false, targetIds = [9]) {
  const source = readFileSync(new URL('../uxp-plugin/main.js', import.meta.url), 'utf8');
  const helpers = source.slice(source.indexOf('async function selectVerifiedPaintLayerModal('),
    source.indexOf('async function selectLayerByNameMutation(')) + '\n' +
    source.slice(source.indexOf('async function abortFailedPaintBatch('),
      source.indexOf('async function selectStrokeMaskModal('));
  const historyHelpers = source.slice(source.indexOf('async function readNativeHistoryCursor('),
    source.indexOf('// Read actual layer IDs/parents'));
  const cancellationHelper = source.slice(source.indexOf('function assertModalNotCancelled('), source.indexOf('function selectPaintbrushToolDescriptor('));
  const block = helpers + '\n' + historyHelpers + '\n' + cancellationHelper + '\n' + source.slice(
    source.indexOf('async function paintRegions(params'),
    source.indexOf('function previewDocumentDescriptor')
  );
  const events: any[] = [];
  let historyIndex = 1;
  const doc: any = {
    id: 7,
    activeLayers: [{ id: 9 }],
    selection: {
      bounds: null,
      selectAll: async () => { events.push('select-all'); doc.selection.bounds = { left: 0, top: 0, right: 100, bottom: 100 }; },
      deselect: async () => { events.push('deselect'); doc.selection.bounds = null; },
    },
    pathItems: { add: async () => events.push('path-added') },
  };
  const batchPlay = async (descriptors: any[]) => {
    for (const descriptor of descriptors) {
      events.push(descriptor._obj);
      if (descriptor._obj === 'select' && typeof descriptor.id === 'number') doc.activeLayers = [{ id: descriptor.id }];
      if (descriptor._obj === 'set' && descriptor.to?._ref === 'path') doc.selection.bounds = { left: 1, top: 1, right: 2, bottom: 2 };
    }
    if (descriptors[0]._obj === 'get' && descriptors[0]._target?.[0]?._ref === 'historyState')
      return [{ count: historyIndex, itemIndex: historyIndex }];
    if (descriptors[0]._obj === 'get') return [{ name: 'component', layerKind: 1 }];
    if (clearFailure && descriptors[0]._obj === 'delete') return [{ _obj: 'error' }];
    return [{}];
  };
  const context: any = {
    app: { activeDocument: doc, documents: [doc] },
    action: { batchPlay },
    READ_BATCHPLAY_OPTIONS: {},
    core: {
      executeAsModal: async (fn: any) =>
        fn({
          hostControl: {
            suspendHistory: async () => 1,
            resumeHistory: async (_: any, commit: any) => { events.push(['history', commit]); if (commit) historyIndex++; },
          },
        }),
    },
    readSessionDescriptors: async () => ({
      documentCount: 1,
      documentDescriptor: { documentID: 7, width: 100, height: 100, resolution: 72 },
    }),
    numericValue: (v: any) => v,
    documentPixelDimension: (v: any) => v,
    historyStateDescriptor: () => ({ _obj: 'get', _target: [{ _ref: 'historyState' }] }),
    layerByIdDescriptor: (id: number) => ({ _obj: 'get', id }),
    validatePaintTargetDescriptor: () => {},
    bezierCriticalPoints: () => [],
    assertCanvasPoint: () => {},
    selectLayerByIdDescriptor: (id: number) => ({ _obj: 'select', id }),
    makeUxpRegionSubPath: () => ({}),
    paintTargetCompositing: () => ({ layer_id: 9 }),
    // The isolated paintRegions VM slice calls the shared brush-restoration
    // helper even when this region-only fixture has no brush state to restore.
    restoreBatchBrushStyle: async () => {},
    documentInstanceWitness: (id: number) => ({ protocol: 'photoshop.uxp.document_instance_witness.v1', session_id: 'rebuild-fixture', token: 'rebuild-fixture:' + id }),
    Date,
    Number,
    Array,
  };
  vm.createContext(context);
  vm.runInContext(block + '\nthis.paint = paintRegions;', context);
  const run = () =>
    context.paint({
      document_id: 7,
      replace_contents: true,
      regions: targetIds.map((layerId) => ({
        layerId,
        color: { red: 1, green: 2, blue: 3 },
        opacity: 100,
        contours: [
          {
            points: [
              { x: 1, y: 1 },
              { x: 2, y: 1 },
              { x: 1, y: 2 },
            ],
          },
        ],
      })),
    });
  return { run, events };
}
it('native rebuild clears the exact pixel target before painting in one undo transaction', async () => {
  const { run, events } = await nativeRebuild();
  const receipt = await run();
  expect(receipt).toMatchObject({ ok: true, clear_completed: true, history_committed: true, history_steps: 1, region_count: 1, requested_region_count: 1 });
  expect(events.indexOf('select-all')).toBeLessThan(events.indexOf('delete'));
  expect(events.indexOf('delete')).toBeLessThan(events.indexOf('path-added'));
  expect(events).toContainEqual(['history', true]);
});
it('native clear failure rolls back and never proceeds to paint; multi-layer replacement is refused', async () => {
  const failed = await nativeRebuild(true);
  await expect(failed.run()).rejects.toThrow('clear_failed');
  expect(failed.events).toContainEqual(['history', false]);
  expect(failed.events).not.toContain('path-added');
  const mixed = await nativeRebuild(false, [9, 10]);
  await expect(mixed.run()).rejects.toThrow('one_pinned');
  expect(mixed.events).not.toContain('select-all');
});

it('reviews the union of old/new extents and rejects a crop hiding removed pixels', () => {
  const raw = {
    document_id: 7,
    construction: { model: model(), part_id: 'body', color: { red: 100, green: 70, blue: 50 } },
  };
  const context = {
    logical_layer_owners: [{ hypothesis_id: 'body', layer_id: 9 }],
    construction_bindings: [
      { owner_id: 'body', bounds: { left: 5, top: 10, right: 50, bottom: 55 } },
    ],
  };
  expect(expandConstructionPass(raw, context, () => null).pass.region_bounds).toEqual({
    left: 5,
    top: 10,
    right: 60,
    bottom: 60,
  });
  expect(() =>
    expandConstructionPass(
      { ...raw, region_bounds: { left: 20, top: 20, right: 60, bottom: 60 } },
      context,
      () => null
    )
  ).toThrow(/old and new/);
});
it('does not crash on malformed uncompiled action/plan containers or rebind one part to another model', () => {
  const context: any = { construction_policy: 'enforced' };
  expect(constructionExecutionIssue({ actions: [null] }, context)).toBeUndefined();
  expect(
    constructionExecutionIssue(
      {
        logical_layer: { hypothesis_id: 'body' },
        actions: [{ tool: 'photoshop_paint_regions' }],
        scene_ownership_plan: { units: 'bad', objects: 'bad' },
      },
      context
    )
  ).toBeUndefined();
  context.construction_bindings = [{ owner_id: 'body', model_id: 'other', revision: 1 }];
  expect(
    constructionExecutionIssue(
      { logical_layer: { hypothesis_id: 'body' }, construction: { part_id: 'body' } },
      context,
      normalizeConstructionModel(model())
    )?.code
  ).toBe('construction_owner_model_conflict');
});

it('requires current whole-brief assessment, independent of local success and saves', () => {
  const state: any = {
    construction_policy: 'enforced',
    original_brief: 'Arbitrary object in morning light',
    current_frame: { sha256: 'frame-1' },
    last_critique: { target_resolved: 'yes', primitive_footprint: 'none' },
  };
  establishedFoundation(state);
  expect(documentArtisticDebt(state)).toEqual(['whole_brief_review_required']);
  expect(artisticContinuation(state)).toContain('previous_observation.painting_completion');
  const review = {
    scope: 'whole-brief',
    summary: 'Visible proportions, background light and contact match the original task',
    criteria: Object.fromEntries(COMPLETION_CRITERIA.map((key) => [key, 'pass'])),
  };
  state.painting_completion = bindPaintingCompletion(review, state, 'frame-1');
  expect(documentArtisticDebt(state)).toContain('whole_brief_critic_review_required');
  state.chat_critic_review = {
    protocol: CHAT_CRITIC_PROTOCOL, validation: 'same-chat-role-review', independent: false, operation_id: 'visual-1',
    document_incarnation_id: state.document_incarnation_id,
    frame_sha256: 'frame-1',
    brief_sha256: createHash('sha256').update(state.original_brief).digest('hex'),
    criteria: Object.fromEntries(CHAT_CRITIC_CRITERIA.map(key => [key, 'pass'])),
    support_review_version: SUPPORT_CONTACT_WEIGHT_REVIEW_VERSION,
    correction_version: CRITIC_CORRECTION_VERSION,
    visual_relationship_review_version: VISUAL_RELATIONSHIP_REVIEW_VERSION,
    visual_relationships: [{ id:'fixture-no-relation', kind:'none', part_ids:['test-frame'],
      expected:'Contract-only synthetic image with no visible part-to-part relation.',
      visible:'No relationship is rendered in this synthetic contract fixture.', status:'not-applicable' }],
  };
  expect(documentArtisticDebt(state, { visual: false, tool: 'photoshop_save_document' })).toEqual(
    []
  );
  state.current_frame.sha256 = 'frame-2';
  expect(documentArtisticDebt(state)).toContain('whole_brief_review_required');
  state.current_frame.sha256 = 'frame-1';
  state.original_brief += ' plus a curtain';
  expect(documentArtisticDebt(state)).toContain('whole_brief_review_required');
  state.scene_foundation.brief_sha256 = createHash('sha256').update(state.original_brief).digest('hex');
  state.painting_completion = bindPaintingCompletion(
    { ...review, criteria: { ...review.criteria, light_material: 'fail' } },
    state,
    'frame-1'
  );
  expect(documentArtisticDebt(state)).toContain('whole_brief_criteria_unmet');
  expect(artisticContinuation(state)).toContain('light_material');
  expect(() => bindPaintingCompletion({ scope: 'whole-brief' }, state, 'frame-1')).toThrow(
    'six public criteria'
  );
  expect(() => bindPaintingCompletion(review, {}, 'frame-1')).toThrow('original_brief');
});

it('publishes a fail-closed whole-brief completion decision across saves, false finish, recovery and Stop', () => {
  const state: any = {
    process_dir: 'processes/castle-process/study',
    construction_policy: 'enforced',
    original_brief: 'A detailed castle in fog with coherent lighting and independently editable roofs',
    current_frame: { sha256: 'frame-1', accepted: true },
    last_critique: { target_resolved: 'yes' },
    workflow_lifecycle: { status: 'stopped', reason: 'close_only_finalization' },
  };
  establishedFoundation(state);
  const unfinished = wholeBriefCompletionContract(state, 'ready');
  expect(unfinished).toMatchObject({
    protocol: 'paintpilot.whole-brief-completion.v1',
    status: 'incomplete', completion_allowed: false,
    reasons: expect.arrayContaining(['whole_brief_review_required']),
  });
  expect(unfinished.host_turn_policy).toContain('Do not report');

  state.painting_completion = bindPaintingCompletion({
    scope: 'whole-brief', summary: 'Whole scene inspected against the original request',
    criteria: Object.fromEntries(COMPLETION_CRITERIA.map(key => [key, 'pass'])),
  }, state, 'frame-1');
  expect(wholeBriefCompletionContract(state, 'ready')).toMatchObject({
    status: 'incomplete', completion_allowed: false,
    reasons: expect.arrayContaining(['whole_brief_critic_review_required']),
    evidence: { critic_role_approved: false, critic_independent: false },
  });
  state.chat_critic_review = {
    protocol: CHAT_CRITIC_PROTOCOL, validation: 'same-chat-role-review', independent: false, operation_id: 'visual-1',
    document_incarnation_id: state.document_incarnation_id,
    frame_sha256: 'frame-1',
    brief_sha256: createHash('sha256').update(state.original_brief).digest('hex'),
    criteria: Object.fromEntries(CHAT_CRITIC_CRITERIA.map(key => [key, 'pass'])),
    support_review_version: SUPPORT_CONTACT_WEIGHT_REVIEW_VERSION,
    correction_version: CRITIC_CORRECTION_VERSION,
    visual_relationship_review_version: VISUAL_RELATIONSHIP_REVIEW_VERSION,
    visual_relationships: [{ id:'fixture-no-relation', kind:'none', part_ids:['test-frame'],
      expected:'Contract-only synthetic image with no visible part-to-part relation.',
      visible:'No relationship is rendered in this synthetic contract fixture.', status:'not-applicable' }],
  };
  expect(wholeBriefCompletionContract(state, 'ready')).toMatchObject({
    status: 'completed', completion_allowed: true, reasons: [],
  });
  // A save/technical closure is not a second artistic acceptance.
  state.workflow_lifecycle.reason = 'close_only_save';
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(true);
  state.current_frame.sha256 = 'frame-2';
  expect(wholeBriefCompletionContract(state, 'ready')).toMatchObject({
    status: 'incomplete', completion_allowed: false,
    reasons: expect.arrayContaining(['whole_brief_review_required']),
  });
  state.current_frame.sha256 = 'frame-1';
  state.chat_critic_review.frame_sha256 = 'stale-frame';
  expect(wholeBriefCompletionContract(state, 'ready').reasons).toContain('whole_brief_critic_review_required');
  state.chat_critic_review.frame_sha256 = 'frame-1';
  state.chat_critic_review.criteria.form_proportions = 'unknown';
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(false);
  state.chat_critic_review.criteria.form_proportions = 'pass';
  state.document_incarnation_id = 'host:new';
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(false);
  state.chat_critic_review.document_incarnation_id = 'host:new';
  state.scene_foundation.document_incarnation_id = 'host:new';
  // Same bytes and brief do not transfer the old Painter's completion to
  // another document incarnation, even after the new Critic approves it.
  expect(wholeBriefCompletionContract(state, 'ready')).toMatchObject({
    completion_allowed: false, reasons: expect.arrayContaining(['whole_brief_review_required']),
  });
  state.painting_completion.document_incarnation_id = undefined;
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(false);
  state.painting_completion = bindPaintingCompletion({
    scope: 'whole-brief', summary: 'Reassessed the exact current document against the original brief.',
    criteria: Object.fromEntries(COMPLETION_CRITERIA.map(key => [key, 'pass'])),
  }, state, 'frame-1');
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(true);
  // The durable store records a witness object, not a boolean flag.
  state.document_instance = { identity_pending: { witness: { token: 'pending-host' },
    reason: 'host_session_changed', observed_at: '2026-12-03T00:00:00Z' } };
  expect(wholeBriefCompletionContract(state, 'ready')).toMatchObject({
    status: 'blocked', completion_allowed: false, reasons: ['document_identity_unverified'],
    next_required_action: expect.stringContaining('photoshop_guard_resume'),
  });
  expect(wholeBriefCompletionContract(state, 'reconcile uncertain operation op-7')).toMatchObject({
    status: 'blocked', completion_allowed: false, next_required_action: 'reconcile uncertain operation op-7',
  });
  delete state.document_instance.identity_pending;
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(true);
  state.painting_completion.criteria.form_proportions = 'unknown';
  expect(wholeBriefCompletionContract(state, 'ready').reasons).toContain('whole_brief_criteria_unmet');
  state.painting_completion.criteria.form_proportions = 'pass';
  expect(wholeBriefCompletionContract(state, 'reconcile uncertain operation op-7')).toMatchObject({
    status: 'blocked', completion_allowed: false,
    reasons: expect.arrayContaining(['guard_action_pending']),
    next_required_action: 'reconcile uncertain operation op-7',
  });
  // A user-authorized Stop is not evidence of completion; the host may honor
  // Stop without presenting an unfinished painting as finished.
  state.workflow_lifecycle.reason = 'user_stop';
  state.painting_completion = undefined;
  expect(wholeBriefCompletionContract(state, 'ready').completion_allowed).toBe(false);
});

it.each(['simple_graphic', 'nontrivial_painting'])('retains brief-specific focal correction through the actual current-frame review in %s', profile => {
  const folder = mkdtempSync(path.join(tmpdir(), 'focal-finish-'));
  try {
    const file = path.join(folder, 'facade.jpg');
    const correction = 'Deepen the upper reveals of both windows so the viewer sees the frames recessed into the wall.';
    // A common flat facade, not two style-dependent image fixtures.
    const pixels = Buffer.alloc(32 * 32 * 4, 255);
    for (let y = 5; y < 27; y++) for (let x = 4; x < 28; x++) {
      const i = (y * 32 + x) * 4;
      const window = y >= 10 && y < 19 && ((x >= 8 && x < 13) || (x >= 19 && x < 24));
      pixels.set(window ? [65, 83, 98, 255] : [218, 187, 140, 255], i);
    }
    writeFileSync(file, jpeg.encode({ width: 32, height: 32, data: pixels }).data);
    const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
    for (const watercolor of [false, true]) {
      let state: any = { painting_profile: profile, construction_policy: 'enforced',
        process_dir: 'processes/facade-process/study', original_brief: watercolor ? 'Architectural watercolor with readable window depth' : 'Concise flat facade poster',
        current_frame: { operation_id: 'facade-1', sha256: sha, accepted: true }, last_critique: { target_resolved: 'yes' } };
      establishedFoundation(state);
      let source: any = { id: 'facade-1', sequence: 1, phase: 'completed', visual: true, args: { document_id: 7 },
        verdict: { disposition: 'accept' }, preview: { sha256: sha, materialized_path: file } };
      const store: any = Object.create(SessionStore.prototype);
      store.assertDocumentIdentityVerified = vi.fn();
      store.paintingState = () => ({ documents: { 7: state } });
      store.read = () => source;
      store.visualDeliveryDebt = () => undefined;
      store.currentDocumentRecords = () => [source];
      store.activeJobs = () => [];
      store.sceneOwnershipPlan = () => undefined;
      store.currentDocumentIncarnationId = () => state.document_incarnation_id;
      store.records = () => [source];
      store.editableScopeRequest = () => ({ request_id: 'scope-' + source.id, operation_id: source.id,
        frame_sha256: source.preview.sha256, scope: 'whole-scene', topology_signature: 'facade-owner',
        required: true, parts: [{ semantic_id: 'facade', owner_id: 'facade', layer_id: 9, editability: 'independent' }] });
      store.updatePaintingState = (_id: number, update: any) => { state = update(state); };
      store.documentNextRequiredAction = () => 'ready';
      store.constructionBindings = () => [];
      const assess = (fail: boolean) => {
        const request = chatCriticRequest(source, state, [source], true)!;
        const criteria = Object.fromEntries(COMPLETION_CRITERIA.map(key => [key, fail && key === 'brief_fidelity' ? 'fail' : 'pass']));
        store.explicitCurrentFrameReview({ review_operation_id: source.id, previous_visual_verdict: {
          painting_completion: { scope: 'whole-brief', summary: fail ? 'The facade reads but the windows have no recessed depth.' : 'The current facade fulfills the requested visible treatment.', criteria },
          critic_review: { request_id: request.request_id, reviewer: 'same-chat-role',
            criteria: Object.fromEntries(CHAT_CRITIC_CRITERIA.map(key => [key, criteria[key]])),
            findings: [{ criterion: 'contact_and_protection', visible: 'The facade is grounded on the baseline.', next_change: 'Preserve the existing grounded silhouette.' },
              ...(fail ? [{ criterion: 'brief_fidelity', visible: 'The two window openings read as flat rectangles.', next_change: correction }] : [])],
            visual_relationships: [{ id: 'window-placement', kind: 'spatial', part_ids: ['facade', 'windows'], expected: 'Window openings lie within the facade silhouette.', visible: 'Both window shapes lie inside the facade.', status: 'pass' }] },
          editable_scope_review: { request_id: 'scope-' + source.id, parts: [{ semantic_id: 'facade', layer_id: 9, status: 'independent', visible: 'The facade occupies its own independently editable layer.' }], unmapped_parts: [] }
        } }, true);
      };
      assess(watercolor);
      const decision = store.wholeBriefCompletion(7);
      expect(decision.completion_allowed).toBe(!watercolor);
      if (!watercolor) continue;
      expect(decision.next_required_action).toContain('brief_fidelity');
      expect(decision.next_required_action).toContain(correction);
      const original = structuredClone(state);
      // Missing, unrelated, and stale Critic observations cannot supply the correction.
      for (const critic of [undefined, { ...original.chat_critic_review, frame_sha256: 'old-frame' },
        { ...original.chat_critic_review, brief_sha256: 'old-brief' },
        { ...original.chat_critic_review, document_incarnation_id: 'old-document' },
        { ...original.chat_critic_review, findings: [{ criterion: 'light_material', next_change: correction }] }]) {
        state = { ...original, chat_critic_review: critic };
        expect(artisticContinuation(state)).toContain('brief_fidelity');
        expect(artisticContinuation(state)).not.toContain(correction);
      }
      state = original;
      for (const action of ['reconcile uncertain operation op-7', 'poll active job', 'rollback required', 'User Stop: preserve current work']) {
        store.documentNextRequiredAction = () => action;
        expect(store.wholeBriefCompletion(7)).toMatchObject({ completion_allowed: false, next_required_action: action });
      }
      store.documentNextRequiredAction = () => 'ready';
      const repaired = path.join(folder, 'repaired.jpg');
      for (let x = 8; x < 24; x++) if (x < 13 || x >= 19) pixels.set([30, 40, 55, 255], (10 * 32 + x) * 4);
      writeFileSync(repaired, jpeg.encode({ width: 32, height: 32, data: pixels }).data);
      const repairedSha = createHash('sha256').update(readFileSync(repaired)).digest('hex');
      source = { ...source, id: 'facade-2', sequence: 2, preview: { sha256: repairedSha, materialized_path: repaired } };
      state = { ...state, current_frame: { operation_id: source.id, sha256: repairedSha, accepted: true } };
      expect(store.wholeBriefCompletion(7).completion_allowed).toBe(false);
      assess(false);
      expect(store.wholeBriefCompletion(7)).toMatchObject({ completion_allowed: true, status: 'completed' });
      expect(store.wholeBriefCompletion(7).next_required_action).not.toContain(correction);
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it('adds whole-brief assessment after save without repainting or overwriting the last verdict', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'final-review-'));
  try {
    const file = path.join(folder, 'frame.jpg');
    writeFileSync(file, 'exact retained pixels');
    const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
    let state: any = {
      construction_policy: 'enforced',
      original_brief: 'Custom compound in morning light',
      current_frame: { operation_id: 'visual-1', sha256: sha, accepted: true },
    };
    const source: any = {
      id: 'visual-1', sequence: 1, phase: 'completed', visual: true,
      args: { document_id: 7 },
      verdict: { disposition: 'accept' },
      preview: { sha256: sha, materialized_path: file },
    };
    establishedFoundation(state);
    const store: any = Object.create(SessionStore.prototype);
    store.assertDocumentIdentityVerified = vi.fn();
    store.paintingState = () => ({ documents: { 7: state } });
    store.read = () => source;
    store.visualDeliveryDebt = () => undefined;
    store.currentDocumentRecords = () => [source];
    store.activeJobs = () => [];
    store.validateChatCritic = () => undefined;
    store.validateEditableScope = () => undefined;
    store.updatePaintingState = (_id: number, update: any) => {
      state = update(state);
    };
    const input = {
      previous_visual_verdict: {
        painting_completion: {
          scope: 'whole-brief',
          summary: 'Current delivered scene satisfies each original required criterion',
          criteria: Object.fromEntries(COMPLETION_CRITERIA.map((key) => [key, 'pass'])),
        },
      },
    };
    const save = { visual: false, args: { document_id: 7 } };
    store.finalWholeBriefReview(input, save, false);
    expect(state.painting_completion).toBeUndefined();
    store.finalWholeBriefReview(input, save, true);
    expect(documentArtisticDebt(state)).toContain('whole_brief_critic_review_required');
    // The technical save and the Painter assessment cannot replace a second exact-frame Critic review.
    state.chat_critic_review = {
      protocol: CHAT_CRITIC_PROTOCOL, validation: 'same-chat-role-review', independent: false, operation_id: 'visual-1',
      document_incarnation_id: state.document_incarnation_id,
      frame_sha256: sha,
      brief_sha256: createHash('sha256').update(state.original_brief).digest('hex'),
      criteria: Object.fromEntries(CHAT_CRITIC_CRITERIA.map(key => [key, 'pass'])),
      support_review_version: SUPPORT_CONTACT_WEIGHT_REVIEW_VERSION,
      correction_version: CRITIC_CORRECTION_VERSION,
      visual_relationship_review_version: VISUAL_RELATIONSHIP_REVIEW_VERSION,
      visual_relationships: [{ id:'fixture-no-relation', kind:'none', part_ids:['test-frame'],
        expected:'Contract-only synthetic image with no visible part-to-part relation.',
        visible:'No relationship is rendered in this synthetic contract fixture.', status:'not-applicable' }],
    };
    expect(documentArtisticDebt(state)).toEqual([]);
    expect(source.verdict).toEqual({ disposition: 'accept' });
    writeFileSync(file, 'different pixels');
    expect(() => store.finalWholeBriefReview(input, save, true)).toThrow('exact retained');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('enforces fresh runs after blank-document bootstrap but preserves existing painted/imported frames', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'fresh-construction-policy-'));
  try {
    const store: any = new SessionStore(path.join(folder, 'controller'), {
      visualBarrierDirectory: path.join(folder, 'barriers'), workspaceRoot: folder });
    for (const [id, tool, frame] of [[1, 'photoshop_create_document', 'bootstrap'],
      [2, 'photoshop_create_document', 'painted-frame'], [3, 'photoshop_open_image', 'bootstrap']] as const) {
      store.updatePaintingState(id, (current: any) => ({ ...current,
        document_instance: { bootstrap_tool: tool, bootstrap_operation_id: 'bootstrap' },
        current_frame: { operation_id: frame, sha256: 'existing-pixels' } }));
      store.setArtRunState({ document_id: id, process_dir: `processes/policy-process/study-${id}`,
        painting_profile: 'nontrivial_painting', original_brief: 'Arbitrary compound object with editable parts' });
    }
    const state = store.paintingState().documents;
    expect(state[1].construction_policy).toBe('enforced');
    expect(state[2].construction_policy).toBeUndefined();
    expect(state[3].construction_policy).toBeUndefined();
    expect(state[2].current_frame.sha256).toBe('existing-pixels');
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
