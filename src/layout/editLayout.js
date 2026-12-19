import { isActionWidget, restoreActionWidget } from './actionWidgets.js';
import { closestGroupSpan, fitsGroupWidth, isWidgetGroup, restoreGroup } from './widgetGroups.js';
import { fitsWidth, GRID_COLUMNS, widthLimits } from './widgetWidths.js';
import { isRepeatableUtilityWidget, restoreLocalPlugin, restoreUtilityWidget } from './pluginDefinitions.js';
import { normalizeMediaSettings } from './mediaSettings.js';

export { GRID_COLUMNS };
export const isFixedWidget = (widget) => widget.type === 'collapse';
export const canResizeWidget = (widget) => !isFixedWidget(widget) && widget.resizable !== false &&
  (widget.minSpan === undefined || widget.minSpan !== widget.maxSpan || widget.placement.span !== widget.minSpan);

export function serializeLayoutWidget({ id, placement, type, settings, members, pluginId, settingsVersion, displayLabel, grants }) {
  return {
    id,
    column: placement.column,
    span: placement.span,
    ...(isActionWidget({ type }) || type === 'media' ? { type, settings } : {}),
    ...(isRepeatableUtilityWidget({ type }) ? { type, ...(type === 'clock' && { settings }) } : {}),
    ...(type === 'local-plugin' ? { type, pluginId, settings, settingsVersion, displayLabel, grants } : {}),
    ...(type === 'widget-group' ? { type, members: members.map(serializeLayoutWidget) } : {}),
  };
}

function restoreWidgetSpan(widget, span) {
  if (!canResizeWidget(widget) || !Number.isInteger(span)) return widget;
  const { min, max } = widthLimits(widget);
  const clampedSpan = Math.max(min, Math.min(max, span));
  return (isWidgetGroup(widget) ? fitsGroupWidth(widget, clampedSpan) : fitsWidth(widget, clampedSpan))
    ? { ...widget, placement: { ...widget.placement, span: clampedSpan } }
    : widget;
}

function restoreSavedSpan(widget, span) {
  if (widget.type === 'local-plugin' && Number.isInteger(span) && span >= 1 && span <= GRID_COLUMNS - 2) {
    return { ...widget, placement: { ...widget.placement, span } };
  }
  return restoreWidgetSpan(widget, span);
}

export function resizeWidget(widgets, id, requestedSpan) {
  const widget = widgets.find((item) => item.id === id);
  if (!widget || !canResizeWidget(widget)) return widgets;
  const { column } = widget.placement;
  const nextColumn = widgets.reduce((right, item) => item.placement.column > column
    ? Math.min(right, item.placement.column) : right, GRID_COLUMNS);
  const { min, max } = widthLimits(widget);
  const available = Math.min(max, nextColumn - column);
  const span = isWidgetGroup(widget)
    ? closestGroupSpan(widget, requestedSpan, available)
    : available < min ? null : Math.max(min, Math.min(available, requestedSpan));
  if (span === null || span === widget.placement.span) return widgets;
  return widgets.map((item) => item.id === id ? restoreWidgetSpan(item, span) : item);
}

// Keep the existing spacing wherever possible while opening a slot at the drop point.
export function placeWidget(widgets, widget, targetColumn, { fitGap = false } = {}) {
  if (isFixedWidget(widget)) return null;
  const fixed = widgets.filter(isFixedWidget);
  const others = widgets.filter((item) => !isFixedWidget(item) && item.id !== widget.id)
    .sort((a, b) => a.placement.column - b.placement.column);
  const { span } = widget.placement;
  const first = 2;
  const end = GRID_COLUMNS;

  const center = targetColumn + span / 2;
  const split = others.findIndex(({ placement }) => placement.column + placement.span / 2 > center);
  const before = split === -1 ? others : others.slice(0, split);
  const after = split === -1 ? [] : others.slice(split);
  const at = (item, position, width = item.placement.span) => ({
    ...item, placement: { ...item.placement, column: position, span: width },
  });
  const ordered = (row) => [...fixed, ...row].sort((a, b) => a.placement.column - b.placement.column);

  if (fitGap && canResizeWidget(widget)) {
    const previous = before.at(-1)?.placement;
    const gapStart = previous ? previous.column + previous.span : first;
    const gapEnd = after[0]?.placement.column ?? end;
    const available = gapEnd - gapStart;
    if (center >= gapStart && center < gapEnd && available < span) {
      const fittedSpan = isWidgetGroup(widget) ? closestGroupSpan(widget, span, available) : available;
      if (fitsWidth(widget, fittedSpan)) {
        const start = Math.max(gapStart, Math.min(Math.round(center - fittedSpan / 2), gapEnd - fittedSpan));
        return ordered([...before, at(widget, start, fittedSpan), ...after]);
      }
    }
  }

  const widthOf = (items) => items.reduce((sum, item) => sum + item.placement.span, 0);
  if (span + widthOf(others) > end - first) return null;
  const start = Math.max(first + widthOf(before), Math.min(Math.round(targetColumn), end - span - widthOf(after)));
  let edge = start;
  const left = before.toReversed().map((item) => {
    edge = Math.min(item.placement.column, edge - item.placement.span);
    return at(item, edge);
  }).reverse();
  edge = start + span;
  const right = after.map((item) => {
    const position = Math.max(item.placement.column, edge);
    edge = position + item.placement.span;
    return at(item, position);
  });
  return ordered([...left, at(widget, start), ...right]);
}

