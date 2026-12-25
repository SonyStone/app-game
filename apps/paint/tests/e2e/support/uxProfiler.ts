import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Locator, Page } from '@playwright/test';

/** Category of a single UX step, ordered by cognitive and motor friction. */
export type UxStepKind = 'key' | 'tap' | 'drag' | 'menu' | 'mode';

/** Friction multiplier assigned to each UX step kind. */
export const uxStepWeights: Record<UxStepKind, number> = {
  key: 1,
  tap: 1,
  drag: 1.5,
  menu: 2.5,
  mode: 4
};

/** Physical hand serving a UI step under a right-handed bimanual tablet model. */
export type UxHand = 'pen' | 'offhand';

/** Horizontal screen zone used to detect left-to-right ping-pong travel. */
export type UxScreenSide = 'left' | 'center' | 'right';

/** 2D point in viewport CSS pixels. */
export type UxPoint = { x: number; y: number };

/** Axis-aligned rectangle in viewport CSS pixels. */
export type UxRect = { x: number; y: number; width: number; height: number };

/** One measured user interaction inside a scenario. */
export type UxStep = {
  label: string;
  kind: UxStepKind;
  hand: UxHand;
  side: UxScreenSide;
  from: UxPoint;
  to: UxPoint;
  target: UxRect;
  distancePx: number;
  effectiveWidthPx: number;
  fittsId: number;
};

/** Aggregated measurements for one artist scenario in one workspace. */
export type UxScenarioResult = {
  id: string;
  title: string;
  /** `workflow` and `process` scenarios chain several commands; a `process` loop comes from an artist's own workflow. */
  category: 'core' | 'layers' | 'selection' | 'workspace' | 'workflow' | 'process';
  workspace: string;
  par: number;
  origin: UxPoint;
  steps: UxStep[];
  returnDistancePx: number;
  totalSteps: number;
  overPar: number;
  weightedFriction: number;
  roundTripPx: number;
  bimanualPenPx: number;
  offhandSteps: number;
  palmLifts: number;
  sideSwitches: number;
  totalFittsId: number;
  minTargetPx: number;
  modeSwitches: number;
  missingCapabilities: string[];
  flags: string[];
  note?: string;
};

/** Complete UX scenario audit payload across one or more workspaces. */
export type UxAuditReport = {
  generatedAt: string;
  viewport: { width: number; height: number };
  offhandZone: UxRect;
  workspaces: {
    id: string;
    label: string;
    screenshotDataUrl: string;
  }[];
  results: UxScenarioResult[];
};

/**
 * Default ergonomic reach band for the non-dominant left hand of a right-handed tablet artist:
 * along the left edge (`x <= 140`, `y` between 10% and 92% of viewport height).
 */
export function defaultOffhandZone(viewport: { width: number; height: number }): UxRect {
  return {
    x: 0,
    y: Math.round(viewport.height * 0.1),
    width: Math.min(140, Math.round(viewport.width * 0.14)),
    height: Math.round(viewport.height * 0.82)
  };
}

/**
 * Tracks single-pointer and bimanual tablet ergonomics (palm lifts, left/right ping-pong switches, Fitts's Law ID,
 * target sizes and missing capabilities) from a canvas work point.
 */
export class UxScenarioTracer {
  readonly #steps: UxStep[] = [];
  readonly #viewport: { width: number; height: number };
  readonly #offhandZone: UxRect;
  readonly #missingCapabilities: string[];
  #cursor: UxPoint;
  #penCursor: UxPoint;
  #penOnCanvas = true;
  #palmLifts = 0;
  #bimanualPenDistance = 0;
  #canvasReturnDistance = 0;
  #lastSide: 'left' | 'right' | null = null;
  #sideSwitches = 0;

  constructor(
    private readonly page: Page,
    private readonly meta: {
      id: string;
      title: string;
      category: UxScenarioResult['category'];
      workspace: string;
      par: number;
      origin: UxPoint;
      viewport?: { width: number; height: number };
      missingCapabilities?: string[];
      note?: string;
    }
  ) {
    this.#viewport = meta.viewport ?? page.viewportSize() ?? { width: 1280, height: 720 };
    this.#offhandZone = defaultOffhandZone(this.#viewport);
    this.#missingCapabilities = [...(meta.missingCapabilities ?? [])];
    this.#cursor = { ...meta.origin };
    this.#penCursor = { ...meta.origin };
  }

  /** Clicks `locator`, records its bounding box, hand assignment and Fitts hop, and updates cursor state. */
  async click(label: string, kind: UxStepKind, locator: Locator): Promise<UxRect> {
    const box = await requireBox(locator, label);
    const to = centerOf(box);
    this.record(label, kind, to, box);
    await this.page.mouse.click(to.x, to.y);

    return box;
  }

