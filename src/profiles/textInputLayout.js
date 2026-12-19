import { placeWidget } from '../layout/editLayout.js';
import { isWidgetGroup } from '../layout/widgetGroups.js';
import { textInputHotkeys } from './profileDefinitions.js';

const presetsById = new Map(textInputHotkeys.map((widget) => [widget.id, widget]));
const cut = textInputHotkeys.find(({ settings }) => settings.icon === 'cut');
const redo = textInputHotkeys.find(({ settings }) => settings.icon === 'redo');

function hasShortcut(widget, preset) {
  if (widget.type !== 'hotkey' || widget.settings.steps.length !== 1) return false;
  const [{ keys, modifiers }] = widget.settings.steps;
  return keys.length === 1 && keys[0] === preset.settings.steps[0].keys[0] &&
    modifiers.length === 1 && modifiers[0] === 'control';
}

export function upgradeTextInputLayout(profile) {
  let upgraded = false;
  const upgradeHotkey = (widget) => {
    const preset = presetsById.get(widget.id);
    const { settings, placement } = widget;
    if (!preset || !hasShortcut(widget, preset) || settings.icon !== 'keyboard' || settings.labelPosition !== 'center') {
      return widget;
    }
    upgraded = true;
    return {
      ...widget,
      placement: placement.span === 4 ? { ...placement, span: preset.placement.span } : placement,
      settings: { ...settings, icon: preset.settings.icon, labelPosition: preset.settings.labelPosition },
    };
  };
  const widgets = profile.widgets.map((widget) => isWidgetGroup(widget)
    ? { ...widget, members: widget.members.map(upgradeHotkey) } : upgradeHotkey(widget));
  if (!upgraded) return profile;

  const alreadyHasCut = widgets.flatMap((widget) => isWidgetGroup(widget) ? widget.members : [widget])
    .some((widget) => widget.id === cut.id || hasShortcut(widget, cut));
  const redoPlacement = widgets.find(({ id }) => id === redo.id)?.placement;
  const cutColumn = redoPlacement ? redoPlacement.column + redoPlacement.span - 0.5 : cut.placement.column;
  return { ...profile, widgets: alreadyHasCut ? widgets : placeWidget(widgets, cut, cutColumn) ?? widgets };
}
