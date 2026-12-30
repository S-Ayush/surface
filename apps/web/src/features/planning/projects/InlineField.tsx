// A borderless field that saves on Enter or blur; Esc puts the stored text back. A change from
// elsewhere updates an untouched field and leaves half-typed text alone.
import { useEffect, useRef, type KeyboardEvent } from 'react';

export function InlineField({
  value,
  label,
  placeholder,
  maxLength,
  className,
  multiline = false,
  required = false,
  onSave,
}: {
  value: string;
  label: string;
  placeholder?: string;
  maxLength: number;
  className: string | undefined;
  multiline?: boolean;
  /** An empty text is not saved. */
  required?: boolean;
  onSave: (value: string) => void;
}) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  /** The stored text the field last showed: anything else in it was typed. */
  const shown = useRef(value);
  useEffect(() => {
    const element = field.current;
    if (element !== null && element.value === shown.current) element.value = value;
    shown.current = value;
  }, [value]);

  const Field = multiline ? 'textarea' : 'input';
  return (
    <Field
      ref={field}
      className={className}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      defaultValue={value}
      {...(multiline ? { rows: 1 } : {})}
      onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
        const element = field.current;
        if (element === null) return;
        if (event.key === 'Enter' && !multiline) element.blur();
        if (event.key === 'Escape') {
          event.stopPropagation();
          element.value = value;
          element.blur();
        }
      }}
      onBlur={() => {
        const element = field.current;
        if (element === null) return;
        const next = element.value.trim();
        if (next !== value && !(required && next === '')) {
          element.value = next;
          onSave(next);
        } else element.value = value;
      }}
    />
  );
}
