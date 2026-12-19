import { t } from '../i18n/index.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { GRID_COLUMNS, canResizeWidget, isFixedWidget, placeWidget, resizeWidget } from './editLayout';
import { renderWidget } from './widgetRegistry';
import WheelPicker from '../components/WheelPicker';
import { actionTemplates, createActionWidget, emojiPickerTemplate, hasWidgetEditor, isActionWidget, runningAppsTemplate, textSnippetsTemplate } from './actionWidgets';
import { localPluginTemplate, pluginDefinitionFor } from './pluginDefinitions';
import { LocalPluginEditor } from './LocalPluginEditor';
import { canGroup, groupTemplate, insertMember, isWidgetGroup, removeMember } from './widgetGroups';
import { navigationIcons } from './hotkeyWidget';
import ActionWidgetEditor from './ActionWidgetEditor';
import { SystemUsageEditor } from './SystemUsageWidget';
import ClockEditor from './ClockEditor';
import MediaEditor, { MediaPreview } from './MediaEditor';
import { RunningAppsEditor } from './RunningApps';
import { MoveWindowEditor } from './MoveWindow';
import { TextSnippetsEditor } from './TextSnippetsEditor';
import { standardWidgets, textInputHotkeys } from '../profiles/profileDefinitions';
import { EDITOR_TRANSITION_MS, waitForEditorExit } from './editorMotion';
import { useCatalogScroll } from './useCatalogScroll';
import headphoneIcon from '../assets/HeadPhone.png';
import './LayoutEditor.css';

const PICK_UP_DELAY = 180;
const RETURN_DURATION = 280;
const LIFT_SCALE = 1.09;
const systemOrder = [
  'running-apps', 'open-app', 'open-website', 'move-window', 'volume', 'media', 'clock',
  'hotkey', 'widget-group',
];
const monitoringOrder = [
  'system-usage', 'cpu-graph', 'gpu-graph', 'fps', 'fps-graph', 'network-usage',
];
const textEditingOrder = [
  'copy', 'paste', 'cut', 'undo', 'redo', 'select-all', 'find', 'microphone',
  'emoji-picker', 'text-snippets', 'bold', 'italic', 'underline', 'link',
];

function orderCatalogWidgets(widgets, order, keyFor) {
  const priority = new Map(order.map((key, index) => [key, index]));
  return widgets.toSorted((left, right) =>
    (priority.get(keyFor(left)) ?? order.length) - (priority.get(keyFor(right)) ?? order.length));
}

const widgetEditors = {
  clock: ClockEditor,
  media: MediaEditor,
  'running-apps': RunningAppsEditor,
  'move-window': MoveWindowEditor,
  'system-usage': SystemUsageEditor,
  'gpu-graph': SystemUsageEditor,
  'local-plugin': LocalPluginEditor,
  'text-snippets': TextSnippetsEditor,
};

const labels = {
  clock: t("Clock"),
  volume: t("Volume"),
  media: t("Media"),
  'hotkey-template': t("Hotkey"),
  'open-app-template': t("Open App"),
  'group-template': t("Button Group"),
};

const labelFor = (widget) => widget.displayLabel || widget.settings?.label || labels[widget.id] ||
  (Object.hasOwn(navigationIcons, widget.settings?.icon) ? navigationIcons[widget.settings.icon].label : null) ||
  pluginDefinitionFor(widget)?.name || (widget.type === 'local-plugin' ? widget.pluginId : null) ||
  (isWidgetGroup(widget) ? labels['group-template'] : t("Hotkey"));