export function restoreLayouts(raw, defaults, plugins = new Map()) {
  const profiles = {};
  for (const [name, definition] of Object.entries(defaults)) {
    if (!Array.isArray(raw?.[name])) continue;
    const catalog = new Map([
      ...definition.widgets.map((widget) => [widget.id, widget]),
      ...Object.entries(definition.legacyWidgets ?? {}),
    ]);
    const occupied = new Set();
    const seen = new Set();
    let widgets = definition.widgets.filter(isFixedWidget);
    const editable = [];
    let valid = true;
    let overlaps = false;
    let needsReflow = false;
    for (const entry of raw[name]) {
      const legacyWidget = Object.hasOwn(definition.legacyWidgets ?? {}, entry?.id)
        ? definition.legacyWidgets[entry.id] : null;
      const catalogWidget = catalog.get(entry?.id);
      const restoredWidget = legacyWidget ?? restoreUtilityWidget(entry) ?? (catalogWidget && !isWidgetGroup(catalogWidget) && !isActionWidget(catalogWidget)
        ? catalogWidget : restoreLocalPlugin(entry, plugins) ??
          restoreActionWidget(entry) ?? restoreGroup(entry, catalog, plugins));
      const savedWidget = restoredWidget?.type === 'media'
        ? { ...restoredWidget, settings: normalizeMediaSettings(entry.settings) }
        : restoredWidget;
      const migratedSpan = legacyWidget && isWidgetGroup(legacyWidget) && Number.isInteger(entry.span)
        ? closestGroupSpan(legacyWidget, entry.span, entry.span) ?? legacyWidget.members.length
        : entry?.span;
      const widget = savedWidget && (isWidgetGroup(savedWidget) && !legacyWidget
        ? { ...savedWidget, members: savedWidget.members.map((member, index) =>
          restoreSavedSpan(member, entry.members[index].span)) }
        : restoreSavedSpan(savedWidget, migratedSpan));
      const column = entry?.column;
      if (!widget || seen.has(widget.id) || !Number.isInteger(column) || column < 1) {
        valid = false;
        break;
      }
      seen.add(widget.id);
      if (isWidgetGroup(widget)) {
        for (const member of widget.members) {
          if (seen.has(member.id)) valid = false;
          seen.add(member.id);
        }
        if (!valid) break;
      }
      if (isFixedWidget(widget)) continue;
      if (legacyWidget && widget.placement.span > entry.span) needsReflow = true;
      const end = column + widget.placement.span;
      const cells = Array.from({ length: widget.placement.span }, (_, i) => column + i);
      if (end > GRID_COLUMNS + 1 || cells.some((cell) => occupied.has(cell))) overlaps = true;
      cells.forEach((cell) => occupied.add(cell));
      editable.push({ ...widget, placement: { ...widget.placement, column } });
    }
    if (!valid || (overlaps && !needsReflow)) continue;
    if (needsReflow || occupied.has(1) || occupied.has(GRID_COLUMNS)) {
      for (const widget of editable.sort((a, b) => a.placement.column - b.placement.column)) {
        widgets = placeWidget(widgets, widget, widget.placement.column);
        if (!widgets) break;
      }
    } else {
      widgets.push(...editable);
    }
    if (widgets) {
      widgets.sort((a, b) => a.placement.column - b.placement.column);
      profiles[name] = { ...definition, widgets };
    }
  }
  return profiles;
}
