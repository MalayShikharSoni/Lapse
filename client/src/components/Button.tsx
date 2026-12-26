import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import styles from './Button.module.css';

type Variant = 'primary' | 'secondary' | 'danger' | 'quiet';

interface Common {
  variant?: Variant;
  children: ReactNode;
}

export function Button({
  variant = 'secondary',
  busy = false,
  children,
  disabled,
  className,
  ...rest
}: Common & { busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`${styles.button} ${styles[variant]} ${className ?? ''}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function ButtonLink({ variant = 'secondary', children, ...rest }: Common & LinkProps) {
  return (
    <Link {...rest} className={`${styles.button} ${styles[variant]}`}>
      {children}
    </Link>
  );
}
