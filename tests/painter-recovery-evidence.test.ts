import abandonedRecords from './fixtures/identity-recovery-abandoned-records.json';
import liveOwnerCase from './fixtures/identity-recovery-live-layers.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import { EmbeddedGuardRuntime } from '../src/core/guard/runtime.js';
import { UXP_BRIDGE_REVISION } from '../src/core/guard/protocol-version.js';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { createGuardTools } from '../src/tools/guard-tools.js';
import { compileGuardCycle } from '../src/core/guard/cycle-compiler.js';

const directories: string[] = [];
afterEach(() => { vi.restoreAllMocks(); directories.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); });
const witness = (session: string, token = 1) => ({ protocol: 'photoshop.uxp.document_instance_witness.v1', session_id: session, token: `${session}:${token}` });

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'painter-recovery-'));
  directories.push(dir);
  const data = Buffer.alloc(16 * 16 * 4, 180);
  for (let offset = 3; offset < data.length; offset += 4) data[offset] = 255;
  const bytes = jpeg.encode({ data, width: 16, height: 16 }, 80).data;
  const file = path.join(dir, 'current.jpg');
  writeFileSync(file, bytes);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const registry = new ToolRegistry();
  let activeWitness = witness('original');
  let previewBytes: Buffer = bytes;
  let layerIds = [9];
  let preparedLayerBody: any;
  let bootstrapHistory: Record<string, unknown> = { totalStates: 2, currentIndex: 1, currentState: 'New',
    states: [{ name: 'Untitled-1', snapshot: true }, { name: 'New', snapshot: false }] };
  const preview = vi.fn(async () => ({ content: [{ type: 'image' as const, data: previewBytes.toString('base64'), mimeType: 'image/jpeg' }] }));
  registry.register('photoshop_get_preview', { tool: { name: 'photoshop_get_preview', inputSchema: { type: 'object' } }, handler: preview });
  registry.register('photoshop_get_layers', { tool: { name: 'photoshop_get_layers', inputSchema: { type: 'object' } },
    handler: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true,
      details: preparedLayerBody ?? { layers: layerIds.map(id => ({ id, name: 'Background' })), context: {
        document: { id: 42 }, activeLayer: { isBackground: true },
      } } }) }] }) });
  registry.register('photoshop_get_history', { tool: { name: 'photoshop_get_history', inputSchema: { type: 'object' } },
    handler: async () => ({ content: [{ type: 'text', text: `History States:\n${JSON.stringify(bootstrapHistory)}` }] }) });
  const runtime = new EmbeddedGuardRuntime(registry, {
    workspaceRoot: dir, runtimeDirectory: path.join(dir, 'controller'), previewBarrierDirectory: path.join(dir, 'barriers'), executionLeaseFile: path.join(dir, 'execution.lock'),
    uxpReadinessProbe: async () => ({ ready: true, revision_match: true, plugin_connected: true, active_document: { id: 42 }, bridge_revision: UXP_BRIDGE_REVISION } as any),
    uxpStateProbe: async () => ({ ok: true, data: { document: { id: 42, name: 'Untitled-1', width: 16, height: 16, instanceWitness: activeWitness } } }),
  });
  runtime.store.observeDocumentInstance(42, activeWitness);
  runtime.store.updatePaintingState(42, current => ({ ...current, process_dir: 'processes/test-process/run-01',
    current_frame: { operation_id: 'frame', path: file, sha256: sha, at: '2026-01-01T00:00:00.000Z' },
    art_director: { directive_id: 'director', style_contract: { edge_policy: 'selective' }, prompt_conflict_preflight: { chosen_rendering_strategy: 'mass and contact' }, strategy_validation_after_microplans: 2, strategy_validation: { status: 'pending' }, assessment: { next_priority: 'road form' } },
  }));
  vi.spyOn(runtime.store, 'semanticLayerOwners').mockReturnValue([{ layer_id: 9, hypothesis_id: 'road' }] as any);
  return { runtime, registry, preview, sha, file, restart: () => { activeWitness = witness('restarted'); }, replace: () => { activeWitness = witness('original', 2); },
    changePreview: () => { previewBytes = Buffer.from('different'); }, loseOwner: () => { layerIds = [10]; },
    setHistory: (history: Record<string, unknown>) => { bootstrapHistory = history; },
    prepareEmptyLayer: () => {
      runtime.store.updatePaintingState(42, current => ({ ...current, current_frame: null, accepted_frame: null,
        confirmed_goal_frame: null, document_instance: { ...current.document_instance, bootstrap_operation_id: 'bootstrap' } }));
      vi.spyOn(runtime.store, 'semanticLayerOwners').mockReturnValue([]);
      runtime.store.write({ id: 'bootstrap', sequence: 1, created_at: new Date().toISOString(), tool: 'photoshop_create_document',
        args: {}, phase: 'completed', failed: false, dispatched: true,
        bootstrap_outcome: { document: { id: 42, name: 'Untitled-1', width: 16, height: 16 } } } as any);
      runtime.store.write({ id: 'created-sky', sequence: 2, created_at: new Date().toISOString(), tool: 'photoshop_create_layer',
        args: { document_id: 42, name: 'Sky' }, phase: 'completed', failed: false, dispatched: true, visual: false,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, document_target: { id: 42 },
          details: { layerId: 2, layerName: 'Sky', relativeToId: 1, history_steps: 1,
            history_evidence: 'uxp_modal_native_history_cursor',
            context: { activeLayer: { isBackground: false, bounds: { left: 0, top: 0, right: 0, bottom: 0 } } } } }) }] } } as any);
      bootstrapHistory = { totalStates: 3, currentIndex: 2, currentState: 'New Layer',
        states: [{ name: 'Untitled-1', snapshot: true }, { name: 'New', snapshot: false }, { name: 'New Layer', snapshot: false }] };
      preparedLayerBody = { layers: [
        { id: 2, name: 'Sky', depth: 0, kind: 'LayerKind.NORMAL', isBackground: false, bounds: { left: 0, top: 0, right: 0, bottom: 0 } },
        { id: 1, name: 'Background', depth: 0, kind: 'LayerKind.NORMAL', isBackground: true },
      ], context: { document: { id: 42, name: 'Untitled-1', width: 16, height: 16 } } };
      return preparedLayerBody;
    },
    makePristine: () => {
      runtime.store.updatePaintingState(42, current => ({ ...current, current_frame: null, accepted_frame: null,
        confirmed_goal_frame: null, logical_layer_owners: [] }));
      vi.spyOn(runtime.store, 'semanticLayerOwners').mockReturnValue([]);
    },
  };
}

