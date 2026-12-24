# Animated Goku avatar beside the 90-day plan calendar

## Context
The dashboard's 90-day plan panel (`PlanCalendar`) is calendar-only. The user wants the panel split: a game-style animated character on the **left** (with level, and XP into the level vs XP to the next level) and the calendar on the **right**. The character is Goku, transforming as the learner levels up. It's a cut-out game sprite (transparent, no square frame) that idles all the time and plays an action animation **every 10 seconds**. No level system exists yet; only total `stats.xp` does (currently 370).

## Step 0: sprite sheets (the user reviews and picks one set)
Both sets are full fighter sheets with every animation frame (idle, charge/power-up, attacks, beams), not single poses. Spriters Resource and DeviantArt block automated fetches, so the frame contents still need checking by eye. Goku is © Toei/Shueisha, and these are fan rips and edits, so credit the sheet authors.

**Set A: Dragon Ball Z: Extreme Butōden (3DS, official game rips by Ploaj; highest quality)**
- Base: https://www.spriters-resource.com/3ds/dragonballzextremebutoden/asset/67247/
- Super Saiyan: https://www.spriters-resource.com/3ds/dragonballzextremebutoden/asset/67255/
- SSJ God: https://www.spriters-resource.com/3ds/dragonballzextremebutoden/asset/67256/
- SSJ Blue: https://www.spriters-resource.com/3ds/dragonballzextremebutoden/asset/67275/
- Mastered UI (fan, EB style): https://www.deviantart.com/lol8ossman/art/Goku-(Mastered-Ultra-Instinct)-732152506
- UI Sign (fan, EB style, unfinished): https://www.deviantart.com/ahyee04/art/Ultra-Instinct-Goku-Extreme-Butoden-W-I-P-1339007834
- Missing: SSJ2, SSJ3

**Set B: "Ultimate LSW" fan style (DeviantArt; one consistent style, more forms)**
- Base (the "Ultimate" sheet lists every form, some marked coming soon): https://www.deviantart.com/qsab101/art/Goku-Ultimate-LSW-Sheet-700665466
- Super Saiyan: https://www.deviantart.com/peculiardoc/art/Super-Saiyan-Goku-Ultimate-LSW-Sheet-708920993
- SSJ God: https://www.deviantart.com/peculiardoc/art/Super-Saiyan-God-Goku-Ultimate-LSW-Sheet-710318759
- SSJ Blue: https://www.deviantart.com/peculiardoc/art/Super-Saiyan-Blue-Goku-Ultimate-LSW-Sheet-708921594
- UI Sign: https://www.deviantart.com/woothrad/art/Goku-Ultra-Instinct-Sprite-Sheet-722244965 (asks for credit)
- Mastered UI: https://www.deviantart.com/xbae12/art/Mastered-Ultra-Instinct-Goku-Ultimate-LSW-Sheet-745990621 · alt https://www.deviantart.com/woothrad/art/Goku-Mastered-Ultra-Instinct-Sprite-Sheet-753662432
- SSJ2 / SSJ3: possibly inside qsab101's Ultimate sheet

Fallback for a missing form: SSJ2 = the SSJ sheet plus a CSS lightning-spark overlay. SSJ3 = whatever the user picks, or the form is dropped and its levels stay on SSJ2.

The user downloads the chosen sheets (both sites block scripts) into `web/public/avatar/src/` (gitignored). Only the cut strips are published.

### Size check (go/no-go, before any other cutting)
Set B frames are probably about 50–70 px tall (GBA LSW scale); Set A frames are much larger. Pixel art only stays crisp at **integer** scale with `image-rendering: pixelated` (60 px → 180 px at 3×, 240 px at 4×); fractional scale or smoothing blurs it.
1. Cut one idle frame from Set B's SSJ Blue sheet and one from Set A's, and print their native pixel sizes.
2. Render a throwaway preview page at `web/public/avatar/preview.html` (deleted afterwards). It shows the Set B frame at 3× and 4× and the Set A frame at 1×, each inside a ~300 px card on the app's dark panel colour with an aura glow. Screenshot it in Chrome and show the user.
3. The user picks the set and scale. Only then are the remaining strips cut. The chosen integer scale goes into `FORMS` (a per-form `scale`, so a mixed set like Set B plus an Set A-style fallback can still line up by height).

