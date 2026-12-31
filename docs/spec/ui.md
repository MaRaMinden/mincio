# User interface

Part of the [mincio spec](../../SPEC.md), which has the scope, the list of all requirements and how checks work.

The screens follow a rough design: plain, light and calm, with one blue accent. The other requirements win wherever the design and a requirement differ, and nothing is meant to be pixel-exact. The design is the screenshots in `docs/design/`.

**UI-1 · Screens** (M1–M3). Each screen is built to match its screenshot roughly.

| Screen | Shows | Requirements | Screenshot |
| --- | --- | --- | --- |
| Page | Sidebar with page tree and search button, a page with headings, lists and tasks, the @-link picker, a collaborator's named cursor | PG-1 to PG-4, CO-1 | `docs/design/page.png` |
| Database | Table with saved-view tabs, sort and filter chips, "+ New row" (also under the table), the column menu with Move left and Move right, the row count | DB-2 to DB-7 | `docs/design/database.png` |
| Row page | A row opened as a page: properties at the top, including a relation, and a normal body below | DB-1, DB-3 | `docs/design/row.png` |
| Search | The Ctrl/Cmd+K box: title hits first, then text hits with a snippet | SE-1 | `docs/design/search.png` |

Opening the app without a page (`/`) shows a welcome line with the user's name and email. At phone width (up to 640 px) the sidebar is hidden. A top bar shows the name and a **Pages** button that opens the sidebar over the whole screen; Close, Escape or opening a page hides it again.

- manual: at each milestone, every screen that milestone delivers roughly matches its screenshot on the team's instance, at desktop width and at phone width.
- e2e: at phone width the sidebar is hidden until Pages opens it, and Close hides it again; at desktop width the sidebar always shows and there is no Pages button; at tablet width (768 px) the sidebar shows beside the content, not above it.
- e2e: at phone width the sidebar rows show their ··· menu without hover.

**UI-2 · Design tokens** (M0). These values live in one CSS file of variables, and every style uses the variables. Select values show as chips in the accent tint; per-option colours are not part of v1. The one exception is the inside of the drawing editor (PG-8), which keeps Excalidraw's own styles and fonts.

| Token | Value | Used for |
| --- | --- | --- |
| Font | Inter 400, 500, 600, 700, bundled with the app (SIL Open Font License), never loaded from another site; body 15 px; page title 36 px; database title 32 px; heading 22 px | All text |
| Text | `#1f2328` | Body text |
| Muted text | `#5f636a` | Labels, breadcrumbs, secondary text |
| Border | `#e5e5e3`; light `#efefed` | Lines, table cells, inputs |
| Sidebar | Background `#f2f6fc`; border `#dfe6f1`; hover `#e9effa`; open page `#e1eaf8` | Sidebar |
| Accent | `#3b6fd4`; hover `#2c57ad` | Links, primary button, active tab, app name |
| Accent tint | `#eef3fc` | Selected search hit, menu hover, @-link highlight, select chips |
| Highlight | `#fff3a3` | The typed words in search hits |
| Filter chip | Background `#f0f5fc`; border `#c9d8ee`; text `#2b4a7a` | Filter chips |
| Table header | Background `#f3f6fb`; text `#3b4a63`; border `#dde4ef` | Table header row |
| Radius | 6 px for controls; 8 px for tables, menus and dialogs | Corners |
| Spacing | Steps of 4, 8, 12, 16, 24 and 32 px | Gaps and padding |
| Layout | Sidebar 240–260 px; page text at most 720 px wide; table columns are as wide as their widest value, at most 320 px, with longer values cut off by "…"; a wide table scrolls sideways | Page layout |
| Icons | A few inline stroke SVG icons, no icon library | Menus, search, buttons |

- e2e: a database column is as wide as its widest value and stops at 320 px.
- e2e: the last column ("+ Add property") extends to the right edge of the table; a sidebar row's ··· menu is drawn above the page content.
- unit: a CI script finds no colour value outside the tokens file.
- unit: the built app contains the Inter font file and its licence, and its styles load no font from another site.