describe('public painter recovery and evidence (offline mocks only)', () => {
  it('does not abandon a missing source ID when the inventory belongs to a restarted host', async () => {
    const f = fixture();
    const store = f.runtime.store;
    store.observeDocumentInstance(1327, witness('original', 2));
    store.updatePaintingState(1327, current => ({ ...current, workflow_lifecycle: { status: 'active' } }));
    const record = { id: 'missing-source-save', tool: 'photoshop_save_document', args: { document_id: 1327 },
      phase: 'uncertain', sequence: 3, created_at: '2026-10-15T14:28:58.000Z' };
    store.write(record);
    f.registry.register('photoshop_list_documents', { tool: { name: 'photoshop_list_documents', inputSchema: { type: 'object' } },
      handler: async () => ({ content: [{ type: 'text', text: JSON.stringify({ documents: [{ id: 42 }], count: 1 }) }] }) });
    const before = readFileSync(store.file(record.id), 'utf8');
    f.restart();
    await (f.runtime as any).autoAbandonMissingDocuments('test', undefined, 1327);
    expect(readFileSync(store.file(record.id), 'utf8')).toBe(before);
    expect(store.artRunState(1327)?.workflow_lifecycle?.status).toBe('active');
  });
  it.each(['restart', 'replace'] as const)('does not advertise a reused id as a ready document after %s', async change => {
    const f = fixture();
    const original = f.runtime.store.paintingState();
    f[change]();
    const status = await f.runtime.statusWithCapabilitySnapshots(42) as any;
    expect(status.paint_readiness).toMatchObject({ document: 'identity_unverified', can_submit_visual_pass: false,
      can_submit_brush_independent_visual_pass: false, can_submit_brush_dependent_visual_pass: false });
    expect(status.documents['42']).toMatchObject({ document_identity: { status: 'unverified' }, mutation_allowed: false });
    expect(status.capability_snapshots['42']).toMatchObject({ supported_semantic_methods: [],
      pinned_targets: { document_matches: false, layer_target_reason: 'document_identity_unverified' } });
    const handler = createGuardTools(f.runtime).find(t => t.tool.name === 'photoshop_guard_status')!.handler;
    const publicStatus = JSON.parse((await handler({ document_id: 42 })).content[0].text);
    expect(publicStatus).toMatchObject({ mutation_allowed: false, document: { document_identity: { status: 'unverified' } } });
    expect(f.runtime.store.paintingState()).toEqual(original);
    expect(f.preview).not.toHaveBeenCalled();
  });
  it('distinguishes real brush techniques after failed dabs without licensing repeated tapered strokes', async () => {
    const f = fixture();
    const store = f.runtime.store;
    const problem = 'fur-refine';
    f.registry.register('photoshop_paint_strokes', {
      tool: { name: 'photoshop_paint_strokes', description: 'Native stroke fixture', inputSchema: { type: 'object' } },
      handler: async () => { throw new Error('Unexpected dispatch in admission test'); },
    });
    const operation = (id: string, step: any) => ({ id, tool: 'photoshop_execute_visual_microplan',
      problem_id: problem, args: { document_id: 42, problem_id: problem, method_class: 'paint', steps: [step] } });
    const failed = (op: any, sequence: number) => ({ ...op, sequence, created_at: new Date(sequence * 1000).toISOString(),
      phase: 'completed', failed: false, visual: true, execution: 'completed',
      verdict: { target_resolved: 'no', verdict: 'neutral', disposition: 'correct',
        significance: { execution_effect: 'material', global: { mean_abs_rgb_delta: 0.02 } } } });
    const dabs = operation('failed-dabs', { tool: 'photoshop_paint_dabs', args: { layer_id: 9, dabs: [{ x: 2, y: 3 }] } });
    store.write(failed(dabs, 1));
    const ordinary = { size: 5, opacity: 72, flow: 85, color: {red:205,green:191,blue:169},
      points: [{x:2,y:3},{x:6,y:10}] };
    const strokes = (id: string, stroke: any) => operation(id, { tool: 'photoshop_paint_strokes', args: {layer_id:9, strokes:[stroke]} });
    const taper = strokes('taper', {...ordinary,dynamics:{size:[5,1],opacity:[72,28],steps:10}});
    const dynamic = (op: any) => (f.runtime as any).collectDynamicOperationViolations(op);
    expect(store.artisticRecoveryForProblem(42, problem, taper)).toMatchObject({
      exhausted_method_classes: ['paint'], exhausted_paint_techniques: ['dabs'],
    });
    expect(await dynamic(dabs)).toEqual(expect.arrayContaining([expect.objectContaining({code:'artistic_strategy_change_required'})]));
    expect(await dynamic(strokes('soft-curve',ordinary))).toEqual([]);
    for (const tool of ['PENCIL', 'SMUDGE', 'ERASER']) {
      const native = strokes(`native-${tool}`, { tool, points: ordinary.points });
      expect(await dynamic(native)).toEqual([]);
      const mixed = operation(`mixed-${tool}`, dabs.args.steps[0]);
      mixed.args.steps.push(native.args.steps[0]);
      expect(await dynamic(mixed)).toEqual(expect.arrayContaining([expect.objectContaining({code:'artistic_strategy_change_required'})]));
    }
    expect(await dynamic(taper)).toEqual([]);
    store.write(failed(taper, 2));
    const jitter = strokes('repeat-taper',{...ordinary,color:{red:2,green:3,blue:4},dynamics:{size:[8,2],opacity:[85,20],steps:8}});
    expect(await dynamic(jitter)).toEqual(expect.arrayContaining([expect.objectContaining({code:'artistic_strategy_change_required'})]));
    expect(await dynamic(strokes('soft-curve-2',ordinary))).toEqual([]);
    f.replace();
    expect(await dynamic(strokes('wrong-instance',ordinary))).toEqual(expect.arrayContaining([expect.objectContaining({code:'document_reincarnated'})]));
  });
  it.each([{ ok: false, error: 'uxp_bridge_unavailable' }, { ok: true, data: {} }])(
    'does not turn an unavailable identity observation into a document mismatch: %j', async probe => {
      const f = fixture(); f.restart();
      const before = f.runtime.store.paintingState();
      (f.runtime as any).uxpStateProbe = async () => probe;
      await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true }))
        .rejects.toThrow('document_identity_probe_unavailable');
      expect(f.runtime.store.paintingState()).toEqual(before);
      expect(f.preview).not.toHaveBeenCalled();
    });
  it('recovers after UXP reload with a proven created empty layer before the first frame, without pixel mutation', async () => {
    const f = fixture(); f.prepareEmptyLayer(); f.restart();
    const recovered = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', recovery_mode: 'empty_layer_setup' });
    expect(f.runtime.store.artRunState(42)?.document_instance.identity_pending).toBeUndefined();
    expect(f.runtime.store.compactPassContext(42).pending_created_layers).toMatchObject([{ layer_id: 2, source_operation_id: 'created-sky' }]);
    expect(f.preview).not.toHaveBeenCalled();
  });

  it.each(['pixels', 'history', 'unclaimed-layer', 'bootstrap-size', 'receipt', 'unconfirmed'] as const)
    ('keeps prepaint state quarantined on %s disagreement', async kind => {
      const f = fixture(); const layers = f.prepareEmptyLayer(); f.restart();
      if (kind === 'pixels') layers.layers[0].bounds.right = 4;
      if (kind === 'history') f.setHistory({ totalStates: 4, currentIndex: 3, currentState: 'Brush Tool',
        states: [{ name: 'Untitled-1', snapshot: true }, { name: 'New' }, { name: 'New Layer' }, { name: 'Brush Tool' }] });
      if (kind === 'unclaimed-layer') layers.layers[0].id = 3;
      if (kind === 'bootstrap-size') layers.context.document.width = 20;
      if (kind === 'receipt') f.runtime.store.write({ ...f.runtime.store.read('created-sky'), failed: true });
      if (kind === 'unconfirmed') {
        f.runtime.store.observeDocumentInstance(42, witness('restarted'));
        const response = await f.runtime.resumeWithRecovery({ document_id: 42 });
        expect(response).not.toHaveProperty('identity_recovery');
      } else await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true }))
        .rejects.toThrow('document_identity_saved_frame_unavailable');
      expect(f.runtime.store.artRunState(42)?.document_instance.identity_pending).toBeTruthy();
    });
  it('quarantines a connection epoch without destroying work, then rebinds only with user confirmation and fresh exact pixels/owners', async () => {
    const f = fixture(); f.restart();
    const problems = await (f.runtime as any).collectDynamicOperationViolations({ tool: 'photoshop_set_layer_opacity', args: { document_id: 42, opacity: 50 } });
    expect(problems[0].code).toBe('document_identity_unverified');
    expect(f.runtime.store.artRunState(42, undefined)?.art_director.directive_id).toBe('director');
    expect(f.runtime.store.artRunState(42, undefined)?.current_frame.sha256).toBe(f.sha);
    expect(f.runtime.resume(42)).toMatchObject({ resume_mode: 'identity_unverified', mutation_allowed: false });
    expect(() => f.runtime.store.setArtRunState({ document_id: 42, process_dir: 'processes/replacement-process/run-01' })).toThrow(/document_identity_unverified/);
    const recovered = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
    expect(f.runtime.store.currentDocumentIncarnationId(42)).toBe('original:1');
    expect(f.runtime.store.observeDocumentInstance(42, witness('restarted'))).toMatchObject({ status: 'match', host_witness: witness('original') });
    expect(f.preview).toHaveBeenCalledTimes(1);
  });

  it.each(['pixels', 'owners'] as const)('keeps state quarantined when fresh %s disagree', async kind => {
    const f = fixture(); f.restart();
    if (kind === 'pixels') f.changePreview(); else f.loseOwner();
    await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true })).rejects.toThrow(/document_identity_(frame|owner)_mismatch/);
    expect(f.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeTruthy();
    expect(f.runtime.store.artRunState(42, undefined)?.current_frame.sha256).toBe(f.sha);
  });

  it('recovers the frozen real cabin six-layer payload and five owners without changing durable bindings', async () => {
    const f = fixture(); f.restart();
    const body = structuredClone(liveOwnerCase.layer_result);
    // Only the document id is adapted to this isolated fixture; layer ids/envelope are frozen.
    body.details.context.document.id = 42;
    body.document_target.id = 42;
    vi.spyOn(f.runtime.store, 'semanticLayerOwners').mockReturnValue(liveOwnerCase.owners as any);
    vi.spyOn(f.registry, 'execute').mockImplementation(async name => name === 'photoshop_get_layers'
      ? { content: [{ type: 'text', text: JSON.stringify(body) }] } : f.preview());
    const recovered = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
    expect(f.runtime.store.semanticLayerOwners(42)).toEqual(liveOwnerCase.owners);
    expect(f.runtime.store.artRunState(42, undefined)?.current_frame.sha256).toBe(f.sha);
    expect(f.runtime.store.artRunState(42, undefined)?.art_director.directive_id).toBe('director');
  });

  it('still resets a proven same-session document replacement', async () => {
    const f = fixture(); f.replace();
    const problems = await (f.runtime as any).collectDynamicOperationViolations({ tool: 'photoshop_set_layer_opacity', args: { document_id: 42, opacity: 50 } });
    expect(problems[0].code).toBe('document_reincarnated');
    expect(f.runtime.store.artRunState(42, undefined)?.art_director).toBeUndefined();
  });

  it.each([
    { details: { layers: [{ id: '9' }], context: { document: { id: 42 } } } },
    { details: { layers: [{ id: 9 }], context: { document: { id: 43 } } } },
    { ok: false, details: { layers: [{ id: 9 }] } },
  ])('public owner mismatch identifies the unproven binding without accepting malformed/foreign evidence %#', async body => {
    const f = fixture(); f.restart();
    vi.spyOn(f.registry, 'execute').mockImplementation(async name => {
      if (name === 'photoshop_get_layers') return { content: [{ type: 'text', text: JSON.stringify(body) }] };
      return f.preview();
    });
    const result = await createGuardTools(f.runtime).find(t => t.tool.name === 'photoshop_guard_resume')!
      .handler({ document_id: 42, same_document_confirmed: true });
    const response = JSON.parse((result.content[0] as { text: string }).text);
    expect(response).toMatchObject({ code: 'document_identity_owner_mismatch', mutation_allowed: false,
      mutation_replay_permitted: false, owner_identity_comparison: { document_id: 42 } });
    expect(f.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeTruthy();
    expect(f.runtime.store.artRunState(42, undefined)?.current_frame.sha256).toBe(f.sha);
  });

  it.each(['simple_graphic', 'nontrivial_painting'])('registers grayscale evidence from the exact delivered frame without a Photoshop preview call in %s', async profile => {
    const f = fixture();
    f.runtime.store.updatePaintingState(42, current => ({ ...current, painting_profile: profile }));
    const result = await f.registry.execute('photoshop_analyze_value_structure', { document_id: 42 });
    const item = result.content.find(item => item.type === 'text');
    const body = JSON.parse(item?.type === 'text' ? item.text : '{}');
    expect(f.preview).not.toHaveBeenCalled();
    expect(body.source_preview_sha256).toBe(f.sha);
    expect(result.content.filter(item => item.type === 'image')).toHaveLength(2);
    expect(createHash('sha256').update(readFileSync(body.low_frequency_materialized_path)).digest('hex')).toBe(body.low_frequency_sha256);
    expect(f.runtime.store.artRunState(42, undefined)?.current_frame.sha256).toBe(f.sha);
    expect(body.evidence_operation_id).toMatch(/^value-evidence-/);
    expect(createHash('sha256').update(readFileSync(body.materialized_path)).digest('hex')).toBe(body.grayscale_sha256);
    expect(f.runtime.store.read(body.evidence_operation_id)).toMatchObject({ phase: 'completed', failed: false, report: expect.anything(), operation_ack: expect.anything() });
    expect(() => f.runtime.store.validateValueCheckEvidence(42, { ...body.director_evidence_fields, observed: true })).not.toThrow();
    expect(f.runtime.store.read(body.evidence_operation_id)?.result.content.every((item: any) => item.type === 'text')).toBe(true);
    const director = (f.runtime.resume(42).document as any).art_director;
    expect(director).toMatchObject({ style_contract: { edge_policy: 'selective' }, strategy_validation: { status: 'pending' }, strategy_validation_after_microplans: 2, assessment: { next_priority: 'road form' } });
    expect(director.prompt_conflict_preflight.chosen_rendering_strategy).toBe('mass and contact');
  });

  it('refuses analysis of an altered cached frame without registering fake evidence', async () => {
    const f = fixture(); writeFileSync(f.file, Buffer.from('changed'));
    await expect(f.registry.execute('photoshop_analyze_value_structure', { document_id: 42 })).rejects.toThrow(/current_frame_file_changed/);
    expect(f.runtime.store.records()).toHaveLength(0);
    expect(f.preview).not.toHaveBeenCalled();
  });

  it('cannot overwrite its source frame through materialize_path', async () => {
    const f = fixture();
    await expect(f.registry.execute('photoshop_analyze_value_structure', { document_id: 42, materialize_path: f.file })).rejects.toThrow(/source_overwrite_forbidden/);
    expect(createHash('sha256').update(readFileSync(f.file)).digest('hex')).toBe(f.sha);
    expect(f.runtime.store.records()).toHaveLength(0);
  });

  it('fetches exact Director continuation fields through the public tool without returning a large task inventory', async () => {
    const f = fixture();
    f.runtime.store.updatePaintingState(42, current => ({ ...current, art_director: { ...current.art_director,
      tasks: Array.from({ length: 100 }, (_, index) => ({ task_id: `t${index}`, summary: 'x'.repeat(1000) })),
    } }));
    const resume = createGuardTools(f.runtime).find(tool => tool.tool.name === 'photoshop_guard_resume')!;
    const result = await resume.handler({ document_id: 42, director_fields: ['style_contract', 'prompt_conflict_preflight', 'strategy_validation_after_microplans', 'strategy_validation', 'assessment'] });
    const text = result.content.find(item => item.type === 'text');
    const body = JSON.parse(text?.type === 'text' ? text.text : '{}');
    expect(body).toMatchObject({ ok: true, resume_mode: 'director_fields', art_director: { style_contract: { edge_policy: 'selective' } } });
    expect(body.art_director.tasks).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(4096);
  });

  it('advises on missing imaging preflight but rejects invalid native filter arguments before dispatch', async () => {
    const f = fixture();
    const blur = vi.fn(async () => ({ content: [] }));
    f.registry.register('photoshop_apply_gaussian_blur', { tool: { name: 'photoshop_apply_gaussian_blur', inputSchema: { type: 'object', properties: { radius: { type: 'number' }, layer_id: { type: 'integer' } }, required: ['radius', 'layer_id'] } }, handler: blur });
    f.registry.register('photoshop_select_rectangle', { tool: { name: 'photoshop_select_rectangle', inputSchema: { type: 'object' } }, handler: async () => ({ content: [] }) });
    const compiled = await compileGuardCycle({ next_pass: { request_key: 'unsafe-prepared-filter', document_id: 42,
      goal: 'Soften one existing owner after selecting its bounded region', stage: 'SHAPE', scale: 'global',
      actions: [{ id: 'selection', tool: 'photoshop_select_rectangle', args: {} },
        { id: 'filter', tool: 'photoshop_apply_gaussian_blur', method_id: 'gaussian-blur', args: { layer_id: 9, radius: 2 } }],
    } }, f.runtime.store, f.registry);
    expect(compiled.violations.some(item => item.code === 'imaging_preflight_required')).toBe(false);
    expect(compiled.normalizations).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'artistic_imaging_review_advisory' }),
    ]));
    const invalid = await compileGuardCycle({ next_pass: { request_key: 'invalid-native-filter', document_id: 42,
      goal: 'Reject a filter radius which Photoshop cannot execute', stage: 'SHAPE', scale: 'global',
      actions: [{ id: 'selection', tool: 'photoshop_select_rectangle', args: {} },
        { id: 'filter', tool: 'photoshop_apply_gaussian_blur', method_id: 'gaussian-blur',
          args: { layer_id: 9, radius: 'invalid-radius' } }],
    } }, f.runtime.store, f.registry);
    expect(invalid.violations).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'compact_action_schema_invalid',
        message: expect.stringMatching(/radius must be number/) }),
    ]));
    expect(blur).not.toHaveBeenCalled();
    expect(f.preview).not.toHaveBeenCalled();
  });
});

