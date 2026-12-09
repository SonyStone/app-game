/** Includes the Paint debug bridge in development or in a build that explicitly opts in. */
export const paintDebugEnabled = import.meta.env?.DEV === true || import.meta.env?.VITE_PAINT_DEBUG === '1';
