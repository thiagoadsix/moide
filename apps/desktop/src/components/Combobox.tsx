import { useEffect, useRef, useState } from 'react';

interface ComboboxProps {
  value: string;
  onChange(value: string): void;
  options: string[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

/** A custom-styled text input + filtered suggestion popover — used instead
 * of `<input list>` + `<datalist>`, whose dropdown is rendered by the OS
 * (a plain gray native listbox in Tauri's WebKit webview) and can't be
 * styled to match the rest of the app. */
export function Combobox({
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
  disabled,
  className,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const filtered = value.trim()
    ? options.filter((o) => o.toLowerCase().includes(value.trim().toLowerCase()))
    : options;

  useEffect(() => {
    if (highlighted >= filtered.length) setHighlighted(0);
  }, [filtered.length, highlighted]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const select = (option: string) => {
    onChange(option);
    setOpen(false);
  };

  return (
    <div className={`combobox ${className ?? ''}`} ref={rootRef}>
      <input
        className="mono"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setHighlighted((h) => Math.min(h + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlighted((h) => Math.max(h - 1, 0));
          } else if (e.key === 'Enter') {
            if (open && filtered[highlighted]) {
              e.preventDefault();
              select(filtered[highlighted]);
            }
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        disabled={disabled}
        autoComplete="off"
      />
      {open && !disabled && filtered.length > 0 ? (
        <ul className="combobox-list">
          {filtered.map((option, i) => (
            <li key={option}>
              <button
                type="button"
                className={`combobox-option ${i === highlighted ? 'highlighted' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHighlighted(i)}
                onClick={() => select(option)}
              >
                {option}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