describe('identity recovery terminal journal regression', () => {
  it.each(['persisted-spec', 'legacy-source', 'wrong-source', 'changed-pixels'] as const)(
    'uses the actual reconciled capture, not the planned pass capture (%s)', async mode => {
      const f = fixture();
      const store = f.runtime.store;
      const original = { id: 'frame', tool: 'photoshop_execute_visual_microplan',
        args: { document_id: 42, steps: [{ tool: 'photoshop_get_preview', args: { max_dimension_px: 1600, quality: 8 } }] },
        preview_args: { max_dimension_px: 1600, quality: 8 },
        visual: true, phase: 'uncertain', failed: true, sequence: 1, created_at: '2026-01-01T00:00:00.000Z' };
      store.write(original);
      store.write({ id: 'recovery-state', tool: 'photoshop_get_state', args: { document_id: 42 },
        phase: 'completed', failed: false, sequence: 2, created_at: '2026-01-01T00:01:00.000Z',
        result: { content: [{ type: 'text', text: JSON.stringify({ document: { id: 42, instanceWitness: witness('original') } }) }] } });
      store.write({ id: 'recovery-preview', tool: 'photoshop_get_preview',
        args: { document_id: 42, max_dimension_px: 1400, quality: 8 }, phase: 'completed', failed: false,
        sequence: 3, created_at: '2026-01-01T00:02:00.000Z',
        preview: { document_id: 42, sha256: f.sha, materialized_path: f.file, width: 16, height: 16 } });
      store.bindRecoveryEvidence(original, store.read('recovery-state'), store.read('recovery-preview'), witness('original'));
      store.reconcile({ id: 'frame', state_id: 'recovery-state', preview_id: 'recovery-preview',
        outcome: 'partial', reason: 'Observed partial result without replaying the original mutation.' });
      const reconciled = store.read('frame');
      expect(reconciled.preview.capture_spec).toEqual({ max_dimension_px: 1400, quality: 8 });
      expect(reconciled.preview_args.max_dimension_px).toBe(1600);
      if (mode === 'legacy-source' || mode === 'wrong-source') {
        delete reconciled.preview.capture_spec;
        store.write(reconciled);
      }
      if (mode === 'wrong-source') {
        const source = store.read('recovery-preview');
        store.write({ ...source, args: { ...source.args, document_id: 99 } });
      }
      const before = store.read('frame');
      const acceptedBytes = Buffer.from('different earlier accepted frame');
      f.preview.mockImplementation(async (args?: any) => ({ content: [{ type: 'image' as const,
        mimeType: 'image/jpeg', data: (args?.max_dimension_px === 1400 && args?.quality === 8 && mode !== 'changed-pixels'
          ? readFileSync(f.file) : acceptedBytes).toString('base64') }] }));
      f.restart();
      if (mode === 'wrong-source') {
        await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true }))
          .rejects.toThrow('document_identity_capture_spec_unverified');
        expect(f.preview).not.toHaveBeenCalled();
      } else if (mode === 'changed-pixels') {
        await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true }))
          .rejects.toThrow('document_identity_frame_mismatch');
      } else {
        const result = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
        expect(result.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
      }
      if (mode !== 'wrong-source') expect(f.preview).toHaveBeenCalledWith({
        document_id: 42, include_image: true, max_dimension_px: 1400, quality: 8,
      });
      expect(store.read('frame')).toEqual(before);
      expect(store.read('frame').execution).toBe('partial');
      expect(!!store.artRunState(42)?.document_instance.identity_pending)
        .toBe(mode === 'wrong-source' || mode === 'changed-pixels');
    });
  it('recovers an explicitly confirmed untouched new document with no prior Guard frame or visual mutations', async () => {
    const f = fixture(); f.makePristine(); f.restart();
    const recovered: any = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', recovery_mode: 'pristine_bootstrap', frame_sha256: null });
    expect(f.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeUndefined();
    expect(f.runtime.store.artRunState(42, undefined)?.current_frame).toBeNull();
    expect(f.preview).not.toHaveBeenCalled();
  });
  it('allows a bounded recovery projection during explicit same-document confirmation for an established art run', async () => {
    const f = fixture(); f.restart();
    const recovered: any = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true, projection: 'recovery' });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
    expect(recovered.projection).toBe('recovery');
    expect(JSON.stringify(recovered).length).toBeLessThan(16000);
    expect(f.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeUndefined();
  });

  it('does not recover no-frame documents with edited history or prior Guard visual mutations', async () => {
    const edited = fixture(); edited.makePristine(); edited.restart();
    edited.setHistory({ totalStates: 3, currentIndex: 2, currentState: 'Paint Brush',
      states: [{ name: 'Untitled-1' }, { name: 'New' }, { name: 'Paint Brush' }] });
    await expect(edited.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true }))
      .rejects.toThrow('document_identity_saved_frame_unavailable');
    expect(edited.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeTruthy();
    const visual = fixture(); visual.makePristine(); visual.restart();
    vi.spyOn(visual.runtime.store, 'records').mockReturnValue([{ id: 'prior-dab', tool: 'photoshop_paint_dabs',
      args: { document_id: 42 }, phase: 'completed', visual: true, failed: false, sequence: 7 }] as any);
    await expect(visual.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true }))
      .rejects.toThrow('document_identity_saved_frame_unavailable');
    expect(visual.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeTruthy();
  });

  it('ignores the three actual abandoned legacy uncertain records without rewriting history', async () => {
    const f = fixture();
    for (const record of abandonedRecords) f.runtime.store.write(structuredClone(record));
    const before = abandonedRecords.map(record => readFileSync(f.runtime.store.file(record.id), 'utf8'));
    f.restart();
    await (f.runtime as any).collectDynamicOperationViolations({ tool: 'photoshop_set_layer_opacity', args: { document_id: 42, opacity: 50 } });
    const recovered = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
    expect(f.preview).toHaveBeenCalledTimes(1);
    expect(abandonedRecords.map(record => readFileSync(f.runtime.store.file(record.id), 'utf8'))).toEqual(before);
  });
  it('can verify same-document identity despite an unresolved selection timeout, while retaining the non-replayable operation barrier', async () => {
    const f = fixture(); f.restart();
    f.runtime.store.observeDocumentInstance(42, witness('restarted'));
    const record = { id: 'brush-timeout', tool: 'photoshop_select_brush_preset', args: { document_id: 42, name: 'Square Charcoal' },
      phase: 'uncertain', failed: true, sequence: 1, created_at: '2026-10-15T14:28:58.000Z' };
    f.runtime.store.write(record);
    const before = readFileSync(f.runtime.store.file(record.id), 'utf8');
    const recovered: any = await f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true });
    expect(recovered.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
    expect(f.runtime.store.artRunState(42)?.document_instance.identity_pending).toBeUndefined();
    expect(f.runtime.store.read(record.id)).toMatchObject({ phase: 'uncertain' });
    expect(readFileSync(f.runtime.store.file(record.id), 'utf8')).toBe(before);
    expect(recovered.uncertain).toContain(record.id);
    expect(f.preview).toHaveBeenCalledTimes(1);
    expect(f.preview).toHaveBeenCalledWith(expect.objectContaining({ document_id: 42, max_dimension_px: 16, include_image: true }));
  });
  it('rejects same-document identity recovery with an unresolved selection timeout when preserved pixels do not match', async () => {
    const f = fixture(); f.restart(); f.runtime.store.observeDocumentInstance(42, witness('restarted'));
    f.runtime.store.write({ id: 'brush-timeout', tool: 'photoshop_select_brush_preset', args: { document_id: 42 }, phase: 'uncertain', failed: true,
      sequence: 2, created_at: '2026-10-15T14:28:58.000Z' });
    f.changePreview();
    await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true })).rejects.toThrow('document_identity_frame_mismatch');
    expect(f.runtime.store.artRunState(42)?.document_instance.identity_pending).toBeTruthy();
    expect(f.runtime.store.read('brush-timeout')?.phase).toBe('uncertain');
  });
  it.each([undefined, { outcome: 'unknown' }])('keeps genuinely unresolved work quarantined while permitting independent document identity verification (%j)', async resolved => {
    const f = fixture(); f.restart();
    f.runtime.store.observeDocumentInstance(42, witness('restarted'));
    const record = { id: 'real-unresolved', tool: 'photoshop_set_layer_opacity', args: { document_id: 42, opacity: 50 },
      phase: 'uncertain', visual: true, failed: true, sequence: 1, created_at: '2026-10-09T07:00:00.000Z', ...(resolved ? { resolved } : {}) };
    f.runtime.store.write(record);
    const status: any = f.runtime.status();
    expect(status.uncertain).toContain('real-unresolved');
    expect(status.identity_recovery_blockers).toEqual([expect.objectContaining({ kind: 'operation', operation_id: 'real-unresolved', document_id: 42 })]);
    const resume = createGuardTools(f.runtime).find(tool => tool.tool.name === 'photoshop_guard_resume')!;
    const subset: any = await f.runtime.resumeWithRecovery({ document_id: 42, projection: 'recovery' });
    expect(subset).toMatchObject({ mutation_allowed: false, resume_mode: 'identity_unverified', identity_recovery_blockers: status.identity_recovery_blockers });
    expect(subset.next_public_call).toEqual({ tool: 'photoshop_guard_resume', args: { document_id: 42, same_document_confirmed: true } });
    const ownership: any = await f.runtime.resumeWithRecovery({ document_id: 42, projection: 'ownership', owner_id: 'road' });
    expect(ownership.next_public_call).toEqual(subset.next_public_call);
    expect(ownership.identity_recovery_blockers).toEqual(status.identity_recovery_blockers);
    expect(subset.document.next_required_action).toBe(subset.next_required_action);
    const response = await resume.handler({ document_id: 42, same_document_confirmed: true });
    const result: any = JSON.parse((response.content[0] as any).text);
    expect(result.identity_recovery).toMatchObject({ status: 'confirmed', frame_sha256: f.sha });
    expect(result.uncertain).toContain('real-unresolved');
    expect(f.preview).toHaveBeenCalledTimes(1);
    expect(f.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeUndefined();
  });
  it('retains the global active-job guard and names the job to poll before identity confirmation', async () => {
    const f = fixture(); f.restart(); f.runtime.store.observeDocumentInstance(42, witness('restarted'));
    vi.spyOn(f.runtime.store, 'activeJobs').mockReturnValue([{ job_id: 'job-live', operation_id: 'live-pass', document_id: 99,
      state: 'running', poll_command: 'photoshop_guard_job_poll(job_id="job-live")' }] as any);
    await expect(f.runtime.resumeWithRecovery({ document_id: 42, same_document_confirmed: true })).rejects.toMatchObject({
      code: 'document_identity_recovery_busy', identity_recovery_blockers: [expect.objectContaining({ kind: 'job', job_id: 'job-live', document_id: 99 })],
      next_public_call: { tool: 'photoshop_guard_job_poll', args: { job_id: 'job-live' } },
    });
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.runtime.store.artRunState(42, undefined)?.document_instance.identity_pending).toBeTruthy();
  });
  it.each([false, true])('accepts durable pre-dispatch proof only when there is no positive mutation evidence (%s)', positive => {
    const f = fixture();
    const record = { id: 'proof', phase: 'uncertain', tool: 'photoshop_execute_visual_microplan', args: { document_id: 42 }, execution: 'not-executed',
      result: { content: [{ type: 'text', text: JSON.stringify({ visual_mutation_started: positive }) }] } };
    expect(f.runtime.store.identityRecoveryBlockers([record], []).length).toBe(positive ? 1 : 0);
  });
});
