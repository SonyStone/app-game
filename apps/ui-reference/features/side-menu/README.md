# Reveal side menu

The menu does not slide over the page. It already lies **under** it, and the page moves out of the way: it shrinks into a rounded, dimmed card and draws its edge back off the menu's side. The page stays in view and is the way back.

## Interactions

- **Tap or click the trigger**: opens, or closes when open.
- **Tap or click the card**: closes.
- **Escape**: closes.
- **Choose an entry**: runs it and closes.
- **Three fingers from the panel's edge** (Paint only): the card follows the fingers; past half way it opens on release.

The card, the panel and the entries share one curve, `easeOutQuint`; the values are listed under Motion.

## How to build it

`createSideMenu.ts` is the whole behaviour, headless. It returns prop objects for the elements you declare: `root`, `panel`, `card`, `back` and `trigger`. Spread them onto your own markup and style it; `Demo.tsx` and `Demo.module.css` show one way.

The geometry is in `cardFrame`. The card's scale comes from height: `(height − 2·margin) / height`. Its width in its own pixels is what is left beside the panel, divided by that scale, so the card cuts the page's far side instead of squeezing it.

## Accessibility

The trigger has `aria-expanded` and `aria-controls`; the panel is a `nav` with a label and is `inert` while closed.

The trigger is a plus icon that turns into a close icon, with an accessible name for the current action.
