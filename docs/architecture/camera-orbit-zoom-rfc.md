# Camera 3D Orbit & Zoom Architecture RFC (Option B: Exact ±90.0° Horizon-Locked Stop)

## 1. Problem Statement & M0 Baseline Measurements

On `main`, 3D camera orbiting and zooming exhibit eight distinct mathematical defect classes across `packages/renderer/src/camera-controls.ts`, `camera-zoom.ts`, `camera-surface-zoom.ts`, `camera-orientation.ts`, `camera-animation.ts`, `camera.ts`, and `apps/viewer/src/components/viewer/wheelZoom.ts` / `zoomSurface.ts` / `useTouchControls.ts`:

### Verified Defect Classes on `main`
- **ORBIT-1 (`POLE_THRESHOLD` vs `MIN_PHI` discontinuity):** `toSpherical` (`camera-controls.ts:140`) snaps `theta = 0` when `sin(phi) <= 0.05` (2.87°), even though `clampPhi` allows `phi` down to `MIN_PHI = 0.01` (0.57°).
- **ORBIT-2 (`nearPole` pivot yank):** `camera-controls.ts:245-246` abruptly swaps the orbit pivot from `orbitCenter` to `camera.target` when `|look.y| / |look| > 0.99` (81.89°), causing a violent mid-drag jump and pivot drift.
- **ORBIT-3 (External-pivot oblique tilt & `clampLookVertical` drift):** `orbitAroundExternalPivot` (`camera-controls.ts:362`) tilts around `normalize(offset.z, 0, -offset.x)` (the horizontal tangent of `position - pivot`) rather than the camera's `screenRight`, producing severe diagonal wobble (up to 99.99% cross-axis leakage), a 180° flip when passing above a clicked roof point, elevation refusal when `offset` hits `clampPhi` before `look` reaches zenith, and post-rotation `clampLookVertical(look)` mutating `look` without rotating `offset` (breaking pivot screen lock).
- **ORBIT-4 (Clobbering `camera.up = (0,1,0)` + `leavePole` + `MIN_PHI`):** `orbit()` resets `camera.up` to `(0,1,0)` on every call, forcing `leavePole()` to inject a `0.01 rad` (0.573°) frame-1 tilt jump even on a pure horizontal drag out of `top`/`bottom` presets, and refusing true `±90.0°` overhead/nadir views.
- **ZOOM-5 (`surfaceZoomStep` target collapse):** `surfaceZoomStep` sets `target = position + forward * depthAfter`, collapsing `|position - target|` down to `SURFACE_ZOOM_MIN_STANDOFF = 0.02 m` (2 cm). Subsequent zoom-out or empty-space zoom crawls at ~1–2 mm/notch (~128–142 notches to recover 10–20 m), and pan freezes.
- **ZOOM-6 (`zoomPerspective` 10 µm collapse):** Plain zoom-in shrinks `|position - target|` down to `MIN_PERSPECTIVE_DISTANCE = 0.00001 m` (10 µm), freezing zoom-in, requiring 283+ notches to zoom out, freezing pan, and risking permanent rejection in `isUsableDistance(distance, MIN_PERSPECTIVE_DISTANCE)`.
- **ZOOM-7 (`surfaceZoomStep` `k = 0` deadlock & near-plane `surfaceProbe` collapse):** Once `depth0 <= 0.02 m`, `surfaceZoomStep` returns `k = 0` forever (preventing deliberate push-through through a facade into building interiors), and stray near-plane depth-probe hits immediately collapse `|position - target|` to near-plane depth (`~0.015 m`).
- **ZOOM-8 (Scale-blind zoom-out):** Perspective and orthographic zoom-out apply fixed `1.05×` / `1.10×` per notch regardless of `sceneBounds` / `orbitAnchorBounds` or close-up depth, failing `<= 25`-notch recovery across small, normal, large, and georeferenced models.

### M0 Measured Baseline on `main` (Commit `4aa4e120bb`)
Measured via `packages/renderer/src/camera-orbit-zoom-invariants.test.ts` (unit + 10,000-sequence adversarial fuzz) and `tests/e2e/camera-orbit-zoom.e2e.spec.ts` (real Chromium WebGPU):

