import renderer from '../bridge/bridge.js';
import lang from "../lang/lang.js";
import menu from '../menu/menu.js';
import cloud from '../cloud/cloud.js';
import { insertEntry, moment } from '../utils/utils.js';

export class PremiumPlaceholders {
    constructor() {
        this.config = {};
        this.isArmed = false;
        this.dummyButtonsAdded = false;
        this.epgBound = false;
        this.metaBound = false;
        this.streamerEntryBound = false;
        this._unsubConfigure = null;
        this._epgProgramAction = null;
        this._toMetaEntryRenderer = null;
        this._streamerReadyHandler = null;
    }

    arm() {
        if (this.isArmed) return;
        this.isArmed = true;
        this.setupUpsell();
    }

    disarm() {
        if (!this.isArmed) return;
        this.isArmed = false;
        this.disableDummyButtons();
        this.restoreEPG();
        this.restoreMetaRenderer();
        this.unregisterStreamerEntry();
    }

    async setupUpsell() {
        this._unsubConfigure = cloud.sync('configure', c => {
            if (c && Object.keys(c).length) {
                this.config = c;
            }
        });
        const offer = () => this.action('scheduling');
        renderer.ui.on('dummy-recording', () => this.action('recording'));
        renderer.ui.on('dummy-cast', () => this.action('casting'));
        // Premium helper is loaded after the first UI paint. streamer-ready may
        // already have fired by then, so keep a handler for future streamers and
        // also add the buttons immediately for the current player.
        this._streamerReadyHandler = () => this.enableDummyButtons();
        renderer.ui.on('streamer-ready', this._streamerReadyHandler);
        this.enableDummyButtons();
        const streamer = global.streamer;
        if (streamer && typeof(streamer.aboutRegisterEntry) === 'function') {
            streamer.aboutRegisterEntry('premium-add-schedule', data => {
                const active = streamer.active;
                if (!data || data.isLocal || !active || active.mediaType !== 'live') {
                    return;
                }
                return {
                    template: 'option',
                    text: lang.ADD_SCHEDULE,
                    id: 'premium-add-schedule',
                    fa: 'fas fa-plus'
                };
            }, () => offer(), null, true);
            this.streamerEntryBound = true;
        }
        this.bindEPGEntries();
        this.bindChannelSchedulingEntries();
    }

    bindEPGEntries() {
        const channels = global.channels;
        if (this.epgBound || !channels || typeof(channels.epgProgramAction) !== 'function') {
            return;
        }
        this.epgBound = true;
        this._epgProgramAction = channels.epgProgramAction.bind(channels);
        channels.epgProgramAction = this.epgProgramAction.bind(this);
    }

    async epgProgramAction(start, ch, programme, terms, icon) {
        programme = programme || {};
        if (typeof(start) === 'string') {
            start = parseInt(start);
        }
        const now = parseInt(Date.now() / 1000);
        if (!start || start <= now + 600) {
            return this._epgProgramAction(start, ch, programme, terms, icon);
        }
        let text = lang.START_DATE + ': ' + moment(start * 1000).format('L LT');
        if (Array.isArray(programme.categories) && programme.categories.length) {
            text += '<br />' + lang.CATEGORIES + ': ' + programme.categories.join(', ');
        }
        text += '<br /><br />' + lang.SCHEDULE_PROGRAM_RECORDING;
        const chosen = await menu.dialog([
            { template: 'question', text: programme.title + ' &middot; ' + ch, fa: 'fas fa-calendar-alt' },
            { template: 'message', text },
            { template: 'option', text: lang.YES, id: 'yes', fa: 'fas fa-check-circle' },
            { template: 'option', text: lang.NO, id: 'no', fa: 'fas fa-times-circle' }
        ], 'yes');
        if (chosen === 'yes') {
                    await this.action('scheduling');
        }
    }

    restoreEPG() {
        if (!this.epgBound || !this._epgProgramAction) return;
        const channels = global.channels;
        if (channels && typeof(channels.epgProgramAction) === 'function') {
            channels.epgProgramAction = this._epgProgramAction;
        }
        this.epgBound = false;
        this._epgProgramAction = null;
    }

    bindChannelSchedulingEntries() {
        const channels = global.channels;
        if (this.metaBound || !channels || typeof(channels.toMetaEntryRenderer) !== 'function') {
            return;
        }
        this.metaBound = true;
        this._toMetaEntryRenderer = channels.toMetaEntryRenderer.bind(channels);
        channels.toMetaEntryRenderer = this.toMetaEntryRenderer.bind(this);
    }

    toMetaEntryRenderer(e, category, details) {
        return this._toMetaEntryRenderer(e, category, details).then(entries => {
            const last = Array.isArray(entries) ? entries[entries.length - 1] : null;
            const moreOptions = last && Array.isArray(last.entries) ? last.entries : null;
            if (!moreOptions) {
                return entries;
            }
            const add = (name, prepend) => {
                if (!name || moreOptions.some(o => o.name === name)) {
                    return;
                }
                moreOptions.push({
                    name,
                    prepend,
                    type: 'action',
                    fa: 'fas fa-plus',
                    action: () => this.action('scheduling')
                });
            };
            add(lang.ADD_SCHEDULE, '<i class="fas fa-star faclr-purple"></i> ');
            add(lang.ADD_AUTOMATIC_RECORDING, '<i class="fa-solid fa-wand-sparkles"></i> ');
            return entries;
        });
    }

