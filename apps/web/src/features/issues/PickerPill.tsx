// A pill that opens its picker in a popover, anchored to it (the composer, the inline sub-issue
// composer and the issue sidebar's milestone).
import { Popover, PopoverContent, PopoverTrigger, PropertyPill } from '@surface/ui';
import { useState, type ReactNode } from 'react';

export function PickerPill({
  property,
  value,
  icon,
  label,
  picker,
  variant,
}: {
  property: string;
  value: string | null;
  icon?: ReactNode;
  label: string;
  picker: (close: () => void) => ReactNode;
  variant?: 'panel';
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <PropertyPill
          property={property}
          value={value}
          placeholder={property}
          showPlaceholder
          {...(icon ? { icon } : {})}
          {...(variant === undefined ? {} : { variant })}
        />
      </PopoverTrigger>
      <PopoverContent aria-label={label}>
        {picker(() => {
          setOpen(false);
        })}
      </PopoverContent>
    </Popover>
  );
}
