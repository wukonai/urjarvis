/** Canonical rounded amber-gold Friday (`星期五`) emblem from `assets/friday.svg`. */

import { useId } from 'react'

/** Props for {@link FridayLogo}. */
export interface FridayLogoProps {
  /** Rendered width and height in CSS pixels. Defaults to `18`. */
  readonly size?: number
}

/**
 * Render the glowing amber-gold `F` circular arc mark of Friday (`星期五`) with per-instance SVG `<defs>` IDs
 * so multiple simultaneous mounts never collide in `<defs>`.
 * @param props - Display sizing options.
 * @returns An accessible decorative `<svg>` emblem.
 */
export function FridayLogo({ size = 18 }: FridayLogoProps = {}) {
  const uid = useId()
  const bgId = `${uid}-bg`
  const goldId = `${uid}-gold`
  const glowId = `${uid}-glow`

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <radialGradient id={bgId} cx="50%" cy="50%" r="72%">
          <stop offset="0%" stopColor="#0A111E" />
          <stop offset="100%" stopColor="#05080F" />
        </radialGradient>

        <linearGradient id={goldId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFD043" />
          <stop offset="60%" stopColor="#FF9E00" />
          <stop offset="100%" stopColor="#E87A00" />
        </linearGradient>

        <filter id={glowId} x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="4.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <rect width="512" height="512" rx="112" fill={`url(#${bgId})`} />

      <g transform="translate(256, 256) scale(1.28)" filter={`url(#${glowId})`}>
        <path
          d="M 0,-120 A 120,120 0 1,1 -120,0"
          fill="none"
          stroke={`url(#${goldId})`}
          strokeWidth="8.5"
          strokeLinecap="round"
        />
        <path
          d="M 38,-120 A 120,120 0 0,1 120,-38"
          fill="none"
          stroke={`url(#${goldId})`}
          strokeWidth="4.5"
          strokeLinecap="round"
          opacity="0.6"
        />
        <path
          d="M -50,65 L -50,-65 C -50,-73 -43,-80 -35,-80 L 45,-80"
          fill="none"
          stroke={`url(#${goldId})`}
          strokeWidth="17"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M -50,-10 L 15,-10"
          fill="none"
          stroke={`url(#${goldId})`}
          strokeWidth="15"
          strokeLinecap="round"
        />
        <circle cx="55" cy="-10" r="8.5" fill={`url(#${goldId})`} />
        <circle cx="-50" cy="120" r="4.5" fill={`url(#${goldId})`} opacity="0.4" />
        <circle cx="-15" cy="120" r="4.5" fill={`url(#${goldId})`} opacity="0.75" />
        <circle cx="20" cy="120" r="4.5" fill={`url(#${goldId})`} opacity="0.4" />
      </g>
    </svg>
  )
}
