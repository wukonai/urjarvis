import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import markUrl from './assets/urjarvis-mark.png'
import { PRODUCT_NAME, PRODUCT_NAME_ZH } from './product-text.ts'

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
      style={{ display: 'block', borderRadius: Math.round(size * 0.22) }}
    />
  )
}

/**
 * Render the product name beside the sidebar mark: 贾维斯 with URJARVIS in smaller type.
 * @returns the URJARVIS name lockup.
 */
export function JarvisBrandName() {
  return (
    <span
      aria-label={`${PRODUCT_NAME_ZH} ${PRODUCT_NAME}`}
      style={{
        display: 'inline-flex',
        alignItems: 'baseline',
        gap: 6,
        whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-primary)',
        fontWeight: 600,
        lineHeight: 1,
      }}
    >
      <span style={{ fontSize: 17 }}>{PRODUCT_NAME_ZH}</span>
      <span style={{ fontSize: 12, letterSpacing: '0.04em', opacity: 0.72 }}>{PRODUCT_NAME}</span>
    </span>
  )
}
