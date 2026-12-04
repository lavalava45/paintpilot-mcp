import { describe, expect, it } from 'vitest';
import { ToolRegistry, type ToolDefinition } from '../src/core/tool-registry.js';
import {
  paintingMethodCapabilities,
  selectPaintingConstructionMethod,
  selectPaintingMethod,
} from '../src/core/painting-method-palette.js';
import { projectStyleMethodTraitEvidence } from '../src/core/style-contract-runtime.js';
import { createMethodPaletteTools } from '../src/tools/method-palette-tools.js';

function fakeTool(name: string): ToolDefinition {
  return {
    tool: { name, description: name, inputSchema: { type: 'object', properties: {} } },
    handler: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }),
  };
}

function registryWithRuntimePalette(): ToolRegistry {
  const registry = new ToolRegistry();
  const names = [
    'photoshop_paint_strokes',
    'photoshop_paint_regions',
    'photoshop_paint_dabs',
    'photoshop_set_brush',
    'photoshop_list_brush_presets',
    'photoshop_select_brush_preset',
    'photoshop_apply_gradient_mask',
    'photoshop_create_layer_mask',
    'photoshop_select_rectangle',
    'photoshop_select_ellipse',
    'photoshop_select_subject',
    'photoshop_feather_selection',
    'photoshop_apply_gaussian_blur',
    'photoshop_apply_smart_blur',
    'photoshop_apply_sharpen',
    'photoshop_apply_high_pass',
    'photoshop_apply_noise',
    'photoshop_adjust_curves',
    'photoshop_auto_levels',
    'photoshop_create_layer',
    'photoshop_fill_layer',
    'photoshop_paint_color_gradient',
    'photoshop_set_layer_blend_mode',
    'photoshop_move_layer',
    'photoshop_scale_layer',
    'photoshop_rotate_layer',
    'photoshop_content_aware_fill',
  ];
  for (const name of names) registry.register(name, fakeTool(name));
  return registry;
}

