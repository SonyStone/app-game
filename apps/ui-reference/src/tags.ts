/**
 * The reference's tag vocabulary, as on a booru: every tag a feature may carry, with what it means. A tag is either
 * plain or `namespace:value`; namespaces group the tag cloud. A feature's tags must come from here, so a typo fails
 * type checking instead of splitting a tag in two.
 */
export const tags = {
  overlay: 'Lies over the page and leaves it in place underneath.',
  navigation: 'Moves between places, screens or sections.',
  layout: 'Arranges regions of the screen; the user may rearrange them.',
  container: 'Holds other content and switches between parts of it.',
  workspace: 'Tool-heavy screens, as in editors and painting apps.',
  menu: 'A list of commands or places to go.',
  tabs: 'Labelled handles that choose which panel shows.',
  panels: 'Several side-by-side or floating regions with their own content.',
  'grid-snap': 'Positions and sizes snap to a fixed grid.',
  customizable: 'The user builds or rearranges the interface.',
  'edit-mode': 'Arranging happens in a separate mode, so using the interface never rearranges it by accident.',
  'adaptive-content': 'Content changes its look with the size it is given, as Android widgets do.',
  'persistent-layout': 'The arrangement can be saved and restored.',
  selection: 'Chooses one or several items for a command that follows.',
  hierarchy: 'Items nest inside other items, as in a tree or outline.',
  'value-input': 'Sets a number, colour or other value directly.',
  canvas: 'Works on a zoomable drawing or document surface rather than a page of controls.',
  hud: 'Status drawn over a game or a live view, read at a glance.',

  'gesture:tap': 'A press and release in place.',
  'gesture:drag': 'Press, move and release; the thing follows the pointer.',
  'gesture:edge-swipe': 'A swipe that starts at the screen edge.',
  'gesture:multi-finger': 'Needs two or more fingers together.',
  'gesture:sort': 'Dragging reorders items; neighbours make room.',
  'gesture:resize': 'Dragging an edge or handle changes a size.',
  'gesture:drop-target': 'While dragging, the interface shows where the thing will land.',
  'gesture:swipe': 'A quick slide across an item that reveals or dismisses something.',
  'gesture:flick': 'A short fast throw; speed and direction choose the result, not where the pointer stops.',
  'gesture:pinch': 'Two fingers spread or close to zoom, often panning and rotating together.',
  'gesture:rotate': 'A twist of two fingers or a circular drag turns a value.',
  'gesture:long-press': 'Holding still for a moment does something a tap does not.',
  'gesture:scrub': 'Dragging across a control changes a value continuously.',
  'gesture:press-drag-release': 'Press to open, slide onto a choice and lift to pick it, all in one stroke.',

  'input:mouse': 'Works with a mouse or trackpad.',
  'input:touch': 'Works with fingers.',
  'input:pen': 'Works with a stylus, without hover.',
  'input:keyboard': 'Operable from the keyboard.',
  'input:pen-hover': 'Uses a pen hovering above the screen, which only some tablets report.',
  'input:barrel-button': 'Uses the button on the side of a pen.',
  'input:hover-required': 'Part of it only shows on hover, so touch and some pens miss it.',

  'motion:scale-down': 'The page shrinks back to make room or signal a mode.',
  'motion:stagger': 'Items animate one after another.',
  'motion:slide': 'Things slide in from an edge.',
  'motion:shuffle': 'Items change depth or order in an animated deck.',
  'motion:push-apart': 'Placing or growing one item moves its neighbours away.',
  'motion:flip': 'Items glide from their old place to their new one after the layout changes.',
  'motion:morph': 'One element grows or shrinks into another, as a shared element between two views.',
  'motion:fade': 'Things fade in or out.',
  'motion:spring': 'Settles with a spring or a fling’s momentum rather than a fixed curve.',

  'origin:paint': 'Made for or found in the Paint app of this workspace.',
  'origin:x': 'Seen in a post on x.com.'
} as const satisfies Record<string, string>;

export type TagName = keyof typeof tags;

/** The namespace of `tag`, such as `input` for `input:pen`, or `undefined` for a plain tag. */
export function namespaceOf(tag: string) {
  const colon = tag.indexOf(':');
  return colon < 0 ? undefined : tag.slice(0, colon);
}

/** Whether `tag` belongs to the vocabulary. */
export function isTagName(tag: string): tag is TagName {
  return Object.hasOwn(tags, tag);
}
