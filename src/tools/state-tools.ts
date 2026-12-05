import { PHOTOSHOP_DRAWING_ROUTE } from '../prompts/host-guidance.js';
import type { ToolDefinition, ToolHandler } from '../core/tool-registry.js';
import type { PhotoshopConnection } from '../platform/connection.js';
import { PhotoshopBackendRouter } from '../platform/photoshop-backend.js';
import { runCapabilities, runPreview, runStateRead } from './state-operations.js';
import { MANUAL_EDIT_BOUNDS_SCHEMA } from '../core/scene-ownership-plan.js';

type InputSchema = ToolDefinition['tool']['inputSchema'];

function stateTool(
  name: string,
  description: string,
  inputSchema: InputSchema,
  handler: ToolHandler
): ToolDefinition {
  return { tool: { name, description, inputSchema }, handler };
}

const EMPTY_INPUT: InputSchema = { type: 'object', properties: {} };
const REGION_SCHEMA = {
  type: 'object' as const,
  description: 'Optional local crop in source-document pixel coordinates.',
  properties: {
    left: { type: 'number' as const }, top: { type: 'number' as const },
    right: { type: 'number' as const }, bottom: { type: 'number' as const },
  },
  required: ['left', 'top', 'right', 'bottom'],
  additionalProperties: false,
};

const PREVIEW_INPUT: InputSchema = {
  type: 'object',
  properties: {
    max_dimension_px: { type: 'number', description: 'Maximum long edge in pixels (default 1024)', default: 1024 },
    quality: { type: 'number', description: 'JPEG quality 1–12 (default 8)', minimum: 1, maximum: 12, default: 8 },
    materialize_path: { type: 'string', description: 'Optional absolute path for persisting the whole preview JPEG.' },
    include_image: {
      type: 'boolean',
      description: 'Include the JPEG as an MCP image block. In Guard-required model-facing calls this defaults to false; pass true explicitly when image delivery is required.',
    },
    focus_region: REGION_SCHEMA,
    focus_max_dimension_px: { type: 'number', description: 'Maximum long edge for focus_region (default 1200)', default: 1200 },
    include_edit_topology: { type: 'boolean', description: 'Guard-derived optional actual layer tree from the same preview modal.' },
    edit_underlay_checks: { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: false, required: ['semantic_id','layer_id','bounds'], properties: { semantic_id: { type: 'string' }, layer_id: { type: 'integer', minimum: 1 }, bounds: MANUAL_EDIT_BOUNDS_SCHEMA } } },
  },
};

export function createStateTools(
  connection: PhotoshopConnection,
  router = new PhotoshopBackendRouter(connection)
): ToolDefinition[] {
  return [
    stateTool(
      'photoshop_get_state',
      PHOTOSHOP_DRAWING_ROUTE + ' Read current document/layer/selection state without mutation; establish or recover the document target.',
      EMPTY_INPUT,
      () => runStateRead(router)
    ),
    stateTool(
      'photoshop_get_preview',
      'Capture a JPEG preview of the active/pinned document, optionally with a local focus crop or materialized filesystem copy.',
      PREVIEW_INPUT,
      (args) => runPreview(router, args)
    ),
    stateTool(
      'photoshop_get_capabilities',
      'Report version-derived Photoshop feature flags plus current UXP bridge availability. Use for installation/version compatibility and whether the UXP bridge is reachable; use photoshop_get_version for version alone, photoshop_guard_capabilities for Guard rules/exact command schemas, and photoshop_get_painting_method_capabilities for registered painting methods. Takes no arguments. Reads the detected Photoshop version and probes bridge reachability without painting or changing document state. Returns JSON with version and features, including uxp_bridge_reachable; neural_filters is gated by bridge reachability and the version-derived UXP flag. Feature flags are not proof that a particular document operation will succeed or that Guard permits direct mutation. Detection/probe failures return the structured error response.',
      EMPTY_INPUT,
      () => runCapabilities(connection)
    ),
  ];
}
