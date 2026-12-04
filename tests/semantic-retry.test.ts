import { describe, expect, it } from 'vitest';
import { semanticRetryWitness, semanticRetryDecision, nativeRetryWitness, unresolvedNativeRetry } from '../src/core/guard/semantic-retry.js';

const context = { document_incarnation_id: 'doc-instance-42', current_frame_sha256: 'frame-a',
  logical_layer_owners: [{ hypothesis_id: 'coat', layer_id: 17 }, { hypothesis_id: 'background', layer_id: 9 }],
  art_director: { directive_id: 'director-a', current_task_id: 'coat-task' } };
const pass = { document_id: 42, problem_id: 'coat-form', request_key: 'a', goal: 'Refine coat',
  target_owner_id: 'coat', action: 'refine', preserve: ['background'],
  actions: [{ tool: 'photoshop_paint_strokes', args: { layer_id: 17, strokes: [{ opacity: 40 }] } }] };
const missing = { scope: 'next_operation' as const, code: 'target_layer_missing', message: 'Layer missing',
  details: { path: 'next_pass.actions', target_layer_id: 17, target_present: false } };

describe('semantic retry evidence', () => {
  it('ignores request identity, prose, irrelevant brush changes and background state when target 17 is missing', () => {
    const first = semanticRetryWitness(pass, [missing], context)!;
    const retry = semanticRetryWitness({ ...pass, request_key: 'b', goal: 'Different words',
      actions: [{ ...pass.actions[0], args: { layer_id: 17, strokes: [{ opacity: 90 }] } }] }, [missing],
      { ...context, current_frame_sha256: 'frame-b', logical_layer_owners: [...context.logical_layer_owners].reverse() })!;
    expect(semanticRetryDecision(retry, [{ outcome: 'rejected', semantic_retry: first }])).toBe('no-progress');
  });
  it('isolates independent document, owner, task and action scopes; resets after admission', () => {
    const first = semanticRetryWitness(pass, [missing], context)!;
    const history = [{ outcome: 'rejected', semantic_retry: first }];
    for (const change of [{ document_id: 43 }, { target_owner_id: 'other' }, { action: 'erase' }, { problem_id: 'other' }])
      expect(semanticRetryDecision(semanticRetryWitness({ ...pass, ...change }, [missing], context), history)).toBe('first');
    expect(semanticRetryDecision(semanticRetryWitness(pass, [missing], { ...context, document_incarnation_id: 'reopened' }), history)).toBe('first');
    expect(semanticRetryDecision(first, [...history, { outcome: 'dispatched', semantic_retry: { ...first, facts: [] } }])).toBe('first');
  });
  it('recognizes restored edge bindings and refuses an A-B-A cycle', () => {
    const issue = { scope: 'next_operation' as const, code: 'compact_edge_intent_unbound', message: 'Unbound',
      details: { boundary_id: 'coat-edge' } };
    const authored = { ...pass, edges: [{ boundary_id: 'coat-edge', class: 'hard' }] };
    const a = semanticRetryWitness(authored, [issue], context)!;
    const b = semanticRetryWitness({ ...authored, actions: [{ ...pass.actions[0], edge_boundary_ids: ['coat-edge'] }] }, [issue], context)!;
    expect(semanticRetryDecision(b, [{ outcome: 'rejected', semantic_retry: a }])).toBe('changed');
    expect(semanticRetryDecision(a, [{ outcome: 'rejected', semantic_retry: a }, { outcome: 'rejected', semantic_retry: b }])).toBe('no-progress');
  });
  it('fences only confirmed native non-execution, ignoring cosmetic retry changes', () => {
    const prior = nativeRetryWitness(pass, 'first_stroke_batch_rejected_before_dispatch', context)!;
    const retryContext = { ...context, recent_semantic_retry_attempts: [{ outcome: 'rejected', semantic_retry: prior }] };
    expect(unresolvedNativeRetry({ ...pass, request_key: 'fresh', goal: 'Reworded' }, retryContext)).toEqual(prior);
    expect(unresolvedNativeRetry({ ...pass, action: 'erase' }, retryContext)).toBeUndefined();
    const budget = nativeRetryWitness(pass, 'stroke_preview_reserve_exhausted', context)!;
    const budgetContext = { ...context, recent_semantic_retry_attempts: [{ outcome: 'rejected', semantic_retry: budget }] };
    const differentSize = { ...pass, actions: [{ ...pass.actions[0], args: { layer_id: 17, strokes: [] } }] };
    expect(unresolvedNativeRetry(differentSize, budgetContext)).toBeUndefined();
    expect(unresolvedNativeRetry(pass, { ...context, recent_semantic_retry_attempts: [
      { outcome: 'rejected', semantic_retry: semanticRetryWitness(pass, [missing], context) },
    ] })).toBeUndefined();
  });
  it('uses actual stroke budget rather than cosmetic changes for reserve exhaustion', () => {
    const mark = { tool: 'BRUSH', size: 26, opacity: 66, flow: 46, color: { red: 0, green: 0, blue: 0 },
      points: [{ x: 10, y: 10 }, { x: 20, y: 20 }] };
    const withMarks = (strokes: unknown[]) => ({ ...pass, actions: [{ ...pass.actions[0], args: { layer_id: 17, strokes } }] });
    const original = withMarks(Array.from({ length: 8 }, () => mark));
    const prior = nativeRetryWitness(original, 'no_stroke_batch_dispatched', context)!;
    const retryContext = { ...context, recent_semantic_retry_attempts: [{ outcome: 'rejected', semantic_retry: prior }] };
    expect(unresolvedNativeRetry(withMarks(Array.from({ length: 8 }, () => ({ ...mark, opacity: 90 }))), retryContext)).toEqual(prior);
    expect(unresolvedNativeRetry(withMarks([mark]), retryContext)).toBeUndefined();
  });
});