| Metric | Hard Target | `main` Unit / Fuzz | `main` Chromium Small Cabin (`R=1.74m`) | `main` Chromium AC20-FZK-Haus (`R=13.24m`) |
|---|---|---|---|---|
| Peak elevation (centered / roof pivot) | `>= 89.999°` (exact `+90°`) | `89.427°` / `77.545°` | `89.427°` | `89.427°` |
| Max angular step ratio | `<= 1.05×` | `4.49×` | `2.91×` | `2.03×` |
| Max cross-axis screen leakage | `< 1.0%` | `99.99%` | `94.84%` | `87.82%` |
| Max pivot screen drift | `<= 0.5 px` | `442.82 px` (inertia: `288.17 px`) | `52.06 px` | `28.17 px` |
| Plan-spin elevation drift at `+90°` | `< 0.001°` | `0.573°` | `0.573°` | `0.573°` |
| Top preset frame-1 horiz elev drift | `< 0.001°` | `0.573°` (`1.41×` jump) | `0.573°` | `0.573°` |
| Facade push-through on continued scroll-in | pushes through with healthy target | locked dead at `z = 10.02` (`false`) | `false` (`minDist = 0.02 m`) | collapsed to `0.02 m` |
| Near-plane probe hit distance | healthy (`>= d_floor`) | collapsed to `0.015 m` | — | — |
| Zoom-out recovery (`<= 25` notches to `>= 0.5R`) | `<= 25` notches | 128 notches (wall) / 283+ (empty) | **FAIL** (`0.068 m` after 25) | **FAIL** (`0.068 m` after 25, `9mm` scale) |
| 10,000-sequence adversarial fuzz | `0 / 10,000` failures | **3,778 / 10,000 FAILED** | — | — |

---

## 2. Rigid-Frame Orbit Math — Option B (Exact ±90.0° Horizon-Locked Stop)

### 2.1 Continuous Orthonormal Camera Basis
The renderer's single source of truth for the camera basis is `viewBasis(E, T, U)` in `packages/renderer/src/math.ts`:
- Eye $E$, target $T$, up hint $U$.
- $z = \text{normalize}(E - T)$, forward $F = -z$, screen-right $R = \text{normalize}(U \times z)$, screen-up $U_s = z \times R = R \times F$.
- Denote the $3 \times 3$ right-handed orthonormal camera frame matrix by $B = [R,\; U_s,\; -F] \in SO(3)$ ($\det B = +1$).

For any horizon-locked zero-roll orientation ($R \cdot Y = 0$, $U_s \cdot Y \ge 0$) with azimuth $\psi \in [0, 2\pi)$ and elevation $\theta \in [-\frac{\pi}{2}, +\frac{\pi}{2}]$, letting $H(\psi) = (\sin\psi, 0, \cos\psi)$ and world vertical $Y = (0, 1, 0)$:
$$R(\psi) = (\cos\psi,\; 0,\; -\sin\psi) = Y \times H(\psi)$$
$$F(\psi, \theta) = -\cos\theta \, H(\psi) - \sin\theta \, Y$$
$$U_s(\psi, \theta) = -\sin\theta \, H(\psi) + \cos\theta \, Y$$

Properties:
- Smooth, analytic, and non-singular on the **entire closed interval** $\theta \in [-\frac{\pi}{2}, +\frac{\pi}{2}]$, including exact zenith ($\theta = +\frac{\pi}{2}$, $F = (0,-1,0)$, $U_s = (-\sin\psi, 0, -\cos\psi)$) and exact nadir ($\theta = -\frac{\pi}{2}$, $F = (0,+1,0)$, $U_s = (\sin\psi, 0, \cos\psi)$).
- Exact agreement with `presetViewTarget('top')`, `presetViewTarget('bottom')`, `setRotation(az, ±90)`, and `CameraOrientation.getRotation()`.
- $U_s \cdot Y = \cos\theta \ge 0$ everywhere: the camera never flips upside down.
- `camera.up` stores $U_s$ continuously after every orbit step rather than clobbering `camera.up` to `(0, 1, 0)`.

### 2.2 Unified Single-Path Rigid Orbit Step (`CameraControls.orbit`)
Both centered orbit (`orbitCenter === null`, pivot $P = T$) and external-pivot orbit (`orbitCenter !== null`, pivot $P = \text{orbitCenter}$) execute ONE unified rigid-body construction around pivot $P$:

1. **Input & pose validation (preserving `#2441`, `#2473`, `#2934`):**
   - Reject (`return false`, zero state mutation to pose, preset tracking, inertia, or zoom detent) if `!areFiniteNumbers(deltaX, deltaY)` or `interactionMode === 'pan' || interactionMode === 'none'`.
   - Compute $o_0 = E_0 - P$ and $l_0 = T_0 - E_0$ with $d_p = \|o_0\|$ and $d_l = \|l_0\|$.
   - Reject (`return false`) if `!isUsableDistance(d_p, 1e-6)` or `!isUsableDistance(d_l, 0)`. (Zero-look `d_l === 0` with external $P \neq E_0$ is allowed per `camera-malformed-pose-navigation.test.ts:292`: `E` orbits around `P` and `T = E` rides along; `viewBasis` supplies a deterministic finite fallback frame.)
   - Extract the initial orthonormal basis $B_0 = [R_0,\; U_0,\; -F_0]$ from `viewBasis(E_0, T_0, U_0)` and record the eye's camera-space offset from pivot:
     $$c_0 = B_0^\top (E_0 - P) = \bigl((E_0 - P)\cdot R_0,\; (E_0 - P)\cdot U_0,\; -(E_0 - P)\cdot F_0\bigr).$$

