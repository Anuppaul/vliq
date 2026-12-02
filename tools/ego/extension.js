// Store entry point: no revision discovery, code updates or dynamic paths.
// GNOME loads stylesheet.css and owns the Extension lifecycle.
import VLIQRuntime from './runtime.js';
import {resetStoreLogging, setStoreLogging, storeException} from './storeLogging.js';

export default class VLIQStoreExtension extends VLIQRuntime {
    enable() {
        if (this._storeEnabled)
            return;
        this._storeEnabled = true;
        const epoch = this._storeEpoch = (this._storeEpoch ?? 0) + 1;
        resetStoreLogging();
        try {
            const settings = this._storeLogSettings = this.getSettings();
            const syncLogging = () => {
                if (epoch === this._storeEpoch && this._storeEnabled)
                    setStoreLogging(settings.get_boolean('store-debug-logging'));
            };
            syncLogging();
            this._storeLogId = settings.connect(
                'changed::store-debug-logging', syncLogging);
            this._storeRuntimeStarted = true;
            // Shell does not await enable(). Handle async rejection here.
            Promise.resolve(super.enable()).catch(error => {
                if (epoch !== this._storeEpoch)
                    return;
                this._cleanupFailedStartup();
                storeException(error, 'VLIQ Store runtime startup failed');
            });
        } catch (error) {
            this._cleanupFailedStartup();
            throw error;
        }
    }

    _cleanupFailedStartup() {
        try { this.disable(); } catch (error) {
            storeException(error, 'VLIQ Store startup cleanup failed');
        }
    }

    disable() {
        if (!this._storeEnabled)
            return;
        this._storeEnabled = false;
        this._storeEpoch = (this._storeEpoch ?? 0) + 1;
        const settings = this._storeLogSettings;
        const signal = this._storeLogId;
        const started = this._storeRuntimeStarted;
        this._storeLogId = 0;
        this._storeLogSettings = null;
        this._storeRuntimeStarted = false;
        try {
            if (signal && settings)
                settings.disconnect(signal);
        } finally {
            try {
                if (started)
                    super.disable();
            } finally {
                resetStoreLogging();
            }
        }
    }
}
