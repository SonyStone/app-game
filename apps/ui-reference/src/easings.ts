/**
 * Easing curves by the names agents and easings.net know them by, with their CSS. A feature's motion names its curve
 * from here, so a brief can say "easeOutQuint" and the value at once.
 */
export const easings = {
  linear: 'linear',
  ease: 'ease',
  easeOut: 'ease-out',
  easeInOut: 'ease-in-out',
  easeOutCubic: 'cubic-bezier(0.33, 1, 0.68, 1)',
  easeInOutCubic: 'cubic-bezier(0.65, 0, 0.35, 1)',
  easeOutQuart: 'cubic-bezier(0.25, 1, 0.5, 1)',
  easeOutQuint: 'cubic-bezier(0.22, 1, 0.36, 1)',
  easeOutExpo: 'cubic-bezier(0.16, 1, 0.3, 1)',
  easeOutBack: 'cubic-bezier(0.34, 1.56, 0.64, 1)'
} as const;

export type EasingName = keyof typeof easings;

/**
 * How a motion eases: a named curve, or anything else, such as a spring, described in its own terms with the CSS
 * or code that makes it.
 */
export type Easing = EasingName | { name: string; value: string };

/** The name and the value of `easing`, such as `easeOutQuint` and `cubic-bezier(0.22, 1, 0.36, 1)`. */
export function describeEasing(easing: Easing) {
  return typeof easing === 'string' ? { name: easing, value: easings[easing] } : easing;
}
