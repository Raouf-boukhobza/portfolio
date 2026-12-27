import { useId, type RefObject } from 'react';

interface PassLanyardProps {
  leftStrap: RefObject<SVGPathElement>;
  rightStrap: RefObject<SVGPathElement>;
  length: number;
  stacked: boolean;
}

export function PassLanyard({ leftStrap, rightStrap, length, stacked }: PassLanyardProps) {
  const id = useId();
  // Hide the desktop attachment behind the header instead of showing two
  // disconnected ends above the navigation. Mobile stacks below the copy.
  const reveal = stacked ? 0 : 84;

  return (
    <svg className="pass-lanyard" width="380" height="200" viewBox="-190 0 380 200" aria-hidden="true">
      <defs>
        {[
          { side: 'left', lit: '#51627a', shaded: '#253247' },
          { side: 'right', lit: '#42556e', shaded: '#1c283b' },
        ].map(({ side, lit, shaded }) => (
          <linearGradient key={side} id={`${id}-${side}`} gradientUnits="userSpaceOnUse" x2="0" y2={length}>
            <stop offset={reveal / length} stopColor={lit} stopOpacity="0" />
            <stop offset={(reveal + 10) / length} stopColor={lit} />
            <stop offset="1" stopColor={shaded} />
          </linearGradient>
        ))}
      </defs>
      <path ref={rightStrap} fill={`url(#${id}-right)`} />
      <path ref={leftStrap} fill={`url(#${id}-left)`} />
    </svg>
  );
}
