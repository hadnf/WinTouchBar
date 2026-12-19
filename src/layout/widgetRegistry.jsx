import { emojiLabel, t } from '../i18n/index.js';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { navigationIcons } from './hotkeyWidget';
import { builtinPlugins } from './pluginDefinitions';
import { PluginAction } from './PluginAction';
import { PluginTile } from './PluginTile';
import { PluginSlider } from './PluginSlider';
import emojiPalette from './emojiPalette.json';
import { SystemUsageWidget } from './SystemUsageWidget';
import { SystemUsageGraph } from './SystemUsageGraph';
import { FpsWidget, NetworkUsageWidget } from './GameTelemetryWidgets';
import RunningApps from './RunningApps';
import { MoveWindowButton } from './MoveWindow';
import keyboardIcon from '../assets/icon/keyboard.svg';
import fileIcon from '../assets/icon/file.svg';
import headphoneIcon from '../assets/HeadPhone.png';
import {
  Button,
  ClockWidget,
  MediaControl,
} from '../components';

let keyboardIconRequest;
function WidgetIcon({ icon }) {
  const [source, setSource] = useState(keyboardIcon);
  useEffect(() => {
    if (icon !== 'keyboard') return;
    let active = true;
    keyboardIconRequest ??= invoke('get_keyboard_icon')
      .then((bytes) => URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'image/svg+xml' })))
      .catch(() => keyboardIcon);
    keyboardIconRequest.then((url) => { if (active) setSource(url); });
    return () => { active = false; };
  }, [icon]);
  const fallback = icon === 'file' ? fileIcon : keyboardIcon;
  return <img src={icon === 'keyboard' ? source : icon === 'file' ? fileIcon : icon} alt=""
    onError={(event) => {
      if (event.currentTarget.getAttribute('src') !== fallback) event.currentTarget.src = fallback;
    }}
    style={{ width: '45%', height: '45%', objectFit: 'contain' }} />;
}

function renderActionWidget(widget, context) {
    const { steps, path, url, icon, label, labelPosition } = widget.settings;
    const isOpenApp = widget.type === 'open-app';
    const isOpenWebsite = widget.type === 'open-website';
    const centered = labelPosition === 'center';
    const navigationIcon = Object.hasOwn(navigationIcons, icon) ? navigationIcons[icon] : null;
    return (
      <PluginTile kind={builtinPlugins[widget.type].kind} context={context} title={label || navigationIcon?.label || builtinPlugins[widget.type].name}
        display={{ title: label }} tileProps={{ style: {
          flexDirection: labelPosition === 'top' ? 'column' : 'column-reverse',
          fontSize: centered ? '1.5em' : '.85em',
        } }}
        onTap={async () => {
          if (isOpenApp ? !path : isOpenWebsite ? !url : !steps.length) return;
          try {
            if (isOpenApp) await invoke('open_application', { path });
            else if (isOpenWebsite) await invoke('open_website', { url });
            else await invoke('press_hotkey_sequence', { steps });
          } catch (error) {
            console.error('Failed to run widget:', error);
            if (isOpenApp || isOpenWebsite) window.alert(String(error));
          }
        }}
      >
        {!centered && <WidgetIcon icon={navigationIcon?.src ?? icon} />}
      </PluginTile>
    );
}

const renderUsageGraph = (widget, context) => (
  <SystemUsageGraph {...widget.settings} className={context.className} gridColumn={context.gridColumn}
    preview={context.preview} />
);

const localizeEmoji = ({ label, labelKey, items, ...item }) => ({
  ...item,
  label: emojiLabel(labelKey, label),
  ...(items && { items: items.map(localizeEmoji) }),
});
const emojiPicker = { ...builtinPlugins['emoji-picker'], palette: emojiPalette.map(localizeEmoji) };
const faceIcons = emojiPalette[0]?.items
  .map(({ icon }) => icon).filter(Boolean) ?? [];

export const pickEmojiFace = () => faceIcons[Math.floor(Math.random() * faceIcons.length)] ?? emojiPicker.icon;

