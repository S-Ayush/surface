import { Avatar } from '../Avatar/Avatar.js';
import { Tooltip } from '../Tooltip/Tooltip.js';
import styles from './PresenceAvatars.module.css';

export type PresencePerson = {
  id: string;
  name: string;
  avatarUrl?: string;
  /** Typing now: ringed in the accent colour. */
  editing: boolean;
};

/** Avatars shown before "+n". */
const SHOWN = 4;

const labelOf = ({ name, editing }: PresencePerson) => (editing ? `${name}, editing` : name);

/** Who else has this page open (SPEC-045 §7). Nothing when nobody does. */
export function PresenceAvatars({ people }: { people: readonly PresencePerson[] }) {
  if (people.length === 0) return null;
  const rest = people.slice(SHOWN);
  return (
    <ul className={styles.root} aria-label="Also here">
      {people.slice(0, SHOWN).map((person) => (
        <li key={person.id}>
          <Tooltip content={labelOf(person)}>
            <Avatar
              name={person.name}
              {...(person.avatarUrl === undefined ? {} : { src: person.avatarUrl })}
              size={20}
              tabIndex={0}
              aria-label={labelOf(person)}
              className={person.editing ? styles.editing : styles.viewing}
            />
          </Tooltip>
        </li>
      ))}
      {rest.length > 0 && (
        <li>
          <Tooltip content={rest.map(labelOf).join(' · ')}>
            <span
              className={styles.more}
              tabIndex={0}
              role="img"
              aria-label={`${rest.length} more: ${rest.map(labelOf).join(', ')}`}
            >
              +{rest.length}
            </span>
          </Tooltip>
        </li>
      )}
    </ul>
  );
}
