# @ifc-lite/brand

## 0.2.0

### Minor Changes

- [#11960](https://github.com/LTplus-AG/ifc-lite/pull/11960) [`b347d2c`](https://github.com/LTplus-AG/ifc-lite/commit/b347d2c497b85e002ebade36716c63625bbd4a55) Thanks [@louistrue](https://github.com/louistrue)! - New package: the IFClite visual identity as plain files. `tokens.css` and `tokens.json` carry the `--ifl-*` design tokens for light and dark (dark follows the system unless `data-theme` pins a theme), including `--ifl-control` for control borders and `--ifl-scrim` for modal backdrops; `fonts.css` self-hosts Archivo and Fragment Mono; `mark/` holds the mark as SVG, favicon SVG, PNG renders from 16 to 1024 px and an ICO; `base.css` adds framework-free `ifl-*` component classes (buttons, fields, status chips, table, tabs, dialog, toast, title block, mark and wordmark), split across `controls.css`, `data.css` and `chrome.css`. Contrast and the token contract are tested in both themes.
