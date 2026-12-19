import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import ProfileBase from '../components/ProfileBase';
import { PluginPalette } from './PluginPalette';
import { useSystemVolume } from '../components/useSystemVolume';
import { pickEmojiFace, renderWidget } from './widgetRegistry';
import { paletteHasText } from './paletteItems';

const EXIT_DELAY_MS = 50;
const EXIT_DURATION_MS = 320;
const exitMotionStyle = {
  '--profile-exit-duration': `${EXIT_DURATION_MS}ms`,
};

const gridColumnFor = ({ column, span }) => `${column} / span ${span}`;
const centerOf = ({ column, span }) => column + (span - 1) / 2;
const keepsRuntimeOnExit = (widget) => widget.type === 'local-plugin' || widget.members?.some(keepsRuntimeOnExit);

function usePluginStatus(needed, command) {
  const [value, setValue] = useState(null);
  useEffect(() => {
    if (!needed) {
      setValue(null);
      return;
    }
    let disposed = false;
    let timer;
    const poll = async () => {
      const status = await invoke(command).catch(() => null);
      if (disposed) return;
      setValue(status);
      timer = setTimeout(poll, 1000);
    };
    poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [needed, command]);
  return needed ? value : null;
}

const behaviorFor = (widget) => {
  switch (widget.type) {
    case 'widget-group':
      return widget.members.map((member) => [member.type, behaviorFor(member)]);
    case 'hotkey':
    case 'open-app':
    case 'open-website':
    case 'system-usage':
    case 'cpu-graph':
    case 'gpu-graph':
    case 'text-snippets':
    case 'running-apps':
    case 'move-window':
    case 'media':
      return widget.settings;
    case 'collapse':
      return widget.direction;
    default:
      return null;
  }
};

const persistenceKeyFor = (widget) => JSON.stringify({
  type: widget.type,
  ...(keepsRuntimeOnExit(widget) ? { id: widget.id, action: widget.pluginId } : {
    placement: [widget.placement.column, widget.placement.span], behavior: behaviorFor(widget),
  }),
}, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
  : value);

function emojiAppearanceFor(widget) {
  if (widget.type === 'emoji-picker') return { emojiIcon: pickEmojiFace() };
  if (widget.type === 'widget-group') {
    return { memberEmojiIcons: widget.members.map(({ type }) => type === 'emoji-picker' ? pickEmojiFace() : undefined) };
  }
  return {};
}

const ProfileLayout = ({ definition, pluginsActive, widgetsVisible = pluginsActive, gameActive, gameKnown, profileId,
  onCollapseLeft, onCollapseRight, onUsageWidgetsCoveredChange }) => {
  const [expandedSlider, setExpandedSlider] = useState(null);
  const systemVolume = useSystemVolume(pluginsActive && definition.widgets.some(({ type }) => type === 'volume'));
  const placed = definition.widgets.flatMap((widget) => widget.members ?? [widget]);
  const audioStatus = usePluginStatus(pluginsActive && placed.some(({ plugin, grants }) => plugin && grants?.includes('audio.read')),
    'get_system_volume');
  const mediaStatus = usePluginStatus(pluginsActive && placed.some(({ plugin, grants }) => plugin && grants?.includes('media.read')),
    'get_media_timeline');
  const [mediaPhase, setMediaPhase] = useState('closed');
  const [mediaDirection, setMediaDirection] = useState('left');
  const [displayedWidgets, setDisplayedWidgets] = useState(() => definition.widgets.map((widget) => ({
    widget, status: 'stable', renderKey: persistenceKeyFor(widget), appearance: emojiAppearanceFor(widget),
  })));
  const displayedWidgetsRef = useRef(displayedWidgets);
  const [exitingApps, setExitingApps] = useState([]);
  const [outgoingWidgets, setOutgoingWidgets] = useState([]);
  const [outgoingVisible, setOutgoingVisible] = useState(false);
  const [palette, setPalette] = useState(null);
  const previousDefinitionRef = useRef(definition);
  const transitionTimerRef = useRef(null);
  const transitionFrameRef = useRef(null);
  const transitionStartFrameRef = useRef(null);
  const outgoingStartTimerRef = useRef(null);
  const outgoingRemoveTimerRef = useRef(null);

  useLayoutEffect(() => { setPalette(null); }, [definition, pluginsActive]);
  useLayoutEffect(() => { displayedWidgetsRef.current = displayedWidgets; }, [displayedWidgets]);
  const usageWidgetsCovered = !!palette || expandedSlider?.phase === 'open' || mediaPhase === 'open';
  useLayoutEffect(() => {
    onUsageWidgetsCoveredChange?.(usageWidgetsCovered);
  }, [onUsageWidgetsCoveredChange, usageWidgetsCovered]);

  const onSliderPhaseChange = useCallback((id, phase, owner) => {
    setExpandedSlider((current) => {
      if (phase === 'closed') return current?.owner === owner ? null : current;
      return { id, phase, owner };
    });
  }, []);

  const finishAppExit = useCallback((renderKey) => {
    setExitingApps((entries) => entries.filter((entry) => entry.renderKey !== renderKey));
  }, []);

  const openPalette = (plugin, { owner, onSelect, textAllowed } = {}) => {
    const targetRequest = (textAllowed || (plugin.trusted && paletteHasText(plugin.palette)))
      ? invoke('capture_plugin_text_target').then((target) => ({ target }), (error) => ({ error })) : null;
    setPalette({ owner, plugin, targetRequest, onSelect, revision: 0 });
  };

  const updatePalette = useCallback((owner, { items, title }) => {
    setPalette((current) => current?.owner === owner
      ? { ...current, plugin: { ...current.plugin, palette: items, menuTitle: title }, revision: current.revision + 1 } : current);
  }, []);

  useLayoutEffect(() => {
    const previousDefinition = previousDefinitionRef.current;
    if (previousDefinition === definition) return undefined;

    window.clearTimeout(transitionTimerRef.current);
    window.clearTimeout(outgoingStartTimerRef.current);
    window.clearTimeout(outgoingRemoveTimerRef.current);
    cancelAnimationFrame(transitionFrameRef.current);
    cancelAnimationFrame(transitionStartFrameRef.current);
    const nextWidgets = new Map(
      definition.widgets.map((widget) => [persistenceKeyFor(widget), widget]),
    );
    const previousEntries = new Map(
      [...displayedWidgetsRef.current, ...exitingApps].map((entry) => [entry.renderKey, entry]),
    );
    const transitionEntries = Array.from(nextWidgets, ([renderKey, widget]) => {
      const previousEntry = previousEntries.get(renderKey);
      return {
        widget,
        status: previousEntry ? 'stable' : 'enter-prepare',
        renderKey,
        appearance: previousEntry?.appearance ?? emojiAppearanceFor(widget),
      };
    });

    const removedEntries = displayedWidgetsRef.current.filter(({ renderKey }) => !nextWidgets.has(renderKey));
    const nextOutgoingWidgets = removedEntries
      .filter(({ widget }) => widget.type !== 'running-apps' && !keepsRuntimeOnExit(widget))
      .map((entry) => ({ ...entry, status: 'stable' }));
    const nextExitingApps = removedEntries
      .filter(({ widget }) => widget.type === 'running-apps' || keepsRuntimeOnExit(widget))
      .map((entry) => ({ ...entry, status: 'exit-prepare' }));
    const hasPreparedApps = nextExitingApps.length > 0 ||
      exitingApps.some(({ status, renderKey }) => status === 'exit-prepare' && !nextWidgets.has(renderKey));

    previousDefinitionRef.current = definition;
    setDisplayedWidgets(transitionEntries);
    setExitingApps((entries) => [
      ...entries.filter(({ renderKey }) => !nextWidgets.has(renderKey)),
      ...nextExitingApps,
    ]);
    setOutgoingWidgets(nextOutgoingWidgets);
    setOutgoingVisible(nextOutgoingWidgets.length > 0);
    if (nextOutgoingWidgets.length > 0 || hasPreparedApps) {
      // Start both fades in the same render after the outgoing layer is visible.
      outgoingStartTimerRef.current = window.setTimeout(() => {
        setOutgoingVisible(false);
        setExitingApps((entries) => entries.map((entry) => entry.status === 'exit-prepare'
          ? { ...entry, status: 'exiting' } : entry));
        outgoingStartTimerRef.current = null;
      }, EXIT_DELAY_MS);
    }
    if (nextOutgoingWidgets.length > 0 || hasPreparedApps || exitingApps.some(({ widget }) => keepsRuntimeOnExit(widget))) {
      outgoingRemoveTimerRef.current = window.setTimeout(() => {
        setOutgoingWidgets([]);
        setExitingApps((entries) => entries.some(({ widget }) => keepsRuntimeOnExit(widget))
          ? entries.filter(({ widget }) => !keepsRuntimeOnExit(widget)) : entries);
        outgoingRemoveTimerRef.current = null;
      }, EXIT_DELAY_MS + EXIT_DURATION_MS + 20);
    }
    // Give the prepared state a frame to paint before starting the transition.
    transitionFrameRef.current = requestAnimationFrame(() => {
      transitionStartFrameRef.current = requestAnimationFrame(() => {
        setDisplayedWidgets((entries) => entries.map((entry) => ({
          ...entry,
          status: entry.status === 'enter-prepare' ? 'entering' : entry.status,
        })));
        transitionTimerRef.current = window.setTimeout(() => {
          setDisplayedWidgets((entries) => entries.map((entry) => ({ ...entry, status: 'stable' })));
          transitionTimerRef.current = null;
        }, 320);
        transitionStartFrameRef.current = null;
      });
      transitionFrameRef.current = null;
    });

    return undefined;
  }, [definition, exitingApps]);

  useLayoutEffect(() => () => {
    window.clearTimeout(transitionTimerRef.current);
    window.clearTimeout(outgoingStartTimerRef.current);
    window.clearTimeout(outgoingRemoveTimerRef.current);
    cancelAnimationFrame(transitionFrameRef.current);
    cancelAnimationFrame(transitionStartFrameRef.current);
  }, []);

  const sliderWidget = expandedSlider && definition.widgets.find(({ id, members }) =>
    id === expandedSlider.id || members?.some((member) => member.id === expandedSlider.id));
  const sliderCenter = sliderWidget ? centerOf(sliderWidget.placement) : 16.5;
  const profileClassName = [
    'audio-profile',
    `audio-${expandedSlider?.phase ?? 'closed'}`,
    'media-seek-profile',
    `media-seek-${mediaPhase}`,
    `media-panel-${mediaDirection}`,
  ].join(' ');
  const paletteCollapseWidgets = palette?.plugin.showCollapseButtons
    ? definition.widgets.filter(({ type }) => type === 'collapse') : [];
  const leftCollapse = paletteCollapseWidgets.find(({ direction }) => direction === 'left');
  const rightCollapse = paletteCollapseWidgets.find(({ direction }) => direction === 'right');
  const paletteStart = leftCollapse ? leftCollapse.placement.column + leftCollapse.placement.span : 1;
  const paletteEnd = rightCollapse?.placement.column ?? -1;

  const renderEntry = ({ widget, status, renderKey, appearance }, keyPrefix = '') => {
    const widgetCenter = centerOf(widget.placement);
    const motionClass = widgetCenter <= sliderCenter
      ? 'audio-shift-left'
      : 'audio-shift-right';
    const transitionClass = status === 'stable' ? '' : `profile-widget-${status}`;
    const exiting = status === 'exit-prepare' || status === 'exiting';
    const layoutShortcut = !keyPrefix && !exiting && widget.type !== 'media' && widget.type !== 'volume';
    const className = [widget.className, motionClass, transitionClass, layoutShortcut && 'layout-shortcut-anchor']
      .filter(Boolean)
      .join(' ');

    return (
      <React.Fragment key={`${keyPrefix}${renderKey}`}>
        {renderWidget(widget, {
          ...appearance,
          className,
          active: pluginsActive && !keyPrefix && !exiting,
          visible: widgetsVisible && !keyPrefix && !exiting,
          gameActive,
          gameKnown,
          profileId,
          audioStatus,
          playing: mediaStatus?.playing,
          menuOwner: palette?.owner,
          menuOpen: !!palette,
          sliderOwner: expandedSlider?.id,
          sliderOpen: !!expandedSlider && expandedSlider.phase !== 'closing',
          mediaOpen: mediaPhase === 'opening' || mediaPhase === 'open',
          exiting,
          exitKey: status === 'exiting' ? renderKey : null,
          onExitComplete: finishAppExit,
          gridColumn: gridColumnFor(widget.placement),
          onSliderPhaseChange,
          systemVolume,
          onMediaPhaseChange: setMediaPhase,
          onMediaDirectionChange: setMediaDirection,
          onOpenPalette: openPalette,
          onUpdatePalette: updatePalette,
          onCollapseLeft,
          onCollapseRight,
        })}
      </React.Fragment>
    );
  };

  // Keep exiting widgets in grid order so React does not detach their live DOM to move it.
  const gridEntries = [...displayedWidgets, ...exitingApps].sort((left, right) =>
    left.widget.placement.column - right.widget.placement.column || left.renderKey.localeCompare(right.renderKey));

  return (
    <ProfileBase className={profileClassName} style={exitMotionStyle}>
      <div className="profile-grid-layer audio-main-layer" inert={!!palette}>
        {gridEntries.map((entry) => renderEntry(entry))}
      </div>
      {outgoingWidgets.length > 0 && (
        <div className={`profile-outgoing-layer${outgoingVisible ? ' is-visible' : ''}`}>
          {outgoingWidgets.map((entry) => renderEntry(entry, 'exit-layer-'))}
        </div>
      )}
      {pluginsActive && palette && (
        <div className="plugin-palette-layer">
          {paletteCollapseWidgets.map((widget) => (
            <React.Fragment key={widget.id}>
              {renderWidget(widget, { gridColumn: gridColumnFor(widget.placement), onCollapseLeft, onCollapseRight })}
            </React.Fragment>
          ))}
          <PluginPalette key={palette.revision} {...palette} gridColumn={`${paletteStart} / ${paletteEnd}`} onClose={() => setPalette(null)} />
        </div>
      )}
    </ProfileBase>
  );
};

export default ProfileLayout;
