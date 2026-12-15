/** Where the reference lives in the site; kept apart from the library so the site's routes load no features. */
export const referencePath = '/ui-reference';

/** The address of the feature page of `slug`. */
export function hrefOf(slug: string) {
  return `${referencePath}/${slug}`;
}
