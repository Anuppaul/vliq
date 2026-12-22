# VLIQ

<p align="center">
  <strong>Windows-style Bottom Taskbar for GNOME Shell 50 — powered by native GNOME controls.</strong>
</p>

<p align="center">
  Bring a centered, Windows-style taskbar to GNOME without replacing the desktop. Add Liquid Glass, Frosted Crystal, Milky Glass, and Spotlight.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
  <img alt="GNOME Shell 50" src="https://img.shields.io/badge/GNOME%20Shell-50-4A86CF.svg">
  <a href="https://github.com/Anuppaul/vliq/actions/workflows/repository-checks.yml"><img alt="Repository checks" src="https://github.com/Anuppaul/vliq/actions/workflows/repository-checks.yml/badge.svg"></a>
  <a href="https://github.com/Anuppaul/vliq/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://github.com/Anuppaul/vliq/actions/workflows/codeql.yml/badge.svg"></a>
  <a href="https://github.com/Anuppaul/vliq/actions/workflows/gnome-store-package.yml"><img alt="GNOME Store package" src="https://github.com/Anuppaul/vliq/actions/workflows/gnome-store-package.yml/badge.svg"></a>
  <a href="https://github.com/Anuppaul/vliq/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22"><img alt="Contributions welcome" src="https://img.shields.io/badge/contributions-welcome-brightgreen.svg"></a>
</p>

<p align="center">
  <img src="docs/screenshots/vliq-windows-style-bottom-taskbar.png" alt="VLIQ Windows-style Bottom Taskbar on GNOME Shell 50, showing native Calendar, notifications and centered app icons" width="100%">
</p>

<p align="center">
  <sub><strong>Windows-style Bottom Taskbar on GNOME 50</strong> — real desktop screenshot with centered app icons, white running dots and GNOME's native Date/Calendar + notification popup, enhanced with VLIQ materials.</sub>
</p>

<p align="center">
  <a href="#features"><b>Features</b></a>
  ·
  <a href="#desktop-layout--native-bottom-taskbar"><b>Desktop Layout</b></a>
  ·
  <a href="#gallery"><b>Gallery</b></a>
  ·
  <a href="#install"><b>Install</b></a>
  ·
  <a href="#gnome-extensions-store-submission"><b>GNOME Store</b></a>
  ·
  <a href="#architecture"><b>Architecture</b></a>
  ·
  <a href="#contributing"><b>Contribute</b></a>
  ·
  <a href="#project-resources"><b>Project Docs</b></a>
</p>