const builtinRenderers = {
  [builtinPlugins['running-apps'].id]: ({ settings }, context) =>
    <RunningApps alignment={settings?.alignment} context={context} />,
  [builtinPlugins['move-window'].id]: ({ settings }, context) =>
    <MoveWindowButton mode={settings.mode} context={context} />,
  [emojiPicker.id]: (widget, context) => (
    <PluginAction widget={{ ...widget, plugin: { ...emojiPicker, icon: context.emojiIcon ?? emojiPicker.icon } }} context={context} />
  ),
  [builtinPlugins['text-snippets'].id]: (widget, context) =>
    <PluginAction widget={{ ...widget, plugin: builtinPlugins['text-snippets'] }} context={context} />,
  [builtinPlugins['system-usage'].id]: (widget, context) => (
    <SystemUsageWidget {...widget.settings} className={context.className} gridColumn={context.gridColumn} />
  ),
  [builtinPlugins['cpu-graph'].id]: renderUsageGraph,
  [builtinPlugins['gpu-graph'].id]: renderUsageGraph,
  [builtinPlugins['network-usage'].id]: (_, context) =>
    <NetworkUsageWidget {...context} />,
  [builtinPlugins.fps.id]: (_, context) => <FpsWidget {...context} />,
  [builtinPlugins['fps-graph'].id]: (_, context) => <FpsWidget {...context} graph />,
  [builtinPlugins.hotkey.id]: renderActionWidget,
  [builtinPlugins['open-app'].id]: renderActionWidget,
  [builtinPlugins['open-website'].id]: renderActionWidget,
  [builtinPlugins.clock.id]: ({ settings }, context) => (
    <ClockWidget settings={settings} className={context.className} gridColumn={context.gridColumn} />
  ),

  [builtinPlugins.media.id]: ({ settings }, context) => (
    <MediaControl
      className={context.className}
      gridColumn={context.gridColumn}
      settings={settings}
      visible={context.visible}
      onSeekPhaseChange={context.onMediaPhaseChange}
      onExpandDirectionChange={context.onMediaDirectionChange}
    />
  ),

  [builtinPlugins.volume.id]: (widget, context) => (
    <PluginSlider widget={{ ...widget, plugin: builtinPlugins.volume }} context={context}
      externalValue={context.systemVolume?.sliderValue}
      host={{ icon: <img className="audio-headphone-icon" src={headphoneIcon} alt="" />,
        before: <span className="audio-speaker" aria-hidden="true">🔊</span>,
        format: (value) => `${Math.round(value * 100)}%`,
        refresh: context.systemVolume?.refreshVolume, change: context.systemVolume?.sendVolume }} />
  ),
};

export const renderWidget = (widget, context) => {
  if (widget.type === 'local-plugin') return <PluginAction widget={widget} context={context} />;
  if (widget.type === 'widget-group') return (
    <div className={['widget-group', context.className].filter(Boolean).join(' ')}
      style={{ gridColumn: context.gridColumn, '--group-count': Math.max(1, widget.members.length) }}>
      {widget.members.map((member, index) => <div key={member.id}>{renderWidget(member, {
        ...context, className: undefined, gridColumn: undefined,
        span: widget.placement.span / widget.members.length,
        emojiIcon: context.memberEmojiIcons?.[index],
      })}</div>)}
    </div>
  );
  if (widget.type === 'collapse') return (
    <Button className={context.className} gridColumn={context.gridColumn} style={{ fontSize: '1.5em' }}
      aria-label={widget.direction === 'left' ? t('Collapse left') : t('Collapse right')}
      onClick={widget.direction === 'left' ? context.onCollapseLeft : context.onCollapseRight}>
      <span className="collapse-chevron" data-direction={widget.direction} aria-hidden="true" />
    </Button>
  );
  const renderer = builtinRenderers[builtinPlugins[widget.type]?.id];
  if (!renderer) {
    console.warn(`Unknown widget type: ${widget.type}`);
    return null;
  }
  return renderer(widget, context);
};
