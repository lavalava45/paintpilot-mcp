import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionStore } from '../src/core/guard/session-store.js';
import { EmbeddedGuardRuntime } from '../src/core/guard/runtime.js';
import { UXP_BRIDGE_REVISION } from '../src/core/guard/protocol-version.js';
import { ToolRegistry } from '../src/core/tool-registry.js';

const roots: string[] = [];

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeStore() {
  const root = mkdtempSync(path.join(tmpdir(), 'manual-document-close-'));
  roots.push(root);
  return new SessionStore(path.join(root, 'controller'), {
    visualBarrierDirectory: path.join(root, 'barriers'),
    workspaceRoot: root,
  });
}

function witness(token: string) {
  return {
    protocol: 'photoshop.uxp.document_instance_witness.v1',
    session_id: 'uxp-test-session',
    token,
  };
}

function uncertainVisual(store: SessionStore, id: string, documentId: number) {
  const sequence = store.records().length + 1;
  store.write({
    id,
    tool: 'photoshop_delete_layer',
    args: { document_id: documentId, layer_id: 7 },
    summary: `Visual work for document ${documentId}`,
    purpose: 'Create an interrupted document-scoped workflow for close recovery coverage',
    hash: `${id}-hash`,
    sequence,
    created_at: '2026-10-03T00:00:00.000Z',
    phase: 'uncertain',
    visual: true,
    failed: true,
    execution: 'uncertain',
    dispatched: true,
    guard_ack_required: true,
    operation_receipt: {
      protocol: 'photoshop.guard.operation_receipt.v1',
      operation_id: id,
      token: `${id}-token`,
      issued_at: '2026-10-03T00:00:00.000Z',
      phase: 'uncertain',
      execution: 'uncertain',
    },
  });
  store.setVisualBarrier(documentId, {
    planId: id,
    operationId: id,
    operationSequence: sequence,
    requiresExternalPreview: true,
  });
  store.setWorkflowLifecycle(documentId, 'active', 'operation_dispatched', id);
}

