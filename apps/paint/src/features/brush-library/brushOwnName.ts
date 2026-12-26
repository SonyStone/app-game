/**
 * A brush's own name without the pack it comes from, as "Animator Pencil" for "Kyle's Drawing Box - Animator Pencil":
 * Photoshop's packs put their name first, between spaced dashes.
 */
export function brushOwnName(name: string) {
  return name.split(' - ').at(-1)!.trim() || name;
}