2. **Yaw around world vertical $Y = (0, 1, 0)$:**
   - $\Delta\psi = -\text{deltaX} \cdot \text{ORBIT\_SENSITIVITY}$.
   - Apply $Q_{\text{yaw}} = \text{Rot}(Y, \Delta\psi)$ identically to $R_0, U_0, F_0$:
     $$R_1 = Q_{\text{yaw}} R_0, \qquad U_1 = Q_{\text{yaw}} U_0, \qquad F_1 = Q_{\text{yaw}} F_0.$$
   - At exact $\theta = \pm\frac{\pi}{2}$, $Q_{\text{yaw}}$ keeps $F_1 = (0, \mp 1, 0)$ invariant while rotating $R_1$ and $U_1$ smoothly in the horizontal XZ plane (exact plan-spin with zero elevation drift).
   - When `deltaY === 0`, pitch is skipped ($\Delta\theta = 0$, $B_2 = B_1$ after orthonormal cleanup), guaranteeing `0.000°` frame-1 tilt jump for `top`/`bottom` presets and skewed-up BCF viewpoints (`ortho-fidelity.ts`).

3. **Horizon-locked pitch around camera `screenRight` $R_1$:**
   - Requested pitch $\Delta\theta_{\text{req}} = +\text{deltaY} \cdot \text{ORBIT\_SENSITIVITY}$ (positive `deltaY` = drag down = raise look elevation toward `+Y` zenith).
   - Let $\rho = \operatorname{hypot}(F_{1,y},\; U_{1,y}) = \sqrt{1 - R_{1,y}^2}$.
   - **Case A — Zero-roll / horizon-locked poses ($|R_{1,y}| \le 10^{-6}$, $\rho = 1$, $U_{1,y} \ge -10^{-9}$):**
     - Exact elevation $\theta_1 = \operatorname{atan2}(-F_{1,y},\; \max(0, U_{1,y})) \in [-\frac{\pi}{2}, +\frac{\pi}{2}]$ (full 53-bit f64 precision up to exact $\pm\frac{\pi}{2}$).
     - Clamp $\theta_2 = \operatorname{clamp}(\theta_1 + \Delta\theta_{\text{req}},\; -\frac{\pi}{2},\; +\frac{\pi}{2})$, $\Delta\theta = \theta_2 - \theta_1$.
     - Track `pitchClamped = (Math.abs(deltaThetaReq) > 1e-12 && Math.abs(deltaTheta) < Math.abs(deltaThetaReq) - 1e-12)` so `CameraAnimator` sheds outward vertical inertia when hitting the stop.
   - **Case B — Rolled upright BCF viewpoints ($|R_{1,y}| > 10^{-6}$, $\rho > 10^{-6}$, $U_{1,y} \ge 0$):**
     - Preserve incoming roll without frame-1 snap: $\theta_1 = \operatorname{atan2}(-F_{1,y},\; U_{1,y}) \in [-\frac{\pi}{2}, +\frac{\pi}{2}]$, $\theta_2 = \operatorname{clamp}(\theta_1 + \Delta\theta_{\text{req}},\; -\frac{\pi}{2},\; +\frac{\pi}{2})$, $\Delta\theta = \theta_2 - \theta_1$.
     - Stops cleanly at the upright extremum $U_{2,y} = 0$ (elevation $\pm(90° - \arcsin|R_{1,y}|)$) while keeping $U_{2,y} \ge 0$.
   - **Case C — Pure 90° side-roll ($\rho \le 10^{-6}$, $R_1 \approx \pm Y$):**
     - `atan2(0, 0)` is never evaluated; allow bounded $\Delta\theta = \operatorname{clamp}(\Delta\theta_{\text{req}}, -\frac{\pi}{2}, +\frac{\pi}{2})$ around $R_1$.
   - **Case D — Externally authored inverted BCF viewpoint ($U_{1,y} < -10^{-9}$, $\rho > 10^{-6}$):**
     - Never snap 180° on frame 1.
     - If $|F_{1,y}| < 10^{-12}$ (exact upside-down horizon $(F_y, U_y) = (0, -1)$): apply $\Delta\theta = \operatorname{clamp}(\Delta\theta_{\text{req}}, -\frac{\pi}{2}, +\frac{\pi}{2})$ directly so the user's own nonzero drag sign chooses escape direction (never signed zero).
     - Otherwise ($\theta_1 = \operatorname{atan2}(-F_{1,y}, U_{1,y})$): if $\theta_1 > \frac{\pi}{2}$, permit only $\Delta\theta_{\text{req}} < 0$ (clamping at $-\frac{\pi}{2}$); if $\theta_1 < -\frac{\pi}{2}$, permit only $\Delta\theta_{\text{req}} > 0$ (clamping at $+\frac{\pi}{2}$).
   - Apply $Q_{\text{pitch}} = \text{Rot}(R_1, -\Delta\theta)$ to $U_1, F_1$:
     $$F_{\text{raw}} = F_1 \cos\Delta\theta - U_1 \sin\Delta\theta, \qquad U_{\text{raw}} = U_1 \cos\Delta\theta + F_1 \sin\Delta\theta.$$

