// A settings choice as a pill that opens the design system's picker, in place of a raw select.
import { Popover, PopoverContent, PopoverTrigger, PropertyPicker, PropertyPill } from '@surface/ui';
import { useState } from 'react';

export interface SelectPillProps {
  /** Names the pill and its list: "Group type of Size". */
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly onChange: (id: string) => void;
  readonly disabled?: boolean;
}

export function SelectPill({ label, value, options, onChange, disabled }: SelectPillProps) {
  const [open, setOpen] = useState(false);
  const chosen = options.find((option) => option.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <PropertyPill property={label} value={chosen?.label ?? null} disabled={disabled} />
      </PopoverTrigger>
      <PopoverContent aria-label={label} align="end">
        <PropertyPicker
          mode="single"
          label={label}
          value={value}
          options={options}
          onSelect={(id) => {
            if (id !== value) onChange(id);
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