function WidgetEditControls({ widget, selected, disabled, onEdit }) {
  return <>
    <button type="button" className="layout-configure" disabled={disabled}
      aria-label={t("Edit {}", labelFor(widget))} onClick={() => onEdit(widget)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
        <path d="M13.1 4.2a5.7 5.7 0 0 1 5.6-1.5L15 6.4l2.6 2.6 3.7-3.7a5.7 5.7 0 0 1-6.8 7.2l-8 8a2.2 2.2 0 1 1-3.1-3.1l8-8a5.7 5.7 0 0 1 1.7-5.2z" />
      </svg>
    </button>
    <div className="layout-edit-button-slot" data-open={selected}>
      <button type="button" className="layout-edit-button" disabled={!selected || disabled}
        onClick={() => onEdit(widget)}>{t("Edit")}</button>
    </div>
  </>;
}

function WidgetPreview({ widget }) {
  let content;
  if (widget.type === 'volume') {
    content = <div className="layout-static-widget"><img src={headphoneIcon} alt="" /></div>;
  } else if (widget.type === 'media') {
    content = <MediaPreview settings={widget.settings} />;
  } else if (widget.type === 'text-snippets') {
    content = <div className="layout-static-widget">{t('Hello')}</div>;
  } else {
    content = renderWidget(widget, { preview: true });
  }
  return <div className="layout-widget-preview" inert>{content}</div>;
}

export default function LayoutEditor({ profiles, pluginCatalog, profile, setProfile, profileOptions,
  onChange, onFinish, onOpenProfileSettings,
  gameActive, gameKnown, busy, closing, error }) {
  const [drag, setDrag] = useState(null);
  const [resizedWidgets, setResizedWidgets] = useState(null);
  const resizeGesture = useRef(null);
  const [selected, setSelected] = useState(null);
  const [editingGroupId, setEditingGroupId] = useState(null);
  const [groupWidthError, setGroupWidthError] = useState('');
  const [editor, setEditor] = useState(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorClosing, setEditorClosing] = useState(false);
  const [editorError, setEditorError] = useState('');
  const gridRef = useRef(null);
  const gesture = useRef(null);
  const pickUpTimer = useRef(null);
  const returnTimer = useRef(null);
  const catalogScroll = useCatalogScroll();
  const previousPositions = useRef(new Map());
  const widgets = profiles[profile].widgets;
  const catalogWidgets = standardWidgets.filter((widget) => !isFixedWidget(widget));
  const builtinWidgets = [groupTemplate, ...actionTemplates, runningAppsTemplate, ...catalogWidgets];
  const localSections = new Map();
  for (const plugin of pluginCatalog.plugins.values()) {
    if (!localSections.has(plugin.packageId)) {
      localSections.set(plugin.packageId, { id: `plugin:${plugin.packageId}`, name: plugin.packageName, widgets: [] });
    }
    localSections.get(plugin.packageId).widgets.push(localPluginTemplate(plugin));
  }
  const catalogSections = [
    { id: 'builtin', name: t("System"), widgets: orderCatalogWidgets(
      builtinWidgets.filter(({ type }) => !monitoringOrder.includes(type)), systemOrder, ({ type }) => type) },
    { id: 'monitoring', name: t("Monitoring"), widgets: orderCatalogWidgets(
      builtinWidgets.filter(({ type }) => monitoringOrder.includes(type)), monitoringOrder, ({ type }) => type) },
    { id: 'text-editing', name: t("Text Editing"), widgets: orderCatalogWidgets(
      [...textInputHotkeys, emojiPickerTemplate, textSnippetsTemplate], textEditingOrder,
      ({ type, settings }) => type === 'hotkey' ? settings.icon : type) },
    ...localSections.values(),
  ];
  const countPlaced = (template) => widgets.flatMap((widget) => isWidgetGroup(widget) ? widget.members : [widget])
    .filter((widget) => template.type === 'local-plugin' ? widget.pluginId === template.pluginId : widget.id === template.id).length;
  const limitFor = (widget) => {
    const definition = pluginDefinitionFor(widget);
    return definition && 'maxInstances' in definition ? definition.maxInstances : 1;
  };
  const limitReached = (widget) => {
    const limit = limitFor(widget);
    return limit !== null && countPlaced(widget) >= limit;
  };
  const preview = resizedWidgets ?? drag?.placement ?? (drag?.grouped || widgets);
  const groupDropWarning = drag?.overBar && !drag.returning && !drag.grouped && drag.invalidGroupWidth
    ? canGroup(drag.widget) ? t("The group is too narrow") : t("This action cannot be added to a group")
    : '';
  const previewGroup = drag?.grouped?.find(({ id }) => id === drag.groupId);
  const originalGroup = previewGroup && widgets.find(({ id }) => id === previewGroup.id);
  const unusedGroupSpan = originalGroup ? Math.max(0, originalGroup.placement.span - previewGroup.placement.span) : 0;
  const deleteWidget = (event, widget) => {
    if (busy || drag || resizeGesture.current || gesture.current || editorBusy) return;
    const next = removeMember(widgets, widget.id);
    if (!next) {
      setGroupWidthError(t("The remaining buttons cannot share the width in equal whole blocks. Resize the group first."));
      return;
    }
    setSelected(null);
    setGroupWidthError('');
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const { left, top, width, height } = event.currentTarget.parentElement.getBoundingClientRect();
      setDrag({
        widget, width, height,
        x: left + width / 2, y: top + height / 2,
        grabX: .5, grabY: .5,
        returning: true, vanishing: true,
      });
      returnTimer.current = window.setTimeout(() => setDrag(null), RETURN_DURATION);
    }
    onChange(next);
  };

  const exitGroupEdit = () => {
    setEditingGroupId(null);
    setSelected(null);
    setGroupWidthError('');
  };

  const openGroupEdit = (widget) => {
    setEditingGroupId(widget.id);
    setDrag(null);
  };

  const openEditor = async (widget) => {
    if (editorBusy) return;
    setEditorBusy(true);
    setEditorError('');
    try {
      await invoke('set_widget_editor', { open: true });
      setEditor(widget);
      setSelected(null);
    } catch (error) {
      setEditorError(t("Could not open the editor. {}", error));
    } finally {
      setEditorBusy(false);
    }
  };

  const closeEditor = async (settings, grants) => {
    setEditorBusy(true);
    setEditorError('');
    try {
      setEditorClosing(true);
      await waitForEditorExit();
      await invoke('set_widget_editor', { open: false });
      if (settings) {
        const updateWidget = (widget) => widget.id === editor.id
          ? { ...widget, settings, ...(grants && { grants }), ...(widget.plugin && { settingsVersion: widget.plugin.settingsVersion }) }
          : widget;
        onChange(widgets.map((widget) => isWidgetGroup(widget)
          ? { ...widget, members: widget.members.map(updateWidget) }
          : updateWidget(widget)));
      }
      setEditor(null);
    } catch (error) {
      setEditorError(t("Could not close the editor. {}", error));
    } finally {
      setEditorClosing(false);
      setEditorBusy(false);
    }
  };

  useEffect(() => () => {
    window.clearTimeout(pickUpTimer.current);
    window.clearTimeout(returnTimer.current);
  }, []);

  useLayoutEffect(() => {
    const positions = new Map();
    const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const grid = gridRef.current;
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    const step = (grid.getBoundingClientRect().width + gap) / GRID_COLUMNS;
    const slideToPosition = (item) => {
      const position = item.offsetLeft;
      const previous = previousPositions.current.get(item);
      if (animate && previous && previous.position !== position) {
        const running = item.getAnimations().find((animation) => animation.id === 'layout-slide');
        const currentOffset = running
          ? new DOMMatrixReadOnly(getComputedStyle(item).transform).m41
          : 0;
        running?.cancel();
        const slide = item.animate(
          [{ transform: `translateX(${previous.position - position + currentOffset}px)` }, { transform: 'none' }],
          { duration: 180, easing: 'cubic-bezier(.2, .75, .25, 1)' },
        );
        slide.id = 'layout-slide';
      }
      return position;
    };
    for (const item of grid.children) {
      if (!item.dataset.span) continue;
      const position = slideToPosition(item);
      const width = step * Number(item.dataset.span) - gap;
      const previous = previousPositions.current.get(item);
      if (animate && previous && Math.abs(previous.width - width) > .1) {
        const running = item.getAnimations().find((animation) => animation.id === 'layout-resize');
        const from = running ? item.getBoundingClientRect().width : previous.width;
        running?.cancel();
        const resize = item.animate([{ width: `${from}px` }, { width: `${width}px` }],
          { duration: 180, easing: 'cubic-bezier(.2, .75, .25, 1)' });
        resize.id = 'layout-resize';
      }
      positions.set(item, { position, width });
      for (const member of item.querySelectorAll(':scope > .layout-group > .layout-group-member')) {
        positions.set(member, { position: slideToPosition(member) });
      }
    }
    previousPositions.current = positions;
  }, [preview]);

  useLayoutEffect(() => {
    if (!drag?.landing) return;
    const grid = gridRef.current;
    const target = [...grid.children].find((item) => item.dataset.dropPreview === 'true');
    if (!target) {
      setDrag(null);
      return;
    }
    // Use the grid position without the temporary transform used to slide items.
    const bounds = grid.getBoundingClientRect();
    const { width, height } = target.getBoundingClientRect();
    setDrag({
      ...drag,
      x: bounds.left + target.offsetLeft + width * drag.grabX,
      y: bounds.top + target.offsetTop + height * drag.grabY,
      width,
      height,
      landing: false,
    });
    returnTimer.current = window.setTimeout(() => setDrag(null), RETURN_DURATION);
  }, [drag]);

  const liftCard = (current, span = current.widget.placement.span) => {
    const bounds = gridRef.current.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(gridRef.current).columnGap);
    const step = (bounds.width + gap) / GRID_COLUMNS;
    return {
      ...current,
      width: current.sample ? step * span - gap : current.width,
      height: current.sample ? bounds.height : current.height,
      lifted: true,
    };
  };

  const beginDrag = (event, widget, sample = false, sourceGroupId = null) => {
    if (busy || editor || editorBusy || resizeGesture.current || drag?.returning || gesture.current || event.button !== 0 ||
        (sample && !event.isPrimary) ||
        (sample && widget.type === 'local-plugin' && limitReached(widget)) ||
        (!sample && editingGroupId && editingGroupId !== sourceGroupId) ||
        event.target.closest('.layout-remove, .layout-edit-button, .layout-configure, .layout-resize')) return;
    event.stopPropagation();
    event.preventDefault();
    setSelected(null);
    setGroupWidthError('');
    const source = event.currentTarget;
    const bounds = source.getBoundingClientRect();
    // Capture on the editor, whose DOM position stays unchanged during previews.
    source.closest('.layout-editor').setPointerCapture(event.pointerId);
    const current = {
      widget: sample && (limitFor(widget) === null || widget.type === 'local-plugin' || isWidgetGroup(widget))
        ? createActionWidget(widget) : widget,
      sample,
      targetGroupId: sample ? editingGroupId : null,
      sourceGroupId,
      sourceGroupBounds: sourceGroupId ? source.parentElement.getBoundingClientRect() : null,
      source,
      origin: bounds,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: bounds.width,
      height: bounds.height,
      grabX: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      grabY: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
    gesture.current = current;
    setDrag(current);
    pickUpTimer.current = window.setTimeout(() => {
      if (gesture.current === current) {
        if (!current.sample && isWidgetGroup(current.widget)) {
          current.openedGroup = true;
          openGroupEdit(current.widget);
        } else if (!current.sample && hasWidgetEditor(current.widget)) {
          current.showedEdit = true;
          setSelected(current.widget.id);
          setDrag(null);
        } else {
          setDrag(liftCard(current));
        }
      }
    }, PICK_UP_DELAY);
  };

  const updateDrag = (event) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId || current.openedGroup) return;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
    setSelected(null);
    current.moved = true;
    window.clearTimeout(pickUpTimer.current);
    const bounds = gridRef.current.getBoundingClientRect();
    const barBounds = gridRef.current.parentElement.getBoundingClientRect();
    const overBar = event.clientX >= barBounds.left && event.clientX <= barBounds.right
      && event.clientY >= barBounds.top && event.clientY <= barBounds.bottom;
    const gap = parseFloat(getComputedStyle(gridRef.current).columnGap);
    const step = (bounds.width + gap) / GRID_COLUMNS;
    const column = 1 + (event.clientX - bounds.left + gap / 2) / step - current.widget.placement.span / 2;
    const pointerColumn = (event.clientX - bounds.left) / step;
    const sourceBounds = current.sourceGroupBounds;
    const inSourceGroup = sourceBounds && event.clientX >= sourceBounds.left && event.clientX <= sourceBounds.right &&
      event.clientY >= sourceBounds.top && event.clientY <= sourceBounds.bottom;
    if (sourceBounds && !inSourceGroup && !current.leftGroup) {
      current.leftGroup = true;
      exitGroupEdit();
    }
    const group = overBar ? widgets.find((widget) => {
      if (current.targetGroupId && widget.id !== current.targetGroupId) return false;
      if (inSourceGroup) return widget.id === current.sourceGroupId;
      const proposed = current.groupTarget?.id === widget.id ? current.groupTarget.placement : widget.placement;
      const start = Math.min(widget.placement.column, proposed.column) - 1;
      const end = Math.max(widget.placement.column + widget.placement.span, proposed.column + proposed.span) - 1;
      return isWidgetGroup(widget) && widget.id !== current.widget.id && widget.id !== current.sourceGroupId &&
        pointerColumn >= start + .25 && pointerColumn <= end - .25;
    }) : undefined;
    const targetPlacement = current.groupTarget?.id === group?.id ? current.groupTarget?.placement : group?.placement;
    const relative = inSourceGroup ? (event.clientX - sourceBounds.left) / sourceBounds.width
      : targetPlacement ? Math.max(0, Math.min(1, (pointerColumn - targetPlacement.column + 1) / targetPlacement.span)) : 0;
    const memberCount = group?.members.length ?? 0;
    const index = inSourceGroup ? Math.min(memberCount - 1, Math.floor(relative * memberCount))
      : Math.round(relative * memberCount);
    const grouped = group && insertMember(widgets, group.id, current.widget, index);
    current.groupTarget = grouped?.find(({ id }) => id === group.id);
    const ungrouped = overBar && !group && !current.targetGroupId ? removeMember(widgets, current.widget.id) : null;
    const placement = ungrouped ? placeWidget(ungrouped, current.widget, column, { fitGap: current.sample }) : null;
    const placedSpan = placement?.find(({ id }) => id === current.widget.id)?.placement.span;
    const result = {
      ...liftCard(current, placedSpan),
      x: event.clientX,
      y: event.clientY,
      placement,
      overBar: overBar && (!current.targetGroupId || !!group),
      grouped,
      groupId: group?.id,
      invalidGroupWidth: (group && !grouped) || (overBar && !group && !ungrouped),
    };
    setDrag(result);
    return result;
  };

  const endDrag = (event, cancelled) => {
    const current = gesture.current;
    if (current?.pointerId !== event.pointerId) return;
    window.clearTimeout(pickUpTimer.current);
    const result = !cancelled && updateDrag(event);
    gesture.current = null;
    if (current.openedGroup) return;
    if (!cancelled && !current.moved && !current.sample && isWidgetGroup(current.widget)) {
      openGroupEdit(current.widget);
      return;
    }
    if (result?.grouped) {
      onChange(result.grouped);
      setDrag(null);
      return;
    }
    if (result?.placement) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setDrag(reducedMotion ? null : { ...result, landing: true, returning: true });
      onChange(result.placement);
      return;
    }
    if (!cancelled && !current.moved && current.showedEdit) return;
    if (cancelled) setSelected(null);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDrag(null);
      return;
    }
    if (current.sample && (isActionWidget(current.widget) || isWidgetGroup(current.widget) || current.widget.type === 'local-plugin')) {
      setDrag((visual) => visual && { ...visual, placement: null, overBar: false, returning: true, vanishing: true });
      returnTimer.current = window.setTimeout(() => setDrag(null), RETURN_DURATION);
      return;
    }
    const target = current.sample ? current.source.getBoundingClientRect() : current.origin;
    setDrag({
      ...current,
      x: target.left + target.width * current.grabX,
      y: target.top + target.height * current.grabY,
      width: target.width,
      height: target.height,
      returning: true,
    });
    returnTimer.current = window.setTimeout(() => setDrag(null), RETURN_DURATION);
  };

  const beginResize = (event, widget) => {
    if (event.button !== 0 || busy || drag || editorBusy || resizeGesture.current) return;
    event.preventDefault();
    setSelected(null);
    const grid = gridRef.current;
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    resizeGesture.current = {
      pointerId: event.pointerId, x: event.clientX, widget,
      step: (grid.clientWidth + gap) / GRID_COLUMNS,
      result: widgets,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveResize = (event) => {
    const resize = resizeGesture.current;
    if (resize?.pointerId !== event.pointerId) return;
    const { widget, x, step } = resize;
    const span = widget.placement.span + Math.round((event.clientX - x) / step);
    resize.result = resizeWidget(widgets, widget.id, span);
    setResizedWidgets(resize.result);
  };

  const endResize = (event, cancelled) => {
    const resize = resizeGesture.current;
    if (resize?.pointerId !== event.pointerId) return;
    if (!cancelled) {
      moveResize(event);
      onChange(resize.result);
    }
    resizeGesture.current = null;
    setResizedWidgets(null);
  };

  return (
    <section className="layout-editor" data-closing={closing} inert={closing}
      style={{
        '--layout-bar-height': `${100 / window.devicePixelRatio}px`,
        '--editor-duration': `${EDITOR_TRANSITION_MS}ms`,
      }}
      aria-label={t("Edit Touch Bar Layout")}
      onPointerDownCapture={(event) => {
        if (editingGroupId && !editor && !editorBusy && !gesture.current && event.button === 0 &&
            !event.target.closest('.layout-edit-item[data-group-editing="true"], .layout-catalog-item')) {
          exitGroupEdit();
        }
        if (!event.target.closest('.layout-edit-button')) setSelected(null);
      }}
      onPointerMove={updateDrag}
      onPointerUp={(event) => endDrag(event, false)}
      onPointerCancel={(event) => endDrag(event, true)}
      onLostPointerCapture={(event) => endDrag(event, true)}>
      <div className="layout-palette" inert={!!editor || editorBusy}>
        <header inert={!!editingGroupId}>
          <div className="layout-profile-control">
            <span>{t("Profile")}</span>
            <WheelPicker label={t("Profile")} alignTopLeft options={profileOptions
              .map(({ name, label }) => ({ value: name, label: label ?? name }))}
              value={profile} disabled={busy || !!drag || !!resizedWidgets} onChange={(name) => {
                setSelected(null);
                setGroupWidthError('');
                setProfile(name);
              }} />
            <button type="button" className="layout-profile-settings-button" disabled={busy || !!drag || !!resizedWidgets}
              onClick={onOpenProfileSettings}>{t("Profile Settings")}</button>
          </div>
          <div className="layout-actions">
            <button disabled={busy || !!drag || !!resizedWidgets} onClick={() => onFinish(false)}>{t("Cancel")}</button>
            <button className="layout-done" disabled={busy || !!drag || !!resizedWidgets} onClick={() => onFinish(true)}>{t("Done")}</button>
          </div>
        </header>
        <p>{t("Drag actions to the touch bar below to add or rearrange them.")}</p>
        <div className="layout-catalog-frame" ref={catalogScroll.frame}>
          <div className="layout-catalog-scroll" {...catalogScroll.viewportProps}
            tabIndex={0} aria-label={t("Available actions")}>
            <div className="layout-catalog-content" ref={catalogScroll.content}>
              {catalogSections.map((section) => (
                <section key={section.id} className="layout-catalog-section">
                  <h3>{section.name}</h3>
                  <div className="layout-catalog">
                    {section.widgets.map((widget) => (
                      <div key={widget.id} className="layout-catalog-item"
                        style={{ '--catalog-span': widget.placement.span / GRID_COLUMNS }}>
                        <div className="layout-catalog-tile"
                          onPointerDown={(event) => beginDrag(event, widget, true)}
                          data-held={drag?.sample && drag.widget.id === widget.id}
                          data-used={limitReached(widget)}>
                          <WidgetPreview widget={widget} />
                        </div>
                        <span>{labelFor(widget)}</span>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
              {pluginCatalog.errors.map((message, index) => <p key={index} role="alert">{message}</p>)}
              {error && <p role="alert">{error}</p>}
              {!editor && editorError && <p role="alert">{editorError}</p>}
            </div>
          </div>
          <div className="layout-catalog-thumb" aria-hidden="true" {...catalogScroll.thumbProps} />
        </div>
        {drag?.overBar && !drag.placement && !drag.grouped && !groupDropWarning && !drag.returning &&
          <p role="status">{t("There is not enough room to place this action.")}</p>}
        <span className="layout-drag-announcement" role="status">
          {groupDropWarning}
        </span>
      </div>
      <button type="button" className="layout-group-dismiss" data-open={!!editingGroupId}
        inert={!editingGroupId || !!editor || editorBusy} aria-label={t("Finish editing the group")} onClick={exitGroupEdit} />
      {groupWidthError && <p className="layout-group-error" role="alert">{groupWidthError}</p>}
      <div className="layout-editor-bar" inert={!!editor || editorBusy}>
        <div className="layout-editor-grid" ref={gridRef}>
          {preview.map((widget) => {
            const held = drag?.widget.id === widget.id && (!!drag.placement || !drag.sample);
            const original = widgets.some(({ id }) => id === widget.id);
            const editable = original && !isFixedWidget(widget);
            const groupEditing = editingGroupId === widget.id;
            const groupTarget = drag?.groupId === widget.id && !!drag.grouped;
            const editControlsDisabled = busy || !!drag || editorBusy;
            return (
              <div key={`${profile}:${widget.id}`} className="layout-edit-item"
                data-span={widget.placement.span}
                data-held={held} data-drop-preview={held && !!drag.placement} data-editable={editable}
                data-group-target={groupTarget}
                data-group-editing={groupEditing} inert={!!editingGroupId && !groupEditing}
                style={{ gridColumn: `${widget.placement.column} / span ${widget.placement.span}` }}
                onPointerDown={editable && !editingGroupId ? (event) => beginDrag(event, widget) : undefined}>
                {isWidgetGroup(widget) ? <>
                  <div className="widget-group layout-group" data-empty={!widget.members.length}
                    style={{ '--group-count': Math.max(1, widget.members.length) }}>
                    {groupEditing && widget.members.length === 0 && <span className="layout-group-empty">{t("Add buttons here")}</span>}
                    {widget.members.map((member) => (
                      <div key={member.id} className="layout-group-member" data-dragged={drag?.widget.id === member.id}
                        onPointerDown={groupEditing ? (event) => beginDrag(event, member, false, widget.id) : undefined}>
                        <WidgetPreview widget={member} />
                        {previewGroup?.id === widget.id && drag.widget.id === member.id &&
                          <span className="layout-group-drop-slot">{t("Drop here")}</span>}
                        {groupEditing && hasWidgetEditor(member) && <WidgetEditControls widget={member}
                          selected={selected === member.id} disabled={editControlsDisabled} onEdit={openEditor} />}
                        {groupEditing && <button type="button" className="layout-remove" disabled={busy || !!drag}
                          aria-label={t("Delete {}", labelFor(member))}
                          onClick={(event) => deleteWidget(event, member)} />}
                      </div>
                    ))}
                  </div>
                  {editable && !groupEditing && !groupTarget &&
                    <span className="layout-group-edit-hint">{t("Tap to edit group")}</span>}
                </> : <WidgetPreview widget={widget} />}
                {editable && !editingGroupId && canResizeWidget(widget) && <button type="button" className="layout-resize"
                  aria-label={t("Resize {}", labelFor(widget))}
                  onPointerDown={(event) => beginResize(event, widget)} onPointerMove={moveResize}
                  onPointerUp={(event) => endResize(event, false)} onPointerCancel={(event) => endResize(event, true)}
                  onLostPointerCapture={(event) => endResize(event, true)} />}
                {editable && hasWidgetEditor(widget) && <WidgetEditControls widget={widget}
                  selected={selected === widget.id} disabled={editControlsDisabled} onEdit={openEditor} />}
                {editable && !groupEditing && <button type="button" className="layout-remove" disabled={busy || !!drag}
                  aria-label={t("Delete {}", labelFor(widget))}
                  onClick={(event) => deleteWidget(event, widget)} />}
              </div>
            );
          })}
          {unusedGroupSpan > 0 && <div className="layout-group-unused" aria-hidden="true"
            style={{
              gridColumn: `${previewGroup.placement.column + previewGroup.placement.span} / span ${unusedGroupSpan}`,
              gridTemplateColumns: `repeat(${unusedGroupSpan}, minmax(0, 1fr))`,
            }}>
            {Array.from({ length: unusedGroupSpan }, (_, index) => <span key={index} />)}
          </div>}
        </div>
      </div>
      {drag && <div
        className="layout-drag-card"
        data-group-blocked={!!groupDropWarning}
        data-compact={drag.sample && !drag.lifted}
        data-used={drag.sample && !drag.lifted && widgets.some(({ id }) => id === drag.widget.id)}
        data-lifted={!!drag.lifted && !drag.returning}
        data-returning={!!drag.returning && !drag.vanishing}
        data-vanishing={!!drag.vanishing}
        aria-hidden="true"
        style={{
          left: drag.x,
          top: drag.returning && !drag.vanishing
            ? drag.y
            : Math.max(drag.y, drag.height * drag.grabY * (drag.lifted ? LIFT_SCALE : 1)),
          width: drag.width,
          height: drag.height,
          '--return-duration': `${RETURN_DURATION}ms`,
          '--lift-scale': LIFT_SCALE,
          translate: `${-drag.grabX * 100}% ${-drag.grabY * 100}%`,
          transformOrigin: `${drag.grabX * 100}% ${drag.grabY * 100}%`,
        }}>
        <WidgetPreview widget={drag.widget} />
        <div className="layout-drag-blocked-message">{groupDropWarning}</div>
      </div>}
      {editor && React.createElement(widgetEditors[editor.type] ?? ActionWidgetEditor, {
        widget: editor, busy: editorBusy, closing: editorClosing, errorMessage: editorError, onClose: closeEditor,
        gameActive, gameKnown,
      })}
    </section>
  );
}