4. **Final Orthonormal Frame $B_2 = [R_2,\; U_2,\; -F_2]$ & Exact Rigid Eye/Target Reconstruction:**
   - **Zero-roll regime ($|R_{1,y}| \le 10^{-6}$ and $U_{1,y} \ge -10^{-9}$):**
     - Re-level $R_2 = \text{normalize}(R_{1,x}, 0, R_{1,z})$ (eliminating `1e-16` accumulated roll drift over thousands of steps).
     - If exact pole stop ($|\theta_2| \ge \frac{\pi}{2} - 10^{-12}$):
       - Let $s = \text{sign}(\theta_2) \in \{+1, -1\}$.
       - $F_2 = (0,\; -s,\; 0)$ (exact vertical view axis $\Rightarrow 0.000\text{ px}$ orthographic plan smear `#9501`).
       - $U_2 = s \cdot (Y \times R_2) = (s R_{2,z},\; 0,\; -s R_{2,x})$ (exact unit horizontal vector orthogonal to both $R_2$ and $F_2$, with $U_{2,y} \equiv 0$, never `-1e-17`).
     - Else:
       - $F_2 = \text{normalize}(F_{\text{raw}})$ and $U_2 = \text{normalize}(R_2 \times F_2)$, guaranteeing $|R_2 \cdot U_2| < 10^{-15}$, $|R_2 \cdot F_2| < 10^{-15}$, $|U_2 \cdot F_2| < 10^{-15}$, and $U_{2,y} \ge 0$.
   - **Rolled/inverted regime:**
     - $R_2 = \text{normalize}(R_1)$, $F_2 = \text{normalize}(F_{\text{raw}} - (F_{\text{raw}} \cdot R_2) R_2)$, $U_2 = \text{normalize}(R_2 \times F_2)$.
   - **Exact rigid reconstruction from the FINAL frame $B_2$:**
     $$E_2 = P + B_2 c_0 = P + c_{0,x} R_2 + c_{0,y} U_2 - c_{0,z} F_2$$
     $$T_2 = \begin{cases} T_0 & \text{if } \text{orbitCenter} === \text{null} \\ E_2 + d_l F_2 & \text{if } \text{orbitCenter} \neq \text{null.} \end{cases}$$
   - **Exact pivot invariance proof:** Because $E_2$ is reconstructed directly from the **final** orthonormal matrix $B_2$ (after pole snapping and re-orthonormalization!),
     $$B_2^\top (P - E_2) = -B_2^\top B_2 c_0 = -c_0 = B_0^\top (P - E_0)$$
     holds to `< 1e-14 * d_p` unconditionally! In rendered screen coordinates over any well-conditioned viewing domain (pivot strictly in front of near plane $D = (P - E) \cdot F > \text{near}$, ordinary lens shift, non-extreme f32 depth ratio), pivot screen projection drift is bounded by f32 matrix precision ($\ll 0.5\text{ px}$).
   - Write `camera.position = E_2`, `camera.target = T_2`, `camera.up = U_2`, call `updateMatrices()`, and return `true`.

5. **Companion Updates:**
   - `CameraOrientation.getRotation()`: compute `elevation = Math.atan2(dir.y, Math.hypot(dir.x, dir.z)) * 180 / Math.PI` for full f64 precision near `±90.0°`. For azimuth, keep the smooth `POLE_BLEND` combination of `dir` and `-side * viewBasis.up`, adding a cancellation fallback (`if Math.hypot(hx, hz) < 1e-9` fall back to `dir` when `horizontal > 1e-9`, else `-side * screenUp`) so an externally authored inverted BCF pose never hits `atan2(0, 0)`.
   - `CameraOrientation.setRotation(azimuth, elevation)`: remove the `MIN_PHI` dead zone, clamping `elevation` to exact `[-90, +90]`. At `|elevation| >= 90`: exact pole + horizontal `up`; at `89.999 <= |elevation| < 90`: store orthonormal `screenUp`; at `|elevation| < 89.999`: keep `{ x: 0, y: 1, z: 0 }`.
   - `CameraAnimator.update()`:
     - When `controls.consumePitchClamped()` is true after an inertia orbit tick, zero `velocity.orbit.y` so blocked outward vertical momentum is shed cleanly while horizontal plan-spin inertia coasts smoothly.
     - In `animateToWithUp`: when interpolating between two valid frames whose linear `position`/`target` or `up` midpoint would degenerate (antiparallel `up` with `dot < -0.999`, or `back -> top` / `top -> bottom` where interpolated `up || look` or `E === T`), interpolate the camera frame rotation smoothly via shortest-arc quaternion / slerp on the orthonormal basis and interpolate target + positive distance `(d0 -> d1)` so intermediate frames never pass through a degenerate basis or `E === T`, while writing exact `animationEndPos`, `animationEndTarget`, `animationEndUp` on completion (`#8814` BCF roundtrip exact!).
   - `CameraControls.pan()`: keep the existing drag-sign convention (`offset = s * (-dx * screenRight + dy * screenUp)`) and `#2441` malformed-plan fallback unchanged; since `camera.up` now smoothly tracks orthonormal `screenUp` all the way to `±90.0°`, both branches of `pan()` agree continuously through exact zenith/nadir.

