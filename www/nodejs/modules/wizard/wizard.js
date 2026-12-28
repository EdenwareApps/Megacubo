import menu from '../menu/menu.js'
import lang from "../lang/lang.js";
import { EventEmitter } from "events";
import options from "../options/options.js";
import lists from "../lists/lists.js";
import { totalmem } from 'node:os';
import config from "../config/config.js"
import renderer from '../bridge/bridge.js'

class Wizard extends EventEmitter {
    constructor() {
        super();
        this.on('restart', () => {
            this.init().catch(err => {
                console.error('Wizard initialization failed:', err.message || err)
            });
        });
    }
    async init() {
        if (this.active) return;
        this.active = true;
        try {
            await this.showWelcomeScreen();
            await lang.ensureCountryCode?.();
            if (!lang.isTrusted) {
                await options.country([lang.countryCode, ...lang.alternateCountries], true, true);
            }
            await this.performance();
            await this.lists();
            // Automatic startup is implemented only by the desktop Electron app.
            if (!paths.android) await this.askAutostart();
            config.set('setup-completed', true);
        } finally {
            this.active = false;
        }
    }
    async lists() {
        while (true) {
            const mode = await this.showModeSelection();
            if (!mode || (mode === 'public' && !(await this.confirmPublicMode()))) {
                continue;
            }

            if (mode === 'own-list') {
                try {
                    if (await lists.manager.addListDialog(false, { allowCancel: true })) return;
                } catch (err) {
                    menu.displayErr(err);
                }
                continue;
            }

            if (mode === 'community') {
                await this.askContentProfile();
                renderer.ui.localEmit('lists-manager', 'agree');
            } else {
                config.set('public-lists', 'only');
            }
            await this.showLoadingScreen(mode);
            return;
        }
    }
    async performance() {
        const ram = totalmem();
        if (ram > 0 && ram < 2 * 1024 ** 3) {
            await options.performance(true);
        }
    }
    async askAutostart() {
        const opts = [
            { template: 'question', text: lang.AUTOSTART_TITLE || 'Keep Megacubo close at hand', fa: 'fas fa-power-off' },
            { template: 'message', text: lang.AUTOSTART_MESSAGE || 'Start Megacubo when your computer starts. It will stay in the system tray unless fullscreen startup is selected.' },
            { template: 'option', text: lang.AUTOSTART_ENABLE || 'Activate automatic startup', id: 'enable', fa: 'fas fa-check-circle' },
            { template: 'option', text: lang.AUTOSTART_SKIP || 'Not now', id: 'skip', fa: 'fas fa-times-circle' }
        ];
        const choice = await menu.dialog(opts, 'enable', true);
        config.set('autostart-enabled', choice === 'enable');
        if (choice === 'enable') config.set('close-to-tray', true);
    }
    async showWelcomeScreen() {
        const opts = [
            { template: 'question', text: lang.WELCOME_TO_MEGACUBO, fa: 'fas fa-star' },
            { template: 'message', text: lang.WELCOME_MESSAGE },
            { template: 'option', text: lang.CONTINUE, id: 'continue', fa: 'fas fa-arrow-right' }
        ];
        await menu.dialog(opts, 'continue', true, 'wizard-welcome');
    }

    async showModeSelection() {
        const opts = [
            { template: 'question', text: lang.MODE_SELECTION_TITLE, fa: 'fas fa-question-circle' },
            // Option 1: Own list (encouraged)
            { template: 'option', text: lang.OWN_LIST_MODE_TITLE, details: lang.OWN_LIST_MODE_DESC, id: 'own-list', fa: 'fas fa-plus-square' },
            // Option 2: Community lists
            { template: 'option', text: lang.COMMUNITY_MODE_TITLE, details: lang.COMMUNITY_MODE_DESC, id: 'community', fa: 'fas fa-users' },
            // Option 3: Public lists (less prominent)
            { template: 'option', text: lang.PUBLIC_MODE_TITLE, details: lang.PUBLIC_MODE_DESC, id: 'public', fa: 'fas fa-globe' }
        ];
        const choice = await menu.dialog(opts, 'own-list', true);
        return choice;
    }

    async confirmPublicMode() {
        const opts = [
            { template: 'question', text: lang.PUBLIC_MODE_WARNING, fa: 'fas fa-exclamation-triangle' },
            { template: 'message', text: lang.PUBLIC_MODE_WARNING_DESC },
            { template: 'option', text: lang.BACK, id: 'back', fa: 'fas fa-arrow-left' },
            { template: 'option', text: lang.CONTINUE_ANYWAY, id: 'continue', fa: 'fas fa-check-circle' }
        ];
        const choice = await menu.dialog(opts, 'back', true);
        if (!choice) {
            // User canceled, treat as "don't continue"
            return false;
        }
        return choice === 'continue';
    }

    async showLoadingScreen(mode) {
        if (lists.loaded(true)) return;

        const loadingId = 'wizard-loading';
        const opts = [
            { template: 'question', text: mode === 'community' ? lang.PREPARING_STREAMS : lang.LOADING_PUBLIC, fa: 'fas fa-spinner fa-spin' },
            { template: 'message', text: lang.WAIT_MOMENT }
        ];
        menu.dialog(opts, 'loading', true, loadingId);
        try {
            const deadline = Date.now() + 15000;
            while (!lists.loaded(true) && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 500));
            }
        } finally {
            renderer.ui.emit('dialog-close', loadingId);
        }
    }

    /**
     * Asks which content profile the user wants. Only runs when the installer
     * didn't pin one (`content-profile` in configure.json / adult edition) and
     * the user hasn't chosen yet. Choosing adult also releases +18, always with
     * an explicit confirmation.
     */
    async askContentProfile(depth = 0) {
        const profile = lists.contentProfile;
        if (!profile) {
            return;
        }
        await profile.ready().catch(err => console.error('Content profile check failed:', err.message || err));
        if (profile.installerDefined() || config.userSet('content-profile')) {
            return;
        }
        const opts = [
            { template: 'question', text: lang.CONTENT_PROFILE_ASK || lang.CONTENT_PROFILE, fa: 'fas fa-user-tag' },
            { template: 'message', text: lang.CONTENT_PROFILE_ASK_HINT || lang.CONTENT_PROFILE_HINT }
        ];
        for (const code of profile.codes()) {
            opts.push({
                template: 'option',
                text: profile.label(code),
                id: code || 'general',
                fa: options.contentProfileIcon(code)
            });
        }
        const choice = await menu.dialog(opts, 'general', false);
        if (!choice) {
            return;
        }
        const code = choice == 'general' ? '' : choice;
        if (code == 'adult' && !profile.adultAllowed()) {
            if (!(await options.confirmAdultProfile())) {
                // Adult content is never released by the profile alone
                return depth < 1 ? this.askContentProfile(depth + 1) : undefined;
            }
        }
        if (code == 'adult' && !await lists.parentalControl.confirmAuth()) {
            return;
        }
        if (code == 'adult' && !profile.adultAllowed()) {
            profile.setMaxAge(18);
        }
        profile.setProfile(code);
    }
}
export default Wizard;
