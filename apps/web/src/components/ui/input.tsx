import type { InputHTMLAttributes } from 'react';
import { cn } from '../../lib/utils.ts';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-fg placeholder:text-fg-muted',
        'focus-visible:outline-2 focus-visible:outline-ring aria-[invalid=true]:border-danger',
        className,
      )}
      {...props}
    />
  );
}