---

## 3. Scale-Aware Zoom, Healthy Target Depth, Surface Push-Through, and Fast Recovery Math

### 3.1 Scale Reference & Healthy Target Depth Floor
From `CameraInternalState`:
$$R_{\text{scene}} = \begin{cases} \frac{1}{2} \| b_{\max} - b_{\min} \| & \text{if } b = (\text{orbitAnchorBounds} ?? \text{sceneBounds}) \text{ is usable and } > 0 \\ \text{null} & \text{otherwise.} \end{cases}$$
$$R_{\text{eff}} = R_{\text{scene}} ?? 1.0.$$

Using `orbitAnchorBounds ?? sceneBounds` ensures outlier models (`#1394`) use the compact cluster radius, and `max - min` is translation-invariant so georeferenced models (`#7493`) behave identically to local models.

Define the **healthy minimum target depth**:
$$d_{\text{floor}}(R_{\text{scene}}) = \begin{cases} \operatorname{clamp}(0.02 \cdot R_{\text{scene}},\; 0.01,\; 0.5) & R_{\text{scene}} \neq \text{null} \\ 0.05 & R_{\text{scene}} = \text{null.} \end{cases}$$

In perspective projection, `lookAt(E, E + F * d, U)` is independent of $d > 0$, and adaptive `near = max(0.01, d * 0.001)` stays at `0.01 m` for all $d \le 10\text{ m}$. Keeping $d = \|T - E\| \ge d_{\text{floor}}$ prevents near-plane clipping while remaining $\ge 1000\times$ above `MIN_PERSPECTIVE_DISTANCE = 1e-5` (eliminating `isUsableDistance` deadlock forever).

### 3.2 Perspective Plain Zoom (`zoomPerspective`)
Let $\Delta u = \min(|\text{delta}| \cdot \text{ZOOM\_SENSITIVITY},\; \text{MAX\_ZOOM\_DELTA}) \in (0, 0.1]$ (`100 px` nominal notch $\Rightarrow \Delta u = 0.1$).

1. **Fast Zoom (`fastZoom === true`, Shift / Cesium):**
   Pure dolly by `sign * distance * Δu`, preserving `distance` unchanged.

2. **Normal Zoom-IN (`delta < 0`, `!fastZoom`):**
   - $d_{\text{eff}} = \max(d, d_{\text{floor}})$, $\text{step} = d_{\text{eff}} \cdot \Delta u$.
   - $d_{\text{new}} = \max(d_{\text{floor}},\; d - 0.5 \cdot \text{step})$.
   - $\text{dolly} = \text{step} - (d - d_{\text{new}})$, eye forward travel $\Delta e_{\text{fwd}} = \text{step} = d_{\text{eff}} \cdot \Delta u$.
   - Above $d_{\text{floor}}$: mathematically equivalent to half-dolly + half-distance-reduction. At $d_{\text{floor}}$: transitions continuously to pure forward dolly at $d_{\text{floor}} \cdot \Delta u$ per notch — never freezes, never collapses to 10 µm.

