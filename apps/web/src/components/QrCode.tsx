import { encode } from 'uqr';

/** QR rendered as React SVG elements (no innerHTML — Trusted Types safe). */
export function QrCode({ value, label, size = 192 }: { value: string; label: string; size?: number }) {
  const { data, size: n } = encode(value, { ecc: 'M', border: 2 });
  const rects: string[] = [];
  data.forEach((row, y) => row.forEach((on, x) => on && rects.push(`M${x} ${y}h1v1h-1z`)));
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${n} ${n}`}
      width={size}
      height={size}
      className="rounded-lg bg-white"
    >
      <path d={rects.join('')} fill="#000" shapeRendering="crispEdges" />
    </svg>
  );
}
