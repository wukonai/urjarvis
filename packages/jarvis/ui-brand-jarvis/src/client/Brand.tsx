import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import markUrl from './assets/urjarvis-mark.png'
import { productNameFor } from './product-text.ts'

/**
 * Render the URJARVIS mark at the edge requested by its host surface (the sidebar or the home hero).
 * The home hero also offers its whale class, which sways the mark on hover; the tile does not take it.
 * @param props - Host-supplied mark presentation.
 * @returns the rounded URJARVIS tile.
 */
export function JarvisBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return (
    <img
      src={markUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      data-urjarvis-brand="mark"
      style={{ display: 'block', borderRadius: Math.round(size * 0.22) }}
    />
  )
}

/** Props for {@link JarvisBrandName}. */
export interface JarvisBrandNameProps {
  /** Active UI locale id used when no compile-time edition is sealed (e.g. unit tests). */
  readonly locale?: string | undefined
  /** Optional explicit edition override for isolated component tests. */
  readonly edition?: 'cn' | 'global' | undefined
}

/**
 * Render the single edition-matched product name beside the sidebar mark (`贾维斯` in the Chinese edition, `URJARVIS` in the Global edition).
 * @param props - Optional locale or edition override.
 * @returns the product name lockup.
 */
export function JarvisBrandName({ locale = 'en', edition }: JarvisBrandNameProps = {}) {
  const label = productNameFor(locale, edition)
  return (
    <span
      data-urjarvis-brand="name"
      aria-label={label}
      style={{
        display: 'inline-flex',
        alignItems: 'baseline',
        whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: 600,
        fontSize: 17,
        lineHeight: 1,
      }}
    >
      {label}
    </span>
  )
}