    restoreMetaRenderer() {
        if (!this.metaBound || !this._toMetaEntryRenderer) return;
        const channels = global.channels;
        if (channels && typeof(channels.toMetaEntryRenderer) === 'function') {
            channels.toMetaEntryRenderer = this._toMetaEntryRenderer;
        }
        this.metaBound = false;
        this._toMetaEntryRenderer = null;
    }

    unregisterStreamerEntry() {
        if (!this.streamerEntryBound) return;
        const streamer = global.streamer;
        if (streamer && typeof(streamer.aboutUnregisterEntry) === 'function') {
            streamer.aboutUnregisterEntry('premium-add-schedule');
        }
        this.streamerEntryBound = false;
    }

    enableDummyButtons() {
        if (this.dummyButtonsAdded) return;
        this.dummyButtonsAdded = true;
        renderer.ui.emit('add-player-button', 'dummy-cast button-alpha', 'CAST_TO_DEVICE', 'fab fa-chromecast', 9, 'dummy-cast');
        renderer.ui.emit('add-player-button', 'dummy-recording button-alpha', 'START_RECORDING', 'fas fa-circle', 4, 'dummy-recording');
    }

    disableDummyButtons() {
        if (!this.dummyButtonsAdded) return;
        this.dummyButtonsAdded = false;
        renderer.ui.emit('enable-player-button', 'dummy-cast', false);
        renderer.ui.emit('enable-player-button', 'dummy-recording', false);
    }

    buyUrl() {
        const cfg = this.config || {};
        const custom = cfg['premium-url-' + lang.locale] || cfg['premium-url'];
        let url = String(custom || '').trim();
        if (!url) {
            url = 'https://megacubo.tv/about-premium';
        } else if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
            url = 'https://' + url;
        }
        return this.withInterfaceLang(url);
    }

    withInterfaceLang(url) {
        let parsed;
        try {
            parsed = new URL(url);
        } catch (e) {
            return url;
        }
        if (!/^(www\.)?(megacubo\.tv|edenware\.app)$/i.test(parsed.hostname)) return url;
        if (parsed.searchParams.get('lang')) return url;
        if (lang.locale) parsed.searchParams.set('lang', lang.locale);
        return parsed.toString();
    }

    open() {
        renderer.ui.emit('open-premium-checkout', this.buyUrl(), lang.countryCode);
    }

    entry() {
        return {
            name: lang.ENABLE_PREMIUM_FEATURES,
            type: 'action',
            fa: 'fas fa-rocket',
            action: this.action.bind(this)
        };
    }

    async action(feature) {
        // The full Premium manager can present its complete offer directly.
        // Keep the Bright SDK choice exclusive to the Options entry.
        if (global.premium && typeof global.premium.openOffer === 'function') {
            return global.premium.openOffer(false, feature);
        }
        global.telemetry?.track?.('feature_used', { feature: feature || 'premium' });
        global.telemetry?.track?.('paywall_view', { product_id: 'megacubo-premium' });
        const ret = await menu.dialog([
            { template: 'question', text: lang.ENABLE_PREMIUM_FEATURES, fa: 'fas fa-rocket' },
            { template: 'message', text: (lang.ENABLE_PREMIUM_MESSAGE || '') + ' ' + (lang.PREMIUM_ONLY_FEATURE_MESSAGE) },
            { template: 'option', id: 'buy', fa: 'fas fa-shopping-cart', text: lang.GET_PREMIUM },
            { template: 'option', id: 'no', fa: 'fas fa-times-circle', text: lang.NO }
        ], 'buy');
        if (ret === 'buy') {
            global.telemetry?.track?.('purchase_clicked', { product_id: 'megacubo-premium' });
            this.open();
        }
    }

    async hook(entries, path) {
        this.bindEPGEntries();
        this.bindChannelSchedulingEntries();
        if (path === lang.OPTIONS) {
            entries.push(this.entry());
        } else if (!path) {
            insertEntry({
                name: lang.RECORDINGS,
                prepend: '<i class="fas fa-star faclr-purple"></i> ',
                type: 'action', side: true,
                fa: 'fas fa-play-circle',
                action: this.action.bind(this)
            }, entries, [lang.TOOLS, lang.OPTIONS]);
        } else if (global.lang.SCHEDULES && path === global.lang.SCHEDULES) {
            entries.splice(entries.length - 1, 0, {
                name: global.lang.AUTOMATIC_RECORDINGS || global.lang.RECORDINGS,
                prepend: '<i class="fas fa-star faclr-purple"></i> ',
                fa: 'fas fa-magnet', type: 'action',
                action: this.action.bind(this)
            });
        }
        return entries;
    }
}
