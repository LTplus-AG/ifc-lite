---
"@ifc-lite/viewer": minor
---

The viewer takes on the IFClite visual system from `@ifc-lite/brand`: paper and ink neutrals with a true dark theme, self-hosted Archivo and Fragment Mono, square corners without shadows, solid ink as the primary action and a 2 px ink focus ring. Status roles in the chrome read as ink (fill and words) rather than red, amber or green. The IFClite mark and wordmark sit at the start of the ribbon and on the start screen, and the favicon, touch icon and manifest icons are the package's renders.

One theme setting in the brand's shape: System, Light or Dark, stored under `ifclite-theme` (the key every IFClite site uses; storage is per origin) and chosen from the header's theme menu or Settings → General. The previous `ifc-lite-theme` value is migrated once. The hidden colorful theme is retired (a stored colorful choice opens in light), and the `preferences.theme` operation takes `system`, `light` or `dark`.
