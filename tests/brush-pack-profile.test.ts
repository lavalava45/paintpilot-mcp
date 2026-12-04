import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  writeBrushPackRecord,
  type BrushPackIngestionRecord,
} from '../src/core/brush-pack.js';
import {
  buildBrushPreflightFromProfiles,
  executeBrushPackProfileAction,
  planBrushPackProfiling,
  readBrushProbeReceipt,
  recordMediaBrushProfile,
  listMediaBrushProfiles,
  assertCurrentBrushPreflight,
  resolveFootprintBinding,
  resolveInstalledBrushInventory,
  brushFootprintCatalogSha,
  type BrushPresetState,
} from '../src/core/brush-pack-profile.js';
import { SessionStore } from '../src/core/guard/session-store.js';
import { EmbeddedGuardRuntime } from '../src/core/guard/runtime.js';
import { ToolRegistry } from '../src/core/tool-registry.js';
import { createGuardTools } from '../src/tools/guard-tools.js';
import { createPaintingTools } from '../src/tools/painting-tools.js';
import * as uxpClient from '../src/platform/uxp-bridge-client.js';
import jpeg from 'jpeg-js';
import { RUNTIME_STATE_VERSION, UXP_BRIDGE_REVISION } from '../src/core/guard/protocol-version.js';
import { authorizeFreshProbeFixture, fixtureInventory, fixtureProbeExecution, seedVerifiedBrushProbe } from './fixtures/verified-brush-probe.js';
import { brushProbeCommandId, isBrushProbeCommandId, readBrushProbeOperation, writeBrushProbeOperation } from '../src/core/brush-probe-operation.js';

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function dir(): string {
  const value = mkdtempSync(path.join(tmpdir(), 'brush-pack-profile-'));
  dirs.push(value);
  return value;
}

function runtimeFixtureRoot(root: string, baseline = 'Wash'): void {
  vi.stubEnv('PHOTOSHOP_BRUSH_PACK_RECORD_DIR', root);
  vi.stubEnv('PHOTOSHOP_UXP_RECEIPT_DIR', path.join(root, 'native-receipts'));
  authorizeFreshProbeFixture(root);
  vi.spyOn(uxpClient, 'invokeUxpGetBrushSettings').mockResolvedValue({ ok: true, data: {
    preset: baseline, preset_identity: { status: 'reported', observed_preset: baseline },
  } });
}

const packId = `brush-pack-sha256:${'a'.repeat(64)}`;
const fullSettings = (size = 64) => ({
  size,
  hardness: 70,
  roundness: 100,
  opacity: 100,
  flow: 80,
  spacing: 12,
  smoothing: 10,
  use_pressure_size: true,
  use_pressure_opacity: false,
  airbrush: false,
  smoothing_enabled: true,
});

function seedPack(recordDirectory: string, names: string[]): void {
  const record: BrushPackIngestionRecord = {
    protocol: 'photoshop.brush_pack.manifest.v1',
    brush_pack_id: packId,
    fingerprint_sha256: 'a'.repeat(64),
    source_kind: 'files',
    source_root: recordDirectory,
    created_at: '2026-09-26T00:00:00.000Z',
    assets: [{
      relative_path: 'fixture.abr',
      file_name: 'fixture.abr',
      size_bytes: 1,
      sha256: 'b'.repeat(64),
      absolute_path: path.join(recordDirectory, 'fixture.abr'),
    }],
    ingestion_status: 'imported',
    ingested_at: '2026-09-26T00:00:01.000Z',
    backend: 'uxp',
    inventory_before: { total: 1, presets: ['Existing'] },
    inventory_after: { total: names.length + 1, presets: ['Existing', ...names] },
    attributed_presets: names.map((name, inventory_ordinal) => ({
      name,
      occurrence_index: 0,
      inventory_ordinal: inventory_ordinal + 1,
    })),
  };
  writeBrushPackRecord(recordDirectory, record);
}

function evidence(root: string, name: string) {
  const file = path.join(root, `${name}.jpg`);
  const bytes = Buffer.from(`probe-${name}`);
  writeFileSync(file, bytes);
  return {
    preview_path: file,
    preview_sha256: createHash('sha256').update(bytes).digest('hex'),
    operation_id: `probe:${name}`,
  };
}

function state(name: string, size = 64, bridge: string = UXP_BRIDGE_REVISION): BrushPresetState {
  return {
    preset_name: name,
    occurrence_index: 0,
    effective_settings: fullSettings(size),
    backend: 'uxp',
    runtime_revision: RUNTIME_STATE_VERSION,
    bridge_revision: bridge,
  };
}

function profileOptions(root: string, names: string[]) {
  return { recordDirectory: root, installedInventory: fixtureInventory(['Existing', ...names]) };
}

function completedProbeReceipt(id: string, data: unknown) {
  return { protocol: 'photoshop.uxp.command_receipt.v1' as const, command_id: id, action: 'probe_media_brush',
    state: 'completed' as const, terminal: true, created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:01Z',
    result: { protocol: 'photoshop.uxp.command_result.v1' as const, id, ok: true, data } };
}

