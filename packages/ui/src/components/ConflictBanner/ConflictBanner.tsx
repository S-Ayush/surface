import { TriangleExclamationPoint } from 'lucide-react';
import { Button } from '../Button/Button.js';
import styles from './ConflictBanner.module.css';

export type ConflictBannerProps = {
  /** What happened, as one sentence. */
  message: string;
  onReview: () => void;
  onOverwrite: () => void;
  onDiscard: () => void;
  className?: string;
};

/** Over a text two people changed (SPEC-045 §3 flow 3): nothing is saved until one is chosen. */
export function ConflictBanner({
  message,
  onReview,
  onOverwrite,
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
        <Button size="sm" variant="primary" onClick={onReview}>
          Review and merge
        </Button>
        <Button size="sm" onClick={onOverwrite}>
          Overwrite
        </Button>
        <Button size="sm" variant="ghost" onClick={onDiscard}>
          Discard mine
        </Button>
      </div>
    </div>
  );
}
