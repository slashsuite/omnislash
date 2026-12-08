---
name: ob-add-a-second-theme-to-a-tailwind-v4-app
description: "Add a dark (or any second) theme to a single-theme Tailwind v4 app without duplicating a single component: introduce a semantic token layer, keep the existing theme byte-identical so it cannot regress, move the theme onto a class on the html element applied before first paint, and verify both themes in a real browser. Use when asked to add dark mode, to adopt another design system's palette as a second theme, or to make a light-only app switchable."
---

# Add a second theme to a single-theme Tailwind v4 app

Worked end to end on a real app: a light cream/ink/clay editorial map
gained Catppuccin Mocha as a real second theme, both sharing one component set.

## The decision that makes it possible

You cannot add a second theme to components written against *colours*. A
component saying `bg-cream-100` must be rewritten for every palette. A component
saying `bg-subtle` must not.

So the first move is not "add a dark palette": it is **replace colour names with
role names**, then let the role resolve per theme. This is the whole trick, and
skipping it is why "just add dark mode" turns into a rewrite.

Roles that covered a real app: `canvas`, `surface`, `subtle`, `line`, `ink`,
`ink-body`, `ink-mute`, `accent`, `accent-hover`, `accent-soft`, `on-accent`,
`positive`, `positive-soft`, `warn`, `warn-soft`, `note`, `note-soft`.

Add a role only when a slot has a distinct *meaning*. `note` (an informational
callout) is not `positive` ("open now"), even though both could be green.

## Step 1: inventory what is actually used

Do not guess the vocabulary. Count it, most specific first:

```bash
grep -rhoE "(bg|text|border|ring|divide)-(cream|ink|clay)-[0-9]+(/[0-9]+)?" \
  src --include="*.tsx" | sort | uniq -c | sort -rn
```

That output is the rename list, and the counts tell you what actually matters.
Also grep for the utilities you are not thinking about: `bg-white`, `text-white`,
and any ad-hoc palette colour (`emerald-600`, `amber-50`) all need an answer.

- `bg-white` almost always means "card surface" → map to `surface`.
- `text-white` on a coloured button is a *different* role → `on-accent`, so it
  can stay light-on-dark when everything around it flips.

## Step 2: keep the existing theme byte-identical

Write the new roles with the **existing hex values** as their light values, and
put the dark values in a `.dark` block. Light is then unchanged by construction
rather than by hope.

```css
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-canvas: #fdfbf7;   /* was cream-50 */
  --color-surface: #ffffff;
  --color-ink: #1c1917;      /* was ink-900 */
  --color-accent: #c2410c;   /* was clay-600 */
}

.dark {
  color-scheme: dark;        /* form controls and scrollbars follow */
  --color-canvas: #181825;
  --color-surface: #1e1e2e;
  --color-ink: #cdd6f4;
  --color-accent: #cba6f7;
}
```

Tailwind v4 emits `@theme` tokens as CSS variables and its utilities reference
them by `var()`, so overriding the variable under `.dark` flips every utility
that uses it. Confirm this rather than trusting it: build, then read the
emitted CSS for one utility and check it says `var(--color-canvas)`.

Note the surface *ordering* must survive the flip: if cards lift off the page in
light, they must still lift off it in dark. Catppuccin gives you `mantle` for the
page and `base` for the card; both dark, clearly different.

## Step 3: the class on `<html>` is the source of truth

Decide the theme **before first paint**, in an inline script in `<head>`, or the
user sees a flash of the wrong theme. That script must be tiny and unable to
throw: a throw leaves the page in the wrong theme with no way back.

```js
(function () {
  try {
    var s = localStorage.getItem("app-theme");
    var d = s === "dark" || (s !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    if (d) document.documentElement.classList.add("dark");
  } catch (e) {}
})();
```

Then in React, **read** the class rather than keeping a second copy of the answer:

```ts
const theme = useSyncExternalStore(subscribeToClassChanges, currentTheme, () => "light");
```

`useSyncExternalStore` hydrates from the server snapshot (`"light"`) and then
reconciles to what the class actually says, so you get no hydration mismatch and
no wrong-icon flash. The server snapshot must not be read from `window`.

Consequences worth internalising:

- Working out the theme on a cold load belongs to the inline script, **not** to
  the module. By the time your module runs, the decision is already made.
  Duplicating it there produces dead code: a linter will tell you, so delete it.
- Any component that needs the theme (a map, a chart) can read `currentTheme()`
  from the DOM at init and never load the wrong thing even once.
- Add `suppressHydrationWarning` to `<html>`: the class legitimately differs from
  the server's markup.
- Choose the toggle's *icon* in CSS with `dark:block` / `dark:hidden`. CSS always
  knows the answer; state can be a frame behind.
- Persist only an explicit choice. A first-time visitor who follows their system
  preference should leave `localStorage` empty, so they keep following it.
- Update the `theme-color` meta from the script too, or the browser chrome stays
  the old colour.

## Step 4: colours that are not theme tokens

Some colours exist outside the palette: per-category hues, status colours that
come from data. Those need a **light/dark pair**, not one value, because they are
used against backdrops that change.

```ts
export const CATEGORY_COLORS = {
  charity: { light: "#0d9488", dark: "#94e2d5" },
};
```

Set both as CSS variables on the element and let CSS pick:

```css
.hue-fill { background-color: var(--hue); }
.dark .hue-fill { background-color: var(--hue-dark); }
```

This has a real payoff: a DOM element styled this way (a map marker) restyles on
a theme change **without being rebuilt**, because the variable resolves live.

For a tinted chip, derive the tint instead of hand-picking one per theme, and mix
toward the theme's text colour so one rule darkens in light and lightens in dark:

```css
.chip {
  background-color: color-mix(in oklab, var(--chip-hue) 12%, transparent);
  color: color-mix(in oklab, var(--chip-hue) 68%, var(--color-ink));
}
.dark .chip { /* same, with var(--chip-hue-dark) */ }
```

For *semantic* tones you need no pair at all: point both slots at the same theme
token (`--chip-hue: var(--color-positive)`), since it already flips.

Honest caveat: this changes the light theme's chip tint slightly. The old
hand-picked `teal-50`/`teal-800` becomes a tint of the category hue, close, not
byte-identical. Say so; do not claim light is untouched when it is not.

## Step 5: third-party chrome

The theme is not only your components. Anything embedded carries its own colours:

- A **map** needs a dark basemap, swapped on theme change. Markers added as DOM
  elements survive `setStyle`; style *layers* do not.
- A dark basemap's own background is usually a neutral near-black. Retint its
  `background` layer to your theme's base or it reads as a black hole punched in
  the page.
- Library **controls** ship light (`maplibregl-ctrl-group` is a white box).
  Re-skin them from your tokens, and invert their icon sprites in dark.

## Step 6: verify both themes, in a browser

A build passing proves nothing here; you are looking for things that render
wrong, not things that fail to compile.

Check, on every route:

1. `document.documentElement.className`, `getComputedStyle(document.body)`:
   background AND colour, both themes.
2. Console: no errors. Third-party warnings (a missing sprite image) are worth
   naming explicitly so the next person is not left wondering.
3. The choice survives a reload, with **no hydration warning** in the console.
4. A fresh visitor with `prefers-color-scheme: dark` and nothing stored reaches
   dark. With `agent-browser`, this needs a *freshly launched* browser: the
   `media` subcommand is advertised in `--help` but is not real, and
   `--color-scheme` on an already-running session silently does nothing, which
   looks exactly like a passing test.
5. Screenshot it. Computed styles catch wrong values; only an image catches
   "technically correct, looks broken".

## Traps

- **Deleting a `@theme` token kills its utilities silently.** Stale class names
  compile to no CSS at all, the page still returns 200, and it renders unstyled.
  After a rename, grep for the old names and look at the page.
- **A `ring-*` class sets a variable**, so remapping it by hand is fiddly. A
  derived `box-shadow: inset 0 0 0 1px …` avoids the fight entirely.
- **Transient errors during a style swap can latch an error state** over a
  working view. Track "has ever loaded" and only surface an error before that.
- **Do not port a design system wholesale.** If its components are written against
  another project's palette utilities and that palette is remapped by a CSS file,
  importing the file into a project with its own token namespace does *nothing*,
  and importing the components alone renders them in default slate. Take the
  vocabulary (role names, scale, API shape), leave the implementation.
