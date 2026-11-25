import type { SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/utils.ts';

/** Native select: accessible, RTL-correct and CSP-safe. */
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn('h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-fg', className)}
      {...props}
    />
  );
}
