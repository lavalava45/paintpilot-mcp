/** Executable brush mechanisms, not method labels, colors or numeric variants. */
export function paintTechniqueKeys(operation: Record<string, any>): string[] {
  const steps = operation.tool === 'photoshop_execute_visual_microplan'
    ? operation.args?.steps : [operation];
  if (!Array.isArray(steps)) return [];
  const keys = new Set<string>();
  for (const step of steps) {
    if (step?.tool === 'photoshop_paint_dabs') {
      if (!Array.isArray(step.args?.dabs) || !step.args.dabs.length) return [];
      keys.add('dabs');
    } else if (step?.tool === 'photoshop_paint_stamp_instances') {
      keys.add('stamp-instances');
    } else if (step?.tool === 'photoshop_paint_strokes') {
      const strokes = step.args?.strokes;
      if (!Array.isArray(strokes) || !strokes.length) return [];
      for (const stroke of strokes) {
        const mechanism = String(stroke?.tool ?? 'BRUSH').toUpperCase();
        if (mechanism === 'PENCIL' || mechanism === 'SMUDGE' || mechanism === 'ERASER') {
          keys.add(mechanism.toLowerCase());
          continue;
        }
        if (mechanism !== 'BRUSH') return [];
        const size = stroke?.dynamics?.size;
        const variableWidth = Array.isArray(size) && size.length === 2
          && size.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
          && size[0] !== size[1];
        keys.add(variableWidth ? 'variable-width-stroke' : 'constant-width-stroke');
      }
    }
  }
  return [...keys].sort();
}
