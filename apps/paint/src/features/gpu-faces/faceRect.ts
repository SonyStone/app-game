/** Converts a visible anchor to backing pixels. The overlay only draws faces that fit its viewport. */
export function faceRect(
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  viewport: { width: number; height: number },
  dpr: number,
  overlay: boolean
) {
  const x = Math.round(rect.left * dpr);
  const y = Math.round(rect.top * dpr);
  const width = Math.round(rect.right * dpr) - x;
  const height = Math.round(rect.bottom * dpr) - y;
  if (
    width < 1 ||
    height < 1 ||
    rect.right <= 0 ||
    rect.bottom <= 0 ||
    rect.left >= viewport.width ||
    rect.top >= viewport.height
  ) {
    return;
  }

  if (
    overlay && (x < 0 || y < 0 || x + width > Math.round(viewport.width * dpr) || y + height > Math.round(viewport.height * dpr))
  ) {
    return;
  }

  return { x: overlay ? x : 0, y: overlay ? y : 0, width, height };
}
