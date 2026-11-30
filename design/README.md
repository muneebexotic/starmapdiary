# Design handoff — interface redesign

`incoming/` is the Claude Design bundle for the overlay redesign, kept verbatim.

**These are design references, not production code.** They are React-ish prototypes that
run in a browser to show intended look, motion and behaviour. Per the bundle's own README:

- Do not port `support.js` (the prototype runtime) or `sky.js` (a 2D stand-in for the galaxy —
  the real three.js scene already exists and is unchanged by this redesign).
- `ios-frame.jsx` and `browser-window.jsx` are presentation chrome for the framed board only.
- The prototypes use inline styles because of the tool that produced them. The real
  implementation is normal CSS classes in `public/styles/main.css`.

Start with `incoming/README.md` — it carries the exact tokens, type scale, motion curves,
per-screen specs, accessibility requirements and final copy.

To run a prototype locally: serve this directory and open `Star Map Diary.dc.html`.
It needs network access for React/Babel (unpkg) and Google Fonts.
Query params: `?safe=ios` fakes iOS insets, `?state=log|read|out` opens a preset screen.

## Where the build differs from the bundle

The bundle stays as it was delivered. These are the places the shipped app deliberately goes
its own way, so nobody "fixes" them back:

- **Touch.** A tap shows the glimpse card with "Tap to read"; tapping the card, or the same star
  again, opens the reader. A long press still opens straight away. The bundle's first-run line
  promised "Tap a star to read that night" while a tap only glimpsed, which left people stuck.
- **Reader.** Has a Delete button with an inline "Delete this night for good?" step. The footer
  is pinned to the bottom of the column so a long entry never hides Close.
- **Signed out.** Adds "Forgot password?", a reset-link screen and a "Choose a new password"
  screen, plus a Show toggle on the password field. On desktop the column is centred over the
  sky rather than anchored to the bottom.
- **Reminders.** The switch row gains a "Remind me at" picker once reminders are on.
- **Desktop log.** The deck slides right while the standing panel is open instead of sitting
  half under it.
