# User guides for Windows and macOS (English and Bulgarian)

| Document                 | Source          | PDF                               |
| ------------------------ | --------------- | --------------------------------- |
| Windows guide, English   | `guide.en.html` | `Sentry-guide-windows-x64-en.pdf` |
| Windows guide, Bulgarian | `guide.bg.html` | `Sentry-guide-windows-x64-bg.pdf` |
| macOS guide, English     | `macos.en.html` | `Sentry-guide-macos-arm64-en.pdf` |
| macOS guide, Bulgarian   | `macos.bg.html` | `Sentry-guide-macos-arm64-bg.pdf` |

The macOS guides are generated: `make-macos.mjs` takes the Windows guide of the same language and replaces only
its Windows parts (cover, chapter 2 on installing, the runtime part of chapter 10, chapter 11 and a few single
lines). The Mac installation and removal text comes from `macos-setup.en.html` and `macos-setup.bg.html`. After
changing a Windows guide or a `macos-setup` page, run:

```
node docs/guide/make-macos.mjs       # writes macos.en.html and macos.bg.html
node docs/guide/build.mjs            # every PDF
node docs/guide/build.mjs en         # one of them: en, bg, macos-en or macos-bg
```

The build prints the pages with headless Chrome or Edge (set `CHROME` to use another browser).

- `guide.css` — the print layout (A4, page numbers, notes, tables). `guide.en.css` only changes the English
  Windows guide's page footer; the macOS guides set their footer inline.
- `annotate.js` — places the numbered markers and arrows on screenshots. A marker is
  `<i class="pin" data-x data-y data-dx data-dy>`: `x`/`y` is the point in % of the screenshot,
  `dx`/`dy` moves the badge away from it in mm. `data-crop="x,y,w,h"` (in %) shows part of a
  screenshot; give its height/width as `data-ratio`.
- `img/en/` (English) and `img/` (Bulgarian): the app's screenshots, taken at 2× from the Windows app with the
  demo project `online-shop` and paid OpenCode runs (Fast, Full and a Re-test). Both the Windows and the macOS
  guides use them; the macOS guides say so.
- `img/macos/`: the macOS setup wizard's own page (`scripts/distribution/macos-wizard/wizard.html` on the macOS
  branch) rendered at its window size, 760 × 760, at 2×. The wizard is English only.
