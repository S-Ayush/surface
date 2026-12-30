import { TriangleExclamationPoint } from 'lucide-react';
import { Button } from '../Button/Button.js';
import styles from './ConflictBanner.module.css';

export type ConflictBannerProps = {
  /** What happened, as one sentence. */
  message: string;
  /** Left out, with `onOverwrite`, when the other version must not be written over. */
  onReview?: () => void;
  onOverwrite?: () => void;
  /** Offered then instead: the text to the clipboard. */
  onCopy?: () => void;
  onDiscard: () => void;
  className?: string;
};

/** Over a text two people changed (SPEC-045 §3 flow 3): nothing is saved until one is chosen. */
export function ConflictBanner({
  message,
  onReview,
  onOverwrite,
  onCopy,
  onDiscard,
  className,
}: ConflictBannerProps) {
  return (
    <div
      role="alert"
      className={className === undefined ? styles.root : `${styles.root} ${className}`}
    >
      <span className={styles.icon} aria-hidden="true">
        <TriangleExclamationPoint />
      </span>
      <p className={styles.message}>{message}</p>
      <div className={styles.actions}>
        {onReview !== undefined && (
          <Button size="sm" variant="primary" onClick={onReview}>
            Review and merge
          </Button>
        )}
        {onOverwrite !== undefined && (
          <Button size="sm" onClick={onOverwrite}>
            Overwrite
          </Button>
        )}
        {onCopy !== undefined && (
          <Button size="sm" variant="primary" onClick={onCopy}>
            Copy my text
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDiscard}>
          {onCopy === undefined ? 'Discard mine' : 'Discard'}
        </Button>
      </div>
    </div>
  );
}