function runtimeWithDocuments(documents: Array<{ id: number; name?: string }> = [], onList = () => {}, staleZero = false) {
  const root = mkdtempSync(path.join(tmpdir(), 'manual-document-close-runtime-'));
  roots.push(root);
  const registry = new ToolRegistry();
  registry.register('photoshop_list_documents', {
    tool: {
      name: 'photoshop_list_documents',
      description: 'test document list',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async () => { onList(); return ({
      content: [{
        type: 'text',
        text: JSON.stringify({ ok: true, count: documents.length, documents, active_document_id: documents[0]?.id ?? null }),
      }],
    }); },
  });
  const runtime = new EmbeddedGuardRuntime(registry, {
    runtimeDirectory: path.join(root, 'controller'),
    previewBarrierDirectory: path.join(root, 'barriers'),
    executionLeaseFile: path.join(root, 'execution.lock'),
    workspaceRoot: root,
    processVideoTraceEnabled: false,
    uxpReadinessProbe: async () => ({
      ready: true,
      transport: 'uxp',
      bridge_transport: 'long-poll',
      bridge_revision: UXP_BRIDGE_REVISION,
      expected_bridge_revision: UXP_BRIDGE_REVISION,
      revision_match: true,
      photoshop_version: '27.8',
      document_count: staleZero ? 0 : documents.length,
      active_document: staleZero ? null : documents[0] ?? null,
      plugin_connected: true,
      reason: null,
      checked_at: '2026-10-03T00:00:00.000Z',
      cache: { hit: false, age_ms: 0, ttl_ms: 2000 },
    }),
  });
  return runtime;
}

describe('manual Photoshop document close recovery', () => {
  it.each([true, false])('requires fresh native inventory even with cached zero (open=%s)', async open => {
    let reads = 0;
    const runtime = runtimeWithDocuments(open ? [{ id: 42 }] : [], () => { reads++; }, true);
    runtime.store.observeDocumentInstance(42, witness('doc42'));
    uncertainVisual(runtime.store, 'zero-poll-work', 42);
    runtime.store.updatePaintingState(42, current => ({ ...current, pending_rollback: {
      operation_id: 'zero-poll-work', required_undo_steps: 1,
    } }));
    const result = await (runtime as any).autoAbandonMissingDocuments('test_stale_zero');
    expect(reads).toBe(1);
    expect(result.length).toBe(open ? 0 : 1);
    expect(!!runtime.store.visualBarrier(42)).toBe(open);
    expect(!!runtime.store.artRunState(42).pending_rollback).toBe(open);
    expect(runtime.store.artRunState(42).workflow_lifecycle.status).toBe(open ? 'active' : 'stopped');
  });
  it.each([
    {ok:false,documents:[]},
    {ok:true,documents:[{}]},
    {ok:true,count:1,documents:[]},
    {ok:true,documents:[{id:43},{id:43}]},
    {ok:true,documents:[],active_document_id:42},
    {ok:true,documents:[],details:{documents:[{id:42}]}},
  ])('preserves rollback and barrier on ambiguous fresh inventory %j', async body => {
    const runtime=runtimeWithDocuments([],()=>{},true);
    runtime.store.observeDocumentInstance(42,witness('doc42'));
    uncertainVisual(runtime.store,'ambiguous-inventory',42);
    runtime.store.updatePaintingState(42,current=>({...current,pending_rollback:{operation_id:'ambiguous-inventory',required_undo_steps:1}}));
    vi.spyOn(runtime as any,'invoke').mockResolvedValue({content:[{type:'text',text:JSON.stringify(body)}]});
    const before=runtime.store.visualBarrier(42);
    expect(await (runtime as any).autoAbandonMissingDocuments('test_invalid_inventory')).toEqual([]);
    expect(runtime.store.visualBarrier(42)).toEqual(before);
    expect(runtime.store.artRunState(42).pending_rollback).toBeTruthy();
    expect(runtime.store.artRunState(42).workflow_lifecycle.status).toBe('active');
  });
  it('preserves obligations when the fresh list transport fails', async () => {
    const runtime=runtimeWithDocuments([],()=>{throw Error('temporary list disconnect');},true);
    runtime.store.observeDocumentInstance(42,witness('doc42'));
    uncertainVisual(runtime.store,'list-disconnect',42);
    runtime.store.updatePaintingState(42,current=>({...current,pending_rollback:{operation_id:'list-disconnect',required_undo_steps:1}}));
    const before=runtime.store.visualBarrier(42);
    expect(await (runtime as any).autoAbandonMissingDocuments('test_list_disconnect')).toEqual([]);
    expect(runtime.store.visualBarrier(42)).toEqual(before);
    expect(runtime.store.artRunState(42).pending_rollback.operation_id).toBe('list-disconnect');
  });
  it('recovers legitimate closure after a disconnect and an open-document observation', async () => {
    let reads = 0;
    const documents = [{ id: 42 }];
    const runtime = runtimeWithDocuments(documents, () => {
      if (++reads === 1) throw Error('temporary list disconnect');
    }, true);
    runtime.store.observeDocumentInstance(42, witness('doc42'));
    uncertainVisual(runtime.store, 'retry-list', 42);
    runtime.store.updatePaintingState(42, current => ({ ...current, pending_rollback: {
      operation_id: 'retry-list', required_undo_steps: 1,
    } }));
    const barrier = runtime.store.visualBarrier(42);
    const original = runtime.store.read('retry-list');
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await (runtime as any).autoAbandonMissingDocuments('test_retry_list')).toEqual([]);
      expect(runtime.store.visualBarrier(42)).toEqual(barrier);
      expect(runtime.store.artRunState(42).pending_rollback?.operation_id).toBe('retry-list');
      expect(runtime.store.read('retry-list')).toEqual(original);
    }
    documents.splice(0);
    expect(await (runtime as any).autoAbandonMissingDocuments('test_retry_list')).toHaveLength(1);
    expect(reads).toBe(3);
    expect(runtime.store.visualBarrier(42)).toBeFalsy();
    expect(runtime.store.artRunState(42).pending_rollback).toBeFalsy();
    expect(runtime.store.artRunState(42).workflow_lifecycle.status).toBe('stopped');
  });
  it('does not apply an absence read to a lifecycle changed during the list', async () => {
    const runtime=runtimeWithDocuments([],()=>{
      runtime.store.setWorkflowLifecycle(42,'active','new workflow lifecycle','old-lifecycle-work');
    },true);
    runtime.store.observeDocumentInstance(42,witness('doc42'));
    uncertainVisual(runtime.store,'old-lifecycle-work',42);
    expect(await (runtime as any).autoAbandonMissingDocuments('test_lifecycle_race')).toEqual([]);
    expect(runtime.store.visualBarrier(42)?.operationId).toBe('old-lifecycle-work');
    expect(runtime.store.artRunState(42).workflow_lifecycle.reason).toBe('new workflow lifecycle');
  });
  it('preserves a new same-incarnation obligation registered during the inventory read', async () => {
    const runtime=runtimeWithDocuments([],()=>{
      runtime.store.updatePaintingState(42,current=>({...current,pending_rollback:{operation_id:'old-work',required_undo_steps:2}}));
    },true);
    runtime.store.observeDocumentInstance(42,witness('doc42'));
    uncertainVisual(runtime.store,'old-work',42);
    expect(await (runtime as any).autoAbandonMissingDocuments('test_new_rollback')).toEqual([]);
    expect(runtime.store.visualBarrier(42)?.operationId).toBe('old-work');
    expect(runtime.store.artRunState(42).pending_rollback.required_undo_steps).toBe(2);
  });
  it('recovers a confirmed closed document in one public call with one internally closed evidence read', async () => {
    let reads = 0;
    const runtime = runtimeWithDocuments([{ id: 43 }], () => { reads++; });
    uncertainVisual(runtime.store, 'closed42-explicit', 42);
    uncertainVisual(runtime.store, 'still-open43-explicit', 43);

    const result = await runtime.reconcile({
      id: 'closed42-explicit', outcome: 'abandoned', document_closed_confirmed: true,
      reason: 'The user confirmed closing the interrupted target document.',
    });
    expect(reads).toBe(1);
    expect(result).toMatchObject({ recovery: 'abandoned', evidence_collected_internally: true });
    const status = runtime.store.statusCompact();
    expect(status.uncertain).not.toContain('closed42-explicit');
    expect(status.pending_reports).not.toContain('closed42-explicit');
    expect(status.uncertain).toContain('still-open43-explicit');
    const evidence = runtime.store.records().find(record => record.tool === 'photoshop_list_documents');
    expect(evidence.report).toBeTruthy();
    expect(evidence.operation_ack).toBeTruthy();
    expect(status.pending_reports).not.toContain(evidence.id);
    expect(runtime.store.read('closed42-explicit').execution).toBe('uncertain');
    expect(runtime.store.read('closed42-explicit').resolved.outcome).toBe('abandoned');
  });

  it('rejects abandonment when the confirmed target is still open without creating read closure debt', async () => {
    let reads = 0;
    const runtime = runtimeWithDocuments([{ id: 42 }], () => { reads++; });
    uncertainVisual(runtime.store, 'actually-open42', 42);
    await expect(runtime.reconcile({
      id: 'actually-open42', outcome: 'abandoned', document_closed_confirmed: true,
      reason: 'The user said the target was closed; verify current evidence.',
    })).rejects.toThrow(/still open/);
    expect(reads).toBe(1);
    expect(runtime.store.statusCompact().uncertain).toContain('actually-open42');
    const evidence = runtime.store.records().find(record => record.tool === 'photoshop_list_documents');
    expect(runtime.store.statusCompact().pending_reports).not.toContain(evidence.id);
  });

  it('does not collect abandonment evidence without explicit closure confirmation', async () => {
    let reads = 0;
    const runtime = runtimeWithDocuments([], () => { reads++; });
    uncertainVisual(runtime.store, 'unconfirmed42', 42);
    await expect(runtime.reconcile({
      id: 'unconfirmed42', outcome: 'abandoned', reason: 'The target may have been closed.',
    })).rejects.toThrow(/document_closed_confirmed/);
    expect(reads).toBe(0);
    expect(runtime.store.statusCompact().uncertain).toContain('unconfirmed42');
  });

  it('closes an already executed operation with pending review when its document was confirmed closed', async () => {
    const runtime = runtimeWithDocuments([]);
    uncertainVisual(runtime.store, 'executed42-awaiting-review', 42);
    const record = runtime.store.read('executed42-awaiting-review');
    runtime.store.write({ ...record, phase: 'completed', execution: 'completed', failed: false });
    const result = await runtime.reconcile({
      id: record.id, outcome: 'abandoned', document_closed_confirmed: true,
      reason: 'The user closed the executed document before the final frame review.',
    });
    expect(result.recovery).toBe('abandoned');
    expect(runtime.store.statusCompact().pending_visual_verdicts).not.toContain(record.id);
    expect(runtime.store.read(record.id).execution).toBe('completed');
  });

  it('abandons only the closed document and clears its blocking Guard debt', () => {
    const store = makeStore();
    store.observeDocumentInstance(42, witness('doc-42'));
    store.observeDocumentInstance(43, witness('doc-43'));
    uncertainVisual(store, 'doc42-uncertain', 42);
    uncertainVisual(store, 'doc43-uncertain', 43);

    const result = store.abandonClosedDocument(42, {
      evidence_mode: 'uxp_document_close_notification',
      source: 'photoshop_uxp_notification',
      observed_at: '2026-10-03T00:00:00.000Z',
      document_instance_witness: witness('doc-42'),
    });

    expect(result).toMatchObject({
      abandoned: true,
      document_id: 42,
      abandoned_operations: ['doc42-uncertain'],
      workflow_stopped: true,
    });
    const compact = store.statusCompact();
    expect(compact.uncertain).not.toContain('doc42-uncertain');
    expect(compact.pending_reports).not.toContain('doc42-uncertain');
    expect(compact.pending_visual_verdicts).not.toContain('doc42-uncertain');
    expect(compact.active_jobs).toEqual([]);
    expect(compact.documents['42']?.next_required_action).toBe('ready');
    expect(compact.documents['42']?.workflow_lifecycle).toMatchObject({
      status: 'stopped',
      reason: 'abandoned_document_absent',
    });

    expect(compact.uncertain).toContain('doc43-uncertain');
    expect(compact.pending_reports).toContain('doc43-uncertain');
    expect(compact.pending_visual_verdicts).toContain('doc43-uncertain');
  });

  it('ignores a stale close event from an older document incarnation', () => {
    const store = makeStore();
    store.observeDocumentInstance(42, witness('current-doc-42'));
    uncertainVisual(store, 'current-doc42-uncertain', 42);

    const result = store.abandonClosedDocument(42, {
      evidence_mode: 'uxp_document_close_notification',
      source: 'photoshop_uxp_notification',
      document_instance_witness: witness('old-doc-42'),
    });

    expect(result).toMatchObject({
      abandoned: false,
      reason: 'stale_document_close_event',
      document_id: 42,
    });
    expect(store.statusCompact().uncertain).toContain('current-doc42-uncertain');
  });

  it.each(['current', 'old', 'missing'])('authenticates close after confirmed reconnect: %s', kind => {
    const store = makeStore();
    const a = witness('original:42');
    const b = { ...witness('reconnected:42'), session_id: 'reconnected' };
    store.observeDocumentInstance(42, a);
    uncertainVisual(store, 'reconnected-work', 42);
    store.updatePaintingState(42, current => ({ ...current, current_frame: { sha256: 'frame' },
      pending_rollback: { operation_id: 'reconnected-work', required_undo_steps: 1 } }));
    store.observeDocumentInstance(42, b);
    store.confirmDocumentSession(42, b, 'frame');
    const result = store.abandonClosedDocument(42, { evidence_mode: 'uxp_document_close_notification',
      ...(kind === 'missing' ? {} : { document_instance_witness: kind === 'current' ? b : a }) });
    expect(result.abandoned).toBe(kind === 'current');
    expect(!!store.visualBarrier(42)).toBe(kind !== 'current');
    expect(!!store.artRunState(42).pending_rollback).toBe(kind !== 'current');
    expect(store.read('reconnected-work').resolved?.outcome).toBe(kind === 'current' ? 'abandoned' : undefined);
  });

  it.each(['success', 'error'])('preserves abandonment when an in-flight native call returns %s', async outcome => {
    const store = makeStore();
    store.observeDocumentInstance(42, witness('closed'));
    uncertainVisual(store, 'in-flight', 42);
    const original = store.read('in-flight');
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const result = wait.then(() => outcome === 'success'
      ? store.complete(original, { content: [{ type: 'text', text: '{"ok":true}' }] })
      : store.fail(original, Error('late transport error')));
    store.abandonClosedDocument(42, { document_instance_witness: witness('closed') });
    release();
    await result;
    expect(store.read('in-flight').resolved?.outcome).toBe('abandoned');
    expect(store.statusCompact().uncertain).not.toContain('in-flight');
    expect(store.visualBarrier(42)).toBeFalsy();
    expect(store.artRunState(42).workflow_lifecycle.status).toBe('stopped');
  });

  it('keeps the new incarnation untouched when historical absence reconciles the old one', async () => {
    const store = makeStore();
    store.observeDocumentInstance(42, witness('old'));
    uncertainVisual(store, 'old-work', 42);
    store.write({ id: 'old-absence', sequence: 2, created_at: '2026-10-03T00:01:00Z',
      tool: 'photoshop_list_documents', args: {}, phase: 'completed', failed: false,
      result: { content: [{ type: 'text', text: '{"ok":true,"documents":[]}' }] }, report: {} });
    store.observeDocumentInstance(42, witness('new'));
    uncertainVisual(store, 'new-work', 42);
    const barrier = store.visualBarrier(42);
    const state = store.artRunState(42);
    store.reconcile({ id: 'old-work', outcome: 'abandoned', document_closed_confirmed: true,
      documents_id: 'old-absence', reason: 'The user confirmed closure of the previous document.' });
    expect(store.read('old-work').resolved.outcome).toBe('abandoned');
    expect(store.visualBarrier(42)).toEqual(barrier);
    expect(store.artRunState(42)).toEqual(state);
    expect(store.read('new-work').resolved).toBeUndefined();
  });

  it('rejects stale close-only and same-ID recovery evidence after witness replacement', () => {
    const store = makeStore();
    store.observeDocumentInstance(42, witness('old'));
    uncertainVisual(store, 'old-work', 42);
    store.observeDocumentInstance(42, witness('new'));
    expect(store.closeOnlyLifecycleOwner('old-work')).toMatchObject({ ok: false,
      reason: expect.stringContaining('stale_document_instance') });
    const common = { args: { document_id: 42 }, phase: 'completed', failed: false,
      created_at: '2026-10-03T00:01:00Z', report: {} };
    store.write({ ...common, id: 'new-state', sequence: 2, tool: 'photoshop_get_state',
      result: { content: [{ type: 'text', text: JSON.stringify({ document: { id: 42, instanceWitness: witness('new') } }) }] } });
    store.write({ ...common, id: 'new-preview', sequence: 3, tool: 'photoshop_get_preview',
      preview: { sha256: 'a'.repeat(64), materialized_path: 'foreign.jpg' } });
    expect(() => store.reconcile({ id: 'old-work', outcome: 'partial', state_id: 'new-state',
      preview_id: 'new-preview', reason: 'This evidence belongs to the new document.' })).toThrow(/stale_document_instance/);
    expect(store.read('old-work').preview).toBeUndefined();
  });

  it('does not abandon a workflow for a Guard-controlled close notification', async () => {
    const runtime = runtimeWithDocuments([]);
    uncertainVisual(runtime.store, 'controlled-close-uncertain', 42);

    const result = await runtime.handleUxpBridgeEvent({
      event: 'document_closed',
      document_id: 42,
      controlled: true,
      observed_at: '2026-10-03T00:00:00.000Z',
      command_id: 'guard-close-command',
    });

    expect(result).toMatchObject({
      handled: true,
      ignored: true,
      reason: 'guard_controlled_close',
      document_id: 42,
    });
    expect(runtime.store.statusCompact().uncertain).toContain('controlled-close-uncertain');
  });

  it.each([true, false])('requires fresh inventory for a close notification without witness (open=%s)', async open => {
    let reads = 0;
    const runtime = runtimeWithDocuments(open ? [{ id: 43 }, { id: 42 }] : [{ id: 43 }], () => { reads++; });
    runtime.store.observeDocumentInstance(42, witness('doc42'));
    uncertainVisual(runtime.store, 'witnessless', 42);
    runtime.store.updatePaintingState(42, current => ({ ...current, pending_rollback: {
      operation_id: 'witnessless', required_undo_steps: 1,
    } }));
    const result = await runtime.handleUxpBridgeEvent({ event: 'document_closed', document_id: 42, controlled: false });
    expect(reads).toBe(1);
    expect(result.abandoned).toBe(!open);
    expect(!!runtime.store.visualBarrier(42)).toBe(open);
    expect(!!runtime.store.artRunState(42).pending_rollback).toBe(open);
  });

  it('does not apply an absence read across an intervening incarnation change', async () => {
    const runtime = runtimeWithDocuments([{ id: 43 }], () => {
      runtime.store.observeDocumentInstance(42, witness('new42'));
      uncertainVisual(runtime.store, 'new-work', 42);
    });
    runtime.store.observeDocumentInstance(42, witness('old42'));
    uncertainVisual(runtime.store, 'old-work', 42);
    await runtime.handleUxpBridgeEvent({ event: 'document_closed', document_id: 42, controlled: false });
    expect(runtime.store.visualBarrier(42)?.operationId).toBe('new-work');
    expect(runtime.store.read('new-work').resolved).toBeUndefined();
    expect(runtime.store.artRunState(42).workflow_lifecycle.status).toBe('active');
  });

  it('keeps a successful Guard close terminal without fallback reclassifying it as abandonment', async () => {
    const runtime = runtimeWithDocuments([]);
    const close = runtime.store.begin({
      id: 'controlled-close-success',
      tool: 'photoshop_close_document',
      args: { document_id: 42, save: false },
      summary: 'Close the test document',
      purpose: 'Verify successful controlled close remains a normal terminal lifecycle boundary',
    }).record;
    runtime.store.markDispatched(close);
    runtime.store.complete(close, {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, closed: true, document_id: 42 }) }],
    });

    expect(runtime.store.paintingState().documents?.['42']?.workflow_lifecycle).toMatchObject({
      status: 'stopped',
      reason: 'controlled_document_close',
      operation_id: 'controlled-close-success',
    });
    const recovered = await (runtime as any).autoAbandonMissingDocuments('test_list_documents_fallback');
    expect(recovered).toEqual([]);
    expect(runtime.store.read('controlled-close-success')?.resolved?.outcome).not.toBe('abandoned');
  });

  it('self-heals a lost close event from fresh list_documents evidence', async () => {
    const runtime = runtimeWithDocuments([{ id: 43, name: 'StillOpen.psd' }]);
    uncertainVisual(runtime.store, 'lost-event-doc42', 42);
    uncertainVisual(runtime.store, 'open-doc43', 43);

    const recovered = await (runtime as any).autoAbandonMissingDocuments('test_list_documents_fallback');

    expect(recovered).toEqual(expect.arrayContaining([
      expect.objectContaining({ abandoned: true, document_id: 42 }),
    ]));
    const compact = runtime.store.statusCompact();
    expect(compact.uncertain).not.toContain('lost-event-doc42');
    expect(compact.documents['42']?.next_required_action).toBe('ready');
    expect(compact.uncertain).toContain('open-doc43');
  });
});
