/**
 * The shared number card.
 *
 * A single figure is not a chart, so this surface carries no charting
 * dependency at all: it is plain markup with the same type scale, spacing and
 * muted/foreground tokens as the tiles it replaces, which keeps a widget that
 * switches between "number" and a plotted type from shifting.
 */
import { cn } from "@/lib/utils";

export interface BizamizNumberCardProps {
  label: string;
  value: string;
  sublabel?: string;
  className?: string;
}

export function BizamizNumberCard({ label, value, sublabel, className }: BizamizNumberCardProps) {
  return (
    <div className={cn("flex h-full flex-col justify-center gap-1 p-2", className)}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-3xl font-bold tabular-nums">{value}</p>
      {sublabel ? <p className="text-xs text-muted-foreground">{sublabel}</p> : null}
    </div>
  );
}