  /**
   * Presses a keyboard shortcut with the free hand: a step without travel, while the pen stays where it is. Without a
   * `shortcut` only the step is counted.
   */
  async key(label: string, shortcut?: string): Promise<void> {
    this.#steps.push({
      label,
      kind: 'key',
      hand: 'offhand',
      side: 'center',
      from: { ...this.#cursor },
      to: { ...this.#cursor },
      target: { ...this.#cursor, width: 0, height: 0 },
      distancePx: 0,
      effectiveWidthPx: Infinity,
      fittsId: 0
    });
    if (shortcut) {
      await this.page.keyboard.press(shortcut);
    }
  }

  /** Holds a key with the free hand while `draw` runs: one step without travel, the pen staying where it works. */
  async holdKey(label: string, key: string, draw: () => Promise<void>): Promise<void> {
    await this.key(label);
    await this.page.keyboard.down(key);
    await draw();
    await this.page.keyboard.up(key);
  }

  /** Holds `locator` with a finger of the free hand while `draw` runs, likewise one step. */
  async hold(label: string, locator: Locator, draw: () => Promise<void>): Promise<void> {
    const at = centerOf(await requireBox(locator, label));
    const client = await this.page.context().newCDPSession(this.page);
    await this.key(label);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await draw();
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
  }

  /**
   * Calls the pen menu to the work point, or another place of the drawing, with the pen's side button, or puts the open one away: a step of the pen hand
   * without travel, the palm staying down.
   */
  async callPenMenu({ x, y }: UxPoint = this.meta.origin): Promise<void> {
    this.#canvasReturnDistance += Math.hypot(x - this.#cursor.x, y - this.#cursor.y);
    this.#bimanualPenDistance += Math.hypot(x - this.#penCursor.x, y - this.#penCursor.y);
    this.#penOnCanvas = true;
    this.#cursor = { x, y };
    this.#penCursor = { x, y };
    await this.key('Pen side button');
    await this.page.mouse.click(x, y, { button: 'right' });
  }

  /**
   * Chooses `part` of the pen menu in one stroke, as a practised hand does: the side button calls the menu to the work
   * point, or another place of the drawing, and is let go over the part. One step with its travel.
   */
  async strokePenMenu(label: string, kind: 'drag' | 'menu', part: Locator, at: UxPoint = this.meta.origin): Promise<void> {
    this.#moveTo(at);
    await this.page.mouse.move(at.x, at.y);
    await this.page.mouse.down({ button: 'right' });
    await part.waitFor();
    // What the menu shows of the place it was called to may take a moment.
    await this.page.waitForFunction((button) => !(button as HTMLButtonElement).disabled, await part.elementHandle());
    const box = await requireBox(part, label);
    const to = centerOf(box);
    this.record(label, kind, to, box);
    await this.page.mouse.move(to.x, to.y, { steps: 5 });
    await this.page.mouse.up({ button: 'right' });
  }

  /**
   * Slides a value in the stroke that calls the pen menu: to the middle of `part`, then `dx` along it, and the side
   * button is let go, which puts the menu away.
   */
  async slidePenMenu(label: string, part: Locator, dx: number): Promise<void> {
    const at = this.meta.origin;
    this.#moveTo(at);
    await this.page.mouse.move(at.x, at.y);
    await this.page.mouse.down({ button: 'right' });
    await part.waitFor();
    await this.#slide(label, part, dx);
    await this.page.mouse.up({ button: 'right' });
  }

  /**
   * Presses the button of `opener`, which opens a folder or a popup, and drags the press on to `target` in it: a choice
   * on release, the point `at` of an area that takes one, or with `dx` a value slid along.
   */
  async strokeOpener(
    label: string,
    opener: Locator,
    target: Locator,
    { at = { x: 0.5, y: 0.5 }, dx }: { at?: UxPoint; dx?: number } = {}
  ): Promise<void> {
    const button = await requireBox(opener, label);
    const from = centerOf(button);
    const approach = Math.hypot(from.x - this.#cursor.x, from.y - this.#cursor.y);
    await this.page.mouse.move(from.x, from.y);
    await this.page.mouse.down();
    await this.page.mouse.move(from.x, from.y + button.height, { steps: 4 });
    await target.waitFor();
    // The way to the button is travel of this one step as well.
    this.record(label, 'drag', from, button);
    this.#steps.pop();
    if (dx !== undefined) {
      await this.#slide(label, target, dx, approach);
    } else {
      const box = await requireBox(target, label);
      const to = { x: box.x + box.width * at.x, y: box.y + box.height * at.y };
      this.record(label, 'drag', to, box);
      this.#steps.at(-1)!.distancePx += Math.round(approach);
      await this.page.mouse.move(to.x, to.y, { steps: 6 });
    }

    await this.page.mouse.up();
  }

  /** Moves the held stroke to the middle of `part` and `dx` along it, as one step. */
  async #slide(label: string, part: Locator, dx: number, extraPx = 0) {
    const box = await requireBox(part, label);
    const start = centerOf(box);
    this.record(label, 'drag', start, box, Math.abs(dx));
    this.#steps.at(-1)!.distancePx += Math.round(extraPx);
    await this.page.mouse.move(start.x, start.y, { steps: 6 });
    await this.page.mouse.move(start.x + dx, start.y, { steps: 6 });
    this.#cursor = { x: start.x + dx, y: start.y };
    this.#penCursor = { ...this.#cursor };
  }

  /** The pen goes to a place of the drawing: travel without a step. */
  #moveTo(at: UxPoint) {
    this.#canvasReturnDistance += Math.hypot(at.x - this.#cursor.x, at.y - this.#cursor.y);
    this.#bimanualPenDistance += Math.hypot(at.x - this.#penCursor.x, at.y - this.#penCursor.y);
    this.#penOnCanvas = true;
    this.#cursor = { ...at };
    this.#penCursor = { ...at };
  }

