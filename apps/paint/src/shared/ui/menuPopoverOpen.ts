/**
 * Whether a popover menu is open; environments without popovers have none. A popover that only tells something, such as
 * the name of the value under the pen, is no menu: Escape goes past it.
 */
export function menuPopoverOpen() {
  try {
    return document.querySelector(':popover-open:not([role="status"], [aria-hidden="true"])') !== null;
  } catch {
    return false;
  }
}