> [!NOTE]
> VLIQ targets **GNOME Shell 50**. [Version 1 is awaiting GNOME review](https://extensions.gnome.org/review/79377). Source installation remains available.

> [!IMPORTANT]
> **Complete VLIQ identity:** This extension uses GNOME UUID
> `vliq@wonderer.tech`, GSettings schema
> `org.gnome.shell.extensions.vliq` and repository
> `Anuppaul/vliq`. These are **new technical identifiers**, not aliases
> for the previous installation. The developer installer includes a
> one-time settings backup/import and disables the previous extension
> after installing VLIQ. New GNOME UUIDs may require a logout/login.
> See [migration and recovery notes](docs/VLIQ_REBRAND.md).

## Why VLIQ

VLIQ follows one rule:

> **Preserve native GNOME interactions. Enhance the desktop layout and visual materials.**

VLIQ does not place a second Dock over Ubuntu Dock, recreate Quick Settings, duplicate the calendar, or replace GNOME's controls. Its **Windows-style Bottom Taskbar** repositions the existing GNOME panel and adds a centered application strip while retaining native menu controls, input behavior and accessibility semantics. Liquid, Frosted and Milky Glass customize supported surfaces without replacing the GNOME desktop environment.

<p align="center">
  <img src="docs/graphics/vliq-glass-system.svg" alt="VLIQ visual system" width="100%">
</p>

## Features

| | |
| --- | --- |
| **Three live-switchable materials** | **Liquid Glass** retains refractive optics, **Frosted Crystal** diffuses the backdrop with static grain, and **Milky Glass** uses the same GNOME card and popup surfaces as Liquid Glass, painting them milky white at 92% opacity; only Full Header and Bottom Taskbar stay black at 60%. No Milky controls or grain. Glass modes retain the adaptive icy-blue contour. |
| **VLIQ Spotlight** | `Super+Space` opens a centered **deep-charcoal search bar and matching results list**, both with **16px rounded-rectangle corners**, white text and subtle focus/selection feedback in every VLIQ material mode. |
| **Ubuntu Dock integration & settings** | Restyles the existing Ubuntu Dock and lets you manage its native autohide, intellihide, pressure, delays, position, panel mode, icons, application list and click actions inside VLIQ Preferences. |
| **Windows-style Bottom Taskbar** | Turn GNOME's existing panel into a bottom taskbar with centered running/pinned apps, live window previews, white running dots, and top-right circular completion badges. Click **Start** to open GNOME Applications. Native Calendar and Quick Settings stay intact. |
| **Two desktop layouts** | Switch live between **Full Header** and **Windows-style Bottom Taskbar**. Keep GNOME-native panel controls; use Liquid, Frosted, Milky, or GPU-free CSS styling as available. |
| **Native Shell surfaces** | Shared glass treatment for Quick Settings, Date/Calendar, notifications, panel/status popups and supported Shell-owned cards. |
| **Brightness directly below Sound** | GNOME's original brightness QuickSlider on supported hardware; a matching software-dimming slider (30–100%) on desktop monitors without a native backlight. Original image at 100% costs no extra GPU effect. |
| **Adaptive text** | Light/dark foreground treatment where VLIQ owns the visual layer, without replacing semantic GNOME states. |
| **Low-overhead design** | Shared sources, compositor-native actors/effects, cached/downscaled blur and event-driven updates instead of permanent JS polling. |
| **GPU-optional native CSS backend** | **Performance → Rendering backend:** Auto retains Liquid/Frosted effects when supported, with a native CSS fallback on startup/shader failure. **Native CSS** deliberately skips VLIQ shader/scene capture even on software-rendered or older integrated-GPU systems; the selected material preference is preserved. |

## Renderer compatibility: dedicated GPU not required

GNOME itself still needs a functioning graphical renderer (hardware-accelerated integrated GPU or a software rasterizer such as Mesa llvmpipe). VLIQ does **not** magically render GLSL without a rendering backend.

Choose **GNOME Extensions → VLIQ → Preferences → Performance → Rendering backend**:

- **Auto (default)** attempts the existing Liquid/Frosted GPU pipeline. If vendor initialization or a confirmed shader/Cogl failure occurs, VLIQ switches to a native CSS card renderer while keeping GNOME's original panel controls, Quick Settings, Calendar, notifications and supported desktop layouts. The stored Liquid/Frosted/Milky choice is not changed.
- **Native CSS** uses opaque Ubuntu black (`#000000`) for the panel and Dock. Quick Settings, Calendar and other panel menus follow the GNOME Shell theme. It skips the VLIQ shader and window-capture pipeline intentionally. This is the recommended setting when the desktop uses slow CPU-based software rendering or a weak GPU. The result uses GNOME native paint and **does not reproduce optical refraction or blur**. Spotlight keeps its separate dark CSS styling.

The **Active backend** diagnostic row shows which mode is running. You can switch back to Auto at any time. VLIQ cannot automatically diagnose whether an iGPU is fast enough; a renderer may initialize correctly but still have low FPS. Choose Native CSS in that case. Real GNOME 50 compositor testing is required for software-renderer compatibility and performance claims.

## Wallpaper

VLIQ leaves the native GNOME wallpaper unchanged. The former wallpaper tint has been removed.

### Shared Milky White tint for Liquid & Frosted

Liquid Glass and Frosted Crystal now use the same cool-white RGB
`#F5F9FF` (245, 249, 255) wherever VLIQ formerly applied **pure-white
material body tint**. This applies to the shader's flat and refractive
15% white body lift, Frosted's brighter crystal-matte endpoint, and
neutral Quick Settings card tint. The default global/Dock tint also uses
this shade on new settings profiles. Existing user-chosen tint colors
remain intact.

This changes **color, not opacity**: Liquid refraction, Frosted matte and
grain, blur, rim lighting, specular highlights, glass alpha and
user-customized optical settings are unchanged. The separate native Milky
mode still uses 60% black headers and 92% white popup cards. No additional
shader pass, CSS layer or full-screen renderer is introduced.

### Experimental White–Gray Rim (Liquid & Frosted)

The refined experiment produces a **very fine, approximately 1.1px
optical contour**. White/pearl and subdued slate-gray flow into each
other with a smooth, non-uniform highlight wave instead of appearing as
separate black and white strips. Its lower contrast leaves the actual
glass refraction and Frosted matte visible through the rim, including
the retained soft TL/BR specular glints.

The existing signed-distance glass edge is reused—no second CSS border,
additional shader pass, texture, animation, or frame timer. The pattern
remains stable in card-local coordinates during workspace changes. The
native Milky mode, application windows, transparency, blur, frost and
refraction remain unchanged.

**Live reload fix:** GNOME caches the process-global Liquid Glass GObject
classes across hot-swaps. Previous shader instances could keep reading an
older vendor revision. Optical effects now load shader *data* from the
installer-refreshed canonical vendor directory while still reusing the
registered module graph. The live log
`[VLIQ][GlassShader] moduleRoot=... shaderRoot=...` identifies both paths.
These experimental changes remain isolated in a PR for easy reversal.

## Choose a Glass Material

Open **GNOME Extensions → VLIQ → Preferences → Appearance → Glass Material** and select **Liquid Glass**, **Frosted Crystal**, or **Milky Glass**. The mode changes live and persists after logout or restart. These are VLIQ material selections, not changes to GNOME's system color scheme.

| Material | Appearance | Adjustable controls |
| --- | --- | --- |
| **Liquid Glass** (default) | Original v10 refractive lens, chromatic highlights and glossy edge lighting, now with **strong Frosted-like backdrop blur** | Existing Blur slider still controls the stored base radius; tint and Advanced optics remain untouched. |
| **Frosted Crystal** | Dense satin-matte diffusion, softly blurred backdrop, spatially stable crystal grain and restrained ice-blue rim | Frost Density, Micro-grain and Crystal Edge Glow |
| **Milky Glass** | **Fixed** black `rgba(0,0,0,0.60)` on Full Header and Windows-style Bottom Taskbar; **fixed milky white** `rgba(245,249,255,0.92)` on every other Liquid Glass surface: Calendar, Quick Settings, notifications, app/panel menus, app previews, Dock, OSD, switchers and GNOME dialogs | **No Milky-specific settings or grain.** Liquid and Frosted controls remain separate. |

At the default Frost Density, the frosted material now masks most fine wallpaper detail instead of resembling a lightly tinted Liquid surface. Its diffuse crystal texture is spatially stable rather than animated. Selecting Liquid restores the original sharp refractive lens and chromatic optics without resetting any Advanced settings. Increasing Frost Density increases matte coverage; lowering it lets more wallpaper detail through.

Switching back to Liquid Glass restores the saved v10 lens, tint and Advanced optics, together with the **new stronger Liquid backdrop blur**. At the default Frost Density (88%), the two modes have comparable background diffusion; Liquid still bends the image at the edges, while Frosted stays matte and nearly achromatic. The original blur slider value is never rewritten. Setting Blur to **0** disables blur in both modes; other slider values are applied through the shared existing blur pipeline with a material-specific boost. Frosted controls are saved separately; neither mode introduces a second overlay or noise texture. Stronger blur can cost more GPU work in **either** mode, so no performance claim is made without a compositor trace.

**Milky applies to the GPU renderer.** Selecting Milky paints Full Header and Bottom Taskbar pure black (60% opacity); all other surfaces that VLIQ glassifies in Liquid mode—including top notification banners, app/panel menus, Calendar, Quick Settings and their expanded lists, previews, OSD, modal/Alt+Tab cards and native Dock glass—use the same 92% milky-white card. Legacy Milky GSettings values remain only for compatibility and are ignored. There is no Milky grain or extra shader. If GNOME rejects the optional SVG grain texture, Opacity, White Balance and Edge Highlight remain functional with a plain native CSS fallback. Native CSS mode does not create a LiquidEffect or capture pipeline.

To check that your running extension is current, inspect `renderer-runtime-status` and `runtime-loaded-revision` in the VLIQ GSettings schema. When the repository has diverged locally, a failed `git pull --ff-only` means re-running the installer only reinstalls your old checkout.

The material picker applies to supported VLIQ-owned shell surfaces, including Dock material, panel backgrounds, supported window-preview cards, Calendar, Quick Settings and popups. **Spotlight is intentionally different:** its search field and results list stay deep charcoal, with matching rounded corners and no entry/results LiquidEffect, regardless of VLIQ material or GNOME's system light/dark selection. Certain native surfaces intentionally keep their own fallback styling.

### Adaptive icy-blue edges

VLIQ's glass cards use a thin, rounded, icy-blue optical contour rather than a CSS border. The color adapts to the *actual backdrop* (and to the matte body in Frosted Crystal): **soft pale-blue on dark backgrounds** and **very light, low-saturation blue-gray on bright/white backgrounds**. The bright-side color coverage is also reduced, so it reads as a thin premium contour rather than a blue outline. The effect is contained entirely within the existing glass shader's 1–3px rim, with no second layer, no halo outside the card, and no new GPU texture or capture pass.

The original Liquid Glass refraction and Frosted Crystal matte finish still differ; the contour only improves the legibility of both surfaces against contrasting wallpapers. Preview cards retain their compact 480×270 fixed 16:9 layout, and native controls and input remain unchanged.

## Gallery

### Windows-style Bottom Taskbar

<p align="center">
  <img src="docs/screenshots/vliq-windows-style-bottom-taskbar.png" alt="Windows-style Bottom Taskbar in VLIQ, with native GNOME Calendar and notifications" width="100%">
</p>

<p align="center"><sub>GNOME 50's original panel moved to the bottom; native Calendar and notifications remain functional. VLIQ adds centered application controls, running indicators and custom material styling.</sub></p>

### GNOME App Grid

<p align="center">
  <img src="docs/screenshots/vliq-app-grid.png" alt="VLIQ GNOME App Grid" width="100%">
</p>

### Native Dock

![Native Ubuntu Dock with VLIQ material](docs/screenshots/vliq-dock.png)


### Spotlight

<p align="center">
  <img src="docs/screenshots/vliq-spotlight-results.png" alt="VLIQ Spotlight application search" width="100%">
</p>

<p align="center"><sub><code>Super+Space</code> opens VLIQ Spotlight without replacing GNOME Overview. The existing screenshot is illustrative; the current search field and results list use a matching dark charcoal material.</sub></p>

The Spotlight **input and results list both use** a near-opaque charcoal
`rgba(28,30,35,0.98)` fill, a fine light border and **16px rounded-rectangle**
corners. Titles and search icons stay bright; descriptions are subdued,
and hover/keyboard selection has a restrained highlight. Spotlight's two
surfaces now use **native CSS paint rather than individual glass-effect
regions**, avoiding unnecessary GPU scene captures while preserving normal
search results, keyboard navigation and application launch behavior.
GNOME's original Overview/App Grid search field is not changed.

### System surfaces

<table>
  <tr>
    <td width="34%" align="center">
      <img src="docs/screenshots/vliq-quick-settings.png" alt="VLIQ Quick Settings">
    </td>
    <td width="36%" align="center">
      <img src="docs/screenshots/vliq-calendar-notifications.png" alt="VLIQ Date and Calendar menu">
    </td>
    <td width="30%" align="center">
      <img src="docs/screenshots/vliq-notification.png" alt="VLIQ notification card">
    </td>
  </tr>
  <tr>
    <td align="center"><sub>Quick Settings</sub></td>
    <td align="center"><sub>Date / Calendar</sub></td>
    <td align="center"><sub>Notification card</sub></td>
  </tr>
</table>

## Native-first design

<p align="center">
  <img src="docs/graphics/native-vs-vliq.svg" alt="GNOME and VLIQ ownership model" width="100%">
</p>

| Surface | GNOME keeps | VLIQ changes |
| --- | --- | --- |
| Ubuntu Dock / Dash-to-Dock | icons, hit targets, autohide/intellihide, app behavior | supported background/material in header modes; temporarily concealed in Bottom Taskbar mode |
| GNOME panel / Bottom Taskbar | native Activities/workspace toggle, Date/Quick Settings and their menu input | three independent rounded header islands or one Bottom Taskbar; centered launcher, per-app notification counts, white running dots and native GNOME Dark Style synchronization in Bottom mode |
| App Grid / Overview | application view, interaction, layout | supported backdrop/material |
| Quick Settings | controls, geometry, interaction | supported Shell material |
| Date / Calendar | calendar, controls, animation | glass material underneath |
| Notifications | content, actions, animation | supported card material |
| Panel / status popups | `PopupMenu` / `BoxPointer` ownership | shared glass material |

VLIQ deliberately leaves GTK/libadwaita application interiors, GNOME accessibility ownership, native hit targets and native animation semantics alone.

**Every native popup follows the real background.** Date/Calendar,
Quick Settings and supported panel/context menus now use **the same
scene-selection policy**, with no wallpaper-only Calendar exception:

- **Super / GNOME Overview / App Grid visible:** the actual native
  `overviewGroup` content, including its icons, workspace/search UI and
  VLIQ's existing blurred background, is captured inside the popup glass.
  The original full-size desktop Browser window is not duplicated.
- **Normal desktop with open apps:** the live, correctly stacked desktop
  windows (Browser, editor, terminal) are rendered over the shared wallpaper,
  so Calendar and Quick Settings both refract **the actual window behind
  them**, not wallpaper alone.
- **Desktop with no overlapping window:** the same shared wallpaper remains
  underneath.

The Overview source is a separate GNOME actor subtree, never the full stage
or the popup's own ancestor, avoiding a self-capture cycle. Source changes
happen in the existing popup frame sync, retain cached-window fallback
compatibility, and use one Liquid/Frosted composite shader. Native input,
Date-menu cards, Quick Settings controls, Dock and 480×270 window previews
remain unchanged.


## Desktop Layout — Windows-style Bottom Taskbar

Open **GNOME Extensions → VLIQ → Preferences → Desktop Layout → Desktop layout** and choose one of two live-switchable layouts:

| Mode | Layout |
| --- | --- |
| **Full Header** (default) | GNOME's original full-width top panel with a square Liquid Glass backdrop. |
| **Windows-style Bottom Taskbar** | Moves the **existing GNOME panel** to the primary monitor's bottom: workspace/Activities left, **centered Start + pinned/running apps**, Quick Settings + Date/Clock right. GNOME's **native Dark Style** changes the taskbar background to charcoal when enabled. |

<p align="center">
  <img src="docs/screenshots/vliq-windows-style-bottom-taskbar.png" alt="VLIQ Windows-style Bottom Taskbar with native GNOME Calendar popup" width="100%">
</p>

The Bottom Taskbar preserves the native GNOME controls and popup owners instead of drawing a second panel over them. Click Start to open GNOME Applications and click it again to return to the desktop. Drag a pinned or running app onto another icon to move it to that position. VLIQ saves the taskbar order separately from Ubuntu Dock favorites. Clicking a pinned app launches it; clicking a running app focuses/restores it, or minimizes a focused window on the next click. **Hover a running app icon for a live native window preview**: individual window thumbnails appear above the taskbar, with click-to-focus and close controls, and a short pointer-leave grace period to prevent flicker while moving the cursor into the preview. The popover is created on demand using native window-actor clones, with no permanent preview render loop. Each running app has a centered **5 px cool-white dot** underneath its icon; a stopped pinned app has no visible dot. **Unread/task-completion notification badges** appear on the app icon for GNOME MessageTray sources associated with that app (for example, Terminal task-completion notifications when the source exposes the app identity). The badge can show **1, 2, 3…** and disappears when the app's notifications are cleared; it is **not a count of open windows**. The badge does not create extra app slots or move the white running dot.

**Bottom-only appearance:** one edge-to-edge, borderless strip. GNOME **Quick Settings → Dark Style** still darkens the Bottom Taskbar when Liquid or Frosted is active. When **Milky** is selected, the strip remains fixed black at **60% opacity**, regardless of GNOME Dark Style; Calendar and Quick Settings remain milky white. App icons use the accepted individual milky hover/pressed cards and white running indicators; Date/Clock text stays white. The original Ubuntu Dock (including background and reactive chrome) is concealed only in Bottom mode to prevent overlapping surfaces or input. Switching to Full Header restores the Dock and native panel.

**Rendering / lifecycle:** GNOME Shell 50's own `LayoutManager.panelBox` remains the input owner. VLIQ restores bottom placement after native monitor relayout, follows native fullscreen visibility and retains the same `St.Button`/icon actor across app-state changes to avoid click flicker. Dock ancestry is cached for normal frames, while a cheap per-frame visibility guard prevents stale Dock paint; menu arrows use event-driven updates and a bounded fallback. All added actors, signal handlers and temporary settings-side changes are cleaned up on mode exit.

The **Saved layout request** and **Active desktop layout** rows in Preferences report the persisted selection and the running Shell status independently. The bottom layout currently targets **GNOME Shell 50**; other Shell versions have not been verified.

## Manage Ubuntu Dock from VLIQ

Open **GNOME Extensions → VLIQ → Preferences → Dock**. VLIQ
detects the installed Ubuntu Dock settings schema and provides its native
controls directly, without copying or replacing the dock.

The Dock page includes:

- **Visibility:** Always visible, Intelligent hide (window overlap), Auto-hide
  (pointer at the screen edge), pressure-to-reveal, pressure threshold,
  show/hide delays, native slide animation, fullscreen reveal and manual hide.
- **Layout:** native position (top/right/bottom/left), Panel mode, icon size,
  fixed icon size, dock length, center icons, multi-monitor and compact spacing.
- **Content and interactions:** favorites, running apps, Trash/drives, Show
  Applications, native window previews, workspace/monitor filtering,
  click action, wheel action, running indicator style and keyboard shortcuts.
- **Restore Intelligent Auto-hide:** an explicit action to unpin Ubuntu Dock,
  re-enable overlap avoidance and pointer-edge reveal, disable manual hide and
  disable the pressure barrier. It never changes settings just from opening
  the Dock page. Your original custom values remain until you edit them.

**Native ownership:** the controls write to the existing
`org.gnome.shell.extensions.dash-to-dock` GSettings schema, so Ubuntu Dock's
own settings and VLIQ stay in sync. On unsupported installations the page
shows an unavailable message instead of inventing a separate dock. VLIQ
does not call Ubuntu Dock's hide/show animations itself.

**Auto-hide repair:** the GNOME 50 bridge now reads the actual native slider
when no slide override is supplied (the earlier JS `Number(null) === 0`
coercion incorrectly treated the dock as hidden). Intelligent-hide overlap
checks anchor to Ubuntu Dock's stable fully-visible `_staticBox`, instead of
the moving hidden allocation. VLIQ-only vertical offsets adjust that box
consistently. Native preference changes cause one coalesced hover/overlap
reconciliation, not a new polling or hide/show loop.

The existing VLIQ-specific **vertical dock offset** remains at the bottom
of this page and is ignored in Panel mode. Ubuntu Dock and GNOME still own
icons, native edge detection, pressure barriers, window-overlap decisions and
accessibility.

## Install

### Requirements

- **GNOME Shell 50** (the only currently declared supported Shell release).
- A compatible Linux desktop running GNOME Shell 50; our primary manual
  testing target is Ubuntu.
- **Ubuntu Dock** is necessary only for its own native Dock-specific options
  and material integration. VLIQ does not ship or install a second Dock.
- GPU compositing for Liquid/Frosted glass and optional Atmosphere effects.

### Install the Store review ZIP (before GNOME publication)

VLIQ is **not yet listed as an approved GNOME extension**. You can test the
same self-contained package we intend to submit for official review:

1. Open [Actions → GNOME Store package](https://github.com/Anuppaul/vliq/actions/workflows/gnome-store-package.yml).
2. Select a successful **`main` branch** run and download the
   **`vliq-gnome-store-upload-zip`** artifact.
3. Extract the artifact wrapper once. Its **inner ZIP** named
   `vliq@wonderer.tech.shell-extension.zip` is the actual GNOME
   extension package.
4. Install the inner ZIP using a GNOME extension manager or:

```bash
gnome-extensions install --force vliq@wonderer.tech.shell-extension.zip
```

Enable **VLIQ** in the GNOME Extensions app. On Wayland, a
**Log Out → Log In** is the recommended way to discover new extensions.

**Do not run the developer installer for a Store/review ZIP.** The upload
package contains standard top-level GSettings XML schemas and all required
runtime files without bundling build scripts or compiled schema binaries.

### Install from source (development / contributors)

```bash
git clone https://github.com/Anuppaul/vliq.git
cd vliq
bash gnome-shell/install.sh
```

This is VLIQ's **developer installer** with local hot-update support.
A clean first install can require **one Log Out → Log In**.

Verify the extension and open Preferences:

```bash
gnome-extensions list --active | grep vliq@wonderer.tech
gnome-extensions prefs vliq@wonderer.tech
```

### Updating

- **Official GNOME Store installation after approval:** use GNOME's normal
  extension update mechanism. The real Store listing will be linked **only
  after GNOME publishes VLIQ**.
- **Store-review ZIP:** install the inner ZIP from a newer successful
  `main` package run, then log out/in if needed.
- **Developer/source installation:** update the source checkout and rerun
  `bash gnome-shell/install.sh`. Hot updates are a developer workflow; a
  Store package must not require them.

### Fullscreen video: top bar and panel visibility

GNOME 50 hides its top bar on a primary-monitor fullscreen window. VLIQ
also keeps its independent **top-panel Liquid Glass backdrop** in sync with
that native visibility while fullscreen software brightness is enabled.
The separate Ubuntu Dock Panel-mode glass backdrop likewise cannot linger
over a fullscreen window; Ubuntu Dock itself retains its existing native
autohide configuration. See [Fullscreen Panel behavior](docs/FULLSCREEN_PANEL.md).

### Quick Settings Brightness — same native slider as Sound

VLIQ shows a Brightness slider immediately **under Sound** in GNOME
Quick Settings. On hardware with a native backlight, it reuses GNOME 50's
existing control. If GNOME hides that control on desktop/external monitors,
VLIQ adds a native-style slider using **software dimming** (30–100%)
of GNOME's full desktop scene—including windows, wallpaper, top panel,
Quick Settings and fullscreen video. When dimming is active, VLIQ
temporarily inhibits Mutter direct scanout so fullscreen video cannot bypass
the brightness effect; this adds GPU compositing work. Brightness 100%
restores the normal direct-scanout optimisation and removes the extra GPU
effect. This does not control the monitor's physical backlight.

Enable/disable via **VLIQ Preferences → Menus → Quick Settings Brightness**.
Restoring the original GNOME layout removes all VLIQ-owned dimming effects.
No external ddcutil, daemon, or extension is required. See
[Quick Settings Brightness guide](docs/QUICK_BRIGHTNESS.md).

## GNOME Extensions Store submission

Follow [the VLIQ version 1 review](https://extensions.gnome.org/review/79377) on GNOME Extensions.
A green CI badge is not GNOME reviewer approval.

The `GNOME Store package` workflow creates a **reproducible review ZIP**
containing runtime-only, readable GJS JavaScript, shaders, CSS, icons, both
standard GSettings XML files and retained MIT license/provenance notices.
Development tools, redundant upstream extension entrypoints, npm files,
TypeScript source, compiled schemas, binaries and the developer installer
are intentionally excluded.

The same workflow runs the
[Shexli analyzer](https://pypi.org/project/shexli/) and publishes its findings
separately. **Any review warning or manual-review finding still requires
maintainer inspection**; static checks cannot replace a live GNOME Shell 50
installation test.

Read the
[GNOME Store submission and reviewer checklist](docs/GNOME_STORE_SUBMISSION.md)
before uploading. It covers ZIP selection, checksums, review findings, GNOME
50 acceptance testing and the account/upload procedure.

Official references:
[Review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html)
· [Upload extension](https://extensions.gnome.org/upload/)
· [Release build artifacts](https://github.com/Anuppaul/vliq/actions/workflows/gnome-store-package.yml).

## Architecture

VLIQ is a **Shell material extension**, not a replacement desktop environment.

The integration model is intentionally small. The experimental Terminal Glass/Ptyxis integration has been retired; VLIQ no longer adds a Terminal Preferences page, GSettings keys, background-blur manager, or a terminal profile utility:

```text
runtime.js
├── spotlightSearch.js         # native charcoal search and results
├── popupGlass.js
├── notificationGlass.js
├── shellCards.js
├── appGridBackdrop.js
└── liquidGlassDock.js
    ├── topBarIslands.js        # Full / Bottom layout lifecycle
    │   └── bottomTaskbar.js    # GNOME panel, app buttons, notification badges
    ├── panelGlass.js          # bounded panel-height glass surfaces
    └── vendor/liquid-glass/
```

### Popup integration

GNOME Shell 50 owns popup geometry through `BoxPointer`. VLIQ inserts its material inside the native popup hierarchy below the original menu content, so GNOME continues to own position, scale, opacity, accessibility and open/close animation.

### Renderer

VLIQ does not use CPU screenshots to fake transparency. The material pipeline uses compositor-native GPU actors/effects with shared wallpaper sources and live compositor clones only where required.

The renderer supports:

- Gaussian and Dual-Kawase blur
- downscaled blur and cache/reuse
- edge displacement / refraction
- chromatic dispersion
- tint, brightness, contrast and saturation
- rim/specular lighting
- optical sampling beyond native card bounds

For the full implementation model, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Performance principles

VLIQ's runtime is designed around a few constraints:

- no permanent JavaScript polling loop for PopupMenu surfaces
- no CPU framebuffer screenshot loop
- shared wallpaper/background sources
- compositor-native Clutter/Mutter rendering paths
- cached/downscaled blur where appropriate
- property writes avoided when values have not changed
- expensive material created only where required
- unchanged Overview blur settings and search-card capture bounds are not re-applied every refresh
- Overview window captions reuse sampled geometry and skip unchanged color writes; empty close-button glass regions clear just once
- native Overview actor add/remove events invalidate the window-chrome registry; quiet frames skip full-tree scans with a conservative fallback reconciliation
- Ubuntu Dock Panel Mode uses its own strictly **panel-sized LiquidEffect** (VLIQ refraction, micro-grain and 15% milky-white body shade) behind native DockDash icons; 0px square corners and a native fallback remain, without DashManager's full-screen FBO.
- Bottom Taskbar reuses one bounded native-panel glass surface: app-state and GNOME notification signals update existing buttons, 5px white dots and numeric task-completion badges without recreating icon textures; steady frames skip unnecessary child-order queries.
- Bottom Taskbar caches the native Dock chrome root, hides any reappearing Dock paint/input on the same compositor frame, and reconciles newly added menu arrows by signals plus a bounded 350 ms fallback rather than a full scan every paint.
- Spotlight's search field and results now use native dark CSS cards rather than keeping a dedicated GPU glass region alive; normal Overview search remains independent.
- native GNOME animation remains responsible for transforms

Performance-sensitive changes should include reproducible before/after evidence where practical.

VLIQ's shared Liquid Glass shader uses a subtle **static micro-grain** and a **15% milky-white body shade** in both flat and refractive paths. The shade is applied before the configurable user tint, without changing glass alpha; no extra overlay actors, GPU textures, or render passes are required. Panel-mode Dock, transparent margins and shadow-only pixels stay unchanged. See the [optional performance capture guide](docs/PERFORMANCE.md) for GNOME Shell CPU/RAM and NVIDIA GPU baseline comparisons.

## Development

Useful GNOME Shell logs:

```bash
journalctl -f -o cat /usr/bin/gnome-shell | grep -i -E 'vliq|liquid glass|liquidglass'
```

Contributor setup, smoke testing and component ownership are documented in:

- [Development Guide](docs/DEVELOPMENT.md)
- [Contributor Map](docs/CONTRIBUTOR_MAP.md)
- [Architecture](docs/ARCHITECTURE.md)

## Contributing

<p align="center">
  <img src="docs/graphics/contributor-path.svg" alt="VLIQ contributor workflow" width="100%">
</p>

Contributions are welcome across code, testing, accessibility, compatibility, documentation and performance work.

**Start here:**

- [Community Hub](COMMUNITY.md)
- [Contributor Guide](CONTRIBUTING.md)
- [Good First Issues](https://github.com/Anuppaul/vliq/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)
- [Help Wanted](https://github.com/Anuppaul/vliq/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22help%20wanted%22)
- [Discussions](https://github.com/Anuppaul/vliq/discussions)

If you are changing Shell integration behavior, preserve the core contract:

- keep native GNOME/Ubuntu interaction and layout
- avoid duplicate native controls when material-only integration is possible
- keep enable/disable cleanup safe
- avoid unnecessary polling or CPU capture paths
- document architecture changes
- preserve third-party licensing and provenance

## Project resources

| Area | Resources |
| --- | --- |
| **Community** | [Community Hub](COMMUNITY.md) · [Contributing](CONTRIBUTING.md) · [Contributors](CONTRIBUTORS.md) |
| **Development** | [Docs Index](docs/README.md) · [Development Guide](docs/DEVELOPMENT.md) · [Contributor Map](docs/CONTRIBUTOR_MAP.md) |
| **Direction** | [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) |
| **Maintenance** | [Governance](GOVERNANCE.md) · [Support](SUPPORT.md) · [Release Process](docs/RELEASE_PROCESS.md) · [GNOME Store Checklist](docs/GNOME_STORE_SUBMISSION.md) · [Triage](docs/TRIAGE.md) |
| **Policies** | [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Third-Party Notices](THIRD_PARTY_NOTICES.md) |

## Security

Please do **not** publish exploit details for an unpatched vulnerability in a public issue.

See [SECURITY.md](SECURITY.md) for the responsible-disclosure process.

## License

VLIQ is released under the **MIT License**. See [LICENSE](LICENSE).

VLIQ also vendors/adapts third-party material whose copyright, license and provenance remain preserved. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

<p align="center">
  <strong>VLIQ</strong><br>
  <sub>Native GNOME behavior, refracted.</sub>
</p>
