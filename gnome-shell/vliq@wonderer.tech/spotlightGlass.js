// Spotlight search and results are native dark CSS cards in every material.
// This adapter owns only the classes that it adds, never a GPU scene.
export const SPOTLIGHT_GLASS_ENTRY_CLASS = 'vliq-spotlight-glass-entry';
export const SPOTLIGHT_GLASS_RESULTS_CLASS = 'vliq-spotlight-glass-results';

export class SpotlightGlassManager {
    constructor() {
        this._enabled = false;
        this._attachment = null;
    }

    setup() {
        this._enabled = true;
    }

    attach(target, resultsTarget, hostLayer) {
        if (!this._enabled || !target || !hostLayer)
            return false;
        const previous = this._attachment;
        if (previous?.target === target && previous.resultsTarget === resultsTarget &&
            previous.hostLayer === hostLayer)
            return true;
        this._detachTarget();

        const attachment = {
            target, resultsTarget, hostLayer,
            classes: [], signals: [],
        };
        this._attachment = attachment;
        try {
            for (const [actor, name] of [
                [target, SPOTLIGHT_GLASS_ENTRY_CLASS],
                [resultsTarget, SPOTLIGHT_GLASS_RESULTS_CLASS],
            ]) {
                if (!actor || actor.has_style_class_name?.(name))
                    continue;
                if (typeof actor.add_style_class_name === 'function') {
                    attachment.classes.push({actor, name});
                    actor.add_style_class_name(name);
                }
            }
            // Only destruction matters for native CSS. No visibility or
            // mapping subscriptions, recurring callbacks or render resources.
            for (const actor of new Set([target, resultsTarget, hostLayer])) {
                if (!actor?.connect)
                    continue;
                const id = actor.connect('destroy', () => {
                    if (this._attachment !== attachment)
                        return;
                    this._detachTarget(actor);
                });
                attachment.signals.push({actor, id});
            }
            return true;
        } catch {
            this._detachTarget();
            return false;
        }
    }

    _detachTarget(destroyed = null) {
        const attachment = this._attachment;
        this._attachment = null;
        if (!attachment)
            return;
        for (const {actor, id} of attachment.signals) {
            if (actor === destroyed)
                continue;
            try { actor.disconnect?.(id); } catch {}
        }
        for (const {actor, name} of attachment.classes) {
            if (actor === destroyed)
                continue;
            try { actor.remove_style_class_name?.(name); } catch {}
        }
    }

    cleanup() {
        this._enabled = false;
        this._detachTarget();
    }
}
