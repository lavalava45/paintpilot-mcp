import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, unlinkSync, rmdirSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { requireFootprintPaintEvidence } from '../src/tools/painting-tools.js';

const source = readFileSync(new URL('../uxp-plugin/main.js', import.meta.url), 'utf8').replace(/\npollLoop\(\);\s*$/, '\n');
type Bounds = { left: number; top: number; right: number; bottom: number };
type Pixel = [number, number, number, number];
const empty: Bounds = { left: 0, top: 0, right: 0, bottom: 0 };
const area = (b: Bounds) => (b.right - b.left) * (b.bottom - b.top);

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'paintpilot-tiles-'));
  const layer = { id: 7, boundsNoEffects: empty };
  const doc = { id: 42, layers: [layer] };
  const target = { doc, targetLayerId: 7, width: 6000, height: 4000 };
  const calls: Bounds[] = [];
  let disposals = 0;
  let dense = false;
  let fail = false;
  let pixelMap = new Map<string, Pixel>();
  const fsApi = { getTemporaryFolder: async () => ({ createFolder: async (name: string) => {
    const folder = path.join(root, name);
    mkdirSync(folder);
    return { delete: async () => rmdirSync(folder), createFile: async (name: string) => {
      const file = path.join(folder, name);
      return { write: async (data: ArrayBuffer) => writeFileSync(file, Buffer.from(data)),
        read: async () => { const data = readFileSync(file); return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); },
        delete: async () => unlinkSync(file) };
    } };
  } }) };
  const api = runInNewContext(source + '\n({ readFootprintTargetPixels, footprintTargetPixelEvidence });', {
    require: (name: string) => name === 'uxp' ? { entrypoints: { setup() {} }, storage: { localFileSystem: fsApi, formats: { binary: 'binary' } } }
      : name === 'photoshop' ? { app: { activeDocument: doc }, imaging: { getPixels: async (options: any) => {
        expect(options.documentID).toBe(42); expect(options.layerID).toBe(7); expect(options.applyAlpha).toBe(false);
        const requested = options.sourceBounds as Bounds;
        calls.push(requested);
        if (fail) throw new Error('native tile read failed');
        // The native Imaging API may trim to the subset containing pixels.
        const positions = [...pixelMap.keys()].map(key => key.split(',').map(Number)).filter(([x,y]) => x >= requested.left && x < requested.right && y >= requested.top && y < requested.bottom);
        const actual = dense ? requested : positions.length ? { left: Math.min(...positions.map(p => p[0])), top: Math.min(...positions.map(p => p[1])), right: Math.max(...positions.map(p => p[0])) + 1, bottom: Math.max(...positions.map(p => p[1])) + 1 }
          : { left: requested.left, top: requested.top, right: requested.left, bottom: requested.top };
        const bytes = new Uint8Array(area(actual) * 4);
        if (dense) bytes.fill(255);
        for (const [x,y] of positions) bytes.set(pixelMap.get(`${x},${y}`)!, ((y - actual.top) * (actual.right - actual.left) + x - actual.left) * 4);
        return { sourceBounds: actual, level: 0, imageData: { width: actual.right - actual.left, height: actual.bottom - actual.top,
          components: 4, componentSize: 8, getData: async () => bytes, dispose: () => { disposals++; } } };
      } } } : {},
  });
  return { api, target, layer, calls, root, disposals: () => disposals, set: (bounds: Bounds, pixels: [string, Pixel][], full = false) => { layer.boundsNoEffects = bounds; pixelMap = new Map(pixels); dense = full; },
    fail: () => { fail = true; }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe('native footprint tile comparison (simulated Imaging API)', () => {
  it('compares cropped and offset RGBA coverage, empty layer, expansion beyond mark radius and unchanged transparent RGB', async () => {
    const f = fixture();
    try {
      const before = await f.api.readFootprintTargetPixels(f.target);
      expect(f.calls).toHaveLength(0);
      f.set({ left: 510, top: 510, right: 5501, bottom: 3501 }, [['511,511', [1,2,3,255]], ['5500,3500', [4,5,6,128]]]);
      const result = await f.api.footprintTargetPixelEvidence(before, f.target);
      expect(result).toMatchObject({ target_status: 'changed', target_changed_pixels: 2, document_width: 6000, document_height: 4000 });
      await before.cleanup();
      const previous = await f.api.readFootprintTargetPixels(f.target);
      f.set({ left: 509, top: 509, right: 5502, bottom: 3502 }, [['511,511', [1,2,3,255]], ['5500,3500', [4,5,6,128]], ['509,509', [10,20,30,0]]]);
      expect(await f.api.footprintTargetPixelEvidence(previous, f.target)).toMatchObject({ target_status: 'no-effect', target_changed_pixels: 0 });
      f.set({ left: 510, top: 510, right: 5502, bottom: 3502 }, [['512,512', [1,2,3,255]], ['5500,3500', [4,5,6,255]]]);
      expect(await f.api.footprintTargetPixelEvidence(previous, f.target)).toMatchObject({ target_changed_pixels: 3 });
      await previous.cleanup();
      expect(readdirSync(f.root)).toEqual([]);
      expect(Math.max(...f.calls.map(area))).toBeLessThanOrEqual(512 * 512);
      expect(f.disposals()).toBe(f.calls.length);
    } finally { f.cleanup(); }
  });

  it('spools a full 24-million-pixel layer to disk and compares exact changes across tile boundaries with bounded reads', async () => {
    const f = fixture();
    try {
      const bounds = { left: 0, top: 0, right: 6000, bottom: 4000 };
      f.set(bounds, [], true);
      const before = await f.api.readFootprintTargetPixels(f.target);
      expect(before.tiles.size).toBe(96);
      for (const tile of before.tiles.values()) { expect(tile.file).toBeDefined(); expect(tile.bytes).toBeUndefined(); }
      f.set(bounds, [['511,511', [0,255,255,255]], ['512,512', [255,255,255,128]], ['5999,3999', [0,0,0,255]]], true);
      expect(await f.api.footprintTargetPixelEvidence(before, f.target)).toMatchObject({ target_status: 'changed', target_changed_pixels: 3 });
      expect(Math.max(...f.calls.map(area))).toBeLessThanOrEqual(512 * 512);
      expect(f.calls).toHaveLength(192);
      expect(f.disposals()).toBe(192);
      await before.cleanup();
      expect(readdirSync(f.root)).toEqual([]);
    } finally { f.cleanup(); }
  }, 60000);

  it('rejects native read failure rather than interpreting it as transparent or unchanged', async () => {
    const f = fixture();
    try {
      f.set({ left: 10, top: 10, right: 11, bottom: 11 }, [['10,10', [1,2,3,255]]]);
      const before = await f.api.readFootprintTargetPixels(f.target);
      f.fail();
      await expect(f.api.footprintTargetPixelEvidence(before, f.target)).rejects.toThrow('native tile read failed');
      await before.cleanup();
    } finally { f.cleanup(); }
  });
});

it('MCP accepts exact positive evidence above the legacy document cap and rejects contradictory dimensions and empty batches', () => {
  const evidence = { protocol: 'photoshop.footprint.target_pixels.v1', target_status: 'changed', target_changed_pixels: 24000000, component_size: 8, document_width: 6000, document_height: 4000, tile_size: 512 };
  const receipt = { ok: true, history_committed: true, footprint_configuration_verified: true, footprint_profile_id: 'p', footprint_pixel_evidence: evidence };
  expect(requireFootprintPaintEvidence(receipt, 'p')).toEqual(evidence);
  for (const invalid of [{ target_changed_pixels: 24000001 }, { document_height: 0 }, { document_width: undefined }, { target_changed_pixels: 0 }, { target_status: 'no-effect' }]) {
    expect(() => requireFootprintPaintEvidence({ ...receipt, footprint_pixel_evidence: { ...evidence, ...invalid } }, 'p')).toThrow('brush_footprint_execution_unverified');
  }
  expect(() => requireFootprintPaintEvidence({ ...receipt, ok: false, history_committed: false, footprint_pixel_evidence: { ...evidence, target_changed_pixels: 0, target_status: 'no-effect' } }, 'p')).toThrow('brush_footprint_no_pixel_effect');
});
