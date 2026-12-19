import { restoreActionWidget } from './actionWidgets.js';
import { pluginDefinitionFor, restoreLocalPlugin, restoreUtilityWidget } from './pluginDefinitions.js';
import { fitsWidth, GRID_COLUMNS, MAX_WIDGET_SPAN } from './widgetWidths.js';

export const groupTemplate = {
  id: 'group-template',
  type: 'widget-group',
  placement: { column: 2, span: 6 },
  minSpan: 2,
  members: [],
};

export const canGroup = (widget) => widget.type !== 'collapse' && !isWidgetGroup(widget) &&
  pluginDefinitionFor(widget)?.allowInGroup !== false;
export const isWidgetGroup = (widget) => widget.type === 'widget-group';

export function fitsGroupWidth(group, span) {
  const count = group.members.length;
  return fitsWidth(group, span) && (count === 0 ||
    (span % count === 0 && group.members.every((member) => fitsWidth(member, span / count))));
}

export function closestGroupSpan(group, requested, limit) {
  let best = null;
  for (let span = 1; span <= Math.min(limit, MAX_WIDGET_SPAN); span += 1) {
    if (fitsGroupWidth(group, span) &&
        (best === null || Math.abs(span - requested) < Math.abs(best - requested))) best = span;
  }
  return best;
}

export function restoreGroup(entry, catalog, plugins) {
  if (entry?.type !== 'widget-group' || typeof entry.id !== 'string' ||
      !/^widget-group-[\da-f-]{36}$/i.test(entry.id) || !Array.isArray(entry.members) ||
      !fitsWidth(groupTemplate, entry.span) ||
      entry.members.length > entry.span) return undefined;
  const members = entry.members.map((item) => restoreLocalPlugin(item, plugins) ?? restoreUtilityWidget(item) ??
    restoreActionWidget(item) ?? catalog.get(item?.id));
  if (members.some((item) => !item || (!canGroup(item) && item.type !== 'local-plugin'))) return undefined;
  const group = { ...groupTemplate, id: entry.id, placement: { column: entry.column, span: entry.span }, members };
  const each = entry.span / members.length;
  if (Number.isInteger(each) && members.some(({ type }) => type === 'local-plugin') &&
      members.every((member) => member.type === 'local-plugin' || fitsWidth(member, each))) return group;
  // Older saves could have fractional member widths. Shrink within the saved slot.
  const span = closestGroupSpan(group, entry.span, entry.span);
  return span === null ? undefined : { ...group, placement: { ...group.placement, span } };
}

export function removeMember(widgets, id, keepGroupId) {
  const row = widgets.filter((widget) => widget.id !== id).map((widget) => {
    if (!isWidgetGroup(widget) || widget.id === keepGroupId || !widget.members.some((member) => member.id === id)) return widget;
    const group = { ...widget, members: widget.members.filter((member) => member.id !== id) };
    const next = widgets.reduce((right, item) => item.placement.column > widget.placement.column
      ? Math.min(right, item.placement.column) : right, GRID_COLUMNS);
    const span = closestGroupSpan(group, widget.placement.span, next - widget.placement.column);
    return span === null ? null : { ...group, placement: { ...group.placement, span } };
  });
  return row.includes(null) ? null : row;
}

export function insertMember(widgets, groupId, member, index) {
  const group = widgets.find(({ id }) => id === groupId);
  if (!group || !isWidgetGroup(group) || !canGroup(member)) return null;
  const members = group.members.filter(({ id }) => id !== member.id);
  members.splice(index, 0, member);
  const target = { ...group, members };
  const remaining = removeMember(widgets, member.id, groupId);
  if (!remaining) return null;
  const { column, span: currentSpan } = group.placement;
  let left = 2;
  let right = GRID_COLUMNS;
  for (const widget of remaining) {
    if (widget.id === groupId) continue;
    const placement = widget.placement;
    if (placement.column < column) left = Math.max(left, placement.column + placement.span);
    if (placement.column > column) right = Math.min(right, placement.column);
  }

  let span = currentSpan;
  while (span <= right - left && !fitsGroupWidth(target, span)) span += 1;
  if (span > right - left) span = closestGroupSpan(target, currentSpan, currentSpan - 1);
  if (span === null) return null;
  target.placement = { ...group.placement, column: Math.min(column, right - span), span };
  return remaining.map((widget) => widget.id === groupId ? target : widget);
}
