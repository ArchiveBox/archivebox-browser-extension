import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, FocusEventHandler, KeyboardEventHandler, ReactNode } from 'react';
import { snapshotTags } from '../lib/models';
import './tags.css';

type TagChipVariant = 'current' | 'suggestion' | 'add';

export function TagList({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`archivebox-tags${className ? ` ${className}` : ''}`}>{children}</div>;
}

export function TagChip({
  label,
  suffix,
  title,
  style,
  variant = 'current',
  onClick,
  onRemove,
  removeTitle,
}: {
  label: string;
  suffix?: string;
  title?: string;
  style?: CSSProperties;
  variant?: TagChipVariant;
  onClick?: () => void;
  onRemove?: () => void;
  removeTitle?: string;
}) {
  const className = `archivebox-tag-chip archivebox-tag-chip--${variant}`;
  const content = (
    <>
      <span>{label}</span>
      {suffix && <span>{suffix}</span>}
    </>
  );

  if (onClick) {
    return (
      <button className={className} onClick={onClick} title={title} type="button">
        {content}
      </button>
    );
  }

  return (
    <span className={className} title={title ?? label} style={style}>
      {content}
      {onRemove && (
        <button className="archivebox-tag-chip__remove" onClick={onRemove} title={removeTitle} aria-label={removeTitle} type="button">
          ×
        </button>
      )}
    </span>
  );
}

export function TagInputChip({
  value,
  placeholder,
  autoFocus,
  onBlur,
  onChange,
  onKeyDown,
  excludedTags,
  onCommit,
  onCancel,
  commitOnSpace = true,
}: {
  value: string;
  placeholder?: string;
  autoFocus?: boolean;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  onChange: (value: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  excludedTags: string[];
  onCommit?: (tag: string) => void;
  onCancel?: () => void;
  commitOnSpace?: boolean;
}) {
  const listboxId = useId();
  const listbox = useRef<HTMLSpanElement>(null);
  const [matches, setMatches] = useState<{ value: string; excluded: string[]; tags: string[] }>();
  // Never commit a result for the previous input while SQLite is answering.
  const suggestions = matches?.value === value && matches.excluded === excludedTags ? matches.tags : [];
  useEffect(() => {
    if (!value.trim()) return;
    let cancelled = false;
    void snapshotTags(value, excludedTags).then(tags => {
      if (!cancelled) setMatches({ value, excluded: excludedTags, tags });
    });
    return () => { cancelled = true; };
  }, [value, excludedTags]);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const showSuggestions = suggestions.length > 0 && Boolean(onCommit);

  useEffect(() => {
    setSelectedSuggestionIndex(-1);
  }, [suggestions.length, value]);

  useEffect(() => {
    if (selectedSuggestionIndex >= 0) {
      document.getElementById(`${listboxId}-${selectedSuggestionIndex}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [listboxId, selectedSuggestionIndex]);

  useLayoutEffect(() => {
    const menu = listbox.current;
    if (!menu || getComputedStyle(menu).position !== 'absolute') return;
    // The last Library row may be right against the viewport edge. Flip
    // above the chip when the list would open behind the phone keyboard
    // or below the window, without scrolling the row the user is editing.
    const viewport = window.visualViewport;
    const position = () => {
      const chip = menu.parentElement!.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const below = top + (viewport?.height ?? window.innerHeight) - chip.bottom;
      menu.toggleAttribute('data-above', below < menu.offsetHeight + 4 && chip.top - top > below);
    };
    position();
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    return () => {
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
    };
  }, [showSuggestions, suggestions.length]);

  function commitTag(tag?: string) {
    const nextTag = (tag ?? (selectedSuggestionIndex >= 0 ? suggestions[selectedSuggestionIndex] : value) ?? '').trim();
    if (nextTag) onCommit?.(nextTag);
  }

  return (
    <span className="archivebox-tag-chip archivebox-tag-chip--editing">
      <input
        className="archivebox-tag-chip__input"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        role="combobox"
        aria-label={placeholder}
        autoComplete="off"
        aria-autocomplete="list"
        aria-controls={showSuggestions ? listboxId : undefined}
        aria-expanded={showSuggestions}
        aria-activedescendant={showSuggestions && selectedSuggestionIndex >= 0 ? `${listboxId}-${selectedSuggestionIndex}` : undefined}
        onBlur={onBlur}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'ArrowDown' && suggestions.length > 0) {
            event.preventDefault();
            setSelectedSuggestionIndex((index) => Math.min(index + 1, suggestions.length - 1));
          } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
            event.preventDefault();
            setSelectedSuggestionIndex((index) => index <= 0 ? -1 : index - 1);
          } else if (event.key === 'Tab' && selectedSuggestionIndex >= 0 && suggestions[selectedSuggestionIndex]) {
            event.preventDefault();
            onChange(suggestions[selectedSuggestionIndex]);
          } else if ((event.key === 'Enter' || (commitOnSpace && [' ', ','].includes(event.key))) && value.trim()) {
            event.preventDefault();
            commitTag();
          } else if (event.key === 'Escape' && onCancel) {
            event.preventDefault();
            onCancel();
          } else {
            onKeyDown?.(event);
          }
        }}
      />
      {showSuggestions && (
        <span ref={listbox} className="archivebox-tag-autocomplete" id={listboxId} role="listbox">
          {suggestions.map((tag, index) => (
            <button
              key={tag}
              id={`${listboxId}-${index}`}
              tabIndex={-1}
              className={index === selectedSuggestionIndex ? 'selected' : ''}
              role="option"
              aria-selected={index === selectedSuggestionIndex}
              onMouseDown={(event) => event.preventDefault()}
              // A menu opening under a stationary pointer fires mouseenter,
              // which would replace the keyboard selection before Enter.
              onMouseMove={() => setSelectedSuggestionIndex(index)}
              onClick={() => commitTag(tag)}
              type="button"
            >
              <span>{tag}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
