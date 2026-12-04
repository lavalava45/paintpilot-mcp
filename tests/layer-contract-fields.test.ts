import { describe, expect, it } from 'vitest';
import { bindPaintingActionLayer, indexPaintingLayerOwners, resolvePaintingLayerContract, type PaintingLayerLifecycle } from '../src/core/layer-contract-fields.js';

describe('canonical painting layer contract', () => {
  const create = { kind: 'create', ownerId: 'tail', decision: 'create-new', defaultName: 'Tail', createStepId: 'new_tail' } as const;
  it('projects a single name and rollback assessment without changing artistic fields', () => {
    const logical = { layer_name: '  Ink silhouette  ', rollback_value: ' HIGH ', hypothesis: 'Expressive line' };
    const separation = { rollback_value: 'high', reason: 'Independent artwork' };
    const result = resolvePaintingLayerContract({ logical, separation, lifecycle: create, rollbackFallback: 'low' });
    expect(result).toMatchObject({ ok: true, binding: { kind: 'create', ownerId: 'tail', layerName: 'Ink silhouette', target: '$steps.new_tail.details.layerId' },
      logical: { layer_name: 'Ink silhouette', rollback_value: 'high', hypothesis: 'Expressive line' },
      separation: { rollback_value: 'high', reason: 'Independent artwork' }, nameSource: 'explicit', rollbackSource: 'explicit' });
    if (!result.ok) throw new Error(result.message);
    const again = resolvePaintingLayerContract({ logical: result.logical, separation: result.separation, lifecycle: create });
    expect(again).toMatchObject({ logical: result.logical, separation: result.separation, binding: result.binding });
    expect(logical.layer_name).toBe('  Ink silhouette  ');
    expect(resolvePaintingLayerContract({ lifecycle: create })).toMatchObject({ ok: true, nameSource: 'computed', binding: { layerName: 'Tail' } });
  });
  it.each(['continue', 'reconstruct'] as const)('inherits durable pins for %s and refuses foreign identities', kind => {
    const lifecycle: PaintingLayerLifecycle = { kind, ownerId: 'tail', decision: 'continue-logical-layer', layerId: 17, durableName: 'Tail' };
    expect(resolvePaintingLayerContract({ lifecycle, rollbackFallback: 'moderate', rollbackFallbackSource: 'durable', separation: {} }))
      .toMatchObject({ ok: true, binding: { kind, target: 17 }, nameSource: 'durable', rollbackSource: 'durable',
        logical: { hypothesis_id: 'tail', layer_id: 17, rollback_value: 'moderate' }, separation: { rollback_value: 'moderate' } });
    for (const logical of [{ hypothesis_id: 'head' }, { layer_id: 18 }, { layer_id: '17' }, { decision: 'create-new' }])
      expect(resolvePaintingLayerContract({ lifecycle, logical })).toMatchObject({ ok: false, kind: 'conflict' });
  });
  it('refuses invalid values and conflicting explicit duplicates', () => {
    for (const logical of [{ layer_name: '' }, { layer_name: 7 }, { rollback_value: 'unsafe' }, { rollback_value: null }])
      expect(resolvePaintingLayerContract({ lifecycle: create, logical })).toMatchObject({ ok: false, kind: 'invalid' });
    expect(resolvePaintingLayerContract({ lifecycle: { ...create, producerName: 'Head' }, logical: { layer_name: 'Tail' } }))
      .toMatchObject({ ok: false, kind: 'conflict', field: 'actions[].args.name' });
    expect(resolvePaintingLayerContract({ lifecycle: create, logical: { rollback_value: 'low' }, separation: { rollback_value: 'high' } }))
      .toMatchObject({ ok: false, kind: 'conflict', field: 'layer_separation_check.rollback_value' });
  });
  it('does not leak a computed physical id into creation or pick the last duplicate owner', () => {
    const result = resolvePaintingLayerContract({ lifecycle: create, logicalDefaults: { layer_id: 17, hypothesis: 'Ink' } });
    expect(result.ok && result.logical).not.toHaveProperty('layer_id');
    const owners = indexPaintingLayerOwners([{ hypothesis_id: 'tail', layer_id: 17 }, { hypothesis_id: 'tail', layer_id: 18 }, { hypothesis_id: 'head', layer_id: 19 }]);
    expect(owners.ambiguous.has('tail')).toBe(true);
    expect(owners.unique.has('tail')).toBe(false);
    expect(owners.unique.get('head')?.layer_id).toBe(19);
  });
  it('binds only executable targets consistently and never partially repairs a conflict', () => {
    for (const tool of ['photoshop_paint_strokes', 'photoshop_paint_dabs', 'photoshop_paint_color_gradient', 'photoshop_fill_layer']) {
      const action = { tool, args: { opacity: 42, source_layer_id: 99, document_id: 8 } };
      const result = bindPaintingActionLayer(action, 17);
      expect(result.action.args).toEqual({ ...action.args, layer_id: 17 });
      expect(bindPaintingActionLayer(result.action, 17).injected).toEqual([]);
      expect(action.args).not.toHaveProperty('layer_id');
    }
    const bad = { tool: 'photoshop_paint_regions', args: { regions: [{ opacity: 20 }, { layer_id: 99 }] } };
    expect(bindPaintingActionLayer(bad, 17)).toEqual({ action: bad, injected: [], conflicts: ['args.regions[1].layer_id'] });
    expect(bad.args.regions[0]).not.toHaveProperty('layer_id');
  });
});