describe('P0-E.2 evidence-based media brush profiling', () => {
  it('reconciles the original colon identity only from terminal native proof, without dispatching a probe', async () => {
    const root = dir();
    runtimeFixtureRoot(root);
    const id = brushProbeCommandId('Watercolor Brush on Dry', 0, 0);
    expect(id).toBe('brush-probe-operation:96b90437f49aa8ad53ec50ded48648eea1d03dedb464826c3662b663dc204f61');
    writeBrushProbeOperation(root, { protocol: 'photoshop.brush_probe.operation.v1', command_id: id,
      preset_name: 'Watercolor Brush on Dry', occurrence_index: 0, probe_attempt: 0, brush_pack_id: null,
      inventory_id: 'old-inventory', runtime_revision: RUNTIME_STATE_VERSION, bridge_revision: UXP_BRIDGE_REVISION,
      state: 'admitted', footprint_only: true, footprint_intent: 'watercolor' });
    let receipt: any;
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockRejectedValue(new Error('must not dispatch'));
    const runtime = new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpCommandReceiptProbe: async () => receipt ? { status: 'receipt', receipt } : { status: 'absent' },
    });
    const handler = createGuardTools(runtime).find(tool => tool.tool.name === 'photoshop_guard_reconcile')!.handler;
    const call = async (args: Record<string, unknown>) => JSON.parse((await handler({ id, ...args })).content[0].text!);
    expect(await call({ capture_evidence: true })).toMatchObject({ operation_id: id, receipt_state: 'absent', cleanup_restoration_proof: false });
    expect(await call({})).toMatchObject({ ok: false });
    // A closed sheet, even explicitly confirmed, cannot prove the original
    // global brush was restored. Ordinary document evidence is not reusable.
    expect(await call({ outcome: 'abandoned', document_closed_confirmed: true, reason: 'sheet closed' })).toMatchObject({ ok: false });
    expect(await call({ state_id: 'some-other-operation' })).toMatchObject({ ok: false });
    expect(await call({ capture_evidence: true, outcome: 'completed' })).toMatchObject({ ok: false });
    const other = brushProbeCommandId('Other Brush', 0, 0);
    expect(other).not.toBe(id);
    expect(brushProbeCommandId('Watercolor Brush on Dry', 0, 1)).not.toBe(id);
    expect(brushProbeCommandId('Watercolor Brush on Dry', 1, 0)).not.toBe(id);
    for (const invalid of [id + '\n', id + '/', id.toUpperCase(), 'brush-probe-operation:123', '../probe', null, 123]) {
      expect(isBrushProbeCommandId(invalid)).toBe(false);
    }
    expect(await call({ id: other })).toMatchObject({ ok: false });
    // Even a syntactically valid successful native receipt cannot certify
    // a different requested preset or an unobserved restoration.
    const restoration = { observed_configuration_verified: true, empty_workspace_verified: true, color_verified: true, preset_identity_verified: false };
    const validData = { operation: 'probe_media_brush', preset_name: 'Watercolor Brush on Dry', footprint_only: true, restoration };
    for (const data of [
      { ...validData, preset_name: 'Other Brush' },
      { ...validData, footprint_only: false },
      { ...validData, restoration: { ...restoration, preset_identity_verified: undefined } },
    ]) {
      receipt = completedProbeReceipt(id, data);
      expect(await call({ capture_evidence: true })).toMatchObject({ cleanup_restoration_proof: false });
      expect(await call({})).toMatchObject({ ok: false });
    }
    receipt = completedProbeReceipt(id, validData);
    expect(await call({ capture_evidence: true })).toMatchObject({ cleanup_restoration_proof: true,
      profile_evidence_available: false, next_required_action: expect.stringContaining('preview is missing') });
    expect(await call({})).toMatchObject({ ok: false });
    expect(readBrushProbeOperation(root, id)?.state).toBe('admitted');
    receipt = { ...completedProbeReceipt(id, validData), command_id: other };
    expect(await call({})).toMatchObject({ ok: false });
    receipt = { ...completedProbeReceipt(id, {}), state: 'not-claimed', claimed_at: 'already-claimed',
      result: { protocol: 'photoshop.uxp.command_result.v1', id, ok: false } };
    expect(await call({})).toMatchObject({ ok: false });
    expect(readBrushProbeOperation(root, id)?.state).toBe('admitted');
    receipt = { ...completedProbeReceipt(id, {}), state: 'failed',
      result: { protocol: 'photoshop.uxp.command_result.v1', id, ok: false, error: 'mark failed' } };
    expect(await call({ capture_evidence: true })).toMatchObject({ cleanup_restoration_proof: false });
    expect(await call({})).toMatchObject({ ok: false });
    receipt.result.data = { finalization: {
      protocol: 'photoshop.brush_probe.finalization.v1', preset_name: 'Watercolor Brush on Dry',
      occurrence_index: 0, footprint_only: true, probe_document_id: 42,
      probe_document_witness: { protocol: 'photoshop.uxp.document_instance_witness.v1', session_id: 'fixture', token: '42' },
      cleanup_verified: true, restoration: { observed_configuration_verified: true, empty_workspace_verified: true,
        color_verified: false, preset_identity_verified: false }
    } };
    expect(await call({})).toMatchObject({ ok: false });
    expect(readBrushProbeOperation(root, id)?.state).toBe('admitted');
    receipt.result.data.finalization.restoration.color_verified = true;
    expect(await call({ capture_evidence: true })).toMatchObject({ cleanup_restoration_proof: true, execution_classified: false });
    expect(readBrushProbeOperation(root, id)?.state).toBe('admitted');
    expect(await call({})).toMatchObject({ ok: true, operation_state: 'terminal', mutation_replayed: false,
      result: { ok: false, classification_status: 'failed-restored', preflight_eligible: false } });
    expect(readBrushProbeOperation(root, id)?.state).toBe('completed');
    expect(await call({})).toMatchObject({ ok: true, result: { replay: true, ok: false } });
    expect(native).not.toHaveBeenCalled();
  });
  it('does not turn a conflicting native completion result into a new probe or a profile', async () => {
    const root = dir();
    runtimeFixtureRoot(root);
    vi.spyOn(uxpClient, 'invokeUxpListBrushPresets').mockResolvedValue({ ok: true, data: { total: 1, presets: ['Wash'], truncated: false } });
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockImplementation(async (_args, id) => ({
      ok: true, command_id: id, pre_dispatch_rejected: false, data: { observed_preset: 'Wash' },
      receipt: completedProbeReceipt(id, { observed_preset: 'Other' }),
    }));
    const runtime = new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpReadinessProbe: async () => ({ ready: true, runtime_instance_witness: 'fixture-runtime' } as any),
      uxpCommandReceiptProbe: async () => ({ status: 'absent' }),
    });
    const args = { preset_name: 'Wash', occurrence_index: 0 };
    await expect(runtime.brushPackProbe(args)).rejects.toThrow(/execution_unresolved/);
    await expect(runtime.brushPackProbe({ preset_name: 'Another Wash', occurrence_index: 0 })).rejects.toThrow(/brush_probe_execution_unresolved/);
    await expect(runtime.brushPackProbe(args)).rejects.toThrow(/execution_unresolved/);
    await expect(runtime.brushPackProbe({ ...args, probe_attempt: 1 })).rejects.toThrow(/requires_completed_previous_probe/);
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('admits a fresh imported profile and refuses stale, missing or conflicting persisted evidence via the public ToolRegistry', async () => {
    const root = dir();
    runtimeFixtureRoot(root, 'Existing');
    seedPack(root, ['Imported Wash']);
    let names = ['Existing', 'Imported Wash'];
    let witness = 'fixture-runtime';
    vi.spyOn(uxpClient, 'invokeUxpListBrushPresets').mockImplementation(async () => ({
      ok: true, data: { total: names.length, presets: [...names], truncated: false },
    }));
    const bytes = jpeg.encode({ data: Buffer.alloc(16 * 16 * 4, 255), width: 16, height: 16 }, 80).data;
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockImplementation(async (_args, id) => {
      const data = { preset_identity_verified: true, preset_occurrence_verified: true, observed_preset: 'Imported Wash',
        ...fixtureProbeExecution('Imported Wash'),
        effective_settings: fullSettings(), preview: { whole: { base64: bytes.toString('base64') } }, layout: {} };
      return { ok: true, command_id: id, pre_dispatch_rejected: false, receipt: completedProbeReceipt(id, data), data };
    });
    const make = () => {
      const registry = new ToolRegistry();
      const runtime = new EmbeddedGuardRuntime(registry, {
        runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
        uxpReadinessProbe: async () => ({ ready: true, runtime_instance_witness: witness } as any),
        uxpCommandReceiptProbe: async () => ({ status: 'absent' }),
      });
      const tool = createGuardTools(runtime).find(row => row.tool.name === 'photoshop_guard_brush_pack_profile')!;
      registry.register(tool.tool.name, tool);
      return async (args: Record<string, unknown>) => {
        const response = await registry.execute(tool.tool.name, args);
        return JSON.parse((response.content[0] as any).text);
      };
    };
    let call = make();
    const probeArgs = { action: 'probe_media', brush_pack_id: packId, preset_name: 'Imported Wash', occurrence_index: 0 };
    const first = await call(probeArgs);
    expect(first).toMatchObject({ ok: true, brush_pack_id: packId, preflight_eligible: true, receipt_state: 'completed',
      probe_inventory_id: fixtureInventory(names).id });
    expect(first).not.toHaveProperty('installed_inventory_id');
    const classify = { probe_operation_id: first.stable_command_id, usable_visual_intents: ['soft-transition'], material_roles: ['air'],
      mark_character: ['soft', 'glazing'], useful_scale_range: { min_px: 12, max_px: 120, note: 'probe fixture' }, edge_behavior: 'soft', buildup_behavior: 'glazing',
      rotation_meaningful: false, recommended_pressure_policy: 'native-preset', known_caveats: [] };
    const record = (profile = classify) => call({ action: 'record_media', profile });
    const build = () => call({ action: 'build_preflight', brush_pack_id: packId, preset_states: [state('Imported Wash')], required_roles: ['atmosphere-soft'] });
    const created = await record();
    expect(created.profile).toMatchObject({ probe_inventory_id: first.probe_inventory_id, brush_pack_id: packId,
      receipt_state: 'completed' });
    const profileId = created.profile.profile_id;
    const current = await build();
    expect(current).toMatchObject({ complete: true, brush_preflight: { brush_pack_id: packId, probe_inventory_id: first.probe_inventory_id,
      runtime_instance_witness: witness, roles: [expect.objectContaining({ profile_id: profileId })] } });
    call = make();
    expect(await build()).toEqual(current);
    expect(listMediaBrushProfiles(packId, { recordDirectory: root, installedInventory: fixtureInventory(names) })).toHaveLength(1);
    expect(() => assertCurrentBrushPreflight(current.brush_preflight, { recordDirectory: root, installedInventory: fixtureInventory(names) })).not.toThrow();
    const restored = new SessionStore(path.join(root, 'roundtrip-controller'));
    restored.setArtRunState({ document_id: 42, process_dir: 'processes/imported-profile-process/run-01',
      painting_profile: 'nontrivial_painting', brush_preflight: current.brush_preflight });
    const saved = restored.artRunState(42, undefined)?.brush_preflight;
    expect(saved?.roles[0]?.candidate_evidence[0]?.useful_scale_range).toEqual({ min_px: 12, max_px: 120 });
    expect(() => assertCurrentBrushPreflight(saved, { recordDirectory: root, installedInventory: fixtureInventory(names) })).not.toThrow();
    const legacyPreflight = structuredClone(current.brush_preflight);
    delete legacyPreflight.probe_inventory_id;
    for (const role of legacyPreflight.roles) {
      delete role.profile_id;
      delete role.candidate_evidence;
    }
    expect(() => assertCurrentBrushPreflight(legacyPreflight, { recordDirectory: root, installedInventory: fixtureInventory(names) })).toThrow(/inventory_stale/);
    const tampered = structuredClone(current.brush_preflight);
    tampered.roles[0].candidate_evidence[0].dynamics_capability.native_pressure_size = false;
    expect(() => assertCurrentBrushPreflight(tampered, { recordDirectory: root, installedInventory: fixtureInventory(names) })).toThrow(/candidate_conflict/);
    const profilePath = path.join(root, 'profiles', createHash('sha256').update(profileId).digest('hex') + '.json');
    const receiptPath = path.join(root, 'probe-receipts', createHash('sha256').update(first.stable_command_id).digest('hex') + '.json');
    const savedProfile = readFileSync(profilePath, 'utf8');
    const savedReceipt = readFileSync(receiptPath, 'utf8');
    const legacyProfile = JSON.parse(savedProfile);
    delete legacyProfile.probe_inventory_id;
    writeFileSync(profilePath, JSON.stringify(legacyProfile));
    expect((await build()).complete).toBe(false);
    writeFileSync(profilePath, savedProfile);
    const legacyReceipt = JSON.parse(savedReceipt);
    delete legacyReceipt.probe_inventory_id;
    writeFileSync(receiptPath, JSON.stringify(legacyReceipt));
    expect((await record()).ok).toBe(false);
    expect((await build()).complete).toBe(false);
    const conflictingReceipt = JSON.parse(savedReceipt);
    conflictingReceipt.effective_settings.size = 123;
    writeFileSync(receiptPath, JSON.stringify(conflictingReceipt));
    expect((await record()).message).toMatch(/verified_probe_receipt/);
    expect((await build()).complete).toBe(false);
    writeFileSync(receiptPath, savedReceipt);
    expect((await record({ ...classify, preset_name: 'Existing' } as any)).message).toMatch(/receipt_conflict/);
    expect((await call({ action: 'record_media', profile: { ...created.profile, probe_operation_id: undefined } })).ok).toBe(false);
    expect((await build()).complete).toBe(true);
    witness = 'new-runtime';
    expect((await build()).complete).toBe(false);
    expect((await record()).ok).toBe(false);
    witness = 'fixture-runtime';
    names = ['Existing', 'Imported Wash', 'New Brush'];
    // No replay of probe_media is needed to invalidate the cached profile.
    expect((await record()).message).toMatch(/inventory_stale/);
    expect((await build()).complete).toBe(false);
    expect((await call({ action: 'plan', brush_pack_id: packId, preset_states: [state('Imported Wash')], required_roles: ['atmosphere-soft'] })).complete).toBe(false);
    expect(() => assertCurrentBrushPreflight(current.brush_preflight, { recordDirectory: root, installedInventory: fixtureInventory(names) })).toThrow(/inventory_stale/);
    expect(await call(probeArgs)).toMatchObject({ replay: true, classification_status: 'stale', stable_command_id: first.stable_command_id, preflight_eligible: false });
    expect(native).toHaveBeenCalledTimes(1);
    const second = await call({ ...probeArgs, probe_attempt: 1 });
    expect(second).toMatchObject({ preflight_eligible: true, probe_inventory_id: fixtureInventory(names).id });
    expect(second.stable_command_id).not.toBe(first.stable_command_id);
    const renewed = await record({ ...classify, probe_operation_id: second.stable_command_id });
    expect(renewed.profile.profile_id).not.toBe(profileId);
    expect(await build()).toMatchObject({ complete: true, brush_preflight: { roles: [expect.objectContaining({ profile_id: renewed.profile.profile_id })] } });
    expect(native).toHaveBeenCalledTimes(2);
  });

  it('requires explicit legacy migration and refuses a known claimed legacy command before any new native probe', async () => {
    const root = dir();
    runtimeFixtureRoot(root);
    rmSync(path.join(root, 'probe-migration.v1.json'));
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush');
    const registry = new ToolRegistry();
    const runtime = new EmbeddedGuardRuntime(registry, {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpCommandReceiptProbe: async () => ({ status: 'absent' }),
    });
    const input = { preset_name: 'Wash', occurrence_index: 0 };
    await expect(runtime.brushPackProbe(input)).rejects.toThrow(/migration_required/);
    const admittedId = brushProbeCommandId('Existing Wash', 0, 0);
    writeBrushProbeOperation(root, { protocol: 'photoshop.brush_probe.operation.v1', command_id: admittedId,
      brush_pack_id: null, preset_name: 'Existing Wash', occurrence_index: 0, probe_attempt: 0,
      inventory_id: fixtureInventory(['Existing Wash']).id, runtime_revision: RUNTIME_STATE_VERSION,
      bridge_revision: UXP_BRIDGE_REVISION, state: 'admitted' });
    const retry = new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpCommandReceiptProbe: async id => ({ status: 'receipt', receipt: {
        protocol: 'photoshop.uxp.command_receipt.v1', command_id: id, action: 'probe_media_brush',
        state: 'not-claimed', terminal: true, created_at: 'now', updated_at: 'now',
      } }),
    });
    await expect(retry.brushPackProbe({ preset_name: 'Existing Wash', occurrence_index: 0 })).rejects.toThrow(/migration_required/);
    authorizeFreshProbeFixture(root);
    const legacyId = 'brush-probe:legacy-unresolved';
    const receiptDir = path.join(root, 'native-receipts');
    mkdirSync(receiptDir);
    writeFileSync(path.join(receiptDir, createHash('sha256').update(legacyId).digest('hex') + '.json'), JSON.stringify({
      protocol: 'photoshop.uxp.command_receipt.v1', params_signature: '{}',
      receipt: { protocol: 'photoshop.uxp.command_receipt.v1', command_id: legacyId, action: 'probe_media_brush', state: 'claimed', terminal: false },
    }));
    await expect(runtime.brushPackProbe(input)).rejects.toThrow(/legacy_execution_unresolved/);
    expect(native).not.toHaveBeenCalled();
  });

  it('preserves the admitted probe id across catalog drift and restart; never replays uncertain native work', async () => {
    const root = dir();
    runtimeFixtureRoot(root, 'Watercolor');
    let names = ['Watercolor'];
    vi.spyOn(uxpClient, 'invokeUxpListBrushPresets').mockImplementation(async () => ({
      ok: true, data: { total: names.length, presets: names, truncated: false },
    }));
    let nativeId = '';
    let nativeState: 'absent' | 'claimed' | 'completed' = 'absent';
    const image = jpeg.encode({ data: Buffer.alloc(16 * 16 * 4, 255), width: 16, height: 16 }, 80).data;
    const data = { preset_identity_verified: true, preset_occurrence_verified: true, observed_preset: 'Watercolor',
      ...fixtureProbeExecution('Watercolor'),
      effective_settings: fullSettings(), preview: { whole: { base64: image.toString('base64') } } };
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockImplementation(async (_args, id) => {
      nativeId = id; nativeState = 'claimed';
      return { ok: false, command_id: id, pre_dispatch_rejected: false, error: 'timeout',
        receipt: { protocol: 'photoshop.uxp.command_receipt.v1', command_id: id, action: 'probe_media_brush', state: 'claimed', terminal: false } as any };
    });
    const makeRuntime = () => new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpReadinessProbe: async () => ({ ready: true, runtime_instance_witness: 'runtime' } as any),
      uxpCommandReceiptProbe: async id => nativeState === 'absent' || id !== nativeId ? { status: 'absent' }
        : { status: 'receipt', receipt: nativeState === 'completed' ? completedProbeReceipt(id, data)
          : { protocol: 'photoshop.uxp.command_receipt.v1', command_id: id, action: 'probe_media_brush', state: nativeState, terminal: false } as any },
    });
    const args = { preset_name: 'Watercolor', occurrence_index: 0 };
    await expect(makeRuntime().brushPackProbe(args)).rejects.toThrow(/execution_unresolved.*timeout/);
    expect(nativeId).toBeTruthy();
    names = ['Other', ...names];
    await expect(makeRuntime().brushPackProbe(args)).rejects.toThrow(nativeId);
    await expect(makeRuntime().brushPackProbe({ ...args, probe_attempt: 1 })).rejects.toThrow(/requires_completed_previous_probe/);
    nativeState = 'absent';
    await expect(makeRuntime().brushPackProbe(args)).rejects.toThrow(/execution_unresolved.*absent/);
    expect(native).toHaveBeenCalledTimes(1);
    nativeState = 'completed';
    expect(await makeRuntime().brushPackProbe(args)).toMatchObject({ stable_command_id: nativeId,
      receipt_state: 'completed', classification_status: 'unverified', preflight_eligible: false });
    expect(await makeRuntime().brushPackProbe(args)).toMatchObject({ stable_command_id: nativeId, replay: true, preflight_eligible: false });
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('does not admit an unrestorable baseline or certify a completed blank probe', async () => {
    const root = dir();
    runtimeFixtureRoot(root, 'Watercolor');
    const baseline = vi.mocked(uxpClient.invokeUxpGetBrushSettings);
    baseline.mockResolvedValueOnce({ ok: true, data: { preset: null, preset_identity: { status: 'unavailable' } } });
    vi.spyOn(uxpClient, 'invokeUxpListBrushPresets').mockResolvedValue({
      ok: true, data: { total: 1, presets: ['Watercolor'], truncated: false },
    });
    const bytes = jpeg.encode({ data: Buffer.alloc(16 * 16 * 4, 255), width: 16, height: 16 }, 80).data;
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockImplementation(async (_args, id) => {
      const data = { preset_identity_verified: true, preset_occurrence_verified: true, observed_preset: 'Watercolor',
        ...fixtureProbeExecution('Watercolor'), pixel_evidence: { target_status: 'no-effect',
          target_nontransparent_pixels_before: 0, target_nontransparent_pixels_after: 0,
          composite_status: 'no-effect', composite_changed_pixels: 0 },
        effective_settings: fullSettings(), preview: { whole: { base64: bytes.toString('base64') } }, layout: {} };
      return { ok: true, command_id: id, pre_dispatch_rejected: false, receipt: completedProbeReceipt(id, data), data };
    });
    const runtime = new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpReadinessProbe: async () => ({ ready: true, runtime_instance_witness: 'fixture-runtime' } as any),
      uxpCommandReceiptProbe: async () => ({ status: 'absent' }),
    });
    const args = { action: 'probe_media', preset_name: 'Watercolor', occurrence_index: 0 };
    const id = brushProbeCommandId('Watercolor', 0, 0);
    await expect(runtime.brushPackProbe(args)).rejects.toThrow('brush_probe_baseline_unverified');
    expect(readBrushProbeOperation(root, id)).toBeUndefined();
    expect(native).not.toHaveBeenCalled();
    expect(await runtime.brushPackProbe(args)).toMatchObject({ stable_command_id: id, classification_status: 'unverified', preflight_eligible: false });
    expect(readBrushProbeReceipt(id, { recordDirectory: root })).toBeUndefined();
    expect(await runtime.brushPackProbe(args)).toMatchObject({ replay: true, preflight_eligible: false });
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('records and reuses observed footprints without converting them to exact preset evidence; bounds search and rejects stale inventory', async () => {
    const root = dir();
    runtimeFixtureRoot(root, 'Wash');
    let names = ['Round Watercolor', 'Watercolor Wash', 'Watercolor Dry', 'Watercolor Soft', 'Watercolor Wet', 'Watercolor Grain', 'Duplicate', 'Duplicate'];
    vi.spyOn(uxpClient, 'invokeUxpListBrushPresets').mockImplementation(async () => ({ ok: true, data: { total: names.length, presets: names, truncated: false } }));
    const state = vi.spyOn(uxpClient, 'invokeUxpGetState').mockResolvedValue({ ok: true, data: { hasDocument: true } });
    const image = jpeg.encode({ data: Buffer.alloc(16 * 16 * 4, 255), width: 16, height: 16 }, 80).data;
    const raw = { currentToolOptions: { brush: { diameter: 25, texture: { name: 'sample' } }, opacity: 40 } };
    const sampleModes = { strokes: [{ size: 40, opacity: 100, flow: 100 }], dabs: [{ size: 18, opacity: 100, flow: 100 }, { size: 40, opacity: 35, flow: 35 }] };
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockImplementation(async (args, id) => {
      expect(args.footprint_only).toBe(true);
      const data = { operation: 'probe_media_brush', preset_name: args.preset_name, footprint_only: true, observed_preset: null, identity_readback: { selection: null, after_dabs: null, after_strokes: null },
        configuration_evidence: { raw_options: raw, stable_after_dabs: true, stable_after_strokes: true, sample_modes: sampleModes },
        restoration: { observed_configuration_verified: true, empty_workspace_verified: true, color_verified: true, preset_identity_verified: false },
        pixel_evidence: { target_status: 'changed', target_nontransparent_pixels_before: 0, target_nontransparent_pixels_after: 1, composite_status: 'changed', composite_changed_pixels: 1,
          dabs: { protocol: 'photoshop.footprint.target_pixels.v1', target_status: 'changed', target_changed_pixels: 1, component_size: 8 },
          strokes: { protocol: 'photoshop.footprint.target_pixels.v1', target_status: 'changed', target_changed_pixels: 1, component_size: 8 } },
        effective_settings: fullSettings(25), preview: { whole: { base64: image.toString('base64') } } };
      return { ok: true, command_id: id, pre_dispatch_rejected: false, receipt: completedProbeReceipt(id, data), data };
    });
    const runtime = new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpReadinessProbe: async () => ({ ready: true, runtime_instance_witness: 'fixture-runtime' } as any),
      uxpCommandReceiptProbe: async () => ({ status: 'absent' }),
    });
    const intent = 'watercolor wash';
    const args = { preset_name: 'Round Watercolor', occurrence_index: 0, footprint_only: true, footprint_intent: intent };
    await expect(runtime.brushPackProbe(args)).rejects.toThrow('brush_footprint_requires_empty_workspace');
    expect(native).not.toHaveBeenCalled();
    state.mockResolvedValue({ ok: true, data: { hasDocument: false } });
    const observed = await runtime.brushPackProbe(args);
    expect(observed).toMatchObject({ footprint_eligible: true, identity_claim: 'not-certified', preflight_eligible: false });
    const id = String(observed.stable_command_id);
    expect(readBrushProbeReceipt(id, { recordDirectory: root })).toBeUndefined();
    const inventory = await runtime.installedBrushInventory();
    const options = { recordDirectory: root, installedInventory: inventory };
    expect(executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: intent, candidate_limit: 8 }, options)).toMatchObject({ remaining_candidate_budget: 4, admitted_candidate_count: 1 });
    expect(executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: intent, candidate_limit: 8 }, options).candidates).toHaveLength(4);
    const recorded = executeBrushPackProfileAction({ action: 'record_footprint', footprint_intent: intent,
      profile: { probe_operation_id: id, observed: 'Observed translucent broken edge and layered wash', suitability: 'pass' } }, options);
    const profileId = (recorded.profile as { profile_id: string }).profile_id;
    expect(executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: intent }, options)).toMatchObject({ candidates: [], new_probes_needed: false, suggested_profile_id: profileId });
    await expect(runtime.brushPackProbe({ ...args, preset_name: 'Watercolor Wash' })).rejects.toThrow('brush_footprint_candidate_not_admissible');
    expect(resolveFootprintBinding(profileId, options)).toEqual({ profile_id: profileId, requested_preset: 'Round Watercolor', raw_options: raw, sample_modes: sampleModes });
    expect((recorded.profile as any).visual_traits).toBeUndefined();
    const fur = executeBrushPackProfileAction({ action: 'record_footprint', footprint_intent: 'fine fur tufts',
      profile: { probe_operation_id: id, observed: 'Several distinct fine parallel hair strands in a soft bundle', suitability: 'pass', visual_traits: { shape: 'bundle', edge: 'soft', weight: 'thin', continuity: 'continuous' } } }, options);
    const furId = (fur.profile as any).profile_id;
    const plan = executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: 'тонкие пряди шерсти' }, options);
    expect(plan).toMatchObject({ related_profiles: [{ profile_id: furId, requested_preset: 'Round Watercolor', matched_traits: ['shape=bundle', 'weight=thin'], suitability_for_new_intent: 'not-assessed' }] });
    expect(plan).not.toHaveProperty('suggested_profile_id');
    expect(plan.new_probes_needed).toBeNull();
    expect((plan.related_profiles as any[])[0].sample_modes).toEqual(sampleModes);
    expect(executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: 'тонкие пучки шерсти с мягким краем' }, options)).toMatchObject({ related_profiles: [{ profile_id: furId }] });
    expect(executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: 'широкий пучок с жёстким краем' }, options)).toMatchObject({ related_profiles: [] });
    expect(executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: 'fine fur tufts' }, options)).toMatchObject({ suggested_profile_id: furId });
    expect(() => executeBrushPackProfileAction({ action: 'record_footprint', footprint_intent: 'invalid traits', profile: { probe_operation_id: id, observed: 'Observed test stroke with traits', suitability: 'pass', visual_traits: { edge: 'maybe' } } }, options)).toThrow('brush_footprint_traits_invalid');
    // Exercise the real MCP tool handlers with native batch-level receipts,
    // including dynamic native command count for chunked dab groups.
    vi.spyOn(uxpClient, 'getUxpBridgeReadiness').mockResolvedValue({ ready: true, runtime_instance_witness: 'fixture-runtime' } as any);
    const receipt = (count: number, kind: 'strokes' | 'dabs') => ({ ok: true, data: { ok: true, history_committed: true,
      footprint_configuration_verified: true, footprint_profile_id: furId, executed_stroke_command_count: count, layer_id: 7,
      footprint_pixel_evidence: { protocol: 'photoshop.footprint.target_pixels.v1', target_status: 'changed', target_changed_pixels: 1, component_size: 8, document_width: 6000, document_height: 4000 },
      footprint_mode_evidence: { sample_modes: sampleModes[kind], applied_ranges: { size: { min: 4, max: 4 }, opacity: { min: 0, max: 100 }, flow: { min: 100, max: 100 } }, mode_relation: 'changed' } } });
    const strokes = vi.spyOn(uxpClient, 'invokeUxpPaintStrokes').mockImplementation(async input => {
      expect(input.footprint_binding?.sample_modes).toEqual(sampleModes);
      return receipt(input.strokes.length, 'strokes');
    });
    const dabs = vi.spyOn(uxpClient, 'invokeUxpPaintDabs').mockImplementation(async input => receipt(input.groups.length, 'dabs'));
    const tools = createPaintingTools({} as any, { backendFor: async () => ({ kind: 'uxp' }) } as any);
    const paint = tools.find(tool => tool.tool.name === 'photoshop_paint_strokes')!;
    const response = await paint.handler({ document_id: 42, layer_id: 7, footprint_profile_id: furId, strokes: [
      { points: [{ x: 5, y: 5 }, { x: 20, y: 20 }], size: 4, opacity: 100 },
      { points: [{ x: 20, y: 20 }, { x: 30, y: 30 }], size: 4, opacity: 0 },
    ] });
    expect(response.isError).not.toBe(true);
    const body = JSON.parse((response.content[0] as any).text);
    expect(body.summary).toContain('Executed 2 native stroke commands');
    expect(body.summary).not.toContain('Painted');
    expect(body.details).toMatchObject({ executed_stroke_command_count: 2, target_layer_pixel_change_verified: true, individual_marks_verified: false, composition_visibility_verified: false,
      footprint_mode_evidence: { configuration_mode: { size: 25, opacity: 40, flow: null }, sample: sampleModes.strokes[0], mode_relation: 'changed', artistic_result: 'not-assessed' } });
    expect(strokes).toHaveBeenCalledTimes(1);
    const dabResult = await tools.find(tool => tool.tool.name === 'photoshop_paint_dabs')!.handler({ document_id: 42, layer_id: 7, footprint_profile_id: furId,
      dabs: Array.from({ length: 13 }, (_, i) => ({ x: i + 1, y: 10, size: 4 })) });
    expect(dabResult.isError).not.toBe(true);
    expect(JSON.parse((dabResult.content[0] as any).text)).toMatchObject({ details: { dab_count: 13, executed_stroke_command_count: 2, group_count: 1, individual_marks_verified: false } });
    expect(dabs).toHaveBeenCalledTimes(2);
    expect(() => executeBrushPackProfileAction({ action: 'record_media', profile: { probe_operation_id: id } }, options)).toThrow('brush_pack_probe_receipt_not_found');
    expect(await runtime.brushPackProbe(args)).toMatchObject({ replay: true, footprint_eligible: true, preflight_eligible: false });
    expect(native).toHaveBeenCalledTimes(1);
    const operation = readBrushProbeOperation(root, id)!;
    const operationDir = path.join(root, 'probe-operations');
    const operationFile = path.join(operationDir, readdirSync(operationDir).find(name => name.endsWith('.json'))!);
    const originalOperation = readFileSync(operationFile, 'utf8');
    const oldResult = structuredClone(operation);
    if (oldResult.state !== 'completed') throw new Error('expected completed footprint operation');
    delete (oldResult.result.pixel_evidence as Record<string, unknown>).strokes;
    writeFileSync(operationFile, JSON.stringify(oldResult));
    expect(await runtime.brushPackProbe(args)).toMatchObject({ replay: true, footprint_eligible: false, classification_status: 'stale' });
    expect(native).toHaveBeenCalledTimes(1);
    writeFileSync(operationFile, originalOperation);
    for (const revision of ['runtime_revision', 'bridge_revision'] as const) {
      writeFileSync(operationFile, JSON.stringify({ ...operation, [revision]: 'obsolete-revision' }));
      const planned = executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: intent, candidate_presets: [args.preset_name] }, options);
      expect(planned).toMatchObject({ candidates: [args.preset_name], new_probes_needed: true, cached: [{ sample_current: false }, { sample_current: false }], related_profiles: [] });
      expect(planned.suggested_profile_id).toBeUndefined();
      expect(() => resolveFootprintBinding(profileId, options)).toThrow('brush_footprint_profile_stale_or_unsuitable');
    }
    writeFileSync(operationFile, originalOperation);
    const restartedInventory = resolveInstalledBrushInventory({ total: names.length, presets: names, truncated: false }, 'restarted-runtime');
    expect(restartedInventory.presets).toEqual(inventory.presets);
    expect(brushFootprintCatalogSha(restartedInventory)).toBe(brushFootprintCatalogSha(inventory));
    expect(restartedInventory.runtime_instance_witness).not.toBe(inventory.runtime_instance_witness);
    expect(restartedInventory.id).not.toBe(inventory.id);
    const restartedOptions = { ...options, installedInventory: restartedInventory };
    const restartedPlan = executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: intent, candidate_presets: [args.preset_name] }, restartedOptions);
    expect(restartedPlan).toMatchObject({ candidates: [args.preset_name], new_probes_needed: true, cached: [{ sample_current: false }, { sample_current: false }], related_profiles: [] });
    expect(restartedPlan.suggested_profile_id).toBeUndefined();
    expect(() => resolveFootprintBinding(profileId, restartedOptions)).toThrow('brush_footprint_profile_stale_or_unsuitable');
    names = [...names, 'Other'];
    const staleOptions = { ...options, installedInventory: await runtime.installedBrushInventory() };
    expect(() => resolveFootprintBinding(profileId, staleOptions)).toThrow('brush_footprint_profile_stale_or_unsuitable');
    expect(await runtime.brushPackProbe(args)).toMatchObject({ replay: true, footprint_eligible: false });
    await expect(runtime.brushPackProbe({ preset_name: args.preset_name, occurrence_index: 0 })).rejects.toThrow('brush_probe_mode_conflict');
    const search = 'long fur';
    const candidates = ['Watercolor Wash', 'Watercolor Dry', 'Watercolor Soft', 'Watercolor Wet', 'Watercolor Grain', 'Other'];
    await expect(runtime.brushPackProbe({ ...args, preset_name: candidates[0], footprint_intent: undefined })).rejects.toThrow('brush_footprint_intent_required');
    for (let i = 0; i < 5; i++) {
      await runtime.brushPackProbe({ ...args, preset_name: candidates[i], footprint_intent: search });
      const plan = executeBrushPackProfileAction({ action: 'plan_footprints', footprint_intent: ' LONG   FUR ', candidate_presets: candidates }, staleOptions);
      expect(plan.remaining_candidate_budget).toBe(4 - i);
      expect(plan.candidates).not.toContain(candidates[i]);
    }
    await expect(runtime.brushPackProbe({ ...args, preset_name: candidates[5], footprint_intent: search })).rejects.toThrow('brush_footprint_candidate_not_admissible');
    expect(native).toHaveBeenCalledTimes(6);
  });
  it('profiles installed presets through the public handler without importing a pack, and rejects stale or ambiguous evidence', async () => {
    const root = dir();
    runtimeFixtureRoot(root, 'Watercolor');
    let names = ['Watercolor', 'Duplicate', 'Duplicate'];
    vi.spyOn(uxpClient, 'invokeUxpListBrushPresets').mockImplementation(async () => ({
      ok: true, data: { total: names.length, presets: names, truncated: false },
    }));
    const rgba = Buffer.alloc(16 * 16 * 4, 255);
    const bytes = jpeg.encode({ data: rgba, width: 16, height: 16 }, 80).data;
    const native = vi.spyOn(uxpClient, 'invokeUxpProbeMediaBrush').mockImplementation(async (_args, id) => {
      const data = {
        preset_identity_verified: true, preset_occurrence_verified: true, observed_preset: 'Watercolor',
        ...fixtureProbeExecution('Watercolor'),
        effective_settings: fullSettings(), preview: { whole: { base64: bytes.toString('base64') } }, layout: {},
      };
      return { ok: true, command_id: id, pre_dispatch_rejected: false, receipt: completedProbeReceipt(id, data), data };
    });
    const runtime = new EmbeddedGuardRuntime(new ToolRegistry(), {
      runtimeDirectory: path.join(root, 'controller'), workspaceRoot: root, executionLeaseFile: path.join(root, 'execution.lock'),
      uxpReadinessProbe: async () => ({ ready: true, runtime_instance_witness: 'fixture-runtime' } as any),
      uxpCommandReceiptProbe: async () => ({ status: 'absent' }),
    });
    const handler = createGuardTools(runtime).find(tool => tool.tool.name === 'photoshop_guard_brush_pack_profile')!.handler;
    const call = async (args: Record<string, unknown>) => {
      const result = await handler(args);
      const block = result.content.find(item => item.type === 'text');
      return { result, body: JSON.parse(block?.type === 'text' ? block.text : '{}') };
    };
    const planned = await call({ action: 'plan', candidate_presets: ['Watercolor', 'Duplicate'], required_roles: ['atmosphere-soft'] });
    expect(planned.body).toMatchObject({ ok: true, complete: false, inventory_total: 3 });
    expect(planned.body.candidates.map((item: any) => item.preset_name)).toEqual(['Watercolor']);
    const ambiguous = await call({ action: 'probe_media', preset_name: 'Duplicate', occurrence_index: 0 });
    expect(ambiguous.body.message).toMatch(/identity_ambiguous/);
    expect(native).not.toHaveBeenCalled();
    const probed = await call({ action: 'probe_media', preset_name: 'Watercolor', occurrence_index: 0 });
    expect(probed.body).toMatchObject({ ok: true, installed_inventory_id: planned.body.installed_inventory_id, backend: 'uxp' });
    expect(probed.result.content.some(item => item.type === 'image')).toBe(true);
    expect(native).toHaveBeenCalledWith({ preset_name: 'Watercolor', occurrence_index: 0 }, expect.any(String));
    const completedCommand = probed.body.stable_command_id;
    names = [...names, 'Other'];
    const replayed = await call({ action: 'probe_media', preset_name: 'Watercolor', occurrence_index: 0 });
    expect(replayed.body).toMatchObject({ replay: true, stable_command_id: completedCommand,
      installed_inventory_id: planned.body.installed_inventory_id, preflight_eligible: false, classification_status: 'stale' });
    expect(native).toHaveBeenCalledTimes(1);
    const reprobed = await call({ action: 'probe_media', preset_name: 'Watercolor', occurrence_index: 0, probe_attempt: 1 });
    expect(reprobed.body).toMatchObject({ ok: true, probe_attempt: 1 });
    expect(reprobed.body.stable_command_id).not.toBe(completedCommand);
    expect(reprobed.body.installed_inventory_id).not.toBe(planned.body.installed_inventory_id);
    names = names.slice(0, 3);
    const classification = {
      probe_operation_id: probed.body.stable_command_id,
      usable_visual_intents: ['soft-transition'], material_roles: ['air'], mark_character: ['soft', 'glazing'],
      useful_scale_range: { min_px: 12, max_px: 120 }, edge_behavior: 'soft', buildup_behavior: 'glazing',
      rotation_meaningful: false, recommended_pressure_policy: 'native-preset', known_caveats: [],
    };
    expect((await call({ action: 'record_media', profile: { ...classification, brush_pack_id: packId } })).body.message)
      .toMatch(/receipt_conflict/);
    const recorded = await call({ action: 'record_media', profile: classification });
    expect(recorded.body.profile).toMatchObject({ installed_inventory_id: planned.body.installed_inventory_id, preset_name: 'Watercolor' });
    expect(recorded.body.profile).not.toHaveProperty('brush_pack_id');
    const observed = { preset_name: 'Watercolor', occurrence_index: 0, effective_settings: probed.body.effective_settings,
      backend: probed.body.backend, runtime_revision: probed.body.runtime_revision, bridge_revision: probed.body.bridge_revision };
    const build = (preset = observed) => call({ action: 'build_preflight', preset_states: [preset], required_roles: ['atmosphere-soft'] });
    const built = await build();
    expect(built.body).toMatchObject({ complete: true, brush_preflight: { inventory_total: 3, runtime_instance_witness: 'fixture-runtime' } });
    expect(built.body.brush_preflight).not.toHaveProperty('brush_pack_id');
    runtime.store.setArtRunState({ document_id: 42, process_dir: 'processes/installed-brush-profile-process/run-01',
      painting_profile: 'nontrivial_painting', brush_preflight: built.body.brush_preflight });
    expect(runtime.store.artRunState(42, undefined)?.brush_preflight).toMatchObject({
      inventory_scope: 'full', probe_inventory_id: planned.body.installed_inventory_id,
    });
    expect((await build({ ...observed, effective_settings: fullSettings(65) })).body.complete).toBe(false);
    names = [...names, 'Other'];
    expect((await build()).body.complete).toBe(false);
    names = names.slice(0, 3);
    writeFileSync(probed.body.evidence.preview_path, 'tampered');
    expect((await build()).body.complete).toBe(false);
    expect((await call({ action: 'probe_media', preset_name: 'Watercolor', occurrence_index: 0 })).body.message)
      .toMatch(/materialized_sha_mismatch/);
    rmSync(probed.body.evidence.preview_path);
    expect((await call({ action: 'probe_media', preset_name: 'Watercolor', occurrence_index: 0 })).body.message)
      .toMatch(/materialized_evidence_missing/);
    expect(native).toHaveBeenCalledTimes(2);
  });
  it('plans a bounded deterministic probe set from attributed presets instead of names', () => {
    const root = dir();
    seedPack(root, ['SoftMass Master', 'Hard Pencil', 'Mystery 03']);
    const result = planBrushPackProfiling({
      brush_pack_id: packId,
      preset_states: [state('SoftMass Master'), state('Hard Pencil'), state('Mystery 03')],
      candidate_limit: 2,
    }, profileOptions(root, ['SoftMass Master', 'Hard Pencil', 'Mystery 03']));
    expect(result.complete).toBe(false);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map(row => row.preset_name)).toEqual(['SoftMass Master', 'Hard Pencil']);
    expect(result.candidates[0]?.probe_cell).toMatchObject({
      isolated_dab: true,
      scales: ['small', 'medium', 'large'],
      overlap_build_up: true,
      directional_edge_test: true,
      pressure_response_when_available: true,
    });
  });

  it('invalidates cached profile use when effective settings or bridge revision changes', () => {
    const root = dir();
    seedPack(root, ['Brush A']);
    const options = profileOptions(root, ['Brush A']);
    recordMediaBrushProfile({
      ...seedVerifiedBrushProbe(root, packId, options.installedInventory, state('Brush A'), evidence(root, 'a')),
      usable_visual_intents: ['hard-edge'],
      material_roles: ['detail'],
      mark_character: ['hard'],
      useful_scale_range: { min_px: 10, max_px: 90 },
      edge_behavior: 'hard',
      buildup_behavior: 'opaque',
      rotation_meaningful: false,
      recommended_pressure_policy: 'native-preset',
      known_caveats: [],
    }, options);

    expect(planBrushPackProfiling({
      brush_pack_id: packId,
      preset_states: [state('Brush A')],
      required_roles: ['detail-edge'],
    }, options).complete).toBe(true);
    expect(planBrushPackProfiling({
      brush_pack_id: packId,
      preset_states: [state('Brush A', 65)],
      required_roles: ['detail-edge'],
    }, options).complete).toBe(false);
    expect(planBrushPackProfiling({
      brush_pack_id: packId,
      preset_states: [state('Brush A', 64, 'bridge-2')],
      required_roles: ['detail-edge'],
    }, options).complete).toBe(false);
  });

  it('rejects a profile whose materialized probe bytes do not match the recorded SHA', () => {
    const root = dir();
    seedPack(root, ['Brush A']);
    const ev = evidence(root, 'bad');
    writeFileSync(ev.preview_path, Buffer.from('replaced'));
    expect(() => recordMediaBrushProfile({
      brush_pack_id: packId,
      ...state('Brush A'),
      usable_visual_intents: ['texture'],
      material_roles: ['surface'],
      mark_character: ['textural'],
      useful_scale_range: { min_px: 20, max_px: 120 },
      edge_behavior: 'broken',
      buildup_behavior: 'granular',
      rotation_meaningful: true,
      recommended_pressure_policy: 'native-preset',
      known_caveats: [],
      evidence: ev,
    }, { recordDirectory: root })).toThrow(/sha_mismatch/);
  });

  it('records classification from a durable probe receipt without retyping preset/settings/provenance', () => {
    const root = dir();
    seedPack(root, ['Misleading SoftMass']);
    const ev = evidence(root, 'receipt');
    const options = profileOptions(root, ['Misleading SoftMass']);
    const verified = seedVerifiedBrushProbe(root, packId, options.installedInventory, state('Misleading SoftMass'), ev);
    const result = executeBrushPackProfileAction({
      action: 'record_media',
      profile: {
        probe_operation_id: verified.evidence.operation_id,
        usable_visual_intents: ['hard-edge'],
        material_roles: ['detail'],
        mark_character: ['hard'],
        useful_scale_range: { min_px: 8, max_px: 75 },
        edge_behavior: 'hard',
        buildup_behavior: 'opaque',
        rotation_meaningful: false,
        recommended_pressure_policy: 'native-preset',
        known_caveats: ['Poor for atmosphere'],
      },
    }, options) as any;
    expect(result.profile.preset_name).toBe('Misleading SoftMass');
    expect(result.profile.effective_settings).toEqual(fullSettings());
    expect(result.profile.evidence.preview_sha256).toBe(ev.preview_sha256);
  });

  it('builds durable brush_preflight roles from visual evidence and does not infer role from a misleading name', () => {
    const root = dir();
    const names = ['SoftMass Supreme', 'Knife Soft', 'Detail Wash', 'Texture Smooth'];
    seedPack(root, names);
    const options = profileOptions(root, names);
    const profiles = [
      ['SoftMass Supreme', ['hard-edge'], ['detail'], ['hard'], 'hard', 'opaque'],
      ['Knife Soft', ['atmospheric-mass', 'soft-transition'], ['air', 'opticalVeil'], ['soft'], 'soft', 'glazing'],
      ['Detail Wash', ['mass', 'painted-mass'], ['form'], ['smooth'], 'variable', 'layered'],
      ['Texture Smooth', ['broken-mass', 'texture'], ['surface'], ['broken', 'textural'], 'broken', 'granular'],
    ] as const;
    for (const [name, intents, materials, marks, edge, buildup] of profiles) {
      recordMediaBrushProfile({
        ...seedVerifiedBrushProbe(root, packId, options.installedInventory, state(name), evidence(root, name.replace(/\s+/g, '-'))),
        usable_visual_intents: [...intents],
        material_roles: [...materials],
        mark_character: [...marks],
        useful_scale_range: { min_px: 12, max_px: 160 },
        edge_behavior: edge,
        buildup_behavior: buildup,
        rotation_meaningful: marks.includes('broken' as any),
        recommended_pressure_policy: 'native-preset',
        known_caveats: [],
      }, options);
    }
    const states = names.map(name => state(name));
    const built = buildBrushPreflightFromProfiles({
      brush_pack_id: packId,
      inventory_total: options.installedInventory.presets.length,
      preset_states: states,
    }, options) as any;
    expect(built.complete).toBe(true);
    expect(built.brush_preflight.roles.find((role: any) => role.role_id === 'detail-edge').preferred_preset).toBe('SoftMass Supreme');
    expect(built.brush_preflight.roles.find((role: any) => role.role_id === 'atmosphere-soft').preferred_preset).toBe('Knife Soft');
    expect(built.brush_preflight.brush_pack_id).toBe(packId);
    expect(built.brush_preflight.roles.every((role: any) => role.profile_id.startsWith('media-profile-sha256:'))).toBe(true);

    const workspace = dir();
    const store = new SessionStore(path.join(workspace, 'controller'), {
      visualBarrierDirectory: path.join(workspace, 'barriers'),
      workspaceRoot: workspace,
    });
    const persisted = store.setArtRunState({
      document_id: 42,
      process_dir: 'processes/brush-profile-process/run-01',
      brush_preflight: built.brush_preflight,
    });
    expect(persisted.brush_preflight.brush_pack_id).toBe(packId);
    expect(persisted.brush_preflight.roles[0].profile_id).toMatch(/^media-profile-sha256:/);
  });

  it('reports missing role coverage instead of inventing unsupported brush roles', () => {
    const root = dir();
    seedPack(root, ['Only Texture']);
    const options = profileOptions(root, ['Only Texture']);
    recordMediaBrushProfile({
      ...seedVerifiedBrushProbe(root, packId, options.installedInventory, state('Only Texture'), evidence(root, 'only-texture')),
      usable_visual_intents: ['texture'],
      material_roles: ['surface'],
      mark_character: ['textural'],
      useful_scale_range: { min_px: 20, max_px: 100 },
      edge_behavior: 'broken',
      buildup_behavior: 'granular',
      rotation_meaningful: true,
      recommended_pressure_policy: 'native-preset',
      known_caveats: [],
    }, options);
    const built = buildBrushPreflightFromProfiles({
      brush_pack_id: packId,
      inventory_total: 2,
      preset_states: [state('Only Texture')],
    }, options) as any;
    expect(built.complete).toBe(false);
    expect(built.missing_role_coverage).toEqual(expect.arrayContaining(['broad-form', 'atmosphere-soft', 'detail-edge']));
  });

  it('ranks role candidates by probe-observed mark fit instead of profile-id/inventory order', () => {
    const root = dir();
    seedPack(root, ['Generic First', 'Broken Bristle']);
    const options = profileOptions(root, ['Generic First', 'Broken Bristle']);
    recordMediaBrushProfile({
      ...seedVerifiedBrushProbe(root, packId, options.installedInventory, state('Generic First'), evidence(root, 'generic-first')),
      usable_visual_intents: ['texture'], material_roles: ['organicInstances'], mark_character: ['smooth'],
      useful_scale_range: { min_px: 12, max_px: 180 }, edge_behavior: 'soft', buildup_behavior: 'glazing',
      rotation_meaningful: false, recommended_pressure_policy: 'none', known_caveats: [],
    }, options);
    recordMediaBrushProfile({
      ...seedVerifiedBrushProbe(root, packId, options.installedInventory, state('Broken Bristle'), evidence(root, 'broken-bristle')),
      usable_visual_intents: ['texture'], material_roles: ['organicInstances'], mark_character: ['broken', 'bristly', 'textural'],
      useful_scale_range: { min_px: 12, max_px: 180 }, edge_behavior: 'broken', buildup_behavior: 'granular',
      rotation_meaningful: true, recommended_pressure_policy: 'native-preset', known_caveats: [],
    }, options);

    const built = buildBrushPreflightFromProfiles({
      brush_pack_id: packId, inventory_total: options.installedInventory.presets.length,
      preset_states: [state('Generic First'), state('Broken Bristle')], required_roles: ['broken-texture'],
    }, options) as any;
    expect(built.complete).toBe(true);
    expect(built.brush_preflight.roles[0].preferred_preset).toBe('Broken Bristle');
    expect(built.brush_preflight.roles[0].alternative_presets).toEqual(['Generic First']);
    expect(built.brush_preflight.roles[0].candidate_evidence).toHaveLength(2);
    expect(built.brush_preflight.roles[0].candidate_evidence[0]).toMatchObject({
      preset_name: 'Broken Bristle',
      mark_character: ['broken', 'bristly', 'textural'],
      edge_behavior: 'broken',
      buildup_behavior: 'granular',
      rotation_meaningful: true,
      pressure_policy: 'native-preset',
      dynamics_capability: {
        native_pressure_size: true,
        native_pressure_opacity: false,
        simulated_pressure_size: false,
        simulated_pressure_opacity: false,
        rotation_meaningful: true,
        spacing_tunable: true,
        opacity_tunable: true,
        flow_tunable: true,
      },
    });
    expect(built.brush_preflight.roles[0].candidate_evidence[0].evidence_score)
      .toBeGreaterThan(built.brush_preflight.roles[0].candidate_evidence[1].evidence_score);

    const workspace = dir();
    const store = new SessionStore(path.join(workspace, 'controller'), {
      visualBarrierDirectory: path.join(workspace, 'barriers'), workspaceRoot: workspace,
    });
    const persisted = store.setArtRunState({
      document_id: 42,
      process_dir: 'processes/candidate-evidence-process/run-01',
      brush_preflight: built.brush_preflight,
    });
    expect(persisted.brush_preflight.roles[0].candidate_evidence[0]).toMatchObject({
      preset_name: 'Broken Bristle', profile_id: expect.stringMatching(/^media-profile-sha256:/),
      edge_behavior: 'broken', pressure_policy: 'native-preset',
      dynamics_capability: expect.objectContaining({ native_pressure_size: true, rotation_meaningful: true }),
    });
  });
});
