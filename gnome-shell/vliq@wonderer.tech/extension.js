import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export const VLIQ_BOOTSTRAP_API = 1;
export const VLIQ_BOOTSTRAP_GENERATION = '2026-12-02-a';

const BASE_REVISION = 'base';
const BOOTSTRAP_REVISION_FILE = '.vliq-bootstrap-revision';

export default class VLIQBootstrap extends Extension {
    async enable() {
        if (this._enabled)
            return;
        this._enabled = true;
        const generation = this._reloadGeneration = (this._reloadGeneration ?? 0) + 1;
        this._settings = this.getSettings();
        // Serialize all reloads, including across disable/re-enable.
        this._reloadPromise ??= Promise.resolve();

        const bootstrapRevision = await this._readBootstrapRevision();
        if (!this._isCurrent(generation))
            return;

        this._settings.set_string('bootstrap-loaded-generation', VLIQ_BOOTSTRAP_GENERATION);
        this._settings.set_string('bootstrap-loaded-revision', bootstrapRevision);
        this._revisionChangedId = this._settings.connect(
            'changed::runtime-revision', () => this._queueReload()
        );
        await this._enqueueReload(generation);
    }

    _isCurrent(generation) {
        return this._enabled && Boolean(this._settings) &&
            generation === this._reloadGeneration;
    }

    disable() {
        this._enabled = false;
        this._reloadGeneration = (this._reloadGeneration ?? 0) + 1;
        const settings = this._settings;
        const signal = this._revisionChangedId;
        this._settings = null;
        this._revisionChangedId = 0;
        try {
            if (settings && signal)
                settings.disconnect(signal);
        } catch (error) {
            logError(error, 'VLIQ: bootstrap settings disconnect failed');
        } finally {
            this._disablePendingRuntime();
            this._disableRuntime();
        }
    }

    _queueReload() {
        if (this._enabled)
            this._enqueueReload(++this._reloadGeneration);
    }

    _enqueueReload(generation) {
        this._reloadPromise = this._reloadPromise
            .then(() => this._reloadRuntime(generation))
            .catch(error => {
                if (this._isCurrent(generation))
                    this._recordError(error);
            });
        return this._reloadPromise;
    }

    _importRuntime(moduleFile) {
        return import(moduleFile.get_uri());
    }

    async _reloadRuntime(generation) {
        if (!this._isCurrent(generation))
            return;
        const requestedRevision = this._settings.get_string('runtime-revision') || BASE_REVISION;
        const target = this._resolveRuntime(requestedRevision);
        if (this._runtime && this._runtimeRevision === target.revision) {
            this._setRuntimeStatus(target.revision, target.warning);
            return;
        }
        let nextRuntime;
        try {
            const runtimeModule = await this._importRuntime(target.moduleFile);
            if (!this._isCurrent(generation))
                return;
            nextRuntime = new runtimeModule.default(this.metadata);
        } catch (error) {
            if (this._isCurrent(generation))
                this._recordError(new Error(
                    `Unable to load VLIQ runtime ${target.revision}: ${error.message}`
                ));
            return;
        }
        const previousRuntime = this._runtime;
        const previousStyle = this._runtimeStyle;
        const previousRevision = this._runtimeRevision;
        this._disableRuntime();
        try {
            if (await this._activateRuntime(nextRuntime, target.styleFile, target.revision, generation) &&
                this._isCurrent(generation))
                this._setRuntimeStatus(target.revision, target.warning);
        } catch (error) {
            if (!this._isCurrent(generation))
                return;
            if (previousRuntime) {
                try {
                    if (!await this._activateRuntime(
                        previousRuntime, previousStyle, previousRevision, generation
                    ))
                        return;
                } catch (rollbackError) {
                    if (this._isCurrent(generation))
                        this._recordError(new Error(
                            `Runtime ${target.revision} failed: ${error.message}; ` +
                            `rollback also failed: ${rollbackError.message}`
                        ));
                    return;
                }
            }
            if (this._isCurrent(generation))
                this._recordError(new Error(
                    `Runtime ${target.revision} failed: ${error.message}`
                ));
        }
    }

    async _activateRuntime(runtime, styleFile, revision, generation) {
        if (!this._isCurrent(generation))
            return false;
        this._pendingRuntime = runtime;
        try {
            this._pendingStyle = this._loadStyle(styleFile);
            await runtime.enable();
            if (!this._isCurrent(generation)) {
                this._disablePendingRuntime();
                return false;
            }
            this._runtime = runtime;
            this._runtimeStyle = this._pendingStyle;
            this._runtimeRevision = revision;
            this._pendingRuntime = null;
            this._pendingStyle = null;
            return true;
        } catch (error) {
            this._disablePendingRuntime();
            throw error;
        }
    }

