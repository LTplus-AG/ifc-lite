# Viewer UX hillclimb

Freeze the reference at `74a6d0598360388314273ecffa92127e56f0d2c1`. Use the 23 scenes in `scenes.mjs` in light and dark for visual comparisons. Exercise the journeys below through visible controls as well. A capture can seed a selection directly and still miss a broken click path.

| Journey | Actions | Observable success |
|---|---|---|
| First session | Open the empty viewer, dismiss onboarding, load the bundled architecture sample, then open an invalid file. | The user can find the load action, recognize when the sample is ready, understand the error and continue working. |
| Inspect and recover | Select a wall in the hierarchy, inspect properties, isolate it, then restore visibility. Repeat with two models loaded. | The highlighted object and properties identify the same wall. Visibility can be restored without reloading either model. |
| Keyboard-only work | From the viewport, open the palette, search for a command, execute it, then open and dismiss the shortcuts dialog. | The active result and focus indicator are visible. Escape dismisses the topmost surface and keyboard interaction resumes at a predictable control. |
| Analysis panels | Open lists, validation, BCF, clash and drawing in turn. Attempt the first available action and return to the model. | Each panel makes its prerequisites or results apparent. Its controls remain reachable and leaving the panel preserves the working view. |
| Narrow-screen work | On the mobile viewport, select an object, open properties, switch to settings, reach the last setting, dismiss the panel and pan the model. | Touch targets respond, the panel scrolls independently, its last control is reachable and dismissal restores viewport gestures. |
| Help and appearance | Open Learn from the empty and loaded viewer, switch theme, inspect selected and disabled controls, then return to the model. | Help is reachable in either state. Selection, disabled state and keyboard focus are distinguishable in both themes. |

## Record and prioritize

For each journey record the build, fixture, viewport, theme, input method, steps, expected and observed result, and a screenshot or short recording for visible defects. Mark each journey passed, failed or blocked with a reason. Rank repeatable findings by task impact: blocked completion or lost work first, incorrect state or costly recovery next, then avoidable friction and visual inconsistencies. Group occurrences by defect class.

## Run and stop

1. Capture the frozen baseline using the [round procedure](README.md#one-round). Exercise all six journeys and rank the observations by impact.
2. Run eight candidate rounds. Start with loading, federated inspection, keyboard commands, analysis panels, mobile properties, mobile settings, help navigation, and theme legibility respectively. A higher-impact baseline finding can change that order.
3. In each round reproduce one defect class, exercise the changed interaction, and record before/after evidence. Compare the full scene packet to the baseline and previous accepted round. Apply the documented behaviour checks and acceptance criteria. Record unsuccessful attempts and retain the previous accepted revision.
4. Batch accepted changes into a PR using the repository’s `unqueued` exemption. Record round outcomes, unresolved defects, and the final baseline comparison. Stop after round eight.
