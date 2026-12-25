import { documentOperations } from '@app-game/paint-core/operations/document';
import { editable, keyboardFocused } from '@app-game/paint-core/input';
import { createEventListener } from '@solid-primitives/event-listener';
import { untrack } from 'solid-js';
import type { ToolLoan } from '../tool-loan';
import type { OperatorDispatcher } from './createOperatorRegistry';

/** Normalized key press passed to declarative shortcut matchers. */
export type ShortcutPress = {
  readonly event: KeyboardEvent;
  /** Lower-case key name, falling back to physical key on non-Latin layouts for letters and brackets. */
  readonly key: string;
  /** True when Ctrl or Meta (Cmd) is held. */
  readonly modifier: boolean;
  /** True when no Ctrl, Meta, Alt, or IME composition is active. */
  readonly plain: boolean;
};

/** One declarative keyboard shortcut binding in priority order. */
export type ShortcutBinding = {
  /** Whether the key press matches this binding's keys and modifiers. */
  readonly match: (press: ShortcutPress) => boolean;
  /** Operator id to dispatch when matched. */
  readonly operator: string;
  /** Static parameters passed to the operator, if any. */
  readonly params?: unknown;
  /** Prevents the browser's default action when matched. */
  readonly preventDefault?: boolean;
  /**
   * Matches only while `operators.canRun(operator, params)` holds. Used so browser defaults (such as copying text
   * with Ctrl+C when no selection tool is active) stay intact.
   */
  readonly requireEnabled?: boolean;
  /** Chooses a tool only for as long as the key is held, where something is drawn meanwhile; see `createToolLoan`. */
  readonly lends?: boolean;
};

/**
 * Default declarative keymap for the Paint editor, evaluated in priority order.
 *
 * Selection copy/cut/paste/delete use `requireEnabled` so their `when` precondition (an active selection tool) decides
 * both execution and `preventDefault`. Browser-conflicting shortcuts (undo, redo, save, zoom, select all, deselect,
 * invert, transform) always prevent default so the browser does not hijack them.
 */