    _disablePendingRuntime() {
        const runtime = this._pendingRuntime;
        const style = this._pendingStyle;
        this._pendingRuntime = null;
        this._pendingStyle = null;
        try {
            runtime?.disable();
        } catch (error) {
            logError(error, 'VLIQ: pending runtime disable failed');
        } finally {
            this._unloadStyle(style);
        }
    }

    async _readBootstrapRevision() {
        const marker = this.dir.get_child(BOOTSTRAP_REVISION_FILE);
        if (!marker.query_exists(null))
            return VLIQ_BOOTSTRAP_GENERATION;

        // Use GIO's callback form to remain compatible with GNOME 50's
        // async introspection API without assuming Gio._promisify() was
        // called. No synchronous file reads in the Shell paint process.
        return await new Promise(resolve => {
            try {
                marker.load_contents_async(
                    null,
                    (file, result) => {
                        try {
                            const returned = file.load_contents_finish(result);
                            const bytes = Array.isArray(returned)
                                ? returned.find(value => value instanceof Uint8Array)
                                : null;
                            const revision = bytes
                                ? new TextDecoder().decode(bytes).trim()
                                : '';
                            resolve(revision || VLIQ_BOOTSTRAP_GENERATION);
                        } catch {
                            resolve(VLIQ_BOOTSTRAP_GENERATION);
                        }
                    }
                );
            } catch {
                // Store installs need no bootstrap marker at all.
                resolve(VLIQ_BOOTSTRAP_GENERATION);
            }
        });
    }

    _canonicalExtensionDir() {
        return Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell',
            'extensions',
            this.uuid,
        ]));
    }

    _resolveRuntime(requestedRevision) {
        const runtimeRoot = this._canonicalExtensionDir();

        if (
            requestedRevision &&
            requestedRevision !== BASE_REVISION
        ) {
            const revisionDir = runtimeRoot
                .get_child('runtime-revisions')
                .get_child(requestedRevision);
            const moduleFile = revisionDir.get_child('runtime.js');
            const styleFile = revisionDir.get_child('runtime.css');

            if (moduleFile.query_exists(null)) {
                return {
                    revision: requestedRevision,
                    moduleFile,
                    styleFile,
                    warning: '',
                };
            }
        }

        const warning =
            requestedRevision && requestedRevision !== BASE_REVISION
                ? `Requested runtime ${requestedRevision} was not found; loaded base runtime.`
                : '';

        return {
            revision: BASE_REVISION,
            moduleFile: runtimeRoot.get_child('runtime.js'),
            styleFile: runtimeRoot.get_child('runtime.css'),
            warning,
        };
    }

    _loadStyle(styleFile) {
        if (!styleFile || !styleFile.query_exists(null))
            return null;

        const theme = St.ThemeContext
            .get_for_stage(global.stage)
            .get_theme();
        theme.load_stylesheet(styleFile);
        return styleFile;
    }

    _unloadStyle(styleFile) {
        if (!styleFile)
            return;

        try {
            const theme = St.ThemeContext
                .get_for_stage(global.stage)
                .get_theme();
            theme.unload_stylesheet(styleFile);
        } catch {
            // The stylesheet may already have been unloaded.
        }
    }

    _disableRuntime() {
        if (this._runtime) {
            try {
                this._runtime.disable();
            } catch (error) {
                logError(error, 'VLIQ: runtime disable failed');
            }
        }

        this._unloadStyle(this._runtimeStyle);
        this._runtime = null;
        this._runtimeStyle = null;
        this._runtimeRevision = null;
    }

    _setRuntimeStatus(loadedRevision, warning = '') {
        if (!this._settings)
            return;

        this._settings.set_string(
            'runtime-loaded-revision',
            loadedRevision ?? ''
        );
        this._settings.set_string('runtime-error', warning);
    }

    _recordError(error) {
        logError(error, 'VLIQ runtime reload failed');

        if (!this._settings)
            return;

        this._settings.set_string(
            'runtime-loaded-revision',
            this._runtimeRevision ?? ''
        );
        this._settings.set_string(
            'runtime-error',
            error?.message ?? String(error)
        );
    }
}
