import { t } from '../i18n/index.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Button } from '../components';
import undoIcon from '../assets/icon/undo.svg';
import { resolvePaletteItems } from './paletteItems.js';
import { PluginTile } from './PluginTile';
import './PluginPalette.css';

export function PluginPaletteButton({ plugin, settings, context, items, onOpen, onSelect, textAllowed, owner,
  display, iconSource, menuTitle }) {
  const open = () => {
    context.onOpenPalette?.({ ...plugin, palette: items ?? resolvePaletteItems(plugin.palette, settings), menuTitle },
      { owner, onSelect, textAllowed });
    onOpen?.();
  };
  if (!plugin.trusted) return <PluginTile kind="button" context={context} title={plugin.name}
    display={{ icon: plugin.icon, ...display }} iconSource={iconSource} onTap={open} tileProps={{ 'aria-haspopup': 'dialog' }} />;
  return <Button className={context.className} gridColumn={context.gridColumn} icon={plugin.iconSvg &&
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(plugin.iconSvg)}`}
    title={plugin.name} aria-label={plugin.name} aria-haspopup="dialog"
    onClick={context.active ? (event) => {
      if (!event.isTrusted) return;
      open();
    } : undefined}>
    <span className="plugin-palette-trigger-label" data-plugin-id={plugin.id} data-icon={!!plugin.icon}>
      {plugin.icon || plugin.name}
    </span>
  </Button>;
}

export function PluginPalette({ plugin, targetRequest, gridColumn, onClose, onSelect }) {
  const [path, setPath] = useState([]);
  const [error, setError] = useState('');
  const [inserting, setInserting] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const scroll = useRef(null);
  const scrollPositions = useRef(new Map());
  const level = path.join('/');
  const items = path.reduce((entries, index) => entries[index].items, plugin.palette);
  const atRoot = !path.length;
  const title = atRoot ? plugin.menuTitle : '';
  const categories = !title && items.length > 0 && items.every(({ items }) => !!items);
  const flat = atRoot && items.every(({ items }) => !items);
  const isEmojiPalette = plugin.id === 'builtin.emoji-picker';
  const showCategoryLabels = categories && isEmojiPalette;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    scroll.current.scrollLeft = scrollPositions.current.get(level) ?? 0;
  }, [level]);

  const insert = async (text) => {
    if (pending.current) return;
    pending.current = true;
    setInserting(true);
    setError('');
    try {
      const { target, error } = await targetRequest;
      if (!mounted.current) return;
      if (error) throw error;
      await invoke('insert_plugin_text', { target, text });
    } catch (error) {
      if (mounted.current) setError(String(error));
    } finally {
      pending.current = false;
      if (mounted.current) setInserting(false);
    }
  };

  const backLabel = flat ? t("Back") : isEmojiPalette ? t("Back to categories") : t("Back to the previous list");
  const goBack = () => {
    if (atRoot) onClose();
    else {
      setPath((current) => current.slice(0, -1));
      setError('');
    }
  };

  return (
    <section className="plugin-palette" role="dialog" aria-label={title || plugin.name}
      data-plugin-id={plugin.id} data-categories={categories} data-flat={flat}
      style={{ gridColumn, '--category-count': categories ? items.length : undefined }}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
      {!flat && <button type="button" className="plugin-palette-control" aria-label={t("Close")} title={t("Close")} onClick={onClose}>✕</button>}
      {(!atRoot || flat) && <button type="button" className="plugin-palette-control plugin-palette-back"
        aria-label={backLabel} title={backLabel} onClick={goBack}>
        <img src={undoIcon} alt="" />
      </button>}
      <div key={level} ref={scroll} className="plugin-palette-scroll"
        onWheel={(event) => { if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}
        onScroll={(event) => { scrollPositions.current.set(level, event.currentTarget.scrollLeft); }}>
        {title && <span className="plugin-palette-title">{title}</span>}
        {!items.length && <span className="plugin-palette-empty">{t("No entries")}</span>}
        {items.map(({ id, icon, label, insertText, items: children }, index) => (
          <button type="button" key={index} className="plugin-palette-item" data-icon={!!icon}
            title={label ?? insertText} aria-label={label ?? insertText}
            disabled={typeof insertText === 'string' && !targetRequest}
            aria-disabled={inserting || undefined} onClick={(event) => {
              if (pending.current) return;
              if (children) {
                setError('');
                setPath([...path, index]);
              } else if (event.isTrusted) {
                if (id) {
                  onSelect?.(id);
                  onClose();
                } else if (targetRequest) insert(insertText);
              }
            }}>
            {icon && showCategoryLabels ? <>
              <span aria-hidden="true">{icon}</span>
              <span className="plugin-palette-category-label">{label}</span>
            </> : icon || label || insertText}
          </button>
        ))}
      </div>
      {error && <span className="plugin-palette-error" role="alert">{error}</span>}
    </section>
  );
}
