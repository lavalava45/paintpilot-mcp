import { getUxpBridgeReadiness, invokeUxpListBrushPresets } from '../platform/uxp-bridge-client.js';
import { resolveInstalledBrushInventory } from './brush-pack-profile.js';

/** Read a complete native catalog within one proven runtime incarnation. */
export async function observeBrushInventory(readiness = getUxpBridgeReadiness) {
  const before = await readiness({ forceRefresh: true });
  if (!before.ready || !before.runtime_instance_witness) throw new Error('installed_brush_inventory_runtime_unverified');
  const result = await invokeUxpListBrushPresets('', 10000);
  const after = await readiness({ forceRefresh: true });
  if (!result.ok || !result.data || !after.ready || before.runtime_instance_witness !== after.runtime_instance_witness)
    throw new Error('installed_brush_inventory_unavailable_or_runtime_changed');
  return resolveInstalledBrushInventory(result.data, before.runtime_instance_witness);
}
