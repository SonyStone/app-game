import { createMemo, createSignal } from 'solid-js';
import { matchIndices, rankByQuery } from './fuzzy';

/** A searchable action. IDs must be unique; execution belongs to the caller. */
export type PaletteCommand = {
  id: string;
  title: string;
  keywords?: string;
  /** Runs synchronously after the palette closes. Errors propagate to the caller. */
  run: () => void;
};

/**
 * Headless command search with stable fuzzy ranking and title highlights. Create within a Solid owner.
 * Changing the query or command collection resets selection to the first result. Empty lists select -1.
 * Escape dismisses without running; it does not undo previously executed commands.
 * Bind focus, dialog semantics and shortcut scope in the view. No global listeners are installed here.
 */
export function createCommandPalette(options: { commands: () => readonly PaletteCommand[] }) {
  const [isOpen, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const results = createMemo(() =>
    rankByQuery(query(), options.commands()).map((command) => ({
      command,
      matches: matchIndices(query(), command.title)
    }))
  );
  const [activeIndex, setActiveIndex] = createSignal<number>(() => (results().length ? 0 : -1));

  return {
    isOpen,
    query,
    results,
    activeIndex,
    setQuery,
    /** Opens with a fresh query and first selection. */
    open() {
      setQuery('');
      setActiveIndex(results().length ? 0 : -1);
      setOpen(true);
    },
    /** Dismisses without executing or rolling back any command. */
    escape() {
      setOpen(false);
    },
    /** Moves one row or more, wrapping in either direction; empty results remain unselected. */
    move(step: number) {
      const count = results().length;
      if (count > 0) {
        setActiveIndex((index) => (((index + step) % count) + count) % count);
      }
    },
    /** Runs an existing result by index, defaulting to the active result. Returns false when closed or empty. */
    run(index = activeIndex()) {
      const result = results()[index];
      if (!isOpen() || !result) {
        return false;
      }

      setOpen(false);
      result.command.run();
      return true;
    }
  };
}
