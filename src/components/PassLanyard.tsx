import { useId, type RefObject } from 'react';

interface PassLanyardProps {
  strap: RefObject<SVGPathElement>;
  center: RefObject<SVGPathElement>;
  length: number;
  stacked: boolean;
}

export function PassLanyard({ strap, center, length, stacked }: PassLanyardProps) {
  const id = useId();
  const reveal = stacked ? 0 : 84;

  return (
    <svg className="pass-lanyard" width="380" height="200" viewBox="-190 0 380 200" aria-hidden="true">
      <defs>
        <path id={`${id}-center`} ref={center} />
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x2="0" y2={length}>
          <stop offset={reveal / length} stopColor="var(--pass-blue)" stopOpacity="0" />
          <stop offset={(reveal + 10) / length} stopColor="var(--pass-blue)" />
          <stop offset="1" stopColor="#202c69" />
        </linearGradient>
        <linearGradient id={`${id}-print`} gradientUnits="userSpaceOnUse" x2="0" y2={length}>
          <stop offset={(reveal + 5) / length} stopColor="#c7d2fe" stopOpacity="0" />
          <stop offset={(reveal + 14) / length} stopColor="#c7d2fe" stopOpacity=".8" />
        </linearGradient>
      </defs>
      <path ref={strap} fill={`url(#${id})`} />
      <text className="pass-lanyard__print" fill={`url(#${id}-print)`} dy="2.5">
        <textPath href={`#${id}-center`} startOffset={stacked ? '60%' : '78%'} textAnchor="middle">All access</textPath>
      </text>
    </svg>
  );
}
