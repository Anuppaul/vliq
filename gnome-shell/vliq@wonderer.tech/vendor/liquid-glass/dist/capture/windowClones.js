import { isCullSiteEnabled } from './options.js';
import { createBackgroundMirror } from './background.js';
import { UnpickableActor, UnpickableClone } from '../actors/unpickable.js';
import { isActorValid } from '../actors/lifecycle.js';
import { setTranslationIfChanged, setClipIfChanged, setCloneCulled, setSizeIfChanged, setScaleIfChanged, setPivotIfChanged, setOpacityIfChanged, isDiffWritesEnabled } from '../actors/writes.js';
import { getNestedGlassFix } from './nestedGlass.js';
import { syncDamageHooks, releaseDamageHooks } from './damageHooks.js';
import { reportClonedWindowActors, releaseClonedWindowActors } from './windowCulling.js';
import { getWindowActors } from '../actors/windows.js';
import { getAllocatedSize, rectsIntersect } from '../actors/geometry.js';
import { setActorVisible } from '../actors/allocation.js';
import { reportFrameLoopError } from '../diagnostics/logging.js';
export class WindowCloneManager {
    // [PERF ①b] See setCullRect(). Null until a manager hands one over, so a
    // caller that never calls setCullRect() keeps the old behaviour exactly.
    _cullRect = null;
    // A popup opened over Overview must not capture the original unscaled
    // Browser/Web window behind GNOME's overviewGroup. This opt-in gate
    // temporarily hides only the live-window subtree, while retaining the
    // wallpaper mirror and allocated clones for cheap instant restoration.
    // All existing consumers stay enabled by default.
    _windowCaptureEnabled = true;
    windowClonesContainer = null;
    _windowClones;
    _nextCloneId = 0;
    // [nested-glass] MetaWindowActor::damaged handlers on the cloned windows
    // that own a glass. See NestedGlassFix and _syncDamageHooks().
    _damageHooks = new Map();
    // [black-frame] A BackgroundMirror, or (A/B off) an UnpickableClone of
    // _backgroundGroup. Typed as the common base so either fits.
    bgClone = null;
    container = null;
    cloneContainer = null;
    // Prefix for every actor this manager creates. Clutter's own diagnostics
    // print an actor's NAME — "Can't update stage views actor <name> ... needs
    // an allocation" is the one warning that reliably accompanies the
    // "clone stuck at an old position" bug, and it read "unnamed" for every
    // clone in this file, which made it useless for telling the dock's clones
    // apart from a menu's or from ApplicationManager's. Everything is named now.
    label;
    constructor(container, cloneContainer = null, label = 'lg') {
        this.container = container;
        this.label = label;
        this._windowClones = new Map();
        // [black-frame] Not a Clone of _backgroundGroup any more — see
        // BackgroundMirror for why cloning it made the wallpaper paint only
        // inside the current frame's damage region.
        this.bgClone = createBackgroundMirror(`${this.label}-bgclone`);
        const bg = this.bgClone;
        bg.connect('destroy', () => {
            if (this.bgClone === bg)
                this.bgClone = null;
        });
        this.windowClonesContainer = new UnpickableActor();
        this.windowClonesContainer.set_name(`${this.label}-window-clones`);
        const windows = this.windowClonesContainer;
        windows.connect('destroy', () => {
            if (this.windowClonesContainer !== windows)
                return;
            this.windowClonesContainer = null;
            this._windowClones.clear();
            this._releaseCaptureClaims();
        });
        this.cloneContainer = cloneContainer;
        // windowClonesContainer can only have one parent, so it's added either
        // to cloneContainer or to container directly — never both. As long as
        // cloneContainer is added to container after bgClone, the intended
        // z-order (bgClone behind, window clones in front) holds regardless.
        if (this.cloneContainer) {
            this.cloneContainer.add_child(this.windowClonesContainer);
        }
        else {
            this.container.add_child(this.windowClonesContainer);
        }
        // bgClone (the wallpaper) always sits at the very back of container.
        this.container.insert_child_at_index(this.bgClone, 0);
    }
    rebuildClones() {
        if (!isActorValid(this.container)) {
            this._releaseCaptureClaims();
            return;
        }
        this._releaseCaptureClaims();
        if (isActorValid(this.bgClone)) {
            this.bgClone.destroy();
        }
        if (isActorValid(this.windowClonesContainer)) {
            this.windowClonesContainer.destroy();
        }
        // destroy() above fires each clone's 'destroy' handler, which prunes
        // _windowClones — but a clone whose handler never ran (e.g. it was
        // already disposed) would leave a dead wrapper behind, so clear the map
        // outright rather than relying on that.
        this._windowClones.clear();
        // [black-frame] Not a Clone of _backgroundGroup any more — see
        // BackgroundMirror for why cloning it made the wallpaper paint only
        // inside the current frame's damage region.
        this.bgClone = createBackgroundMirror(`${this.label}-bgclone`);
        const bg = this.bgClone;
        bg.connect('destroy', () => {
            if (this.bgClone === bg)
                this.bgClone = null;
        });
        this.windowClonesContainer = new UnpickableActor();
        this.windowClonesContainer.set_name(`${this.label}-window-clones`);
        const windows = this.windowClonesContainer;
        windows.connect('destroy', () => {
            if (this.windowClonesContainer !== windows)
                return;
            this.windowClonesContainer = null;
            this._windowClones.clear();
            this._releaseCaptureClaims();
        });
        if (isActorValid(this.cloneContainer)) {
            this.cloneContainer.add_child(this.windowClonesContainer);
        }
        else {
            this.container.add_child(this.windowClonesContainer);
        }
        this.container.insert_child_at_index(this.bgClone, 0);
        // Rebuild can occur while Overview is showing. Never flash the
        // Browser source for one frame before the popup gets a stage tick.
        if (!this._windowCaptureEnabled)
            this.windowClonesContainer?.hide?.();
        this.sync();
    }
    // Shifts the entire clone subtree within the full-screen FBO.
    //
    // In the full-screen-FBO architecture, the caller (dockManager) passes
    // (-monitor.x, -monitor.y) rather than the dock's own (-bgX, -bgY).
    //
    // Rationale: clones sit at their absolute screen coordinates (w.x, w.y).
    // blurBox/liquidBox start at (0,0) inside bgActor, which itself sits at
    // (monitor.x, monitor.y). Offsetting this container by
    // (-monitor.x, -monitor.y) makes each clone's net screen position:
    //   monitor.x + 0 + (-monitor.x + w.x) = w.x  ✓
    setOffset(x, y) {
        // Translation, not position, for the same reason as the clones
        // themselves (see sync()): a container shifted by an allocation can be
        // starved along with everything under it.
        if (this.windowClonesContainer) {
            if (this.windowClonesContainer.x !== 0 || this.windowClonesContainer.y !== 0)
                this.windowClonesContainer.set_position(0, 0);
            setTranslationIfChanged(this.windowClonesContainer, x, y);
        }
        if (this.bgClone) {
            if (this.bgClone.x !== 0 || this.bgClone.y !== 0)
                this.bgClone.set_position(0, 0);
            setTranslationIfChanged(this.bgClone, x, y);
        }
    }
    /**
     * [PERF ①b] Screen-coordinate rect this glass can actually show, or null
     * for "draw every window". See the long note on setCaptureClipEnabled().
     */
    setCullRect(rect) {
        this._cullRect = rect;
    }
    /**
     * Disable cloned desktop windows while a GNOME popup is presented above
     * Overview. Mutter's original Meta.WindowActor can remain "visible"
     * even when its ancestor windowGroup is hidden during Super/Overview:
     * checking only w.visible therefore painted the unscaled Browser/web
     * content behind Calendar. Keep the background mirror rendered and
     * leave clones allocated to avoid black-first-frame on restoration.
     *
     * The default remains enabled for Dock, Orb, Spotlight and all other
     * existing callers; the popup alone toggles this from stage before-update.
     */
    setWindowCaptureEnabled(enabled) {
        const next = Boolean(enabled);
        if (this._windowCaptureEnabled === next)
            return false;
        this._windowCaptureEnabled = next;
        if (next) {
            // Restore current source claims before exposing the capture.
            this.sync();
            this.windowClonesContainer?.show?.();
        } else {
            this.windowClonesContainer?.hide?.();
            // Hidden clones must not disable Mutter occlusion culling.
            this._releaseCaptureClaims();
        }
        // Important: repaint the scene source, not merely the composite
        // shader. Otherwise its existing offscreen FBO keeps showing the
        // stale Browser snapshot until unrelated window damage arrives.
        this.container?.queue_redraw?.();
        return true;
    }
    /**
     * [PERF ①] Clips the wallpaper clone.
     *
     * bgClone is inserted into `container` (liquidBox) rather than into
     * `cloneContainer` — see rebuildClones(), where it is deliberately put at
     * index 0 of the container so it sits behind everything. So the clip that
     * syncGlassCaptureClip() applies to the clone container does NOT reach it,
     * and the wallpaper is the single biggest full-screen quad in the capture.
     *
     * `rect` is in SCREEN coordinates, not shader space: setOffset() gives
     * bgClone translation (-monitorX, -monitorY) and leaves its position at
     * (0, 0), so a point at bgClone-local p paints at liquidBox-local
     * p - monitorOrigin, i.e. at screen p. Clutter applies the clip inside the
     * actor's own transform (clutter-actor.c:3570: the clip node is a CHILD of
     * the transform node), so the rect is read in exactly that local space.
     */
    applyBgCloneClip(rect) {
        const bg = this.bgClone;
        if (!bg || !isActorValid(bg))
            return;
        if (rect) {
            setClipIfChanged(bg, rect[0], rect[1], rect[2], rect[3]);
        }
        else if (bg._lgClipW !== undefined) {
            bg._lgClipW = undefined;
            try {
                bg.remove_clip();
            }
            catch { }
        }
    }
    /**
     * The nested-glass repair, for every glass that is not an application
     * window's — the dock, the menus, notifications, the OSD, quick settings.
     *
     * They clone windows exactly like ApplicationManager does, so they take the
     * same damage: a cloned window that owns a glass drags its offscreen effect
     * in, and this glass's capture is blanked the moment that inner effect
     * re-renders. It shows up as "the area outside the black ring goes black
     * for an instant whenever a menu or the dock appears".
     *
     * MetaWindowActor::damaged runs while damage is being processed, before the
     * frame clock paints, so marking this glass dirty from it lands on the same
     * frame the inner effect re-renders — see ApplicationManager's copy for the
     * measurements behind choosing this over the other two repairs.
     */
    _syncDamageHooks() {
        const container = this.container;
        if (getNestedGlassFix() !== 'damage' || !container || !isActorValid(container)) {
            this._releaseDamageHooks();
            return;
        }
        syncDamageHooks(this._damageHooks, this._windowClones, () => {
            if (isActorValid(container) && container.mapped && container.visible)
                container.queue_redraw();
        });
    }
    _releaseDamageHooks() {
        releaseDamageHooks(this._damageHooks);
    }
    _releaseCaptureClaims() {
        this._releaseDamageHooks();
        releaseClonedWindowActors(this);
    }
    sync() {
        if (!this._windowCaptureEnabled) {
            this._releaseCaptureClaims();
            return;
        }
        if (!isActorValid(this.container) || !isActorValid(this.windowClonesContainer)) {
            this._releaseCaptureClaims();
            return;
        }
        let windows;
        try {
            windows = getWindowActors();
        } catch (error) {
            // Do not discard a valid scene on a failed compositor snapshot.
            reportFrameLoopError('WindowCloneManager.snapshot', error);
            return;
        }
        const activeWindows = new Set();
        let zIndex = 0;
        for (const w of windows) {
            try {
                if (!isActorValid(w))
                    continue;
                const metaWindow = w.get_meta_window();
                if (!metaWindow || metaWindow.minimized || !w.visible)
                    continue;
                const [width, height] = getAllocatedSize(w);
                if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
                    continue;
                const wX = w.x + w.translation_x;
                const wY = w.y + w.translation_y;
                if (!Number.isFinite(wX) || !Number.isFinite(wY))
                    continue;
                this._syncWindowClone(w, width, height, wX, wY, zIndex);
                activeWindows.add(w);
                zIndex++;
            } catch (error) {
                // One closing/disposed window must not stop the other clones.
                reportFrameLoopError('WindowCloneManager.window', error);
            }
        }
        for (const [w, clone] of this._windowClones) {
            if (activeWindows.has(w))
                continue;
            this._windowClones.delete(w);
            try {
                if (isActorValid(clone))
                    clone.destroy();
            } catch (error) {
                reportFrameLoopError('WindowCloneManager.cleanup', error);
            }
        }
        // Reconcile against the CURRENT frame, not the previous clone map.
        // The set is already available from removal detection: no additional
        // iterator materialization when membership is unchanged.
        reportClonedWindowActors(this, activeWindows);
        this._syncDamageHooks();
    }
    _ensureWindowClone(w) {
        let clone = this._windowClones.get(w);
        // A clone can be destroyed out from under this map — its container is
        // torn down and rebuilt by rebuildClones(), and Clutter destroys
        // children with their parent. Touching the stale wrapper throws, so
        // treat a dead entry as "no clone" and build a fresh one.
        if (clone && !isActorValid(clone)) {
            this._windowClones.delete(w);
            clone = undefined;
        }
        if (!clone) {
            clone = new UnpickableClone({ source: w });
            try {
                // Stable diagnostic labels without private window titles.
                clone.set_name(`${this.label}-winclone:${++this._nextCloneId}`);
                const owned = clone;
                owned.connect('destroy', () => {
                    if (this._windowClones.get(w) === owned)
                        this._windowClones.delete(w);
                });
                this.windowClonesContainer.add_child(owned);
                this._windowClones.set(w, owned);
            } catch (error) {
                try { if (isActorValid(clone)) clone.destroy(); } catch {}
                throw error;
            }
        }
        return clone;
    }
    _syncWindowClone(w, width, height, wX, wY, zIndex) {
        const sxSafe = Number.isFinite(w.scale_x) && w.scale_x > 0 ? w.scale_x : 1;
        const sySafe = Number.isFinite(w.scale_y) && w.scale_y > 0 ? w.scale_y : 1;
        // [FIX ①b] The cull decision is taken here but ACTED ON below, after
        // the clone exists and has been given its stacking index.
        //
        // The first cut skipped the whole iteration with `continue`, which had
        // two consequences that turned out to matter more than the work it
        // saved:
        //
        //   * a window that was culled before its clone existed never got one,
        //     so every crossing of a glass boundary destroyed and rebuilt a
        //     clone — and a brand new Clutter actor is visible=false and
        //     unallocated, i.e. exactly the state in which
        //     _clutter_actor_queue_redraw_full() throws its damage away
        //     (clutter-actor.c:7674). Inside a ClutterOffscreenEffect that is
        //     not cosmetic: the capture FBO is only re-rendered when the glass
        //     actor is dirty (clutter-offscreen-effect.c:569), so lost damage
        //     means the glass keeps showing a stale capture.
        //
        //   * zIndex was not advanced for culled windows, so every cull and
        //     un-cull renumbered the whole stack and set_child_at_index() ran
        //     on clones that had not moved.
        //
        // Now the clone is always built, always placed and always indexed; the
        // only thing the cull changes is whether it gets painted. That is where
        // the saving was anyway — an opacity-0 clone never paints its source,
        // so the nested glass inside that source never runs.
        const culled = !!this._cullRect && isCullSiteEnabled('windows') &&
            !rectsIntersect(wX, wY, width * sxSafe, height * sySafe, this._cullRect);
        const clone = this._ensureWindowClone(w);
        // [PERF ①b] Map the clone first — an unmapped actor cannot even report
        // damage — then apply this frame's cull decision. setCloneCulled() is
        // a no-op when the state has not changed.
        setActorVisible(clone, true);
        setCloneCulled(clone, culled, () => culled
            ? `src=(${Math.round(wX)},${Math.round(wY)},${Math.round(width * sxSafe)}x${Math.round(height * sySafe)}) ` +
                `cullRect=[${this._cullRect.map(Math.round)}] label=${this.label}`
            : `label=${this.label}`);
        const pX = w.pivot_point ? w.pivot_point.x : 0;
        const pY = w.pivot_point ? w.pivot_point.y : 0;
        // [PERF] The WRITES below are conditional (see setTranslationIfChanged),
        // but these removals stay unconditional on purpose: removing a transition
        // that does not exist is a hash lookup that queues no damage, whereas
        // leaving a live transition in place while the write is skipped would let
        // the transition keep driving the property and desync the cache from the
        // actor.
        clone.remove_transition('position');
        clone.remove_transition('size');
        clone.remove_transition('translation-x');
        clone.remove_transition('translation-y');
        // [FIX] Place the clone with translation_x/y, NOT set_position().
        //
        // set_position() only moves the actor once Clutter has run a relayout
        // and handed it a new allocation. translation is a paint-time
        // transform: it needs a redraw and nothing else. Clutter adds the two
        // together in exactly the same place —
        //     translate(allocation.x1 + translation_x, ...)
        // happens before the pivot/scale block — so this is arithmetically
        // identical while depending on strictly less machinery.
        //
        // Why it matters: the Looking Glass audit caught this clone with
        //     pos=(507,89)      <- set_position() had been applied, correctly
        //     screen=(642,767)  <- the allocation, hundreds of px out of date
        //     hasAlloc=false
        // and the same for every ancestor up to the glass root, i.e. the
        // subtree had stopped receiving allocations while our per-frame sync
        // went on setting the property. Everything downstream of that reads
        // the allocation, so the clone painted where the window used to be.
        //
        // The decisive contrast is in the same audit: ApplicationManager's
        // per-window glass, which has always placed its clones with
        // translation and pins x/y at 0, was completely healthy in the very
        // same snapshot (DELTA=(0,0), hasAlloc=true everywhere). Positioning
        // that cannot be starved by the layout system does not go stale.
        if (clone.x !== 0 || clone.y !== 0)
            clone.set_position(0, 0);
        setTranslationIfChanged(clone, wX, wY);
        setSizeIfChanged(clone, width, height);
        clone.remove_transition('scale-x');
        clone.remove_transition('scale-y');
        setScaleIfChanged(clone, w.scale_x, w.scale_y);
        setPivotIfChanged(clone, pX, pY);
        // Clutter.Clone paints its source with the clone's own opacity, not
        // the source's — so without this the glass shows a window at full
        // opacity for the whole of GNOME's map/destroy animation, which eases
        // MetaWindowActor.opacity from 0 (and back) while scale animates.
        // That is the "the clone is offset/too solid during the open and
        // close animation" artifact: the geometry follows the animation but
        // the fade does not.
        setOpacityIfChanged(clone, w.opacity);
        // [PERF] set_child_at_index() unparents and re-adds the child, which
        // queues a relayout on the container even when the index is the one
        // it already has — i.e. it damaged the whole glass every frame all by
        // itself. The stacking order only changes on a restack.
        //
        // Culled clones are indexed too (zIndex advances for them below), so
        // the numbering does not shift every time one is culled.
        if (!isDiffWritesEnabled() || clone._lgZIndex !== zIndex) {
            clone._lgZIndex = zIndex;
            this.windowClonesContainer?.set_child_at_index(clone, zIndex);
        }
    }
    destroy() {
        // External window actors outlive this glass.
        this._releaseCaptureClaims();
        if (isActorValid(this.windowClonesContainer)) {
            try {
                this.windowClonesContainer.destroy();
            }
            catch { }
        }
        this._windowClones.clear();
        if (isActorValid(this.bgClone)) {
            try {
                this.bgClone.destroy();
            }
            catch { }
        }
        this.windowClonesContainer = null;
        this.bgClone = null;
        this.cloneContainer = null;
        this.container = null;
    }
}