## Update (user decisions after the sheets arrived) — supersedes the level model below
- **Sheets** (all qsab101 "Que~" Ultimate LSW style, credit required; in `web/public/avatar/src/`, gitignored): `sheet.png` (Base, SSJ, SSJ2, SSJ3, God, Blue), `kaiokenx100.png`, `uisign.png` (an edit of Que~'s work), `mui.png`. Native sprites are about 50–65 px tall → **4× scale** (preview approved). Set A is dropped.
- **9 levels = 9 forms, always in sync** (every level-up is a transformation). The whole course is worth about 8,920 XP (chapters 3,940, problems 3,530, weekend 1,300, exercises 150), so the old 30k curve was unreachable.

| Lv | Form | XP |
|---|---|---|
| 1 | Base | 0 |
| 2 | Super Saiyan | 150 |
| 3 | SSJ2 | 400 |
| 4 | SSJ3 | 800 |
| 5 | SSJ God | 1,400 |
| 6 | SSJ Blue | 2,200 |
| 7 | Blue Kaioken ×100 | 3,300 |
| 8 | UI Sign | 4,800 |
| 9 | Mastered UI | 7,000 (≈80% of the course; MAX) |

- **Power stars:** 5 per form; star k fills at `threshold + k/5 · gap`. On a new star the card pops the star, brightens the aura a step and plays the action strip; no modal. At Lv 9 it shows MAX, no stars to the next form, and total XP. 370 XP → Lv 2 SSJ, 4/5 stars, 30 XP to SSJ2.
- `levelFor(xp)` becomes a lookup in a 9-row threshold table and returns `{ level, form, nextForm, into, need, stars }`. `crossed()` keeps working on levels (every level crossed is a form). The plain-level-up branch now means a **star** crossed.
- Aura colours: Kaioken ×100 is red/crimson around Blue. Add `web/public/avatar/src` to `.dockerignore`, so the sheets aren't copied into the image and served.

## Level model (client-side, no API change) — superseded by the update above
- XP to reach level L = `50·L·(L−1)` (L2 100, L4 600, L10 4500, L20 19000, L25 30000). 370 XP → Lv 3, 70/300.
- Forms by minimum level: 1 Base, 4 SSJ, 7 SSJ2, 10 SSJ3, 13 God, 16 Blue, 20 UI Sign, 25 Mastered UI. Aura colour per form: gold, crimson, cyan or silver.
- `levelFor(xp)` returns `{ level, into, need, form, nextForm }`, derived from `stats.xp` (already in `/api/stats`), so contracts.md is unchanged.

## Changes (owner: `frontend` agent, branch `feature/goku-avatar`)
1. **Cut the sheets into strips** with a one-off Pillow script (Pillow 12 is installed; there's no ImageMagick). The script stays in the scratchpad and isn't committed. Per sheet:
   - key out the background colour (the top-left pixel)
   - find sprite boxes by connected components and write a numbered debug image, which I view with Read to pick frame indices
   - cut two animations: **idle** (the breathing/stance loop) and **action** (the power-up/aura charge, ~1–2 s)
   - pad every frame to one size with feet at the bottom centre, then write horizontal strips `web/public/avatar/<form>-idle.png` and `<form>-action.png`, plus the frame size and counts
2. **`web/src/components/Avatar.tsx`** (new): a `FORMS` table (name, minLevel, aura, frame w/h, idle and action frame counts and durations) and `levelFor`, both exported. The `Avatar` component reads `useSWR<Stats>("/api/stats", fetcher)` (the same shared key as `Dashboard`).
   - **Sprite:** a `div` with the strip as `background-image`, `image-rendering: pixelated`, scaled by an integer factor, no box or background. A CSS `steps(n)` animation loops idle forever. A `setInterval(10_000)` adds an `acting` class that swaps to the action strip and plays it once; `onAnimationEnd` removes the class, returning to idle. The interval is cleared on unmount, and skipped under `prefers-reduced-motion` (matchMedia), where the sprite shows its first idle frame.
   - **Around it:** a radial aura glow in the form's colour that flares during the action, an "LV n" badge, the form name, an XP bar (`into / need XP`, "n XP to Lv n+1") using the existing `grow-x` keyframe and `CountUp` from `./ui` in gold (D23), and a teaser for the next form. It has an `aria-label`, and the sprite has `role="img"` with the form name.
2b. **Level-up / transformation popup: `web/src/components/LevelUp.tsx`** (new), mounted once in `web/src/app/(site)/layout.tsx` next to `<SyncToast />`. XP can be earned on any page (mark read, Accepted, LeetCode sync, weekend test), so it can't live in the dashboard.
   - **Detection:** reads the shared `/api/stats` SWR key and compares `levelFor(xp)` with the last level seen, which is kept in `localStorage` (`avatar-level`). That way a level crossed in another tab, or before the page loaded, still shows once. The first visit with nothing stored records the level silently. A pure helper `crossed(prevLevel, level)` returns `{ levelUp, newForm | null }`. It's exported and tested.
   - **Form threshold crossed** (e.g. Lv 3 → 4 = Super Saiyan): a full-screen modal (native `<dialog>` with `showModal()`, so focus is trapped and Esc closes it). The sequence runs as: the old form idles, a white screen flash plus an aura burst in the new form's colour, then the new form appears and plays its power-up (action) strip with a ray burst (reuses the existing `rays`/`stamp` keyframes). The text reads "LEVEL UP · Lv 4" and "Goku transformed: Super Saiyan". A "Continue" button closes it, and `aria-live` announces it. If several forms are crossed at once (a big sync), only the newest form is shown.
   - **Plain level-up** (no new form): no modal. The avatar card plays a "LEVEL UP!" stamp over the level badge, and the header's existing XP pop stays as is.
   - **Reduced motion:** the modal shows the new form's first frame with the text, with no flash or animation.
3. **`web/src/components/quest.css`**: `sprite-play` (background-position steps), `aura` and `aura-flare` keyframes, and the SSJ2 sparks, inside `@layer components`. The existing reduced-motion rule in globals.css covers them.
4. **`web/src/components/PlanCalendar.tsx`**: in both states, the panel body becomes `grid gap-8 lg:grid-cols-[minmax(240px,300px)_1fr]`: `<Avatar />` on the left, and the existing header plus month grids on the right. The month grid goes to `sm:grid-cols-2 2xl:grid-cols-4` (2×2 beside the avatar). `DayChecklist` stays full width below. Below `lg` the avatar stacks on top.
5. **`web/src/components/Avatar.test.ts`** (node:test, like `PlanCalendar.test.ts`): `levelFor` at 0, 99, 100, 370 and 30000, and at every form boundary. `crossed`: same level, a plain level-up, one form crossed, two forms skipped (newest wins), no stored level.
6. **`.gitignore`**: add `web/public/avatar/src/`. **Context:** add a decision to decisions.md (curve, forms, animation cadence, sprite sources and credits) and the task under frontend in progress.md. Then run `reviewer` (it commits).

## Verification
- `pnpm -F web test`, `pnpm -F web lint`, `pnpm -F web build`.
- `pnpm dev`, then `/dashboard` in Chrome at 1440 px and 375 px. Check: avatar left and calendar right (stacked on mobile), Lv 3 with 70/300, a transparent sprite with no square and no frame jitter (feet stay put), and the action playing about every 10 s then returning to idle. Record a GIF of one 10-second cycle. Check reduced motion (static frame, no interval) and that each form's strips load (preview by temporarily overriding the XP in devtools).
- Popup: temporarily set SSJ's `minLevel` to 3, run `localStorage.setItem("avatar-level","2")` and reload. The transformation modal plays once, Esc and Continue close it, and a reload doesn't show it again. Also check it on `/chapters` (layout mount). Record a GIF of it, then revert `minLevel`.
