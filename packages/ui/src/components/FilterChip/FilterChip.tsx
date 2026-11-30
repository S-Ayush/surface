import { CircleAlert, X } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx } from '../../internal/cx.js';
import styles from './FilterChip.module.css';

type Common = Omit<ComponentPropsWithRef<'div'>, 'children' | 'onClick' | 'role' | 'aria-label'> & {
  /** Names the chip's remove button and group ("Assignee is Ada"); built by the host. */
  name: string;
  onRemove: () => void;
  /** Read-only below 768 px (SPEC-021 §7.3): the parts are text, only the remove button stays. */
  readOnly?: boolean;
};

export type FilterChipProps = Common &
  (
    | {
        variant?: 'values';
        /** The property's name ("Assignee"). Plain text: clicking it does nothing (§3.2 item 5). */
        property: string;
        /** The operator in Linear's words ("is", "is either of", "is not", "before"). */
        operator: string;
        /** The values as text. A long list is cut with an ellipsis; the full text is the title. */
        values: string;
        /** An icon or avatar before the values (decorative). */
        valuesIcon?: ReactNode;
        /** Toggles is ↔ is not. Leave it out when the operator can't change ("contains"). */
        onOperatorClick?: () => void;
        onValuesClick: () => void;
      }
    | {
        variant: 'advanced';
        /** "Any of 3 conditions". The chip is one button that opens the builder (§7.4). */
        summary: string;
        onOpen: () => void;
      }
    | {
        /** `resolveFilter` refused the filter: "This filter can't be read. Remove it." */
        variant: 'error';
        message: string;
      }
  );

/**
 * One filter in the filter bar (SPEC-021 §3.2 item 5, §7.1): a round pill of three parts split by
 * hairlines (property, operator, values) and a remove button. Every part that acts is a button with
 * a full name ("Assignee is Ada, change values"). The Advanced filter chip is one button plus
 * remove; the error chip shows its message with an icon, never colour alone.
 */
export function FilterChip(props: FilterChipProps) {
  const { name, onRemove, readOnly = false, className, ...rest } = props;
  const { ref, ...domProps } = pickDomProps(rest);
  const remove = (
    <button
      type="button"
      className={cx(styles.part, styles.remove)}
      data-filter-part=""
      aria-label={`Remove filter ${name}`}
      onClick={onRemove}
    >
      <X aria-hidden="true" />
    </button>
  );

  let body: ReactNode;
  if (props.variant === 'advanced') {
    body = readOnly ? (
      <span className={cx(styles.part, styles.text)}>Advanced filter · {props.summary}</span>
    ) : (
      <button
        type="button"
        className={cx(styles.part, styles.text)}
        data-filter-part=""
        aria-label={`Advanced filter: ${props.summary}, edit`}
        onClick={props.onOpen}
      >
        <span aria-hidden="true">Advanced filter · {props.summary}</span>
      </button>
    );
  } else if (props.variant === 'error') {
    body = (
      <span className={cx(styles.part, styles.text, styles.error)}>
        <CircleAlert aria-hidden="true" />
        <span>{props.message}</span>
      </span>
    );
  } else {
    const { property, operator, values, valuesIcon, onOperatorClick, onValuesClick } = props;
    body = (
      <>
        <span className={cx(styles.part, styles.property)}>{property}</span>
        {onOperatorClick === undefined || readOnly ? (
          <span className={cx(styles.part, styles.operator)}>{operator}</span>
        ) : (
          <button
            type="button"
            className={cx(styles.part, styles.operator)}
            data-filter-part=""
            aria-label={`${name}, change operator`}
            onClick={onOperatorClick}
          >
            <span aria-hidden="true">{operator}</span>
          </button>
        )}
        {readOnly ? (
          <span className={cx(styles.part, styles.values)}>
            {valuesIcon !== undefined && <span className={styles.icon}>{valuesIcon}</span>}
            <span className={styles.valueText}>{values}</span>
          </span>
        ) : (
          <button
            type="button"
            className={cx(styles.part, styles.values)}
            data-filter-part=""
            aria-label={`${name}, change values`}
            title={values}
            onClick={onValuesClick}
          >
            {valuesIcon !== undefined && (
              <span aria-hidden="true" className={styles.icon}>
                {valuesIcon}
              </span>
            )}
            <span aria-hidden="true" className={styles.valueText}>
              {values}
            </span>
          </button>
        )}
      </>
    );
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={props.variant === 'error' ? `${name}, unreadable` : name}
      className={cx(styles.root, props.variant === 'error' && styles.errorRoot, className)}
      {...domProps}
    >
      {body}
      {remove}
    </div>
  );
}

/** The `div` attributes of the props: everything except the variant-specific members. */
function pickDomProps(rest: object): ComponentPropsWithRef<'div'> {
  const own = new Set([
    'variant',
    'property',
    'operator',
    'values',
    'valuesIcon',
    'onOperatorClick',
    'onValuesClick',
    'summary',
    'onOpen',
    'message',
  ]);
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (!own.has(key)) picked[key] = value;
  }
  return picked;
}
