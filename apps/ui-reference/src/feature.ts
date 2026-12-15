import type { Easing } from './easings';
import type { Story } from './story/story';
import type { TagName } from './tags';

/**
 * One entry of the reference: a UI/UX feature under its proper name, with the words people use for it, a working
 * headless demo and the knowledge needed to build it again. The entry's folder, `features/<slug>/`, holds:
 *
 * - `feature.ts`, this description, the default export of `defineFeature`, with the parts, motion and pitfalls as data;
 * - `README.md`, the article: what it is, interactions, how to build it, accessibility;
 * - `Demo.tsx`, the default export: a wireframe demo that fills any box and marks its parts with `data-part`. A
 *   gallery tile and a storyboard show the feature without words: the demo marks how-to lines, status readouts and
 *   controls that only reset it with `data-hint`, which they hide, and keeps visible only text the feature itself
 *   shows, such as a HUD's timer or a field's number; a demo has no title. A scene that the feature's source app
 *   draws with TypeGPU, such as a 3D viewport, a game world or a painting, is drawn with `GpuView`;
 * - the headless implementation the demo uses, small enough to copy, unless a workspace package already is one;
 * - `storyboard/`, frames of the story with their captions, written by `pnpm --filter @app-game/ui-reference storyboards`.
 *
 * Several previews play at once and their scripted pointers' events bubble up to `window` like real ones, so a demo
 * that follows a drag on `window` must follow only the pointer that began it, as a second finger needs anyway, and a
 * demo that closes on a press elsewhere must ignore untrusted presses outside its own box.
 * A new folder appears in a running dev server only after it restarts.
 */
export type Feature = {
  /** The name the reference files the feature under, as design systems say it. */
  title: string;
  /** One sentence: what the user sees and does. */
  summary: string;
  /** Other names for the same thing and where they are used, such as `{ name: 'Bottom sheet', where: 'Material' }`. */
  aliases: readonly { name: string; where?: string }[];
  /**
   * How people describe the feature when they do not know its name, including the attempts an agent did not
   * understand. Search matches them like the title.
   */
  misnomers: readonly string[];
  tags: readonly TagName[];
  /**
   * The anatomy: every part a person can point at, in the order the article names them. `part` is the demo's
   * `data-part` value (or its prefix, for parts numbered like `tab-1`); the page numbers the parts on the demo.
   */
  parts: readonly FeaturePart[];
  /** What moves, when, how far and on which curve, as the demo does it; the brief and the page show it as a table. */
  motion: readonly FeatureMotion[];
  /** What goes wrong when building it, each a short rule and why; the debug prompt is made from these. */
  pitfalls: readonly { rule: string; why: string }[];
  /** Neighbouring features by slug, with how they differ from this one. */
  related: readonly { slug: string; relation: string }[];
  /** Where the feature was seen or comes from. */
  sources: readonly { label: string; href: string; author?: string }[];
  /** Full implementations in this workspace, by repository path, for the details the headless demo leaves out. */
  implementations: readonly { label: string; path: string }[];
  /** The scripted interaction that animates the preview and makes the storyboard. */
  story?: Story;
  /**
   * The same feature as different programs build it, when their looks or rules differ enough to compare, such as a
   * transform gizmo in 3ds Max, Maya and Blender. The demo receives the chosen variant's `id` as its `variant` prop
   * and shows the first without one; the gallery tile and the storyboard show the first, the page lets a person switch.
   */
  variants?: readonly FeatureVariant[];
};

/** One program's take on a feature. */
export type FeatureVariant = {
  /** What the demo's `variant` prop receives. */
  id: string;
  /** The program, such as `Maya`. */
  name: string;
  /** What sets this take apart, one sentence. */
  note: string;
  /** Its own scripted interaction; without one the feature's `story` plays. */
  story?: Story;
};

/** One part of a feature's anatomy. */
export type FeaturePart = {
  /** The demo's `data-part` value, or the prefix of numbered ones. */
  part: string;
  /** Its proper name, such as `Scrim`. */
  name: string;
  /** What it is and does. */
  role: string;
  /** How a person who does not know the name points at it, such as “the dark background behind the popup”. */
  phrase?: string;
};

/** One motion of one part. */
export type FeatureMotion = {
  /** The `data-part` that moves. */
  part: string;
  /** The moment it runs: `open`, `close`, `drag`, `drop`… */
  when: string;
  /** What changes, in CSS terms where it has them: `transform: scale, translate`, `opacity`. */
  property: string;
  /** From what to what, in values or words. */
  change: string;
  durationMs: number;
  delayMs?: number;
  /** The gap between siblings that start one after another. */
  staggerMs?: number;
  easing: Easing;
};

/** Types a feature description; the reference takes the slug from the folder name. */
export function defineFeature(feature: Feature): Feature {
  return feature;
}