3. **Normal Zoom-OUT (`delta > 0`, `!fastZoom`) — Scale-Aware Fast Recovery:**
   - Ratio $r = d / R_{\text{eff}}$, smooth $C^1$ blend:
     $$t = \operatorname{clamp}\!\left(\frac{0.75 - r}{0.75 - 0.25},\; 0,\; 1\right), \qquad w = t^2(3 - 2t) \in [0, 1].$$
   - Normal & far viewing ($w = 0$, i.e. $d \ge 0.75 R_{\text{eff}}$, covering every post-fit Home view and `#9507` `wheel-zoom-easing`):
     $$\text{distGrow} = 0.5 \, d \, \Delta u, \qquad \text{targetBack} = 0.5 \, d \, \Delta u, \qquad \text{eyeBack} = d \, \Delta u.$$
   - Close-up recovery ($w > 0$, i.e. $d < 0.75 R_{\text{eff}}$):
     $$\text{distGrow}_{\text{close}} = d \cdot \left(e^{3.2 \, \Delta u} - 1\right) + 0.004 \cdot R_{\text{eff}} \cdot \frac{\Delta u}{0.1}$$
     $$\text{distGrow} = (1 - w)(0.5 \, d \, \Delta u) + w \, \text{distGrow}_{\text{close}}, \qquad \text{targetBack} = (1 - w)(0.5 \, d \, \Delta u)$$
     $$\text{eyeBack} = \text{targetBack} + \text{distGrow}, \qquad d_{\text{new}} = d + \text{distGrow}, \qquad \Delta e_{\text{fwd}} = -\text{eyeBack}.$$
   - **Exact recovery contract** (for delivered nominal zoom-out input $\Delta u = 0.1$/notch on accepted non-degenerate poses with `#7493` RTE envelope headroom):
     - From any $d_0 \to 0^+$, $d_n$ exceeds $0.25 R_{\text{eff}}$ by notch **11** and reaches $d_n \ge 0.50 R_{\text{eff}}$ by notch **13** (and **8, 9, 12, 13, 7** notches from $d_{\text{floor}}$ for $R = 0.25, 15, 150, 2000\text{ m}$ and null-bounds fallback $1.0\text{ m}$ respectively — strictly $\le 25$ notches!).
     - Axial eye pullback satisfies $-(E_n - E_0) \cdot F_0 \ge d_n - d_0$ on every step, so from any close-up $d_0 \le 0.1 R_{\text{eff}}$, actual axial backward travel is $\ge 0.4 R_{\text{eff}}$.
   - **Exact perspective cursor anchoring (`shiftTargetTowardsMouse`):**
     Given active lens shift $(s_x, s_y)$ (`#8688`), CSS-px NDC $(x, y)$ (`#5383`), and valid finite orthonormal screen axes $(R, U_s)$ derived from `state.camera.up` (preserving `#2441`/`#2479` centred degradation when `up` is unusable or overflows):
     $$\Delta T_\perp = \Delta e_{\text{fwd}} \cdot \tan(\text{fov}/2) \cdot \bigl((x - s_x) \cdot \text{aspect} \cdot R + (y - s_y) \cdot U_s\bigr).$$
     Validate finiteness of $\Delta T_\perp$ before applying; `acceptZoomStep` commits eye, target, pivot, and orthoSize atomically under `#7493`.

### 3.3 Orthographic Zoom (`zoomOrthographic`)
- Zoom-IN (`delta < 0`): unchanged (`usableOrthoSize(orthoSize * zoomFactor)`).
- Zoom-OUT (`delta > 0`): apply the **same** $R_{\text{eff}} = R_{\text{scene}} ?? 1.0$ close-up blend when `orthoSize < 0.75 * R_eff`:
  - `growNormal = orthoSize * Δu`
  - `growClose = orthoSize * (exp(3.2 * Δu) - 1) + 0.004 * R_eff * (Δu / 0.1)`
  - `nextOrthoSize = usableOrthoSize(orthoSize + (1 - w) * growNormal + w * growClose)`.
  - Above `0.75 * R_eff` (e.g., `orthoSize = 100` in `camera-zoom-envelope.test.ts`): `w = 0`, exact `orthoSize * zoomFactor`.
  - Cursor anchoring uses `effectiveFactor = nextOrthoSize / state.orthoSize` (no lens shift in ortho), and orthographic recovery is measured by visible half-height `orthoSize >= 0.5 * R_eff` (recovered from `MIN_ORTHO_SIZE = 0.01 m` in $\le 14$ delivered nominal notches for every scale including `sceneBounds === null`).

### 3.4 Conserved-Budget Surface Approach, Near-Plane Protection, and Deliberate Push-Through
Let $u = \Delta u = \min(|\text{delta}| \cdot \text{ZOOM\_SENSITIVITY},\; \text{MAX\_ZOOM\_DELTA}) \in (0, 0.1]$ be the delivered zoom-in budget, with exponential approach constant $k_{\text{app}} = -\ln(0.9) / 0.1 \approx 1.053605156578263$ (so one full 100px notch gives exact $e^{-k_{\text{app}} \cdot 0.1} = 0.90$, completely invariant to frame-slicing by `wheel-zoom-smoother`!).

1. **Scale-aware standoff:**
   $$s = d_{\text{standoff}}(R_{\text{scene}}) = R_{\text{scene}} \neq \text{null} ? \operatorname{clamp}(0.004 \cdot R_{\text{scene}},\; 0.02,\; 0.25) : 0.02.$$

2. **Near-plane stray probe protection (Bug 7b):**
   If `depth0 <= Math.max(camera.near * 1.1, 0.011)` while NOT already engaged in a standoff detent (`pushPressure === 0` and `pushThroughGrace === 0`), reject the near-plane sample (return `false` from `zoomTowardSurface`) so zoom proceeds smoothly via `zoomPerspective` with healthy `d_floor` (never collapsing `target` onto the near plane and never stalling).

