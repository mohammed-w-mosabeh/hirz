import { cva, type VariantProps } from 'class-variance-authority';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils.ts';

const alertVariants = cva('flex gap-3 rounded-xl border p-4 text-sm', {
  variants: {
    tone: {
      info: 'border-border bg-surface-muted text-fg',
      ok: 'border-ok/30 bg-ok-bg text-ok',
      warn: 'border-warn/30 bg-warn-bg text-warn',
      danger: 'border-danger/30 bg-danger-bg text-danger',
    },
  },
  defaultVariants: { tone: 'info' },
});

const icons = { info: Info, ok: CheckCircle2, warn: AlertTriangle, danger: XCircle };

export function Alert({
  tone = 'info',
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertVariants>) {
  const Icon = icons[tone ?? 'info'];
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(alertVariants({ tone }), className)}
      {...props}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
