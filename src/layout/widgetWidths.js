export const GRID_COLUMNS = 32;
export const MAX_WIDGET_SPAN = GRID_COLUMNS - 2;

export function widthLimits(widget) {
  return {
    min: Math.max(1, widget.minSpan ?? 1),
    max: Math.min(MAX_WIDGET_SPAN, widget.maxSpan ?? MAX_WIDGET_SPAN),
  };
}

export function fitsWidth(widget, span) {
  const { min, max } = widthLimits(widget);
  return Number.isInteger(span) && span >= min && span <= max;
}