3. **Post-traversal wall-thickness grace (`pushThroughGrace > 0`):**
   After a deliberate push-through breaks the detent on an outer facade face, a double-sided IFC wall (typically 0.15–0.45 m thick) presents an inner exit face immediately ahead.
   - Arm `pushThroughGrace = clamp(0.03 * R_eff, 0.45, 0.90)` (metres of forward travel).
   - While `pushThroughGrace > 0` and the user continues scrolling IN along the same gesture:
     - If `depth0 <= pushThroughGrace + s`: advance cleanly through the exit face along the validated ray direction (clamped to `forward` when `depth0 / dist < 0.25`), subtract the forward distance moved from `pushThroughGrace`, and keep `target = E_new + forward * d_floor`.
     - If `depth0 > pushThroughGrace + s` (the picker now sees a far interior wall across the room!): clear `pushThroughGrace = 0` and resume normal precision approach toward the interior wall!

4. **Conserved-budget approach & tactile detent (`PUSH_THROUGH_BUDGET = 0.35`):**
   - Given `depth0 = dot(P - E, forward) > 0`, `dist = |P - E| > 0`:
   - If `depth0 > s + 1e-6`:
     - Exact budget to reach standoff: $u_{\text{contact}} = \ln(\text{depth}_0 / s) / k_{\text{app}}$.
     - If $u \le u_{\text{contact}}$:
       - $k = 1 - e^{-k_{\text{app}} u}$, $E_{\text{new}} = E + k (P - E)$ (exact cursor ray translation $\Rightarrow 0.00\text{ px}$ drift!), $\text{depthAfter} = \text{depth}_0 (1 - k)$, $T_{\text{new}} = E_{\text{new}} + F \cdot \max(\text{depthAfter}, d_{\text{floor}})$.
       - Reset `pushPressure = 0`, `detentAnchor = null`.
     - Else ($u > u_{\text{contact}}$):
       - Move $E$ directly to exact standoff ($k = 1 - s / \text{depth}_0$), and carry leftover $u_{\text{rem}} = u - u_{\text{contact}}$ into the detent below!
   - At standoff (`depth0 <= s + 1e-6` or leftover $u_{\text{rem}} > 0$):
     - Bind detent to surface identity: if `detentAnchor` is set and `|P - detentAnchor| > max(s * 3, 0.15)`, reset `pushPressure = 0`. Update `detentAnchor = { ...P }`.
     - `nextPressure = pushPressure + u_rem`.
     - If `nextPressure < PUSH_THROUGH_BUDGET` (`0.35`, absorbing 3 full 100px notches = `0.30` or 6 toolbar `-50` clicks = `0.30` cleanly without IEEE-754 ambiguity!):
       - Hold $E$ at standoff with healthy $T = E + F \cdot \max(\text{depthAtStandoff}, d_{\text{floor}})$, commit `pushPressure = nextPressure` only if `canAdmitZoomPose` accepts.
     - Else (**DELIBERATE PUSH-THROUGH!**):
       - Traverse direction: `rayDir = (depth0 / dist >= 0.25) ? (P - E) / dist : F` (moving along the validated hit ray guarantees crossing oblique wall planes where $n \cdot F$ may be near 0, while falling back to `F` for extreme grazing hits prevents sideways leaps!).
       - Step distance along `rayDir`:
         $$\text{pushDist} = \max\!\left(\frac{\text{depth}_0 + 1.5 s}{\max(\text{rayDir} \cdot F,\; 0.25)},\; d_{\text{floor}} \cdot u\right)$$
         so $P$'s signed depth becomes $\le -1.5 s < 0$ (strictly behind the eye!) and for non-grazing hits the eye cleanly crosses the surface plane through $P$.
       - $E_{\text{new}} = E + \text{rayDir} \cdot \text{pushDist}$, $T_{\text{new}} = E_{\text{new}} + F \cdot d_{\text{floor}}$.
       - Only if `canAdmitZoomPose` accepts: commit pose, reset `pushPressure = 0`, `detentAnchor = null`, and arm `pushThroughGrace = clamp(0.03 * R_eff, 0.45, 0.90)`!
   - Reset `pushPressure = 0`, `pushThroughGrace = 0`, `detentAnchor = null` on ANY other camera move (`orbit`, `pan`, zoom-out, fast-zoom, `setPosition`, `setTarget`, `setUp`, `setRotation`, `setPresetView`, `fitToBounds`, `snapToFitPolicy`, `reset`).

