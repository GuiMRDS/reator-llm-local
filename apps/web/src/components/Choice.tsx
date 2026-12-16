import { useRef } from "react";

export interface Option<T extends string> {
  id: T;
  name: string;
}

/** A small set of choices, WAI-ARIA radio group: arrows move and choose. */
export function Choice<T extends string>({
  options,
  value,
  labelledBy,
  label,
  disabled,
  onPick,
}: {
  options: Option<T>[];
  /** null: none chosen yet. */
  value: T | null;
  labelledBy?: string;
  label?: string;
  disabled: boolean;
  onPick: (value: T) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      className="chips mcp-level"
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={label}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step || disabled) return;
        e.preventDefault();
        const i = options.findIndex((o) => o.id === value);
        const next = (i + step + options.length) % options.length;
        refs.current[next]?.focus();
        onPick(options[next]!.id);
      }}
    >
      {options.map((o, i) => (
        <button
          key={o.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          className={`chip ${o.id === value ? "on" : ""}`}
          role="radio"
          aria-checked={o.id === value}
          // With nothing chosen yet, the first one takes the focus.
          tabIndex={o.id === value || (value === null && i === 0) ? 0 : -1}
          data-level={o.id}
          disabled={disabled}
          onClick={() => o.id !== value && onPick(o.id)}
        >
          {o.name}
        </button>
      ))}
    </div>
  );
}
