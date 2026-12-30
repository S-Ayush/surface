// A project's icon in its colour: the chosen one, or a cube.
import { ViewIcon } from '@surface/ui';
import { Box } from 'lucide-react';
import styles from './projects.module.css';

export function ProjectIcon({ icon, color }: { icon: string | null; color: string }) {
  if (icon !== null) return <ViewIcon icon={icon} color={color} />;
  return (
    <Box aria-hidden="true" className={styles.cube} style={{ color: `var(--label-${color})` }} />
  );
}