5. **Viewer Surface Cache Invalidation (`wheelZoom.ts`, `zoomSurface.ts`, `useTouchControls.ts`):**
   - Extend `cameraPoseKey(c)` to include `c.getUp?.()` when present (backward compatible with minimal test mocks).
   - Add `isPointInFrontOfCamera(camera, point)`: checks `dot(point - eye, forward) > 0`.
   - In `wheelZoom.ts` (`gestureSurface`), `zoomSurface.ts` (`createCentreSurfaceZoom`), and `useTouchControls.ts` (pinch): if a cached `point` is no longer strictly in front of the camera (traversal occurred!), invalidate the cached gesture immediately and re-pick the interior surface ahead (and for live depth probes, reject stale pre-traversal cached points via `surfaceProbe.peek` projection check, which already returns `null` for behind-camera points!).

---

## 4. Explicit Audit of Existing Tests Pinning Buggy Behavior

All safety invariants (`#2441`, `#2473`, `#2479`, `#2934`, `#5383`, `#5393`, `#5924`, `#7493`, `#8688`, `#8769`, `#8814`, `#9501`, `#9507`, `#2683`) remain **100% intact**. Because `PUSH_THROUGH_BUDGET = 0.35` with exact $k_{\text{app}} = -\ln(0.9)/0.1$ yields $u_{\text{contact}}(8\text{ m} \to 0.02\text{ m}) = 5.6866$, `60` notches ($u = 6.0$) leaves $0.3134 < 0.35$ — so `wheelZoom.test.ts:365` (`#5393`), `zoomSurface.centreZoom.test.ts:62` (`#5924`, 120 clicks of `-50`), and `zoomSurface.depthProbe.test.ts:91` (`#8769`, 80 notches from 2 km) all remain green unchanged!

Exactly **four** existing unit test files explicitly pinned the old buggy behavior and will be updated alongside the implementation:

1. `packages/renderer/src/camera-controls.test.ts`:
   - Line 207 (`look direction never becomes vertical`): pinned `angle > 0.005` under the old `up=(0,1,0)` clobber. Update to assert exact `±90.0°` is allowed while `viewMatrix` remains finite, orthonormal (`|dot(right,up)| < 1e-6`), and upright (`screenUp.y >= -1e-6`).
   - Line 244 (`orbit clamp keeps phi inside [MIN_PHI, MAX_PHI]`): pinned the `0.01 rad` polar refusal gap. Update to assert exact `[0, π]` horizon-locked stop.
   - Line 267 (`allows zooming in beyond the old hard floor`): pinned Bug 6 (`distance < 0.001` down to `1e-5 m`). Update to assert continuous forward travel without freezing while maintaining healthy `distance >= d_floor` and `<= 25`-notch zoom-out recovery.
   - Lines 344 & 368 (`camera.up stays world Y after orbit`, `stops at MAX_PHI`): pinned Bug 4. Update to assert horizon-locked orthonormal `camera.up` (`right.y === 0`, `up.y >= 0`) and exact `±90°` stop.
2. `packages/renderer/src/camera-preset-orbit.test.ts`:
   - Lines 64–97 (`top`/`bottom` preset first horizontal orbit steps to `MIN_PHI`/`MAX_PHI`; off-axis click pivot ignored via `nearPole` yank): pinned Bug 2 & Bug 4. Update to assert `top`/`bottom` preset first horizontal orbit stays at exact `phi === 0` / `phi === π` (zero `0.01 rad` jump) and off-center pivot tilts smoothly around `screenRight` with `<= 0.5 px` pivot drift.
3. `packages/renderer/src/camera-absolute-rotation.test.ts`:
   - Line 140 (`clamps an elevation short of the pole to the orbit margin`): pinned `setRotation(0, 89.9)` clamping to `89.427°`. Update to assert exact `±89.9°` and `±95°` clamping to exact `±90°`.
4. `packages/renderer/src/camera-surface-zoom.test.ts`:
   - Line 61 (`target.z >= WALL_Z - 1e-6`): pinned Bug 5 (target collapse to `0.02 m`). Update to assert eye approaches cleanly to standoff while target keeps healthy forward depth `>= d_floor`.
   - Line 78 (`400 notches settles at 0.02 m, never passing it`): pinned Bug 7 (`k = 0` permanent deadlock). Update to assert tactile hold at standoff during approach followed by deliberate push-through on continued scroll-in with healthy forward target depth.

---

## 5. Module Size & API Surface Plan
- Extract pure rigid-frame orbit math into `packages/renderer/src/camera-orbit-frame.ts` (and keep `camera-controls.ts`, `camera-zoom.ts`, `camera-surface-zoom.ts`, `camera-orientation.ts`, `camera-animation.ts`, and `camera.ts` well under the 400-line house budget; note `camera.ts` is already allowlisted and will not grow past its budget).
- Preserve the published `@ifc-lite/renderer` API surface (`scripts/api-surface.json` unchanged).
- Keep the entire PR clean and well under 1,500 changed lines on branch `delusion/camera-orbit-zoom-perfect`.