describe('painting method capability map', () => {
  it.each([
    [{ construction_role: 'continuous-field', impact_class: 'construct' }, 'continuous-color-field'],
    [{ construction_role: 'continuous-field', impact_class: 'construct', preferred_method_id: 'installed-brush-preset' }, 'installed-brush-preset'],
    [{ construction_role: 'volumetric-soft-mass', impact_class: 'construct' }, 'installed-brush-preset'],
  ] as const)('routes authored field/brush/volume choices without dispatching Photoshop: %j', async (args, expected) => {
    const registry = registryWithRuntimePalette();
    const select = createMethodPaletteTools(registry).find(tool => tool.tool.name === 'photoshop_select_painting_method')!;
    const response = await select.handler(args);
    expect(response.isError).not.toBe(true);
    const payload = JSON.parse(response.content[0]!.type === 'text' ? response.content[0]!.text : '{}');
    expect(payload.selection.selected.id).toBe(expected);
  });
  it('keeps a uniform continuous field as an explicit fill instead of forcing a gradient', () => {
    const selected = selectPaintingConstructionMethod(registryWithRuntimePalette(), 'continuous-field', 'construct', [], {
      executionTools: ['photoshop_fill_layer'],
    });
    expect(selected.selected.id).toBe('continuous-color-field');
    expect(selected.selected.executionTools).toContain('photoshop_fill_layer');
  });

  it('reports unsupported methods explicitly instead of inventing runtime support', () => {
    const registry = registryWithRuntimePalette();
    const capabilities = paintingMethodCapabilities(registry);
    const clone = capabilities.find(capability => capability.id === 'clone-stamp');
    const mixer = capabilities.find(capability => capability.id === 'mixer-brush');
    const radial = capabilities.find(capability => capability.id === 'radial-gradient');
    expect(clone?.availability).toBe('unavailable');
    expect(mixer?.availability).toBe('unavailable');
    expect(radial?.availability).toBe('unavailable');
    expect(clone?.availabilityReason).toMatch(/No dedicated Clone Stamp/);
  });

  it('reports every generative painting method as explicitly unavailable by contract', () => {
    const registry = registryWithRuntimePalette();
    const generative = paintingMethodCapabilities(registry)
      .filter(capability => capability.methodClass === 'generative');

    expect(generative.map(capability => capability.id).sort()).toEqual([
      'generate-image',
      'generative-expand',
      'generative-fill',
      'generative-remove',
      'generative-upscale',
    ]);
    expect(generative).toHaveLength(5);
    for (const capability of generative) {
      expect(capability.availability).toBe('unavailable');
      expect(capability.availabilityReason).toMatch(/Disabled by contract/);
    }

    const nonGenerative = paintingMethodCapabilities(registry)
      .filter(capability => capability.methodClass !== 'generative');
    expect(nonGenerative.find(capability => capability.id === 'pencil-line')?.availability).toBe('available');
    expect(nonGenerative.find(capability => capability.id === 'region-block-in')?.availability).toBe('available');
    expect(nonGenerative.find(capability => capability.id === 'smudge-shape')?.availability).toBe('available');
  });

  it('marks installed textured brush selection conditional rather than guaranteed', () => {
    const registry = registryWithRuntimePalette();
    const capability = paintingMethodCapabilities(registry)
      .find(item => item.id === 'installed-brush-preset');
    expect(capability?.availability).toBe('conditional');
    expect(capability?.preparationTools).toEqual(['photoshop_select_brush_preset']);
    expect(capability?.conditionalTools).toContain('photoshop_list_brush_presets');
  });

  it('routes different artistic tasks to different executable methods', () => {
    const registry = registryWithRuntimePalette();
    expect(selectPaintingMethod(registry, 'line', 'construct').selected.id).toBe('hard-brush-line');
    expect(selectPaintingMethod(registry, 'mass', 'construct').selected.id).toBe('installed-brush-preset');
    expect(selectPaintingMethod(registry, 'mass', 'construct', [], { stage: 'RECOGNITION_BLOCK_IN' }).selected.id).toBe('installed-brush-preset');
    expect(selectPaintingMethod(registry, 'painted-mass', 'construct').selected.id).toBe('installed-brush-preset');
    expect(selectPaintingMethod(registry, 'broken-mass', 'construct').selected.id).toBe('installed-brush-preset');
    expect(selectPaintingMethod(registry, 'smooth', 'transition').selected.id).toBe('smudge-shape');
    expect(selectPaintingMethod(registry, 'continuous-field', 'construct').selected.id).toBe('continuous-color-field');
    expect(selectPaintingMethod(registry, 'sharpen', 'edge').selected.id).toBe('unsharp-sharpen');
    expect(selectPaintingMethod(registry, 'light-sculpt', 'tone').selected.id).toBe('dodge-burn-layer');
    expect(selectPaintingMethod(registry, 'tonal-contrast', 'tone').selected.id).toBe('curves-tone');
    expect(selectPaintingMethod(registry, 'move-scale-rotate', 'transform').selected.id).toBe('transform-layer');
    expect(selectPaintingMethod(registry, 'remove-distraction', 'cleanup').selected.id).toBe('content-aware-cleanup');
  });

  it('selects subject-agnostic construction roles before concrete Photoshop mechanisms', () => {
    const registry = registryWithRuntimePalette();
    // Unrelated subject-neutral fixtures: a planar field, a soft volume, and an optical veil.
    const structuredMass = selectPaintingConstructionMethod(registry, 'structured-mass', 'construct', [], { stage: 'GLOBAL_BLOCK_IN' });
    const planarField = selectPaintingConstructionMethod(registry, 'continuous-field', 'construct');
    const softVolume = selectPaintingConstructionMethod(registry, 'volumetric-soft-mass', 'construct');
    const opticalVeil = selectPaintingConstructionMethod(registry, 'optical-veil', 'construct');

    expect(structuredMass).toMatchObject({ constructionRole: 'structured-mass', visualIntent: 'mass' });
    expect(structuredMass.selected.id).toBe('installed-brush-preset');
    expect(planarField).toMatchObject({ constructionRole: 'continuous-field', visualIntent: 'continuous-field' });
    expect(planarField.selected.id).toBe('continuous-color-field');
    expect(softVolume).toMatchObject({ constructionRole: 'volumetric-soft-mass', visualIntent: 'painted-mass' });
    expect(softVolume.selected.methodClass).not.toMatch(/blur|smudge/);
    expect(opticalVeil).toMatchObject({ constructionRole: 'optical-veil', visualIntent: 'atmospheric-mass' });
    expect(opticalVeil.selected.visualIntents).toContain('atmospheric-mass');
    expect(opticalVeil.selected.id).not.toBe('soft-brush-build');
  });

  it('opens shape modelling and continuous fields to brush construction without rewriting valid region actions', () => {
    const registry = registryWithRuntimePalette();
    expect(selectPaintingConstructionMethod(registry, 'structured-mass', 'construct', [], {
      stage: 'GLOBAL_BLOCK_IN',
    }).selected.id).toBe('installed-brush-preset');
    expect(selectPaintingConstructionMethod(registry, 'structured-mass', 'construct', [], {
      stage: 'SHAPE', executionTools: ['photoshop_paint_regions'],
    }).selected.id).toBe('region-block-in');
    expect(selectPaintingConstructionMethod(registry, 'continuous-field', 'construct', [], {
      executionTools: ['photoshop_paint_strokes'],
    }).selected.id).toBe('installed-brush-preset');
    expect(selectPaintingConstructionMethod(registry, 'volumetric-soft-mass', 'construct', [], {
      executionTools: ['photoshop_paint_dabs'],
    }).selected.id).toBe('soft-brush-build');
    const painted = projectStyleMethodTraitEvidence({ mark_visibility: 'retain visible directional brush marks' }, {
      stage: 'SHAPE', methodClass: 'paint',
    });
    expect(selectPaintingConstructionMethod(registry, 'continuous-field', 'construct', [], {
      styleTraitEvidence: painted,
    }).selected.id).toBe('installed-brush-preset');
  });

  it('honors compatible continuous-field preferences in the planning tool and rejects avoided or incompatible choices', async () => {
    const registry = registryWithRuntimePalette();
    const select = createMethodPaletteTools(registry).find(tool => tool.tool.name === 'photoshop_select_painting_method')!;
    const result = await select.handler({
      construction_role: 'continuous-field', impact_class: 'construct', preferred_method_id: 'installed-brush-preset',
    });
    const payload = JSON.parse(result.content[0]!.type === 'text' ? result.content[0]!.text : '{}');
    expect(payload.selection.selected.id).toBe('installed-brush-preset');
    expect(() => selectPaintingConstructionMethod(registry, 'continuous-field', 'construct', ['installed-brush-preset'], {
      preferredMethodId: 'installed-brush-preset',
    })).toThrow(/avoided/);
    expect(() => selectPaintingConstructionMethod(registry, 'continuous-field', 'construct', [], {
      preferredMethodId: 'region-block-in',
    })).toThrow(/incompatible/);
  });

  it('exposes construction-role selection through the planning tool without requiring a visual intent', async () => {
    const registry = registryWithRuntimePalette();
    const select = createMethodPaletteTools(registry).find(tool => tool.tool.name === 'photoshop_select_painting_method')!;
    const result = await select.handler({ construction_role: 'continuous-field', impact_class: 'construct' });
    const payload = JSON.parse(result.content[0]!.type === 'text' ? result.content[0]!.text : '{}');
    expect(payload.selection).toMatchObject({
      constructionRole: 'continuous-field',
      visualIntent: 'continuous-field',
      selected: { id: 'continuous-color-field' },
    });
    expect(payload.selection.selected.primaryTool).toBe('photoshop_paint_color_gradient');
    expect(payload.selection.selected.limitations.join(' ')).toContain('cool-to-warm poster background');
    expect(payload.selection.selected.limitations.join(' ')).toContain('visible handwork');
    expect(payload.selection.selected.limitations.join(' ')).toContain('Do not generalize');
  });

  it('keeps verification expectations in the same authoritative intent-to-method map', () => {
    const registry = registryWithRuntimePalette();
    const capabilities = paintingMethodCapabilities(registry);
    expect(capabilities.every(capability => capability.verificationExpectation.evidence === 'before-after-preview')).toBe(true);
    expect(capabilities.every(capability => capability.verificationExpectation.expectedSignals.length > 0)).toBe(true);

    const brush = capabilities.find(capability => capability.id === 'hard-brush-line');
    const mask = capabilities.find(capability => capability.id === 'gradient-mask');
    const transform = capabilities.find(capability => capability.id === 'transform-layer');
    const curves = capabilities.find(capability => capability.id === 'curves-tone');

    expect(brush?.verificationExpectation.stateReadback?.join(' ')).toMatch(/effective brush settings/i);
    expect(mask?.verificationExpectation.stateReadback?.join(' ')).toMatch(/layer\/mask identity/i);
    expect(transform?.verificationExpectation.scope).toBe('whole-frame');
    expect(transform?.verificationExpectation.stateReadback?.join(' ')).toMatch(/document\/layer identity/i);
    expect(curves?.verificationExpectation.expectedSignals.join(' ')).toMatch(/tonal\/light relationship/i);
  });

  it('covers the roadmap artistic-operation families with executable methods or explicit fallbacks', () => {
    const registry = registryWithRuntimePalette();
    const capabilities = paintingMethodCapabilities(registry);
    const available = (id: string) => capabilities.find(capability => capability.id === id);

    expect(available('curves-tone')).toMatchObject({
      primaryTool: 'photoshop_adjust_curves',
      availability: 'available',
    });
    expect(available('gradient-mask')).toMatchObject({
      primaryTool: 'photoshop_apply_gradient_mask',
      preparationTools: ['photoshop_create_layer_mask'],
      availability: 'available',
    });
    expect(available('continuous-color-field')).toMatchObject({
      primaryTool: 'photoshop_paint_color_gradient',
      availability: 'available',
      methodClass: 'gradient',
    });
    expect(available('blend-mode')).toMatchObject({
      primaryTool: 'photoshop_set_layer_blend_mode',
      availability: 'available',
    });
    expect(available('transform-layer')).toMatchObject({
      primaryTool: 'photoshop_move_layer',
      executionTools: ['photoshop_move_layer', 'photoshop_scale_layer', 'photoshop_rotate_layer', 'photoshop_transform_layer'],
      availability: 'available',
    });
    expect(available('soft-brush-build')?.visualIntents).toContain('light-sculpt');
    expect(available('selection-mask')?.visualIntents).toContain('isolate-region');
    expect(available('smudge-shape')?.visualIntents).toContain('soft-transition');
  });

  it('does not fall back to a round/soft brush unconditionally', () => {
    const registry = registryWithRuntimePalette();
    const selections = [
      selectPaintingMethod(registry, 'line', 'construct'),
      selectPaintingMethod(registry, 'mass', 'construct'),
      selectPaintingMethod(registry, 'mask-fade', 'transition'),
      selectPaintingMethod(registry, 'tonal-contrast', 'tone'),
      selectPaintingMethod(registry, 'move-scale-rotate', 'transform'),
    ];
    expect(selections.map(value => value.selected.id)).toEqual([
      'hard-brush-line',
      'installed-brush-preset',
      'gradient-mask',
      'curves-tone',
      'transform-layer',
    ]);
    expect(selections.filter(value => value.selected.id === 'soft-brush-build')).toHaveLength(0);
  });

  it('uses explicit fallback when a preferred method is avoided', () => {
    const registry = registryWithRuntimePalette();
    const selection = selectPaintingMethod(registry, 'line', 'construct', ['pencil-line']);
    expect(selection.selected.id).toBe('hard-brush-line');
    expect(selection.rejected).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'pencil-line', reason: 'explicitly avoided by caller' }),
    ]));
  });

  it('same mass task selects different executable methods under contrasting open-ended mark evidence', () => {
    const registry = registryWithRuntimePalette();
    const visibleMarks = projectStyleMethodTraitEvidence({
      mark_visibility: 'retain visible directional brush marks',
    }, { stage: 'GLOBAL_BLOCK_IN', changeDomains: ['shape'], methodClass: 'paint' });
    const solidCoverage = projectStyleMethodTraitEvidence({
      mark_visibility: 'smooth continuous solid coverage with hidden individual marks',
    }, { stage: 'GLOBAL_BLOCK_IN', changeDomains: ['shape'], methodClass: 'paint' });

    const painterly = selectPaintingMethod(registry, 'mass', 'construct', [], {
      stage: 'GLOBAL_BLOCK_IN', styleTraitEvidence: visibleMarks,
    });
    const flat = selectPaintingMethod(registry, 'mass', 'construct', [], {
      stage: 'GLOBAL_BLOCK_IN', styleTraitEvidence: solidCoverage,
    });

    expect(painterly.selected.id).toBe('installed-brush-preset');
    expect(flat.selected.id).toBe('region-block-in');
    expect(flat.fallbacks.some(method => method.id === 'hard-brush-line')).toBe(false);
    for (const selection of [painterly, flat]) {
      expect(selection.fallbacks.every(method => method.visualIntents.includes('mass')
        && method.impactClasses.includes('construct'))).toBe(true);
    }
  });

  it('irrelevant/unknown style evidence does not perturb default method ordering', () => {
    const registry = registryWithRuntimePalette();
    const noEvidence = projectStyleMethodTraitEvidence({
      custom_unseen_style_field: 'visible painterly named-style bait',
      finish_criteria: 'retain brush marks at final review',
    }, { stage: 'GLOBAL_BLOCK_IN', changeDomains: ['layout'] });
    expect(noEvidence).toEqual([]);
    expect(selectPaintingMethod(registry, 'mass', 'construct', [], {
      stage: 'GLOBAL_BLOCK_IN', styleTraitEvidence: noEvidence,
    }).selected.id).toBe('installed-brush-preset');
  });

  it('does not promote an incompatible line method when all mass methods are excluded', () => {
    const registry = registryWithRuntimePalette();
    expect(() => selectPaintingMethod(registry, 'mass', 'construct', [
      'installed-brush-preset', 'region-block-in',
    ])).toThrow('No available method for visual_intent=mass, impact_class=construct');
    expect(() => selectPaintingMethod(registry, 'directional-mass', 'construct', [
      'installed-brush-preset',
    ])).toThrow('No available method for visual_intent=directional-mass, impact_class=construct');
  });

  it('keeps explicit and automatic selection under the same intent/impact contract', () => {
    const registry = registryWithRuntimePalette();
    expect(() => selectPaintingMethod(registry, 'mass', 'construct', [], {
      preferredMethodId: 'hard-brush-line',
    })).toThrow('incompatible');
    const selected = selectPaintingMethod(registry, 'mass', 'construct', ['installed-brush-preset']);
    expect(selected.selected.id).toBe('region-block-in');
    expect(selected.selected.visualIntents).toContain('mass');
    expect(selected.fallbacks.every(method => method.visualIntents.includes('mass'))).toBe(true);
  });

  it('exposes capability and selection as read-only MCP tools', async () => {
    const registry = registryWithRuntimePalette();
    const tools = createMethodPaletteTools(registry);
    const get = tools.find(tool => tool.tool.name === 'photoshop_get_painting_method_capabilities');
    const select = tools.find(tool => tool.tool.name === 'photoshop_select_painting_method');
    expect(get && select).toBeTruthy();

    const selected = await select!.handler({ visual_intent: 'line', impact_class: 'construct' });
    const text = selected.content.find(item => item.type === 'text');
    const body = JSON.parse(text && 'text' in text ? text.text : '{}');
    expect(body.ok).toBe(true);
    expect(body.selection.selected.id).toBe('hard-brush-line');
    expect(body.selection.selected.primaryTool).toBe('photoshop_paint_strokes');
    expect(body.selection.selected.executionHints.stroke_tool).toBe('BRUSH');
    expect(body.selection.selected.verificationExpectation.evidence).toBe('before-after-preview');
  });
});
