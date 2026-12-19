import { Children, useId, useLayoutEffect, useRef, useState } from 'react';
import './Dropdown.css';

const EDGE_GAP = 8;
const TRIGGER_GAP = 4;
const MAX_HEIGHT = 320;

function positionList(list, trigger) {
  const bounds = trigger.getBoundingClientRect();
  const width = Math.min(Math.max(bounds.width, 144), window.innerWidth - 2 * EDGE_GAP);
  const left = Math.min(Math.max(bounds.left, EDGE_GAP), window.innerWidth - width - EDGE_GAP);
  const above = Math.max(0, bounds.top - EDGE_GAP - TRIGGER_GAP);
  const below = Math.max(0, window.innerHeight - bounds.bottom - EDGE_GAP - TRIGGER_GAP);
  list.style.width = `${width}px`;
  list.style.left = `${left}px`;
  const fitsBelow = below >= Math.min(MAX_HEIGHT, list.scrollHeight + 2) || below >= above;
  list.style.maxHeight = `${Math.min(MAX_HEIGHT, fitsBelow ? below : above)}px`;
  list.style.top = `${fitsBelow ? bounds.bottom + TRIGGER_GAP : bounds.top - TRIGGER_GAP - list.offsetHeight}px`;
}

export default function Dropdown({ id, value, disabled, onChange, children, ...props }) {
  const listId = useId();
  const trigger = useRef(null);
  const list = useRef(null);
  const search = useRef({ text: '', time: 0 });
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const options = Children.toArray(children).map(({ props: option }) => option);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const available = options.flatMap((option, index) => option.disabled ? [] : [index]);
  const unavailable = disabled || !available.length;
  const expanded = open && !unavailable;

  useLayoutEffect(() => {
    if (!expanded) return;
    const popup = list.current;
    const anchor = trigger.current;
    const reposition = () => positionList(popup, anchor);
    popup.showPopover();
    reposition();
    const outsidePress = (event) => {
      if (!anchor.contains(event.target) && !popup.contains(event.target)) setOpen(false);
    };
    const outsideScroll = (event) => {
      if (event.target !== popup) setOpen(false);
    };
    document.addEventListener('pointerdown', outsidePress, true);
    document.addEventListener('scroll', outsideScroll, true);
    window.addEventListener('resize', reposition);
    return () => {
      popup.hidePopover();
      document.removeEventListener('pointerdown', outsidePress, true);
      document.removeEventListener('scroll', outsideScroll, true);
      window.removeEventListener('resize', reposition);
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const popup = list.current;
    const item = popup.children[activeIndex];
    if (!item) return;
    const listBounds = popup.getBoundingClientRect();
    const itemBounds = item.getBoundingClientRect();
    if (itemBounds.top < listBounds.top) popup.scrollTop += itemBounds.top - listBounds.top;
    else if (itemBounds.bottom > listBounds.bottom) popup.scrollTop += itemBounds.bottom - listBounds.bottom;
  }, [activeIndex, expanded]);

  const show = (last = false) => {
    if (unavailable) return;
    search.current = { text: '', time: 0 };
    setActiveIndex(available.includes(selectedIndex) ? selectedIndex : available[last ? available.length - 1 : 0]);
    setOpen(true);
  };

  const select = (index) => {
    if (!available.includes(index)) return;
    setOpen(false);
    onChange(options[index].value);
    trigger.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event) => {
    const key = event.key;
    if (key === 'Tab') {
      setOpen(false);
      return;
    }
    if (key === 'Escape' && !expanded) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key)) {
      event.preventDefault();
      event.stopPropagation();
      if (key === 'Escape') setOpen(false);
      else if (!expanded) show(key === 'ArrowUp' || key === 'End');
      else if (key === 'Enter' || key === ' ') select(activeIndex);
      else if (key === 'Home' || key === 'End') setActiveIndex(available[key === 'Home' ? 0 : available.length - 1]);
      else {
        const position = available.indexOf(activeIndex);
        const next = Math.max(0, Math.min(available.length - 1, position + (key === 'ArrowDown' ? 1 : -1)));
        setActiveIndex(available[next]);
      }
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const now = performance.now();
      const text = (now - search.current.time < 600 ? search.current.text + key : key).toLowerCase();
      search.current = { text, time: now };
      const index = available.find((index) => String(options[index].children).toLowerCase().startsWith(text));
      if (index !== undefined) {
        event.preventDefault();
        setActiveIndex(index);
        setOpen(true);
      }
    }
  };

  return <>
    <button {...props} ref={trigger} id={id} type="button" className="dropdown-trigger" role="combobox"
      aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
      aria-activedescendant={expanded ? `${listId}-${activeIndex}` : undefined}
      disabled={unavailable} onKeyDown={onKeyDown} onBlur={(event) => {
        if (event.relatedTarget && !list.current?.contains(event.relatedTarget)) setOpen(false);
      }} onClick={() => expanded ? setOpen(false) : show()}>
      <span>{options[selectedIndex]?.children}</span>
    </button>
    {expanded && <span ref={list} id={listId} className="dropdown-list" popover="manual" role="listbox"
      aria-label={props['aria-label'] ?? trigger.current?.labels?.[0]?.textContent?.trim()}
      onMouseDown={(event) => event.preventDefault()}>
      {options.map((option, index) => <span key={option.value} id={`${listId}-${index}`}
        role="option" aria-selected={index === selectedIndex} aria-disabled={option.disabled}
        data-active={index === activeIndex} onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          select(index);
        }}>{option.children}</span>)}
    </span>}
  </>;
}
