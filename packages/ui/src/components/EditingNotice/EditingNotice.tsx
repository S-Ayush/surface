import styles from './EditingNotice.module.css';

function sentence(names: readonly string[]): string {
  const [first, second] = names;
  if (first === undefined) return '';
  if (second === undefined) return `${first} is editing`;
  if (names.length === 2) return `${first} and ${second} are editing`;
  return `${first} and ${names.length - 1} others are editing`;
}

/**
 * Who is typing, under the text (SPEC-045 §7). Always there at one height, so nothing jumps; a
 * polite live region, which says a sentence once, when it changes.
 */
export function EditingNotice({ names }: { names: readonly string[] }) {
  return (
    <p className={styles.root} aria-live="polite">
      {sentence(names)}
    </p>
  );
}