export const paintKeymap: readonly ShortcutBinding[] = [
  {
    match: ({ modifier, key }) => modifier && key === 'c',
    operator: 'selection.copy',
    preventDefault: true,
    requireEnabled: true
  },
  {
    // Without a selection tool, unless text is selected on the page, the whole picture.
    match: ({ modifier, event, key }) =>
      modifier && !event.shiftKey && !event.altKey && key === 'c' && window.getSelection()?.isCollapsed !== false,
    operator: 'file.copyPicture',
    preventDefault: true,
    requireEnabled: true
  },
  {
    match: ({ modifier, key }) => modifier && key === 'x',
    operator: 'selection.cut',
    preventDefault: true,
    requireEnabled: true
  },
  {
    match: ({ modifier, key }) => modifier && key === 'v',
    operator: 'selection.paste',
    preventDefault: true,
    requireEnabled: true
  },
  { match: ({ modifier, key }) => modifier && key === 'd', operator: 'selection.deselect', preventDefault: true },
  {
    match: ({ modifier, event, key }) => modifier && !event.shiftKey && key === 'a',
    operator: 'selection.selectAll',
    preventDefault: true
  },
  {
    match: ({ modifier, event, key }) => modifier && event.shiftKey && key === 'i',
    operator: 'selection.invert',
    preventDefault: true
  },
  { match: ({ modifier, key }) => modifier && key === 't', operator: 'transform.toggle', preventDefault: true },
  // As in Photoshop: the selection into a layer of its own, copied or with Shift moved, and without one the whole layer.
  {
    match: ({ modifier, event, key }) => modifier && !event.altKey && !event.repeat && !event.shiftKey && key === 'j',
    operator: 'selection.copyToLayer',
    preventDefault: true,
    requireEnabled: true
  },
  {
    match: ({ modifier, event, key }) => modifier && !event.altKey && !event.repeat && event.shiftKey && key === 'j',
    operator: 'selection.moveToLayer',
    preventDefault: true,
    requireEnabled: true
  },
  {
    match: ({ modifier, event, key }) => modifier && !event.altKey && !event.repeat && !event.shiftKey && key === 'j',
    operator: 'layer.duplicate',
    preventDefault: true
  },
  { match: ({ event }) => event.key === 'Enter', operator: 'session.confirm' },
  {
    match: ({ key }) => key === 'delete' || key === 'backspace',
    operator: 'selection.delete',
    preventDefault: true,
    requireEnabled: true
  },
  {
    match: ({ modifier, event, key }) => modifier && !event.altKey && !event.isComposing && event.shiftKey && key === 'z',
    operator: documentOperations.redo.id,
    preventDefault: true
  },
  {
    match: ({ modifier, event, key }) =>
      modifier && !event.altKey && !event.isComposing && !event.shiftKey && key === 'z',
    operator: documentOperations.undo.id,
    preventDefault: true
  },
  {
    match: ({ modifier, event, key }) => modifier && !event.shiftKey && key === 'y',
    operator: documentOperations.redo.id,
    preventDefault: true
  },
  { match: ({ modifier, key }) => modifier && key === 's', operator: documentOperations.download.id, preventDefault: true },
  {
    match: ({ modifier, key }) => modifier && (key === '=' || key === '+'),
    operator: 'camera.zoomBy',
    params: { factor: 1.25 },
    preventDefault: true
  },
  {
    match: ({ modifier, key }) => modifier && key === '-',
    operator: 'camera.zoomBy',
    params: { factor: 0.8 },
    preventDefault: true
  },
  { match: ({ modifier, key }) => modifier && key === '0', operator: 'camera.resetZoom', preventDefault: true },
  { match: ({ plain, key }) => plain && key === 'b', operator: 'tool.choose', params: { tool: 'brush' }, lends: true },
  { match: ({ plain, key }) => plain && key === 'e', operator: 'tool.choose', params: { tool: 'eraser' }, lends: true },
  { match: ({ plain, key }) => plain && key === 'l', operator: 'tool.choose', params: { tool: 'lasso' }, lends: true },
  { match: ({ plain, key }) => plain && key === 'g', operator: 'tool.choose', params: { tool: 'fill' }, lends: true },
  // Y is Photoshop's History Brush, the nearest relative of the local undo.
  { match: ({ plain, key }) => plain && key === 'y', operator: 'tool.choose', params: { tool: 'local-undo' } },
  { match: ({ plain, key }) => plain && key === 'w', operator: 'tool.chooseWand', lends: true },
  { match: ({ plain, event, key }) => plain && !event.repeat && key === 'x', operator: 'color.swap' },
  { match: ({ plain, key }) => plain && key === 'd', operator: 'color.reset' },
  {
    // As in Photoshop, unless the keyboard is moving through the controls; Shift+Tab starts that from the drawing.
    match: ({ plain, event, key }) =>
      plain && !event.shiftKey && !event.repeat && key === 'tab' && !keyboardFocused(event.target),
    operator: 'studio.toggleZen',
    preventDefault: true,
    requireEnabled: true
  },
  {
    match: ({ plain, event, key }) => plain && !event.repeat && key === 'q',
    operator: 'studio.togglePenMenu',
    requireEnabled: true
  },
  // As Clip Studio's transparent color.
  { match: ({ plain, event, key }) => plain && !event.repeat && key === 'c', operator: 'color.setClear', lends: true },
  { match: ({ event }) => event.key === 'Escape', operator: 'session.cancel' },
  { match: ({ plain, key }) => plain && key === '[', operator: 'brush.scaleSize', params: { factor: 0.8 } },
  { match: ({ plain, key }) => plain && key === ']', operator: 'brush.scaleSize', params: { factor: 1.25 } },
  // As in Photoshop: the brushes before and after, and the lock of transparent pixels.
  { match: ({ plain, key }) => plain && key === ',', operator: 'brush.step', params: { by: -1 } },
  { match: ({ plain, key }) => plain && key === '.', operator: 'brush.step', params: { by: 1 } },
  {
    match: ({ plain, event, key }) => plain && !event.repeat && key === '/',
    operator: 'layer.toggleAlphaLock',
    preventDefault: true,
    requireEnabled: true
  },
  // As in Krita.
  { match: ({ plain, event, key }) => plain && !event.repeat && key === 'm', operator: 'camera.toggleMirror' }
];

