// Store entry point: no revision discovery, code updates or dynamic paths.
// GNOME loads stylesheet.css and owns the Extension lifecycle.
import VLIQRuntime from './runtime.js';

export default class VLIQStoreExtension extends VLIQRuntime {
    async enable() {
        try {
            await super.enable();
        } catch (error) {
            // A failed startup must not leave actors, timers or input hooks.
            try { this.disable(); } catch (cleanupError) {
                logError(cleanupError, 'VLIQ Store startup cleanup failed');
            }
            throw error;
        }
    }
}
