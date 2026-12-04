import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RUNTIME_STATE_VERSION, UXP_BRIDGE_REVISION } from '../../src/core/guard/protocol-version.js';
import { brushProbeCommandId, writeBrushProbeOperation } from '../../src/core/brush-probe-operation.js';
import { resolveInstalledBrushInventory, writeBrushProbeReceipt, type BrushProbeEvidence, type BrushPresetState, type InstalledBrushInventory } from '../../src/core/brush-pack-profile.js';

export function authorizeFreshProbeFixture(root: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'probe-migration.v1.json'), JSON.stringify({
    protocol: 'photoshop.brush_probe.migration.v1', disposition: 'fresh-installation', unresolved_legacy_probes: false,
  }));
}

export function fixtureInventory(names: string[], witness = 'fixture-runtime'): InstalledBrushInventory {
  return resolveInstalledBrushInventory({ presets: names, total: names.length, truncated: false }, witness);
}

export function fixtureProbeExecution(preset: string) {
  return {
    operation: 'probe_media_brush', preset_name: preset,
    identity_readback: { selection: preset, after_dabs: preset, after_strokes: preset },
    restoration: { verified: true, document_id: 42, preset: 'Original' },
    pixel_evidence: { target_status: 'changed', target_nontransparent_pixels_before: 0,
      target_nontransparent_pixels_after: 1, composite_status: 'changed', composite_changed_pixels: 1 },
  };
}

/** Unit tests stand on the same persisted evidence contract as the public
 * runtime. They do not grant a legacy or fabricated image a production bypass. */
export function seedVerifiedBrushProbe(root: string, packId: string, inventory: InstalledBrushInventory,
  state: BrushPresetState, evidence: BrushProbeEvidence, attempt = 0) {
  const id = brushProbeCommandId(state.preset_name, state.occurrence_index, attempt);
  const binding = { brush_pack_id: packId, probe_inventory_id: inventory.id, receipt_state: 'completed' as const,
    ...state, ...fixtureProbeExecution(state.preset_name), evidence: { ...evidence, operation_id: id } };
  writeBrushProbeReceipt({ protocol: 'photoshop.brush_pack.probe_receipt.v1', ...binding,
    probe_operation_id: id, layout: {}, recorded_at: '2026-12-03T00:00:00.000Z' }, { recordDirectory: root });
  writeBrushProbeOperation(root, { protocol: 'photoshop.brush_probe.operation.v1', command_id: id,
    brush_pack_id: packId, preset_name: state.preset_name, occurrence_index: state.occurrence_index,
    probe_attempt: attempt, inventory_id: inventory.id, runtime_revision: RUNTIME_STATE_VERSION,
    bridge_revision: UXP_BRIDGE_REVISION, state: 'completed',
    result: { ...binding, stable_command_id: id, preflight_eligible: true } });
  return binding;
}
