import { describeEasing } from './easings';
import type { FeatureMotion } from './feature';
import { entryOf, storyboardImage, type LibraryEntry } from './library';
import { hrefOf } from './paths';

/**
 * The whole feature as one markdown document an agent can build from without this site or this repository: names,
 * anatomy, the article, motion values, the storyboard with picture links, pitfalls, neighbours and the source of the
 * headless implementation and its demo. “Copy for an agent” puts it on the clipboard.
 *
 * `readme` and `sources` are the folder's files as text; `origin` makes the links absolute.
 */
export function agentBrief(
  entry: LibraryEntry,
  files: { readme: string; sources: readonly { name: string; text: string }[] },
  origin: string
) {
  const { feature } = entry;
  const page = `${origin}${hrefOf(entry.slug)}`;
  const article = files.readme.replace(/^# .*\n+/, '').replace(/^## /gm, '### ');
  const sections = [
    `# ${feature.title}`,
    [
      '> A feature from a UI reference, written for an agent to build it. Where this disagrees with what you already know, follow this. Build it with the project’s own components and styles: the demo’s grey wireframe look and its markup are not part of the feature; the behaviour, the parts, the motion values and the pitfalls are.',
      `> Live demo: ${page}`,
      `> In the app-game repository: \`apps/ui-reference/features/${entry.slug}/\``
    ].join('\n>\n'),
    feature.summary,
    list([
      feature.aliases.length &&
        `Also called: ${feature.aliases.map((alias) => alias.name + (alias.where ? ` (${alias.where})` : '')).join(', ')}.`,
      feature.misnomers.length && `People describe it as: ${feature.misnomers.map((text) => `“${text}”`).join(', ')}.`,
      `Tags: ${feature.tags.join(', ')}.`
    ]),
    feature.parts.length &&
      `## Anatomy\n\n${feature.parts
        .map(
          (part, index) =>
            `${index + 1}. **${part.name}** (\`data-part="${part.part}"\` in the demo): ${part.role}${
              part.phrase ? ` People say “${part.phrase}”.` : ''
            }`
        )
        .join('\n')}`,
    article,
    feature.variants?.length &&
      `## Variants\n\nThe demo shows the feature as these programs build it; its \`variant\` prop picks one.\n\n${feature.variants
        .map((variant) => `- **${variant.name}** (\`${variant.id}\`): ${variant.note}`)
        .join('\n')}`,
    feature.motion.length && `## Motion\n\n${feature.motion.map(motionLine).join('\n')}`,
    entry.storyboard?.frames.length &&
      `## Storyboard\n\nFrames of the demo's story, in order; the times are from the story's start.\n\n${entry.storyboard.frames
        .map(
          (frame, index) =>
            `${index + 1}. ${frameTime(frame)}${frame.caption} ![frame ${index + 1}](${new URL(
              storyboardImage(entry.slug, frame.image) ?? '',
              origin
            )})`
        )
        .join('\n')}`,
    feature.pitfalls.length &&
      `## Pitfalls\n\n${feature.pitfalls.map((pitfall) => `- **${pitfall.rule}** ${pitfall.why}`).join('\n')}`,
    feature.related.length &&
      `## Not this? Neighbouring features\n\n${feature.related
        .map(
          (item) =>
            `- **${entryOf(item.slug)?.feature.title ?? item.slug}** (${origin}${hrefOf(item.slug)}): ${item.relation}`
        )
        .join('\n')}`,
    feature.sources.length &&
      `## Sources\n\n${feature.sources
        .map(
          (source) => `- ${source.label}: ${new URL(source.href, origin)}${source.author ? ` (${source.author})` : ''}`
        )
        .join('\n')}`,
    files.sources.length &&
      `## Code\n\nThe headless implementation first, then the demo that dresses it in wireframe styles.\n\n${files.sources
        .map((file) => `### ${file.name}\n\n\`\`\`${file.name.split('.').at(-1)}\n${file.text.trimEnd()}\n\`\`\``)
        .join('\n\n')}`
  ];

  return sections.filter(Boolean).join('\n\n') + '\n';
}

/**
 * A prompt for when a built feature misbehaves: it lists the feature's known pitfalls as causes to rule out first and
 * ends where the person describes the symptom.
 */
export function debugPrompt(entry: LibraryEntry, origin: string) {
  const { feature } = entry;
  return [
    `My “${feature.title}” misbehaves. Reference: ${origin}${hrefOf(entry.slug)}`,
    '',
    'Before changing code, check it against the known pitfalls of this feature and tell me which one applies:',
    ...feature.pitfalls.map((pitfall) => `- ${pitfall.rule} ${pitfall.why}`),
    '',
    'The symptom: '
  ].join('\n');
}

/** A motion as one line: part and moment, what changes, timing and the named curve with its value. */
export function motionLine(motion: FeatureMotion) {
  const easing = describeEasing(motion.easing);
  const timing = [
    `${motion.durationMs} ms`,
    motion.delayMs && `after ${motion.delayMs} ms`,
    motion.staggerMs && `${motion.staggerMs} ms apart`
  ]
    .filter(Boolean)
    .join(', ');
  return `- **${motion.part}**, on ${motion.when}: \`${motion.property}\`, ${motion.change}; ${timing}; ${easing.name} \`${easing.value}\``;
}

/** When a storyboard frame falls, as a prefix: `0.25 s after click trigger: `. */
export function frameTime(frame: { atMs?: number; after?: { action: string; ms: number } }) {
  if (frame.after) {
    return `${seconds(frame.after.ms)} after ${frame.after.action}: `;
  }

  return frame.atMs === undefined ? '' : `${seconds(frame.atMs)}: `;
}

function seconds(ms: number) {
  return `${(ms / 1000).toFixed(2).replace(/0$/, '')} s`;
}

/** The lines that are not empty, as a markdown list. */
function list(lines: readonly (string | false | 0 | undefined)[]) {
  return lines
    .filter(Boolean)
    .map((line) => `- ${line}`)
    .join('\n');
}
