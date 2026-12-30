import { X } from 'lucide-react';
import type { ReactElement } from 'react';
import { IconButton } from '../IconButton/IconButton.js';
import styles from './FavoriteItem.module.css';

export type FavoriteItemProps = {
  /** Names the remove button: "Remove Open bugs from favorites". */
  name: string;
  /** The link to the target, with its icon and name. Its right-click menu is the app's. */
  children: ReactElement;
  onRemove: () => void;
};

/**
 * One favorite in the sidebar (SPEC-021 §3.7 item 4). The × shows on hover and on keyboard focus,
 * and always where nothing can hover.
 */
export function FavoriteItem({ name, children, onRemove }: FavoriteItemProps) {
  return (
    <div className={styles.root}>
      {children}
      <IconButton
        size="sm"
        className={styles.remove}
        icon={<X />}
        aria-label={`Remove ${name} from favorites`}
        onClick={onRemove}
      />
    </div>
  );
}
