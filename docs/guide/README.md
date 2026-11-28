# User guide and macOS setup (English and Bulgarian)

| Document               | Source          | PDF                               | Screenshots  |
| ---------------------- | --------------- | --------------------------------- | ------------ |
| User guide, English    | `guide.en.html` | `Sentry-guide-windows-x64-en.pdf` | `img/en/`    |
| User guide, Bulgarian  | `guide.bg.html` | `Sentry-guide-windows-x64-bg.pdf` | `img/`       |
| macOS setup, English   | `macos.en.html` | `Sentry-guide-macos-arm64-en.pdf` | `img/macos/` |
| macOS setup, Bulgarian | `macos.bg.html` | `Sentry-guide-macos-arm64-bg.pdf` | `img/macos/` |

```
node docs/guide/build.mjs            # every PDF
node docs/guide/build.mjs en         # one of them: en, bg, macos-en or macos-bg
```

The build prints the pages with headless Chrome or Edge (set `CHROME` to use another browser).

- `guide.css` — the print layout (A4, page numbers, notes, tables). `guide.en.css` only changes the English
  guide's page footer; the macOS pages set their footer inline.
- `annotate.js` — places the numbered markers and arrows on screenshots. A marker is
  `<i class="pin" data-x data-y data-dx data-dy>`: `x`/`y` is the point in % of the screenshot,
  `dx`/`dy` moves the badge away from it in mm. `data-crop="x,y,w,h"` (in %) shows part of a
  screenshot; give its height/width as `data-ratio`.
- The guide's screenshots were taken at 2× from the Windows app with the demo project `online-shop` and paid
  OpenCode runs (Fast, Full and a Re-test), once with the app in each language.
- The macOS screenshots are the setup wizard's own page (`scripts/distribution/macos-wizard/wizard.html` on the
  macOS branch) rendered at its window size, 760 × 760, at 2×. The wizard is English only.