/**
 * Editor keyboard shortcuts on `window`, backed by the operator dispatcher. Escape closes an open menu or panel, even
 * from its own controls, and then does nothing else; only an Escape with no panel open cancels work in progress.
 * Shortcuts, including that cancel, are ignored in open dialogs and text or form fields. Single-key tool and brush
 * shortcuts ignore presses with Ctrl, Cmd or Alt and IME composition; those marked `lends` give the tool back when a
 * key held while drawing is let go. Letters and brackets typed on non-Latin layouts
 * match by physical key. Ctrl or Cmd with `=`/`+`, `-` and `0` zoom the canvas instead of the page. Must be created
 * within a Solid owner, which removes the listener on disposal.
 */
export function createPaintShortcuts(options: {
  /** Closes the open side panel or popover, if any; returns whether one was open. */
  closePanel: () => boolean;
  /** Operator dispatcher executing matched shortcuts with source `'shortcut'`. */
  operators: Pick<OperatorDispatcher<never>, 'canRun' | 'dispatch'>;
  /** Starts lending the tool a held key chooses; without it every choice stays. */
  borrowTool?: () => ToolLoan | undefined;
  /** Declarative bindings in priority order; defaults to `paintKeymap`. */
  keymap?: readonly ShortcutBinding[];
}) {
  const keymap = options.keymap ?? paintKeymap;
  /** The key held down for the tool it lends. */
  let held: { code: string; loan: ToolLoan } | undefined;

  createEventListener(window, 'keydown', (event) => {
    // The browser closes an open menu, such as a selection bar's, on Escape; nothing else happens then.
    if (event.key === 'Escape' && (openMenu() || options.closePanel())) {
      return;
    }

    if ((event.target instanceof Element && event.target.closest('dialog[open]')) || editable(event.target)) {
      return;
    }

    // Enter on a focused button or link presses it instead.
    if (
      event.key === 'Enter' &&
      event.target instanceof Element &&
      event.target.closest('button, a, [role="button"]')
    ) {
      return;
    }

    const binding = matchShortcut(event, options.operators, keymap);
    if (!binding) {
      return;
    }

    if (binding.preventDefault) {
      event.preventDefault();
    }

    if (binding.lends) {
      if (event.repeat) {
        return;
      }

      const loan = options.borrowTool?.();
      if (loan) {
        held = { code: event.code, loan };
      }
    }

    void options.operators.dispatch(binding.operator, binding.params, { source: 'shortcut' });
  });
  createEventListener(window, 'keyup', (event) => {
    if (held && event.code === held.code) {
      held.loan.giveBack();
      held = undefined;
    }
  });
  // The page misses a key let go in another window.
  createEventListener(window, 'blur', () => {
    held?.loan.keep();
    held = undefined;
  });
}

/** Finds the first matching shortcut binding in `keymap` for `event`. */
function matchShortcut(
  event: KeyboardEvent,
  operators: Pick<OperatorDispatcher<never>, 'canRun'>,
  keymap: readonly ShortcutBinding[]
) {
  const modifier = event.ctrlKey || event.metaKey;
  const press: ShortcutPress = {
    event,
    key: shortcutKey(event),
    modifier,
    plain: !modifier && !event.altKey && !event.isComposing
  };

  return keymap.find((binding) => {
    if (!binding.match(press)) {
      return false;
    }

    if (!binding.requireEnabled) {
      return true;
    }

    return untrack(() => operators.canRun(binding.operator, binding.params));
  });
}

/**
 * The lower-case key a shortcut matches. A letter, bracket or punctuation mark typed on a non-Latin layout (`я` on the Z key) falls back
 * to the physical key, so shortcuts keep working; Latin layouts such as AZERTY or Dvorak keep the typed letter.
 */
function shortcutKey(event: KeyboardEvent) {
  const typed = event.key.toLowerCase();
  if (typed.length !== 1 || /[a-z[\],./]/.test(typed)) {
    return typed;
  }

  return physicalKeys[event.code] ?? (/^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : typed);
}

/**
 * Whether a popover menu is open; environments without popovers have none. A popover that only tells something, such as
 * the name of the value under the pen, is no menu: Escape goes past it.
 */
function openMenu() {
  try {
    return document.querySelector(':popover-open:not([role="status"], [aria-hidden="true"])') !== null;
  } catch {
    return false;
  }
}

const physicalKeys: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/'
};
