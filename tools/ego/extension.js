// Store entry point: no revision discovery, code updates or dynamic paths.
// GNOME loads stylesheet.css and owns the Extension lifecycle.
import VLIQRuntime from './runtime.js';
import {resetStoreLogging, setStoreLogging} from './storeLogging.js';

export default class VLIQStoreExtension extends VLIQRuntime {
    async enable() {
        const epoch = this._storeEpoch = (this._storeEpoch ?? 0) + 1;
        resetStoreLogging();
        try {
            this._storeLogSettings = this.getSettings();
            const syncLogging = () =>
                setStoreLogging(this._storeLogSettings.get_boolean('store-debug-logging'));
            syncLogging();
            this._storeLogId = this._storeLogSettings.connect(
                'changed::store-debug-logging', syncLogging);
            await super.enable();
        } catch (error) {
            if (epoch !== this._storeEpoch)
                return;
            // A failed startup must not leave actors, timers or input hooks.
            try { this.disable(); } catch (cleanupError) {
                logError(cleanupError, 'VLIQ Store startup cleanup failed');
            }
            throw error;
        }
    }

    disable() {
        this._storeEpoch = (this._storeEpoch ?? 0) + 1;
        try {
            if (this._storeLogId && this._storeLogSettings)
                this._storeLogSettings.disconnect(this._storeLogId);
        } finally {
            this._storeLogId = 0;
            this._storeLogSettings = null;
            try { super.disable(); } finally { resetStoreLogging(); }
        }
    }
}