  /**
   * Twists the view under two fingers of the free hand by `degrees` around `at`: a step without travel of the pen.
   */
  async twist(label: string, degrees: number, at: UxPoint): Promise<void> {
    await this.key(label);
    const client = await this.page.context().newCDPSession(this.page);
    const fingers = (angle: number) =>
      [0, Math.PI].map((side, id) => ({
        id,
        x: at.x + twistRadiusPx * Math.cos(side + (angle * Math.PI) / 180),
        y: at.y + twistRadiusPx * Math.sin(side + (angle * Math.PI) / 180)
      }));
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(0) });
    for (let step = 1; step <= 8; step += 1) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers((degrees * step) / 8) });
    }

    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
  }

  /** Scrolls the list at `locator` until `row` shows in it, a step for every flick of most of its height. */
  async scrollTo(label: string, locator: Locator, row: Locator): Promise<void> {
    const list = await requireBox(locator, label);
    const away = async () => {
      const box = await requireBox(row, label);
      return box.y < list.y ? box.y - list.y : Math.max(0, box.y + box.height - list.y - list.height);
    };
    for (let distance = await away(), flicks = 0; Math.abs(distance) > 1; distance = await away(), flicks += 1) {
      if (flicks === 10) {
        throw new Error(`${label}: the row does not come into the list.`);
      }

      const flick = Math.sign(distance) * Math.min(Math.abs(distance) + 4, list.height * 0.8);
      this.record(label, 'drag', centerOf(list), list, Math.abs(flick));
      await this.page.mouse.move(centerOf(list).x, centerOf(list).y);
      await this.page.mouse.wheel(0, flick);
      const { y } = await requireBox(row, label);
      const element = await row.elementHandle();
      // The page scrolls after the wheel; the wheel at an end of the list moves nothing, which the count ends.
      await this.page.evaluate(
        ([element, before]) =>
          new Promise<void>((resolve) => {
            const until = performance.now() + 500;
            const look = () =>
              (element as Element).getBoundingClientRect().y !== before || performance.now() > until
                ? resolve()
                : requestAnimationFrame(look);
            look();
          }),
        [element, y] as const
      );
    }
  }

  /**
   * Moves the pen off the open menu at `menu`, which puts it away, and back to the work point: travel without a step.
   */
  async leavePenMenu(menu: Locator): Promise<void> {
    const box = await requireBox(menu, 'Pen menu');
    const { x, y } = this.meta.origin;
    const out = { x: Math.round(box.x - leaveMenuPx), y };
    await this.page.mouse.move(this.#cursor.x, this.#cursor.y);
    await this.page.mouse.move(out.x, out.y, { steps: 4 });
    const travel = Math.hypot(out.x - this.#cursor.x, out.y - this.#cursor.y);
    this.#canvasReturnDistance += travel;
    this.#bimanualPenDistance += travel;
    if (this.#penOnCanvas && x - out.x > palmReachPx) {
      this.#palmLifts += 1;
      this.#penOnCanvas = false;
    }

    this.#cursor = out;
    this.#penCursor = out;
  }

  /** Clicks an explicit relative point inside `locator` (for example on a color wheel). */
  async clickAt(
    label: string,
    kind: UxStepKind,
    locator: Locator,
    offsetFraction: { x: number; y: number }
  ): Promise<UxRect> {
    const box = await requireBox(locator, label);
    const to = {
      x: Math.round(box.x + box.width * offsetFraction.x),
      y: Math.round(box.y + box.height * offsetFraction.y)
    };
    this.record(label, kind, to, box);
    await this.page.mouse.click(to.x, to.y);

    return box;
  }

  /** Drags `locator` from its center by `(dx, dy)` and records both approach and drag distance. */
  async dragBy(label: string, kind: UxStepKind, locator: Locator, dx: number, dy: number): Promise<UxRect> {
    const box = await requireBox(locator, label);
    const start = centerOf(box);
    const end = { x: Math.round(start.x + dx), y: Math.round(start.y + dy) };
    const dragDistance = Math.hypot(dx, dy);
    const step = this.record(label, kind, start, box, dragDistance);
    await this.page.mouse.move(start.x, start.y);
    await this.page.mouse.down();
    await this.page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
    await this.page.mouse.move(end.x, end.y, { steps: 4 });
    await this.page.mouse.up();
    this.#cursor = end;

    if (step.hand === 'pen') {
      this.#penCursor = end;
    }

    return box;
  }

  /** Drags `locator` from its center to an absolute viewport point `destination`. */
  async dragTo(label: string, kind: UxStepKind, locator: Locator, destination: UxPoint): Promise<UxRect> {
    const box = await requireBox(locator, label);
    const start = centerOf(box);
    const dragDistance = Math.hypot(destination.x - start.x, destination.y - start.y);
    const step = this.record(label, kind, start, box, dragDistance);
    await this.page.mouse.move(start.x, start.y);
    await this.page.mouse.down();
    await this.page.mouse.move((start.x + destination.x) / 2, (start.y + destination.y) / 2, { steps: 6 });
    await this.page.mouse.move(destination.x, destination.y, { steps: 6 });
    await this.page.mouse.up();
    this.#cursor = { ...destination };

    if (step.hand === 'pen') {
      this.#penCursor = { ...destination };
    }

    return box;
  }

  /**
   * Executes a canvas drawing/selection gesture without counting it as UI chrome overhead, and returns the pen state
   * to the canvas so subsequent UI hops accurately count another palm lift.
   */
  async canvasGesture(points: readonly UxPoint[]): Promise<void> {
    if (points.length < 2) {
      return;
    }

    const first = points[0]!;
    this.#canvasReturnDistance += Math.hypot(first.x - this.#cursor.x, first.y - this.#cursor.y);
    if (!this.#penOnCanvas) {
      this.#bimanualPenDistance += Math.hypot(first.x - this.#penCursor.x, first.y - this.#penCursor.y);
      this.#penOnCanvas = true;
    }

    await this.page.mouse.move(first.x, first.y);
    await this.page.mouse.down();

    for (const pt of points.slice(1)) {
      await this.page.mouse.move(pt.x, pt.y, { steps: 3 });
    }

    await this.page.mouse.up();
    const last = points[points.length - 1]!;
    this.#cursor = { ...last };
    this.#penCursor = { ...last };
  }

  /** Computes the final scenario score including the return trip to the canvas work point. */
  finish(): UxScenarioResult {
    const returnDistancePx = Math.round(
      Math.hypot(this.meta.origin.x - this.#cursor.x, this.meta.origin.y - this.#cursor.y)
    );
    const penReturnPx = this.#penOnCanvas
      ? 0
      : Math.hypot(this.meta.origin.x - this.#penCursor.x, this.meta.origin.y - this.#penCursor.y);
    const stepsDistance = this.#steps.reduce((sum, step) => sum + step.distancePx, 0);
    const roundTripPx = Math.round(stepsDistance + this.#canvasReturnDistance + returnDistancePx);
    const bimanualPenPx = Math.round(this.#bimanualPenDistance + penReturnPx);
    const totalSteps = this.#steps.length;
    const offhandSteps = this.#steps.filter((step) => step.hand === 'offhand').length;
    const overPar = totalSteps - this.meta.par;
    const weightedFriction = round1(this.#steps.reduce((sum, step) => sum + uxStepWeights[step.kind], 0));
    const totalFittsId = round1(this.#steps.reduce((sum, step) => sum + step.fittsId, 0));
    const targets = this.#steps.filter((step) => step.kind !== 'key').map((step) => step.effectiveWidthPx);
    const minTargetPx = targets.length ? Math.round(Math.min(...targets)) : 0;
    const modeSwitches = this.#steps.filter((step) => step.kind === 'mode').length;
    const flags: string[] = [];

    if (overPar >= 2) {
      flags.push(`+${overPar} over par`);
    } else if (overPar === 1) {
      flags.push('+1 over par');
    }

    if (this.#palmLifts >= 2) {
      flags.push(`Palm lifts ×${this.#palmLifts}`);
    }

    if (this.#sideSwitches >= 1) {
      flags.push(`Ping-pong ×${this.#sideSwitches}`);
    }

    if (minTargetPx > 0 && minTargetPx < 36) {
      flags.push(`Small target (${minTargetPx}px)`);
    }

    if (roundTripPx > 1200) {
      flags.push(`Long travel (${roundTripPx}px)`);
    }

    if (modeSwitches > 0) {
      flags.push(`Mode switch ×${modeSwitches}`);
    }

    return {
      ...this.meta,
      steps: [...this.#steps],
      returnDistancePx,
      totalSteps,
      overPar,
      weightedFriction,
      roundTripPx,
      bimanualPenPx,
      offhandSteps,
      palmLifts: this.#palmLifts,
      sideSwitches: this.#sideSwitches,
      totalFittsId,
      minTargetPx,
      modeSwitches,
      missingCapabilities: [...this.#missingCapabilities],
      flags
    };
  }

  private record(label: string, kind: UxStepKind, to: UxPoint, target: UxRect, extraTravelPx = 0): UxStep {
    const hand = classifyHand(to, kind, this.#offhandZone);
    const side = classifySide(to.x, this.#viewport.width);
    const approachPx = Math.hypot(to.x - this.#cursor.x, to.y - this.#cursor.y);
    const effectiveWidthPx = Math.max(8, Math.min(target.width, target.height));
    const fittsId = approachPx > 0 ? Math.log2(approachPx / effectiveWidthPx + 1) : 0;

    if (side !== 'center') {
      if (this.#lastSide && this.#lastSide !== side) {
        this.#sideSwitches += 1;
      }

      this.#lastSide = side;
    }

    if (hand === 'pen') {
      const penHopPx = Math.hypot(to.x - this.#penCursor.x, to.y - this.#penCursor.y);
      this.#bimanualPenDistance += penHopPx + extraTravelPx;
      const distFromCanvas = Math.hypot(to.x - this.meta.origin.x, to.y - this.meta.origin.y);

      if (this.#penOnCanvas && distFromCanvas > palmReachPx) {
        this.#palmLifts += 1;
        this.#penOnCanvas = false;
      }

      this.#penCursor = { ...to };
    }

    const step: UxStep = {
      label,
      kind,
      hand,
      side,
      from: { ...this.#cursor },
      to: { ...to },
      target: { ...target },
      distancePx: Math.round(approachPx + extraTravelPx),
      effectiveWidthPx: Math.round(effectiveWidthPx),
      fittsId: round1(fittsId)
    };

    this.#steps.push(step);
    this.#cursor = { ...to };

    return step;
  }
}

/** Half the distance between the two fingers that twist the view. */
const twistRadiusPx = 90;

/** How far from its edge the pen has left the menu, in CSS pixels; see `leaveDistance` in LEGO's board interaction. */
const leaveMenuPx = 44;

/** How far the pen reaches from the work point without lifting the palm, in CSS pixels. */
const palmReachPx = 140;

/** Writes both `report.json` and the interactive Flight-Path `poster.html` into `outDir`. */
export async function writeUxAuditArtifacts(
  outDir: string,
  report: UxAuditReport
): Promise<{ jsonPath: string; htmlPath: string }> {
  const jsonPath = `${outDir}/report.json`;
  const htmlPath = `${outDir}/poster.html`;
  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  await writeFile(htmlPath, renderUxAuditHtml(report), 'utf8');

  return { jsonPath, htmlPath };
}

/** How the poster marks each workspace, by its id in the results. */
const workspaceTags: Record<string, { short: string; style: string }> = {
  photoshop: { short: 'PS', style: 'ws-ps' },
  procreate: { short: 'PC', style: 'ws-pc' },
  zen: { short: 'Zen', style: 'ws-zen' }
};

/** Formats a concise ASCII summary table for terminal output including bimanual metrics. */
export function formatUxSummaryTable(report: UxAuditReport): string {
  const ids = [...new Set(report.results.map((r) => r.id))];
  const lines = [
    'Scenario                         | Par | Photoshop (st / penPx / lift / pp) | Procreate (st / penPx / lift / pp) | Zen, pen menu (st / penPx / lift / pp)',
    '---------------------------------+-----+------------------------------------+------------------------------------+-----------------------------------'
  ];

  for (const id of ids) {
    const ps = report.results.find((r) => r.id === id && r.workspace === 'photoshop');
    const pc = report.results.find((r) => r.id === id && r.workspace === 'procreate');
    const zen = report.results.find((r) => r.id === id && r.workspace === 'zen');
    const title = (ps?.title ?? pc?.title ?? id).slice(0, 32).padEnd(32, ' ');
    const par = String(ps?.par ?? pc?.par ?? 0).padStart(3, ' ');
    const cell = (r: UxScenarioResult | undefined) => {
      if (!r) {
        return 'n/a'.padEnd(34, ' ');
      }

      const delta = r.overPar > 0 ? `+${r.overPar}` : 'ok';
      return `${r.totalSteps}(${delta}) / ${r.bimanualPenPx}px / L${r.palmLifts} / P${r.sideSwitches}`.padEnd(34, ' ');
    };
    lines.push(`${title} | ${par} | ${cell(ps)} | ${cell(pc)} | ${cell(zen)}`);
  }

  return lines.join('\n');
}

/**
 * Renders a self-contained HTML UX audit report with bimanual KPIs (palm lifts, ping-pong switches, capability gaps),
 * filterable Workflows vs Core comparison bars, live SVG Flight-Path Posters with off-hand reach zones, and scorecard.
 */
export function renderUxAuditHtml(report: UxAuditReport): string {
  const scenarios = [...new Map(report.results.map((r) => [r.id, { title: r.title, category: r.category }])).entries()];
  const byWorkspace = (ws: string) => report.results.filter((r) => r.workspace === ws);
  const avg = (items: UxScenarioResult[], pick: (r: UxScenarioResult) => number) =>
    items.length ? round1(items.reduce((sum, r) => sum + pick(r), 0) / items.length) : 0;

  const psAll = byWorkspace('photoshop');
  const pcAll = byWorkspace('procreate');
  const zenAll = byWorkspace('zen');
  const totalPalmLifts = report.results.reduce((s, r) => s + r.palmLifts, 0);
  const totalPingPong = report.results.reduce((s, r) => s + r.sideSwitches, 0);
  const uniqueGaps = [...new Set(report.results.flatMap((r) => r.missingCapabilities))];
  const maxPenPx = Math.max(1, ...report.results.map((r) => r.bimanualPenPx));
  const workflowCount = scenarios.filter(([, s]) => isWorkflow(s.category)).length;
  const coreCount = scenarios.length - workflowCount;

  const comparisonRows = scenarios
    .map(([id, info]) => {
      const ps = psAll.find((r) => r.id === id);
      const pc = pcAll.find((r) => r.id === id);
      const zen = zenAll.find((r) => r.id === id);
      const zenPct = zen ? Math.round((zen.bimanualPenPx / maxPenPx) * 100) : 0;
      const psPct = ps ? Math.round((ps.bimanualPenPx / maxPenPx) * 100) : 0;
      const pcPct = pc ? Math.round((pc.bimanualPenPx / maxPenPx) * 100) : 0;
      const group = isWorkflow(info.category) ? 'workflow' : 'core';
      const gapCount = (ps?.missingCapabilities.length ?? pc?.missingCapabilities.length ?? 0);

      return `
        <div class="bar-row" data-scenario="${escapeHtml(id)}" data-group="${group}">
          <div class="bar-label">
            <span class="bar-title">${escapeHtml(info.title)}</span>
            <span class="bar-par">Par ${ps?.par ?? pc?.par ?? 1}${gapCount ? ` · <span class="gap-inline">${gapCount} gap${gapCount > 1 ? 's' : ''}</span>` : ''}</span>
          </div>
          <div class="bar-tracks">
            <div class="bar-line">
              <span class="ws-tag ws-ps">PS</span>
              <div class="track"><div class="fill fill-ps" style="width:${psPct}%"></div></div>
              <span class="metric">${ps ? `${ps.bimanualPenPx}px pen · ${ps.totalSteps}st · L${ps.palmLifts} · PP${ps.sideSwitches}` : '—'}</span>
            </div>
            <div class="bar-line">
              <span class="ws-tag ws-pc">PC</span>
              <div class="track"><div class="fill fill-pc" style="width:${pcPct}%"></div></div>
              <span class="metric">${pc ? `${pc.bimanualPenPx}px pen · ${pc.totalSteps}st · L${pc.palmLifts} · PP${pc.sideSwitches}` : '—'}</span>
            </div>
            <div class="bar-line">
              <span class="ws-tag ws-zen">Zen</span>
              <div class="track"><div class="fill fill-zen" style="width:${zenPct}%"></div></div>
              <span class="metric">${zen ? `${zen.bimanualPenPx}px pen · ${zen.totalSteps}st · L${zen.palmLifts} · PP${zen.sideSwitches}` : '—'}</span>
            </div>
          </div>
        </div>`;
    })
    .join('');

  const posters = report.workspaces
    .map((ws) => {
      const wsResults = byWorkspace(ws.id);
      const topPainIds = new Set(
        [...wsResults]
          .sort((a, b) => painScore(b) - painScore(a))
          .slice(0, 3)
          .map((r) => r.id)
      );
      const svgGroups = wsResults
        .map((res) => {
          const color = scenarioColor(res);
          const isTop = topPainIds.has(res.id);
          const group = isWorkflow(res.category) ? 'workflow' : 'core';
          const segments = res.steps
            .map((step, index) => {
              const strokeW = step.hand === 'offhand' ? 2.2 : Math.min(6, Math.max(2, step.fittsId * 0.65));
              const dash = step.hand === 'offhand' ? 'stroke-dasharray="5 4"' : '';
              const strokeColor = step.hand === 'offhand' ? '#38bdf8' : color;
              const label = res.steps.length > 8 && index % 2 === 1 ? '' : String(index + 1);
              return `
                <rect x="${step.target.x}" y="${step.target.y}" width="${step.target.width}" height="${step.target.height}"
                  rx="4" fill="${strokeColor}" fill-opacity="0.16" stroke="${strokeColor}" stroke-width="1.8" />
                <line x1="${step.from.x}" y1="${step.from.y}" x2="${step.to.x}" y2="${step.to.y}"
                  stroke="${strokeColor}" stroke-width="${strokeW.toFixed(1)}" ${dash} stroke-linecap="round" marker-end="url(#arrow-${ws.id})" />
                ${label ? `<circle cx="${step.to.x}" cy="${step.to.y}" r="10" fill="${strokeColor}" stroke="#ffffff" stroke-width="1.8" /><text x="${step.to.x}" y="${step.to.y + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="#ffffff">${label}</text>` : ''}`;
            })
            .join('');
          const last = res.steps[res.steps.length - 1]?.to ?? res.origin;
          const returnLine = `<line x1="${last.x}" y1="${last.y}" x2="${res.origin.x}" y2="${res.origin.y}"
            stroke="${color}" stroke-width="1.8" stroke-dasharray="6 6" opacity="0.55" />`;

          return `<g class="flight-group" data-ws="${escapeHtml(ws.id)}" data-scenario="${escapeHtml(res.id)}" data-group="${group}" data-top="${isTop ? '1' : '0'}">${segments}${returnLine}</g>`;
        })
        .join('');

      const origin = wsResults[0]?.origin ?? { x: report.viewport.width / 2, y: report.viewport.height / 2 };
      const oz = report.offhandZone;

      return `
        <div class="poster-card">
          <div class="poster-head">
            <strong>${escapeHtml(ws.label)}</strong>
            <span class="poster-sub">Pen ${avg(wsResults, (r) => r.bimanualPenPx)}px · Lifts ${wsResults.reduce((s, r) => s + r.palmLifts, 0)} · PP ${wsResults.reduce((s, r) => s + r.sideSwitches, 0)}</span>
          </div>
          <div class="poster-stage">
            <img src="${ws.screenshotDataUrl}" alt="${escapeHtml(ws.label)} workspace" />
            <svg viewBox="0 0 ${report.viewport.width} ${report.viewport.height}" preserveAspectRatio="xMidYMid meet">
              <defs>
                <marker id="arrow-${escapeHtml(ws.id)}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="context-stroke" />
                </marker>
              </defs>
              <rect x="${oz.x}" y="${oz.y}" width="${oz.width}" height="${oz.height}" fill="#38bdf8" fill-opacity="0.11" stroke="#38bdf8" stroke-dasharray="6 4" stroke-width="1.5" />
              <text x="${oz.x + 8}" y="${oz.y + 18}" font-size="13" font-weight="700" fill="#38bdf8" opacity="0.85">L-Hand</text>
              ${svgGroups}
              <circle cx="${origin.x}" cy="${origin.y}" r="10" fill="none" stroke="#ffffff" stroke-width="3" />
              <circle cx="${origin.x}" cy="${origin.y}" r="5" fill="#22c55e" />
            </svg>
          </div>
        </div>`;
    })
    .join('');

  const sortedResults = [...report.results].sort((a, b) => painScore(b) - painScore(a));
  const renderRow = (r: UxScenarioResult) => {
    const parClass = r.overPar >= 2 ? 'badge-bad' : r.overPar === 1 ? 'badge-warn' : 'badge-ok';
    const parLabel = r.overPar > 0 ? `+${r.overPar}` : r.overPar === 0 ? 'Par' : `${r.overPar}`;
    const gapHtml = r.missingCapabilities
      .map((g) => `<span class="flag flag-gap">Gap: ${escapeHtml(g)}</span>`)
      .join('');
    const flagsHtml =
      gapHtml +
      (r.flags.length
        ? r.flags.map((f) => `<span class="flag">${escapeHtml(f)}</span>`).join('')
        : gapHtml
          ? ''
          : '<span class="muted">Clean</span>');
    const chain =
      r.steps.length <= 6
        ? r.steps.map((s) => s.label).join(' → ')
        : `${r.steps.slice(0, 3).map((s) => s.label).join(' → ')} → … (${r.steps.length} steps) → ${r.steps[r.steps.length - 1]!.label}`;

    return `
      <tr data-scenario="${escapeHtml(r.id)}" data-group="${isWorkflow(r.category) ? 'workflow' : 'core'}">
        <td><strong>${escapeHtml(r.title)}</strong><div class="step-chain">${escapeHtml(chain)}</div></td>
        <td><span class="ws-tag ${workspaceTags[r.workspace]?.style ?? ''}">${workspaceTags[r.workspace]?.short ?? escapeHtml(r.workspace)}</span></td>
        <td>${r.totalSteps}/${r.par} <span class="badge ${parClass}">${parLabel}</span></td>
        <td><strong>${r.bimanualPenPx}px</strong><div class="step-chain">1H: ${r.roundTripPx}px</div></td>
        <td><strong>L${r.palmLifts}</strong> / PP${r.sideSwitches}</td>
        <td>${r.totalFittsId.toFixed(1)}</td>
        <td>${flagsHtml}</td>
      </tr>`;
  };
  const topRows = sortedResults.slice(0, 7).map(renderRow).join('');
  const extraRows = sortedResults.slice(7).map(renderRow).join('');

  const posterPills = [
    `<button type="button" class="pill active" data-poster="top3">Top-3 Pain</button>`,
    `<button type="button" class="pill" data-poster="workflow">Workflows (${workflowCount})</button>`,
    `<button type="button" class="pill" data-poster="core">Core (${coreCount})</button>`,
    ...scenarios
      .filter(([, s]) => isWorkflow(s.category))
      .map(
        ([id, s]) =>
          `<button type="button" class="pill" data-poster="${escapeHtml(id)}">${escapeHtml(s.title)}</button>`
      )
  ].join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Paint Bimanual UX Audit &amp; Artist Workflows</title>
<style>
  :root {
    color-scheme: dark light;
    --bg: var(--card, #181a20);
    --fg: var(--foreground, #eceef2);
    --fg-muted: var(--muted-foreground, #9aa3b2);
    --line: var(--border, rgba(255,255,255,0.12));
    --ps: var(--chart-1, #3b82f6);
    --pc: var(--chart-2, #a855f7);
    --ok: var(--success, #22c55e);
    --warn: var(--warning, #f59e0b);
    --bad: var(--destructive, #ef4444);
    --offhand: #38bdf8;
    --rad: var(--radius, 10px);
    --sans: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    --mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; font-family: var(--sans); color: var(--fg); font-size: 12.5px; line-height: 1.4; }
  .wrap { display: flex; flex-direction: column; gap: 12px; }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  @media (max-width: 600px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .kpi { background: var(--bg); border: 1px solid var(--line); border-radius: var(--rad); padding: 10px 12px; }
  .kpi-label { font-size: 10.5px; color: var(--fg-muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi-val { font-size: 18px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .kpi-sub { font-size: 10.5px; color: var(--fg-muted); margin-top: 2px; }
  .section { background: var(--bg); border: 1px solid var(--line); border-radius: var(--rad); padding: 12px 14px; }
  .section h2 { margin: 0 0 8px; font-size: 13.5px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .legend { display: flex; gap: 10px; font-size: 11px; color: var(--fg-muted); font-weight: 500; flex-wrap: wrap; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
  .tabs { display: flex; gap: 6px; margin-bottom: 8px; flex-wrap: wrap; }
  .tab, .pill { border: 1px solid var(--line); background: transparent; color: var(--fg-muted); border-radius: 99px; padding: 3px 9px; font-size: 11px; cursor: pointer; }
  .tab.active, .pill.active { background: var(--ps); border-color: var(--ps); color: #ffffff; font-weight: 600; }
  .bar-list { display: flex; flex-direction: column; gap: 5px; }
  .bar-row { display: grid; grid-template-columns: minmax(140px, 195px) 1fr; gap: 6px 10px; align-items: center; padding: 5px 0; border-bottom: 1px solid var(--line); }
  .bar-row.hidden { display: none; }
  .bar-row:last-child { border-bottom: 0; }
  .bar-label { display: flex; flex-direction: column; }
  .bar-title { font-weight: 600; font-size: 11.5px; }
  .bar-par { font-size: 10.5px; color: var(--fg-muted); }
  .gap-inline { color: var(--bad); font-weight: 600; }
  .bar-tracks { display: flex; flex-direction: column; gap: 3px; }
  .bar-line { display: grid; grid-template-columns: 26px 1fr auto; gap: 6px; align-items: center; }
  .track { height: 7px; border-radius: 99px; background: rgba(128,128,128,0.18); overflow: hidden; }
  .fill { height: 100%; border-radius: 99px; }
  .fill-ps { background: var(--ps); }
  .fill-pc { background: var(--pc); }
  .fill-zen { background: #22c55e; }
  .metric { font-family: var(--mono); font-size: 10.5px; color: var(--fg-muted); white-space: nowrap; }
  .ws-tag { display: inline-block; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; text-align: center; }
  .ws-ps { background: color-mix(in srgb, var(--ps) 22%, transparent); color: var(--ps); }
  .ws-pc { background: color-mix(in srgb, var(--pc) 22%, transparent); color: var(--pc); }
  .ws-zen { background: rgb(34 197 94 / 0.22); color: #22c55e; }
  .posters { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 10px; }
  .poster-card { border: 1px solid var(--line); border-radius: var(--rad); overflow: hidden; }
  .poster-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--line); font-size: 11.5px; }
  .poster-sub { color: var(--fg-muted); font-family: var(--mono); font-size: 10.5px; }
  .poster-stage { position: relative; width: 100%; background: #0f1116; }
  .poster-stage img { display: block; width: 100%; height: auto; opacity: 0.9; }
  .poster-stage svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  .flight-group { transition: opacity 0.15s ease; }
  .flight-group.hidden { opacity: 0; }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  th, td { text-align: left; padding: 6px 7px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: 10.5px; color: var(--fg-muted); font-weight: 600; white-space: nowrap; }
  .step-chain { font-size: 10.5px; color: var(--fg-muted); margin-top: 2px; }
  .badge { display: inline-block; font-size: 10px; font-weight: 700; padding: 1px 4px; border-radius: 4px; margin-left: 3px; }
  .badge-ok { background: color-mix(in srgb, var(--ok) 20%, transparent); color: var(--ok); }
  .badge-warn { background: color-mix(in srgb, var(--warn) 22%, transparent); color: var(--warn); }
  .badge-bad { background: color-mix(in srgb, var(--bad) 22%, transparent); color: var(--bad); }
  .flag { display: inline-block; font-size: 10px; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn); margin: 0 3px 3px 0; }
  .flag-gap { background: color-mix(in srgb, var(--bad) 18%, transparent); color: var(--bad); font-weight: 600; }
  .muted { color: var(--fg-muted); font-size: 10.5px; }
  .extra-rows { display: none; }
  .extra-rows.open { display: table-row-group; }
  .toggle-all { margin-top: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); border-radius: 6px; padding: 4px 10px; font-size: 11px; cursor: pointer; }
</style>
</head>
<body>
<div class="wrap">
  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Photoshop (Bimanual)</div>
      <div class="kpi-val">${avg(psAll, (r) => r.bimanualPenPx)} px</div>
      <div class="kpi-sub">Lifts ${psAll.reduce((s, r) => s + r.palmLifts, 0)} · PP ${psAll.reduce((s, r) => s + r.sideSwitches, 0)} · 1H ${avg(psAll, (r) => r.roundTripPx)}px</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Procreate (Bimanual)</div>
      <div class="kpi-val">${avg(pcAll, (r) => r.bimanualPenPx)} px</div>
      <div class="kpi-sub">Lifts ${pcAll.reduce((s, r) => s + r.palmLifts, 0)} · PP ${pcAll.reduce((s, r) => s + r.sideSwitches, 0)} · 1H ${avg(pcAll, (r) => r.roundTripPx)}px</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Palm Lifts / Ping-Pong</div>
      <div class="kpi-val">${totalPalmLifts} / ${totalPingPong}</div>
      <div class="kpi-sub">Across ${report.results.length} live scenario runs</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Capability Gaps</div>
      <div class="kpi-val">${uniqueGaps.length}</div>
      <div class="kpi-sub">Missing UX shortcuts/modes surfaced</div>
    </div>
  </div>

  <div class="section">
    <h2>
      <span>Bimanual Pen Travel, Palm Lifts (L) &amp; Ping-Pong (PP)</span>
      <span class="legend">
        <span><i class="dot" style="background:var(--ps)"></i>Photoshop</span>
        <span><i class="dot" style="background:var(--pc)"></i>Procreate</span>
      </span>
    </h2>
    <div class="tabs">
      <button type="button" class="tab active" data-bars="workflow">Artist Workflows (${workflowCount})</button>
      <button type="button" class="tab" data-bars="core">Core Actions (${coreCount})</button>
      <button type="button" class="tab" data-bars="all">All (${scenarios.length})</button>
    </div>
    <div class="bar-list">${comparisonRows}</div>
  </div>

  <div class="section">
    <h2>
      <span>Bimanual Flight-Path Posters (L-Hand Reach Zone + Pen Trajectories)</span>
      <span class="legend">
        <span><i class="dot" style="background:var(--offhand)"></i>L-Hand (0 lift)</span>
        <span><i class="dot" style="background:#22c55e"></i>At Par</span>
        <span><i class="dot" style="background:#f59e0b"></i>Medium</span>
        <span><i class="dot" style="background:#ef4444"></i>High Friction</span>
      </span>
    </h2>
    <div class="tabs">${posterPills}</div>
    <div class="posters">${posters}</div>
  </div>

  <div class="section">
    <h2>Top Pain Workflows &amp; Capability Gaps</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Scenario &amp; path</th>
            <th>WS</th>
            <th>Steps/Par</th>
            <th>Pen px (2H/1H)</th>
            <th>Lifts / PP</th>
            <th>Fitts</th>
            <th>Flags &amp; Capability Gaps</th>
          </tr>
        </thead>
        <tbody>${topRows}</tbody>
        <tbody class="extra-rows" id="extra-rows">${extraRows}</tbody>
      </table>
    </div>
    ${extraRows ? `<button type="button" class="toggle-all" id="toggle-all">Show all ${sortedResults.length} runs</button>` : ''}
  </div>
</div>
<script>
  const barTabs = document.querySelectorAll('[data-bars]');
  const barRows = document.querySelectorAll('.bar-row');
  function filterBars(mode) {
    barTabs.forEach((b) => b.classList.toggle('active', b.dataset.bars === mode));
    barRows.forEach((row) => {
      const show = mode === 'all' || row.dataset.group === mode;
      row.classList.toggle('hidden', !show);
    });
  }
  barTabs.forEach((tab) => tab.addEventListener('click', () => filterBars(tab.dataset.bars)));
  filterBars('workflow');

  const posterPills = document.querySelectorAll('[data-poster]');
  const groups = document.querySelectorAll('.flight-group');
  function filterPosters(mode) {
    posterPills.forEach((p) => p.classList.toggle('active', p.dataset.poster === mode));
    groups.forEach((g) => {
      const show =
        mode === 'top3'
          ? g.dataset.top === '1'
          : mode === 'workflow' || mode === 'core'
            ? g.dataset.group === mode
            : g.dataset.scenario === mode;
      g.classList.toggle('hidden', !show);
    });
  }
  posterPills.forEach((pill) => pill.addEventListener('click', () => filterPosters(pill.dataset.poster)));
  filterPosters('top3');

  const toggleBtn = document.getElementById('toggle-all');
  const extraBody = document.getElementById('extra-rows');
  if (toggleBtn && extraBody) {
    toggleBtn.addEventListener('click', () => {
      const open = extraBody.classList.toggle('open');
      toggleBtn.textContent = open ? 'Show top 7 only' : 'Show all ${sortedResults.length} runs';
    });
  }
</script>
</body>
</html>`;
}

function classifyHand(point: UxPoint, kind: UxStepKind, zone: UxRect): UxHand {
  if (kind === 'mode') {
    return 'pen';
  }

  const inside =
    point.x >= zone.x &&
    point.x <= zone.x + zone.width &&
    point.y >= zone.y &&
    point.y <= zone.y + zone.height;

  return inside ? 'offhand' : 'pen';
}

function classifySide(x: number, width: number): UxScreenSide {
  if (x < width * 0.35) {
    return 'left';
  }

  if (x > width * 0.65) {
    return 'right';
  }

  return 'center';
}

function painScore(r: UxScenarioResult): number {
  return (
    r.totalFittsId +
    Math.max(0, r.overPar) * 3.5 +
    r.palmLifts * 3 +
    r.sideSwitches * 4 +
    r.modeSwitches * 3 +
    r.missingCapabilities.length * 3 +
    r.bimanualPenPx / 600
  );
}

function scenarioColor(r: UxScenarioResult): string {
  if (r.overPar >= 2 || r.palmLifts >= 3 || r.sideSwitches >= 2 || r.modeSwitches > 0 || r.missingCapabilities.length >= 2) {
    return '#ef4444';
  }

  if (r.overPar >= 1 || r.palmLifts >= 2 || r.sideSwitches >= 1 || r.bimanualPenPx > 1200) {
    return '#f59e0b';
  }

  return '#22c55e';
}

async function requireBox(locator: Locator, label: string): Promise<UxRect> {
  await locator.waitFor({ state: 'visible', timeout: 8000 });
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();

  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`UX profiler could not measure visible target "${label}".`);
  }

  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height)
  };
}

function centerOf(rect: UxRect): UxPoint {
  return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Whether scenarios of `category` chain several commands, which the poster groups together. */
function isWorkflow(category: UxScenarioResult['category']) {
  return category === 'workflow' || category === 'process';
}
