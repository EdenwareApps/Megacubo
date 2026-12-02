import History from '../history/history.js'
import Download from '../download/download.js'
import osd from '../osd/osd.js'
import menu from '../menu/menu.js'
import lang from '../lang/lang.js'
import storage from '../storage/storage.js'
import { EventEmitter } from 'node:events'
import mega from '../mega/mega.js'
import Trending from '../trending/trending.js'
import Bookmarks from '../bookmarks/bookmarks.js'
import fs from 'fs'
import downloads from '../downloads/downloads.js'
import icons from '../icon-server/icon-server.js'
import config from '../config/config.js'
import renderer from '../bridge/bridge.js'
import paths from '../paths/paths.js'
import { clone, getDomain, insertEntry, moment, ts2clock, trackPromise } from '../utils/utils.js'
import Search from '../search/search.js'
import { ChannelsList } from './channel-list.js'
import ready from '../ready/ready.js'

class ChannelsData extends EventEmitter {
    constructor() {
        super();
        this.emptyEntry = {
            name: lang.EMPTY,
            type: 'action',
            fa: 'fas fa-info-circle',
            class: 'entry-empty'
        }
        this.radioTerms = ['radio', 'fm', 'am']
        this.ready = ready()
        renderer.ready(async () => {
            this.load().catch(err => console.error(err))
            config.on('change', async (keys) => {
                if (['parental-control', 'parental-control-terms', 'parental-control-age', 'content-profile', 'lists', 'public-lists', 'community-mode-lists-amount', 'countries'].some(k => keys.includes(k))) {
                    await this.load(true);
                }
            })
            global.lists.on('list-loaded', () => this.load().catch(err => console.error(err)))
            global.lists.on('satisfied', () => this.load().catch(err => console.error(err)))
        })
    }
    async load(refresh) {
        const publicMode = config.get('public-lists') && !config.get('lists').length && !config.get('community-mode-lists-amount')
        const countries = await lang.getActiveCountries()
        const includeAdult = !!global.lists?.contentProfile?.adultAllowed?.()
        const onlyFree = publicMode
        let listChanged = false
        const profile = global.lists?.contentProfile?.effective?.() || ''
        if (!this.channelList ||
            JSON.stringify(this.channelList.countries) !== JSON.stringify(countries) ||
            this.channelList.onlyFree !== onlyFree ||
            this.channelList.includeAdult !== includeAdult ||
            this.channelList.profile !== profile) {
            listChanged = true
            this.channelList && this.channelList.destroy()
            this.channelList = new ChannelsList(countries, { onlyFree, includeAdult, profile })
            this.channelList.on('changed', () => {
                this.invalidateChannelPages()
                this.emit('loaded', true)
                renderer.ready(() => menu.updateHomeFilters())
            })
        }
        const channelList = this.channelList
        const changed = await channelList.load(refresh)
        if (channelList !== this.channelList) return
        this.loaded = true
        const updated = listChanged || changed
        this.emit('loaded', updated)
        this.ready.done()
        if (updated) {
            this.invalidateChannelPages()
            if (!this.trending.updating) await this.trending.update().catch(err => console.error(err))
            renderer.ready(() => menu.updateHomeFilters())
        }
    }
    invalidateChannelPages() {
        const livePrefix = lang.LIVE + '/'
        for (const path of Object.keys(menu.pages)) {
            if (path === lang.LIVE || path.startsWith(livePrefix) || path.split('/').includes(lang.EDIT_CHANNEL_LIST)) {
                delete menu.pages[path]
            }
        }
    }
}
class ChannelsEPG extends ChannelsData {
    constructor() {
        super();
        this.epgStatusTimer = false;
        this.epgIcon = 'fas fa-calendar-alt';
        this.clockIcon = '<i class="fas fa-clock"></i> ';
        renderer.ready(() => {
            const aboutInsertEPGTitle = async (data) => {
                if (global.streamer.active.mediaType != 'live') {
                    throw 'local file';
                }
                if (!this.isChannel(global.streamer.active.data.originalName || global.streamer.active.data.name)) {
                    throw 'not a channel';
                }
                const ret = await this.epgChannelLiveNowAndNext(global.streamer.active.data);
                let ks = Object.keys(ret);
                return ks.map((k, i) => {
                    if (i == 0) {
                        return { template: 'question', text: ret[k] };
                    } else {
                        return { template: 'message', text: k + ': ' + ret[k] };
                    }
                });
            }
            global.streamer.aboutRegisterEntry('epg', aboutInsertEPGTitle, null, 1)
            global.streamer.aboutRegisterEntry('epg', aboutInsertEPGTitle, null, 1, true)
            global.streamer.aboutRegisterEntry('epg-more', () => {
                if (global.streamer.active.mediaType == 'live') {
                    return { template: 'option', text: lang.EPG, id: 'epg-more', fa: this.epgIcon };
                }
            }, async data => {
                const name = data.originalName || data.name;
                const category = this.getChannelCategory(name)
                if (!global.lists?.epg?.loaded) {
                    menu.displayErr(lang.EPG_DISABLED)
                } else if (category) {
                    let err;
                    await this.epgChannelLiveNow(data).catch(e => {
                        err = e
                        menu.displayErr(lang.CHANNEL_EPG_NOT_FOUND + ' *')
                    });
                    if (!err) {
                        const entries = await this.epgChannelEntries({ name }, null, true)
                        menu.render(entries, lang.EPG, {
                            icon: 'fas fa-plus',
                            backTo: '/'
                        })
                        renderer.ui.emit('menu-playing')
                    }
                } else {
                    menu.displayErr(lang.CHANNEL_EPG_NOT_FOUND);
                }
            }, null, true)
        });
    }
    clock(data, includeEnd) {
        let t = this.clockIcon + ts2clock(data.start)
        if (includeEnd) {
            t += ' - ' + ts2clock(data.end)
        }
        return t
    }
    epgSearchEntry() {
        return {
            name: lang.NEW_SEARCH,
            type: 'input',
            fa: 'fas fa-search',
            details: lang.EPG,
            action: (e, value) => {
                if (value) {
                    this.epgSearch(value).then(entries => {
                        let path = menu.path.split('/').filter(s => s != lang.SEARCH).join('/');
                        entries.unshift(this.epgSearchEntry())
                        menu.render(entries, path + '/' + lang.SEARCH, {
                            icon: 'fas fa-search',
                            backTo: path
                        })
                        this.search.history.add(value)
                    }).catch(e => menu.displayErr(e))
                }
            },
            value: () => {
                return ''
            },
            placeholder: lang.SEARCH_PLACEHOLDER
        }
    }
    async epgSearch(terms, liveNow) {
        if (typeof (terms) == 'string') {
            terms = global.lists.tools.terms(terms)
        }
        const entries = []
        const epgData = await global.lists.epgSearch(terms, liveNow)
        Object.keys(epgData).forEach(ch => {
            let terms = global.lists.tools.terms(ch)
            entries.push(...this.epgDataToEntries(epgData[ch], ch, terms))
        })
        return entries.sort((a, b) => {
            return a.programme.start - b.programme.start
        })
    }
    epgDataToEntries(epgData, ch, terms) {
        const now = (Date.now() / 1000)
        const at = p => {
            if (p.start <= now && p.end >= now) {
                return lang.LIVE
            }
            return this.clock(p, true)
        }
        return (Array.isArray(epgData) ? epgData : Object.values(epgData)).filter(p => p.end > now).map(p => {
            const epgIcon = (p.icon && p.icon.includes('//')) ? p.icon : ''
            return {
                name: p.title,
                details: ch + ' | ' + at(p),
                type: 'action',
                fa: 'fas fa-play-circle',
                programme: {
                    start: p.start,
                    channel: ch,
                    icon: epgIcon,
                    age: p.age || 0,
                    parental: p.parental || 'no',
                    rating: p.rating || '',
                    contentType: p.contentType || '',
                    title: p.title
                },
                action: () => this.epgProgramAction(p.start, ch, p, terms, epgIcon)
            }
        })
    }
    // EPG candidates are names coming from the EPG lists, not from our channel list. When
    // one of them resolves to a channel outside the displayed list (a paid sibling such as
    // "Globo News" while picking the EPG source for "Globo"), it must not be offered nor
    // used: its programmes belong to another channel.
    epgCandidateAllowed(name) {
        if (!name || name === '-') return true
        const ch = this.isChannel(name)
        return !ch || ch.available !== false
    }
    epgPrepareSearch(e) {
        let ret = { name: e.originalName || e.name }, map = config.get('epg-map'), mapped = map[ret.name];
        if (e.affiliate) return { ...ret, affiliate: true, terms: e.terms }
        if (mapped && this.epgCandidateAllowed(mapped)) {
            ret.searchName = mapped;
        }
        ret.terms = this.entryTerms(e, true)
        ret.terms = this.expandTerms(ret.terms)
        return ret;
    }
    epgProgrammesForChannel(info, channel) {
        const programmes = Array.isArray(info?.programmes) ? info.programmes : []
        if (channel.affiliate || !this.channelList) return programmes
        return programmes.filter(p => !this.channelList.isAffiliate(p?.channel || info.channel))
    }
    async epgChannel(e, limit) {
        if (typeof (limit) != 'number')
            limit = 72;
        let data = this.epgPrepareSearch(e);
        return global.lists.epgChannelsList(data, limit);
    }
    async epgChannelEntries(e, limit, detached) {
        if (typeof (limit) != 'number') {
            limit = 72
        }
        let data = this.epgPrepareSearch(e)
        const epgData = await global.lists.epgChannelsList(data, limit)
        let centries = []
        if (epgData) {
            if (typeof (epgData[0]) != 'string') {
                centries = this.epgDataToEntries(epgData, data.name, data.terms)
            }
        }
        if (!centries.length) {
            centries.push(menu.emptyEntry(lang.NOT_FOUND))
        }
        centries.unshift(this.adjustEPGChannelEntry(e, detached))
        return centries
    }
    async epgChannelLiveNow(entry) {
        if (!global.lists?.epg?.loaded) throw 'epg not loaded';
        const channel = this.epgPrepareSearch(entry)
        const info = await global.lists.getLiveNowAndNext(channel, { limit: 2 })
        const programmes = this.epgProgrammesForChannel(info, channel)
        const nowTs = Date.now() / 1000
        const current = programmes.find(p => p && p.start <= nowTs && p.end > nowTs) || programmes[0]
        if (current && current.title) {
            return current.title
        }
        throw 'not found 2'
    }
    async epgChannelLiveNowAndNext(entry) {
        let ret = await this.epgChannelLiveNowAndNextInfo(entry);
        Object.keys(ret).forEach(k => ret[k] = ret[k].title);
        return ret;
    }
    async epgChannelLiveNowAndNextInfo(entry) {
        if (!global.lists?.epg?.loaded) throw 'epg not loaded'
        const channel = this.epgPrepareSearch(entry)
        const info = await global.lists.getLiveNowAndNext(channel, { limit: 2 })
        const programmes = this.epgProgrammesForChannel(info, channel)
        if (!programmes.length) {
            throw 'not found 1'
        }
        const nowTs = Date.now() / 1000
        const current = programmes.find(p => p && p.start <= nowTs && p.end > nowTs) || programmes[0]
        if (!current || !current.title) {
            throw 'not found 2'
        }
        const ret = { now: current }
        const nextProgramme = programmes.find(p => p && p.start > nowTs)
        if (nextProgramme) {
            let start = moment(nextProgramme.start * 1000).fromNow()
            start = start.charAt(0).toUpperCase() + start.slice(1)
            ret[start] = nextProgramme
        } else {
            throw 'not found 3'
        }
        return ret
    }
    async epgChannelsLiveNow(entries) {
        let ret = {}
        if (!entries.length || !global.lists?.epg?.loaded) {
            return ret
        }
        const chs = entries.map(e => this.epgPrepareSearch(e))
        const epgData = await global.lists.getLiveNowAndNext(chs, { limit: 2 })
        const nowTs = Date.now() / 1000
        for (const ch of chs) {
            const key = ch.name
            const programmes = this.epgProgrammesForChannel(epgData?.[key], ch)
            ret[key] = programmes.find(p => p && p.start <= nowTs && p.end > nowTs) || programmes[0] || false
        }
        return ret
    }
    async epgChannelsAddLiveNow(entries) {
        if (!global.lists?.epg?.loaded) return entries
        if (!Array.isArray(entries) || !entries.length) return entries
        let err
        const allowedTypes = ['select', 'action']
        const isCandidate = e => {
            return !!(e.terms || allowedTypes.includes(e.type) || (typeof (e.url) == 'string' && mega.isMega(e.url)))
        }
        const targets = []
        const now = Date.now() / 1000
        for (const entry of entries) {
            if (!entry || typeof (entry) != 'object' || entry.programme?.start > now || !isCandidate(entry)) continue
            const name = entry.originalName || entry.name
            let descriptor = entry.affiliate ? { name, affiliate: true, terms: entry.terms } : this.isChannel(entry)
            if (!descriptor && name && typeof (entry.url) == 'string' && mega.isMega(entry.url)) {
                // mega:// entries (recommendations, trending, history) don't carry terms,
                // build the search descriptor straight from the entry itself
                const terms = this.expandTerms(this.entryTerms(entry, true))
                if (terms && terms.length) {
                    descriptor = { name, terms }
                }
            }
            if (!descriptor || !descriptor.name) continue
            targets.push({ entry, name: descriptor.name, descriptor })
        }
        if (!targets.length) return entries
        const epg = await this.epgChannelsLiveNow(targets.map(t => t.descriptor)).catch(e => err = e)
        if (!err && epg) {
            for (const target of targets) {
                const info = epg[target.name]
                if (!info || !info.title) continue
                const i = entries.indexOf(target.entry)
                if (i == -1) continue
                if (entries[i].details) {
                    if (!entries[i].details.includes(info.title)) {
                        entries[i].details += ' &middot; ' + info.title
                    }
                } else {
                    entries[i].details = info.title
                }
                entries[i].programme = info
            }
        }
        return entries
    }
    adjustEPGChannelEntry(e, detached) {
        return {
            name: lang.SELECT,
            details: lang.CONFIGURE,
            fa: 'fas fa-cog',
            type: 'group',
            renderer: async () => {
                return this.adjustEPGChannelEntryRenderer(e, detached);
            }
        };
    }
    async adjustEPGChannelEntryRenderer(e, detached) {
        const terms = this.entryTerms(e).filter(t => !t.startsWith('-'));
        const options = []
        const results = await global.lists.epgSearchChannel(terms, 99)
        Object.keys(results).forEach(name => {
            let keys = Object.keys(results[name]);
            if (!keys.length || !this.epgCandidateAllowed(name))
                return;
            let details = results[name][keys[0]].title;
            details += '&nbsp;<span style="opacity: var(--opacity-level-3);">&middot;</span> <i class="fas fa-th" aria-hidden="true"></i> ' + keys.length
            options.push({
                name,
                details,
                fa: 'fas fa-th-large',
                type: 'action',
                icon: results[name][keys[0]].icon,
                action: () => {
                    console.log('adjustEPGChannelEntryRenderer RESULT', e.name, name);
                    let map = config.get('epg-map') || {};
                    if (e.name != name) {
                        map[e.name] = name;
                    } else if (map[e.name]) {
                        delete map[e.name];
                    }
                    config.set('epg-map', map);
                    if (detached) {
                        global.streamer.aboutTrigger('epg-more').catch(err => console.error(err));
                    } else {
                        menu.back(null, true);
                    }
                }
            });
        });
        options.push({
            name: lang.NONE,
            details: lang.DISABLED,
            fa: 'fas fa-ban',
            type: 'action',
            action: () => {
                let map = config.get('epg-map') || {};
                map[e.name] = '-';
                config.set('epg-map', map);
                menu.back(null, true);
            }
        });
        return options;
    }
    epgProgramAction(start, ch, programme, terms, icon) {
        const now = (Date.now() / 1000);

        if (programme.end < now) { // missed
            let text = lang.START_DATE + ': ' + moment(start * 1000).format('L LT') + '<br />' + lang.ENDED + ': ' + moment(programme.end * 1000).format('L LT');
            if (programme.categories && programme.categories.length) {
                text += '<br />' + lang.CATEGORIES + ': ' + programme.categories.join(', ');
            }
            menu.dialog([
                { template: 'question', text: programme.title + ' &middot; ' + ch, fa: 'fas fa-calendar-alt' },
                { template: 'message', text },
                { template: 'option', id: 'ok', fa: 'fas fa-check-circle', text: 'OK' }
            ], 'ok').catch(err => console.error(err));
        } else if (start <= now + 600) {
            let url = mega.build(ch, { terms });
            global.streamer.play({
                name: ch,
                type: 'stream',
                fa: 'fas fa-play-circle',
                icon,
                url,
                terms: { name: terms, group: [] }
            }).catch(() => {});
        } else {
            let text = lang.START_DATE + ': ' + moment(start * 1000).format('L LT');
            if (programme.categories && programme.categories.length) {
                text += '<br />' + lang.CATEGORIES + ': ' + programme.categories.join(', ');
            }
            menu.dialog([
                { template: 'question', text: programme.title + ' &middot; ' + ch, fa: 'fas fa-calendar-alt' },
                { template: 'message', text },
                { template: 'option', id: 'ok', fa: 'fas fa-check-circle', text: 'OK' }
            ], 'ok').catch(err => console.error(err));
        }
    }
}
class ChannelsEditing extends ChannelsEPG {
    constructor() {
        super();
    }
    shareChannelEntry(e) {
        return {
            name: lang.SHARE,
            type: 'action',
            fa: 'fas fa-share-alt',
            action: () => {
                renderer.ui.emit('share', paths.manifest.window.title, e.name, 'https://megacubo.tv/w/' + encodeURIComponent(e.name));
            }
        };
    }
    editChannelEntry(o, _category, atts) {
        let e = Object.assign({}, o), terms = this.entryTerms(o, true)
        Object.assign(e, { fa: 'fas fa-play-circle', type: 'group', details: lang.EDIT_CHANNEL });
        Object.assign(e, atts);
        e.renderer = async () => {
            const category = _category;
            let entries = [];
            if (config.get('show-logos')) {
                entries.push({
                    name: lang.SELECT_ICON,
                    details: o.name, type: 'group',
                    renderer: async () => {
                        let images = [];
                        const ms = await icons.search(terms).catch(err => console.error(err));
                        Array.isArray(ms) && images.push(...ms.map(m => m.icon));
                        let ret = images.map((image, i) => {
                            const e = {
                                name: String(i + 1) + String.fromCharCode(186),
                                type: 'action',
                                icon: image,
                                class: 'entry-icon-no-fallback',
                                fa: 'fa-mega',
                                iconFallback: 'fas fa-times-circle',
                                action: async () => {
                                    let err;
                                    const r = await icons.fetchURL(image).catch(e => err = e);
                                    if (err) {
                                        return menu.displayErr(err);
                                    }
                                    const ret = await icons.adjust(r.file, { shouldBeAlpha: false }).catch(e => menu.displayErr(e));
                                    const destFile = await icons.saveDefaultFile(terms, ret.file).catch(e => err = e);
                                    if (err) {
                                        return menu.displayErr(err);
                                    }
                                    this.emit('edited', 'icon', e, destFile);
                                    console.log('icon changed', terms, destFile);
                                    menu.refreshNow();
                                    osd.show(lang.ICON_CHANGED, 'fas fa-check-circle', 'channels', 'normal');
                                }
                            };
                            return e;
                        });
                        ret.push({
                            name: lang.OPEN_URL, type: 'input', fa: 'fas fa-link', action: async (err, val) => {
                                console.log('from-url', terms, '');
                                let fetchErr;
                                const fetched = await icons.fetchURL(val).catch(e => fetchErr = e);
                                if (fetchErr) {
                                    return menu.displayErr(fetchErr);
                                }
                                const ret = await icons.adjust(fetched.file, { shouldBeAlpha: false });
                                const destFile = await icons.saveDefaultFile(terms, ret.file);
                                this.emit('edited', 'icon', e, destFile);
                                console.log('icon changed', terms, destFile);
                                menu.refreshNow();
                                osd.show(lang.ICON_CHANGED, 'fas fa-check-circle', 'channels', 'normal');
                            }
                        });
                        ret.push({
                            name: lang.NO_ICON, type: 'action', fa: 'fas fa-ban', action: async () => {
                                console.log('saveDefault', terms, '');
                                await icons.saveDefaultFile(terms, 'no-icon');
                                this.emit('edited', 'icon', e, null);
                                menu.refreshNow();
                                osd.show(lang.ICON_CHANGED, 'fas fa-check-circle', 'channels', 'normal');
                            }
                        });
                        return ret;
                    }
                });
            }
            if (category) {
                const name = o.originalName || o.name
                const { channelList } = this
                const channels = channelList.categories[category]
                const index = Array.isArray(channels) ? channels.findIndex(channel => channelList.channelName(channel) === name) : -1
                if (index !== -1) entries.push(
                    {
                        name: lang.RENAME, type: 'input', details: name, value: name, action: async (data, val) => {
                            val = String(val || '').trim()
                            const current = channelList.categories[category]
                            const index = current?.findIndex(channel => channelList.channelName(channel) === name) ?? -1
                            if (index === -1 || !val || current.some(channel => channelList.channelName(channel) === val)) return
                            const { terms } = channelList.expandName(current[index])
                            current[index] = channelList.compactName(val, terms)
                            await channelList.save()
                            this.emit('edited', 'rename', e.name, val, e)
                            const path = menu.path.split('/').map(part => part === name ? val : part).join('/')
                            await menu.open(path, undefined, true)
                            osd.show(lang.CHANNEL_RENAMED, 'fas fa-check-circle', 'channels', 'normal')
                        }
                    },
                    {
                        name: lang.SEARCH_TERMS, type: 'input', value: channelList.expandName(channels[index]).terms.join(' '),
                        action: async (entry, val) => {
                            const current = channelList.categories[category]
                            const index = current?.findIndex(channel => channelList.channelName(channel) === name) ?? -1
                            if (index === -1) return
                            current[index] = channelList.compactName(name, String(val || '').replaceAll(',', ' ').trim())
                            await channelList.save()
                            this.emit('edited', 'searchTerms', e, val)
                            menu.refreshNow(true)
                        }
                    },
                    {
                        name: lang.REMOVE, fa: 'fas fa-trash', type: 'action', details: o.name, action: async () => {
                            const current = channelList.categories[category]
                            if (!Array.isArray(current)) return
                            channelList.categories[category] = current.filter(channel => channelList.channelName(channel) !== name)
                            await channelList.save()
                            const parent = menu.dirname(menu.path)
                            await menu.open(parent.endsWith('/' + lang.EDIT_CHANNELS) ? parent : menu.dirname(parent), undefined, true)
                            osd.show(lang.CHANNEL_REMOVED, 'fas fa-check-circle', 'channels', 'normal')
                        }
                    }
                )
            }
            return entries;
        };
        ['cnt', 'count', 'label', 'users'].forEach(k => {
            if (e[k])
                delete e[k];
        });
        return e;
    }
    getCategoryEntry() {
        return {
            name: lang.ADD_CATEGORY, fa: 'fas fa-plus-square', type: 'input', action: async (data, val) => {
                const { channelList } = this
                val = String(val || '').trim()
                if (!channelList.validCategoryName(val) || Object.hasOwn(channelList.categories, val)) return
                channelList.categories[val] = []
                await channelList.save()
                menu.refreshNow(true)
            }
        }
    }
    editCategoriesEntry() {
        return {
            name: lang.EDIT_CHANNEL_LIST,
            type: 'group',
            fa: 'fas fa-tasks',
            renderer: async () => {
                this.disableWatchNowAuto = true
                return [this.getCategoryEntry(), ...this.channelList.getCategories().map(c => this.editCategoryEntry(c, true))]
            }
        }
    }
    editCategoryEntry(cat, useCategoryName) {
        const category = { ...cat, fa: 'fas fa-tasks', path: undefined }
        if (useCategoryName !== true) {
            Object.assign(category, { name: lang.EDIT_CATEGORY, rawname: lang.EDIT_CATEGORY, type: 'select', details: category.name })
        }
        category.renderer = async () => {
            this.disableWatchNowAuto = true
            return [
                this.addChannelEntry(cat),
                {
                    name: lang.EDIT_CHANNELS, fa: 'fas fa-th', details: cat.name, type: 'group', renderer: () => {
                        const current = this.channelList.getCategories().find(category => category.name === cat.name)
                        const entries = current?.entries.map(e => this.editChannelEntry(e, cat.name, {})) || []
                        return [this.addChannelEntry(cat), ...entries]
                    }
                },
                {
                    name: lang.RENAME_CATEGORY, fa: 'fas fa-edit', type: 'input', details: cat.name, value: cat.name, action: async (e, val) => {
                        const { channelList } = this
                        val = String(val || '').trim()
                        if (!channelList.validCategoryName(val) || Object.hasOwn(channelList.categories, val)) return
                        const channels = channelList.categories[cat.name]
                        if (!Array.isArray(channels)) return
                        delete channelList.categories[cat.name]
                        channelList.categories[val] = channels
                        await channelList.save()
                        const path = menu.path.split('/').map(part => part === cat.name ? val : part).join('/')
                        await menu.open(path, undefined, true)
                        osd.show(lang.CATEGORY_RENAMED, 'fas fa-check-circle', 'channels', 'normal')
                    }
                },
                {
                    name: lang.REMOVE_CATEGORY, fa: 'fas fa-trash', type: 'action', details: cat.name, action: async () => {
                        delete this.channelList.categories[cat.name]
                        await this.channelList.save()
                        await menu.open(useCategoryName ? menu.dirname(menu.path) : lang.LIVE, undefined, true)
                        osd.show(lang.CATEGORY_REMOVED, 'fas fa-check-circle', 'channels', 'normal')
                    }
                }
            ]
        }
        return category
    }
    addChannelEntry(cat) {
        return {
            name: lang.ADD_CHANNEL,
            details: cat.name,
            fa: 'fas fa-plus-square',
            type: 'input',
            placeholder: lang.CHANNEL_NAME,
            action: async (data, val) => {
                this.disableWatchNowAuto = true
                const { channelList } = this
                const channels = channelList.categories[cat.name]
                val = String(val || '').trim()
                const name = channelList.channelName(val)
                if (!Array.isArray(channels) || !name || channels.some(channel => channelList.channelName(channel) === name)) return
                channels.push(val)
                await channelList.save()
                menu.refreshNow(true)
                osd.show(lang.CHANNEL_ADDED, 'fas fa-check-circle', 'channels', 'normal')
            }
        }
    }
}
class ChannelsAutoWatchNow extends ChannelsEditing {
    constructor() {
        super();
        this.watchNowAuto = false;
        this.disableWatchNowAuto = false;
        renderer.ready(() => {
            menu.on('render', (_, path) => {
                if (path != this.watchNowAuto) {
                    this.watchNowAuto = false;
                }
            })
            global.streamer.on('stop-from-client', () => {
                this.watchNowAuto = false;
            })
        })
    }
    autoplay() {
        const watchNowAuto = config.get('watch-now-auto');
        if (watchNowAuto == 'always')
            return true;
        if (this.disableWatchNowAuto || watchNowAuto == 'never')
            return false;
        return (watchNowAuto == 'auto' && this.watchNowAuto);
    }
}
class ChannelsKids extends ChannelsAutoWatchNow {
    constructor() {
        super()
        renderer.ready(() => {
            menu.addFilter(async (entries, path) => {
                const term = lang.CATEGORY_KIDS; // lang can change in runtime, check the term here so
                if (path.endsWith(term)) {
                    entries = entries.map(e => {
                        if (!(e.rawname || e.name).includes('[') && ((!e.type || e.type == 'stream') ||
                            (e.class && e.class.includes('entry-meta-stream')))) {
                            e.rawname = '[fun]' + e.name + '[|fun]';
                        }
                        return e;
                    });
                } else if ([lang.LIVE, lang.CATEGORY_MOVIES_SERIES].includes(path)) {
                    entries = entries.map(e => {
                        if (!(e.rawname || e.name).includes('[') && e.name == term) {
                            e.rawname = '[fun]' + e.name + '[|fun]';
                        }
                        return e;
                    });
                }
                return entries;
            });
        });
    }
}
class Channels extends ChannelsKids {
    constructor() {
        super()
        this.trending = new Trending(this)
        this.history = new History(this)
        this.bookmarks = new Bookmarks(this)
        this.search = new Search(this)
        // Jump List user tasks must only be managed from the installed (packaged)
        // app. Running from source makes process.execPath point at the generic
        // electron.exe, and tasks registered against it fail to relaunch the app
        // (Electron tries to load the mega:// argument as the app path).
        this.isPackagedApp = false
    }
    async updateUserTasks(app) {
        if (process.platform != 'win32') return
        if (app) { // set from cache, Electron won't set after window is opened
            // When running from source (npm start) process.execPath is the generic
            // node_modules electron.exe. A Jump List task registered against it is
            // relaunched by Windows as `electron.exe <mega://...>` — without the app
            // bundle path — so Electron treats the URL as the app to load and fails
            // with "Unable to find Electron app at ...". Only register tasks from the
            // installed (packaged) exe, which loads the app from its own resources.
            this.isPackagedApp = !!app.isPackaged
            if (!this.isPackagedApp) return
            const tasks = await storage.get('user-tasks')
            if (tasks && Array.isArray(tasks) && tasks.length > 0) {
                try {
                    // Validate tasks before passing to setUserTasks and drop stale
                    // ones (e.g. cached during a dev run pointing at electron.exe)
                    const validTasks = tasks.filter(task => {
                        return task &&
                            typeof task === 'object' &&
                            typeof task.arguments === 'string' &&
                            typeof task.title === 'string' &&
                            typeof task.description === 'string' &&
                            typeof task.program === 'string' &&
                            typeof task.iconPath === 'string' &&
                            typeof task.iconIndex === 'number' &&
                            task.program === String(process.execPath)
                    })

                    if (validTasks.length > 0 && !app.setUserTasks(validTasks)) {
                        throw new Error('Failed to set user tasks. ' + JSON.stringify(validTasks))
                    }
                } catch (err) {
                    console.error('Error setting user tasks:', err)
                }
            }
            return
        }
        // Same reason as above: never keep tasks refreshed while running from
        // source, otherwise they would get cached pointing at the generic
        // electron.exe and be picked up later by the packaged app.
        if (!this.isPackagedApp) return
        const limit = 12
        const entries = []

        // Safely get bookmarks
        try {
            const bookmarks = this.bookmarks.get()
            if (Array.isArray(bookmarks)) {
                entries.push(...bookmarks.slice(0, limit))
            }
        } catch (err) {
            console.error('Error getting bookmarks:', err)
        }

        if (entries.length < limit) {
            // Safely get history
            try {
                const history = this.history.get()
                if (Array.isArray(history)) {
                    for (const entry of history) {
                        if (entry && entry.name && !entries.some(e => e && e.name == entry.name)) {
                            entries.push(entry);
                            if (entries.length == limit)
                                break;
                        }
                    }
                }
            } catch (err) {
                console.error('Error getting history:', err)
            }

            // Safely get trending entries
            if (entries.length < limit && this.trending && Array.isArray(this.trending.currentEntries)) {
                try {
                    for (const entry of this.trending.currentEntries) {
                        if (entry && entry.name && !entries.some(e => e && e.name == entry.name)) {
                            entries.push(entry);
                            if (entries.length == limit)
                                break;
                        }
                    }
                } catch (err) {
                    console.error('Error getting trending entries:', err)
                }
            }
        }

        const tasks = entries.map(entry => {
            // Validate entry data more thoroughly
            if (!entry ||
                typeof entry !== 'object' ||
                !entry.url ||
                typeof entry.url !== 'string' ||
                !entry.name ||
                typeof entry.name !== 'string') {
                return null;
            }

            // Ensure all required fields are properly formatted.
            // arguments must be a plain command-line argument string (no JSON
            // quoting): Windows launches the task as program + arguments and any
            // JSON escaping/quotes would corrupt the deep link.
            return {
                arguments: String(entry.url),
                title: String(entry.name).substring(0, 100), // Limit title length
                description: String(entry.name).substring(0, 100), // Limit description length
                program: String(process.execPath),
                iconPath: String(process.execPath),
                iconIndex: 0
            }
        }).filter(task => task !== null); // Remove invalid tasks

        if (tasks.length > 0) {
            try {
                await storage.set('user-tasks', tasks, {
                    expiration: true,
                    permanent: true,
                    personal: true  // mark as personal to avoid sync issues between users on the same machine
                })
            } catch (err) {
                console.error('Error saving user tasks:', err)
            }
        }
    }
    async goChannelWebsite(name) {
        if (!name) {
            if (global.streamer.active) {
                name = global.streamer.active.data.originalName || global.streamer.active.data.name
            } else {
                return false
            }
        }
        let url = 'https://www.google.com/search?btnI=1&lr=lang_{0}&q={1}'.format(lang.locale, encodeURIComponent('"' + name + '" site'));
        const body = String(await Download.get({ url }).catch(err => console.error(err)));
        const matches = body.match(new RegExp('href *= *["\']([^"\']*://[^"\']*)'));
        if (matches && matches[1]) {
            const domain = getDomain(matches[1])
            if (domain && domain !== 'google.com' && !domain.endsWith('.google.com')) {
                url = matches[1];
            }
        }
        renderer.ui.emit('open-external-url', url);
    }
    getAllChannels() {
        let list = [];
        this.channelList.getCategories().forEach(category => {
            category.entries.forEach(e => {
                list.push(e);
            });
        });
        return list;
    }
    getAllChannelsNames() {
        return this.getAllChannels().map(c => c.name);
    }
    getChannelCategory(name) {
        let ct, sure, cats = this.channelList.getCategories(true);
        Object.keys(cats).some(c => {
            let i = -1;
            cats[c].some((n, j) => {
                if (n == name) {
                    ct = c;
                    sure = true;
                } else if (n.substr(0, name.length) == name) {
                    ct = c;
                }
                return sure;
            });
        });
        return ct;
    }
    cmatch(needleTerms, stackTerms) {
        // partial=true will match "starts with" terms too
        // the difference from global.lists.tools.match() is that cmatch will check partials from stackTerms instead
        //console.log(needleTerms, stackTerms)

        // Ensure needleTerms is an array
        if (!Array.isArray(needleTerms)) {
            console.warn('cmatch: needleTerms is not an array:', needleTerms);
            return 0;
        }

        // Ensure stackTerms is an array
        if (!Array.isArray(stackTerms)) {
            console.warn('cmatch: stackTerms is not an array:', stackTerms);
            return 0;
        }

        if (needleTerms.includes('|')) {
            let needles = needleTerms.join(' ').split('|').map(s => s.trim()).filter(s => s).map(s => s.split(' '));
            let score = 0;
            needles.forEach(needle => {
                let s = this.cmatch(needle, stackTerms);
                if (s > score) {
                    score = s;
                }
            });
            return score;
        }
        if (needleTerms.length && stackTerms.length) {
            let score = 0, sTerms = [], nTerms = [];
            let excludeMatch = needleTerms.some(t => {
                if (t.startsWith('-')) {
                    if (stackTerms.includes(t.substr(1))) {
                        return true;
                    }
                } else {
                    nTerms.push(t);
                }
            }) || stackTerms.some(t => {
                if (t.startsWith('-')) {
                    if (needleTerms.includes(t.substr(1))) {
                        return true;
                    }
                } else {
                    sTerms.push(t);
                }
            });
            if (excludeMatch || !sTerms.length || !nTerms.length) {
                return 0;
            }
            nTerms.forEach(term => {
                let len = term.length;
                sTerms.some(strm => {
                    //console.log(term, strm)
                    if (len == strm.length) {
                        if (strm == term) {
                            score++;
                            return true;
                        }
                    } else if (term.length > strm.length && strm == term.substr(0, strm.length)) {
                        score++;
                        return true;
                    }
                });
            });
            if (score) {
                if (score == sTerms.length) { // all search terms are present
                    if (score == nTerms.length) { // terms are equal
                        return 3;
                    } else {
                        return 2;
                    }
                } else if (sTerms.length >= 3 && score == (sTerms.length - 1)) {
                    return 1;
                }
            }
        }
        return 0;
    }
    isChannel(terms) {
        if (!this.channelList || !terms) return
        if (terms.isChannel) return terms.isChannel

        // identification uses the full index (paid siblings included): in public mode the
        // displayed list lacks them, and without 'Globo News' a 'Globo News' entry would be
        // taken for 'Globo' and inherit its stream and EPG
        let tms, tmsKey, chs = this.channelList.channelsIndexAll || this.channelList.channelsIndex || {};
        const name = Array.isArray(terms) ? terms.join(' ') : typeof terms === 'string' ? terms :
            terms.programme?.channel || terms.originalName || terms.name
        if (terms.affiliate && this.channelList.isAffiliate(name)) {
            return { name, terms: global.lists.tools.terms(name), available: true }
        }
        const canonical = this.channelList.canonicalChannelName(name)
        const mapped = canonical !== name
        if (mapped) {
            if (!Object.hasOwn(chs, canonical)) return
            tmsKey = canonical
        } else if (Array.isArray(terms)) {
            tms = terms;
            tmsKey = tms.join(' ')
            if (this.channelList.isChannelCache[tmsKey])
                return this.channelList.isChannelCache[tmsKey];
        } else {
            tms = typeof (terms) == 'string' ? global.lists.tools.terms(terms) : this.entryTerms(terms, true)
            tmsKey = tms.join(' ')
            if (this.channelList.isChannelCache[tmsKey])
                return this.channelList.isChannelCache[tmsKey]; // before terms()
            if (typeof (chs[terms]) != 'undefined') {
                tms = chs[terms]
            }
        }
        let chosen = mapped ? canonical : undefined, chosenScore = mapped ? 3 : -1;
        if (!mapped) {
            Object.keys(chs).forEach(name => {
                const score = global.lists.tools.match(chs[name], tms, false);
                if (score && score > chosenScore) {
                    chosen = name;
                    chosenScore = score;
                }
            });
        }
        if (chosenScore > 1) {
            if (typeof (this.channelList.isChannelCache[chosen]) == 'undefined') {
                let alts = {}, excludes = [], chTerms = clone(chs[chosen]?.name || chs[chosen]);
                if (!Array.isArray(chTerms)) chTerms = [];
                // the index may already carry exclusions ('-news'), keep them apart so
                // sibling detection still works on the plain terms
                chTerms = chTerms.filter(t => typeof (t) == 'string' && t.charAt(0) != '-');
                excludes = clone(chs[chosen]?.name || chs[chosen]).filter(t => typeof (t) == 'string' && t.charAt(0) == '-').map(t => t.substr(1));
                Object.keys(chs).forEach(name => {
                    if (name == chosen)
                        return;
                    let score = global.lists.tools.match(chTerms, chs[name], false);
                    if (score) {
                        alts[name] = chs[name];
                    }
                });
                const skipChrs = ['-', '|'];
                Object.keys(alts).forEach(n => {
                    if (alts[n] && Array.isArray(alts[n])) {
                        excludes.push(...alts[n].filter(t => {
                            return !skipChrs.includes(t.charAt(0)) && !chTerms.includes(t);
                        }));
                    }
                });
                excludes = excludes.unique();
                const seemsRadio = chTerms.some(c => this.radioTerms.includes(c));
                if (chTerms.length > 0) {
                    chTerms = chTerms.join(' ').split(' | ').map(s => s.split(' ')).filter(s => s).map(t => {
                        t.push(...excludes.map(s => '-' + s));
                        if (!seemsRadio) {
                            this.radioTerms.forEach(rterm => {
                                if (!t.some(cterm => cterm.substr(0, rterm.length) == rterm)) { // this radio term can mess with our search (specially AM)
                                    t.push('-' + rterm);
                                }
                            });
                        }
                        return t;
                    }).map(s => s.join(' ')).join(' | ').split(' ');
                }
                this.channelList.isChannelCache[chosen] = { name: chosen, terms: chTerms, alts, excludes, available: this.channelList.isDisplayed(chosen) };
            }
            if (tmsKey != chosen) {
                this.channelList.isChannelCache[tmsKey] = this.channelList.isChannelCache[chosen]
            }
            if (typeof (terms) == 'object' && !Array.isArray(terms)) {
                terms.isChannel = this.channelList.isChannelCache[chosen]
            }
            return this.channelList.isChannelCache[chosen]
        }
    }
    expandTerms(terms) {
        if (typeof (terms) == 'string') {
            terms = global.lists.tools.terms(terms)
        }
        let ch = this.isChannel(terms)
        if (ch) {
            return ch.terms;
        }
        return terms;
    }
    // Regional stations that retransmit the given channel (and, for a station
    // itself, its siblings), ready to be played as a live entry
    async getAffiliates(entry, limit = Infinity) {
        if (!entry || !this.channelList) return []
        let name = typeof entry === 'string' ? entry :
            entry.programme?.channel || entry.originalName || entry.name
        if (!name) return []

        const list = this.channelList
        const channel = this.isChannel(name)
        const affiliates = await list.getAffiliates(list.isAffiliate(name) ? name : channel?.name || name, limit)
        if (affiliates.length || !channel?.terms?.length) return affiliates

        // Renaming a channel keeps its original search terms. An exact network
        // name in those terms can still open the station list.
        const names = channel.terms.filter(term => !term.startsWith('-')).join(' ').split(' | ')
        for (const candidate of names) {
            const network = list.canonicalChannelName(candidate)
            if (network === name || network === candidate) continue
            const matches = await list.getAffiliates(network, limit)
            if (matches.length) return matches
        }
        return affiliates
    }
    async get(terms) {
        // Track channels.get() to detect hangs - this is called when opening metaEntry dialog
        return trackPromise((async () => {
            if (typeof (terms) == 'string') {
                terms = global.lists.tools.terms(terms);
            }
            console.warn('channels.get', terms);
            let entries = await global.lists.search(terms, {
                safe: !global.lists.parentalControl.lazyAuth(),
                type: 'live',
                limit: 1024
            })
            await this.trending.order(entries).then(es => entries = es).catch(err => console.error(err));
            return entries;
        })(), `channels.get(${typeof terms === 'string' ? terms : 'terms'})`, 15000)
    }
    // Fast live-search helper: returns name-matched channels ONLY, without
    // touching the EPG worker. Used by the search module to paint the channel
    // results right away and then merge the EPG "on air" hits in a second paint.
    async searchChannelsFast(terms, partial) {
        if (typeof (terms) == 'string') {
            terms = global.lists.tools.terms(terms)
        }

        if (!Array.isArray(terms)) {
            console.warn('searchChannels: terms is not an array after conversion:', terms)
            terms = []
        }

        const entries = []
        const already = {}
        const matchAll = !terms.length || (terms.length == 1 && terms[0] == '*')

        if (!this.channelList || !this.channelList.channelsIndex || typeof this.channelList.channelsIndex !== 'object') {
            console.warn('searchChannels: channelsIndex is not available')
            return []
        }

        const queryName = terms.join(' ')
        const canonical = this.channelList.canonicalChannelName(queryName)
        const isNetworkAlias = canonical !== queryName
        Object.keys(this.channelList.channelsIndex).sort().forEach(name => {
            if (typeof (already[name]) === 'undefined') {
                let channelTerms = this.channelList.channelsIndex[name]
                if (!Array.isArray(channelTerms)) {
                    console.warn('searchChannels: channelTerms for', name, 'is not an array:', channelTerms)
                    channelTerms = []
                }
                const score = matchAll || (isNetworkAlias && canonical === name) ? 1 : this.cmatch(channelTerms, terms, partial)
                if (score) {
                    already[name] = null
                    entries.push({
                        name,
                        terms: { name: this.channelList.channelsIndex[name] }
                    })
                }
            }
        })
        return entries
    }

    // Live channel search. Returns the name-matched channels (fast) merged with
    // the EPG "on air" programme hits that also match the terms, skipping the
    // channels already found by name. The EPG worker part can be slow; callers
    // that want a two-phase UI should first render searchChannelsFast() and then
    // append the hits returned here once they are ready.
    async searchChannels(terms, partial) {
        const entries = await this.searchChannelsFast(terms, partial)

        // Preserve the original early return: without the channel index there is
        // nothing to search for, so skip the (slow) EPG merge entirely.
        if (!this.channelList || !this.channelList.channelsIndex || typeof this.channelList.channelsIndex !== 'object') {
            return entries
        }

        const already = {}
        for (const e of entries) {
            if (e && typeof (e.name) == 'string') {
                already[e.name] = null
            }
        }

        let epgEntries = []
        try {
            if (typeof (terms) == 'string') {
                terms = global.lists.tools.terms(terms)
            }
            const epgResults = await this.epgSearch(terms, true)
            epgEntries = epgResults.map(e => {
                if (this.channelList.isAffiliate(e.programme.channel)) return
                const ch = this.isChannel(e.programme.channel)
                if (ch && ch.available === false) {
                    return; // paid channel, absent from a public-lists setup
                }
                if (ch && typeof (already[ch.name]) === 'undefined') {
                    already[ch.name] = null
                    if (e.details) {
                        e.details = e.details.replace(e.programme.channel, ch.name)
                    }
                    e.programme.channel = ch.name
                    return e
                }
            }).filter(e => !!e)
        } catch (err) {
            console.error(err)
        }

        return entries.concat(epgEntries)
    }
    entryTerms(e, expand) {
        let terms
        if (typeof (e.nameTerms) != 'undefined' && Array.isArray(e.nameTerms) && e.nameTerms.length) {
            terms = e.nameTerms
        } else if (typeof (e.terms) != 'undefined' && Array.isArray(e.terms) && e.terms.length) { // channel entry
            terms = e.terms
        } else if (e.originalName) {
            terms = global.lists.tools.terms(e.originalName)
        } else {
            terms = global.lists.tools.terms(e.programme ? e.programme.channel : e.name);
        }
        if (expand && !e.expanded) {
            terms = this.expandTerms(terms)
            e.expanded = true
        }
        if (!e.nameTerms) {
            e.nameTerms = terms
        }
        return terms
    }
    mergeStreams(oldStreams, newStreams) {
        // Merge old and new streams, keeping the order of oldStreams and adding any new ones at the end, unique by 'url'
        const merged = [...oldStreams];
        const oldUrls = new Set(oldStreams.map(s => s.url));
        newStreams.forEach(s => {
            if (!oldUrls.has(s.url)) {
                merged.push(s);
            }
        });
        return merged;
    }
    async toMetaEntryRenderer(e, _category, epgNow) {
        // Track toMetaEntryRenderer() to detect hangs - this opens the metaEntry dialog
        // Get channelName before wrapping to use in tracking name
        const channelNameForTracking = e.originalName || (e.programme ? e.programme.channel : (e.originalName || e.name));
        return trackPromise((async () => {
            let category, channelName = channelNameForTracking;
            if (_category === false) {
                category = false;
            } else if (_category && typeof (_category) == 'string') {
                category = _category;
            } else if (_category && typeof (_category) == 'object') {
                category = _category.name;
            } else {
                let c = this.getChannelCategory(e.originalName || e.name);
                if (c) {
                    category = c;
                } else {
                    category = false;
                }
            }
            let terms = this.entryTerms(e, true), streamsEntry, epgEntry, entries = [], moreOptions = [], url = e.url;
            let name = channelName
            if (!url || !url.match(new RegExp('mediaType=(video|audio|all)'))) {
                const ch = this.isChannel(name);
                if (ch) {
                    channelName = name = ch.name;
                    terms = ch.terms;
                }
                e.url = url = mega.build(name, { terms });
            }
            const autoplay = this.autoplay()

            // Track channels.get() which can be slow
            const streams = await trackPromise(this.get(terms), `channels.get(${name})`, 15000);
            streams.forEach((e, i) => {
                if (!streams[i].group) {
                    streams[i].group = category;
                }
            });
            if (autoplay) {
                if (streams.length) {
                    global.streamer.play(e, streams).catch(() => {});
                    return -1;
                } else {
                    throw lang.NONE_STREAM_FOUND;
                }
            } else {
                if (streams.length) {
                    let call = global.lists.mi.isRadio(channelName + ' ' + category) ? lang.LISTEN_NOW : lang.WATCH_NOW;
                    entries.push({
                        name: call,
                        type: 'action',
                        fa: 'fas fa-play-circle faclr-green',
                        url,
                        group: category,
                        action: async data => {
                            data.name = e.name;
                            const freshStreams = await this.get(terms)
                            const mergedStreams = this.mergeStreams(streams, freshStreams);
                            global.streamer.play(data, mergedStreams).catch(() => {});
                            this.watchNowAuto = menu.path;
                        }
                    })
                    streamsEntry = {
                        name: lang.STREAMS + ' (' + streams.length + ')',
                        type: 'group',
                        fa: 'fas fa-broadcast-tower',
                        renderer: async () => streams
                    }
                    epgEntry = {
                        name: lang.EPG,
                        type: 'group',
                        fa: this.epgIcon,
                        details: (epgNow && epgNow != category) ? epgNow : '',
                        renderer: this.epgChannelEntries.bind(this, e)
                    }
                } else {
                    const loaded = global.lists.loaded(true)
                    const name = loaded ? lang.NONE_STREAM_FOUND : lang.NO_LISTS_ADDED;
                    entries.push(Object.assign(this.emptyEntry, {
                        name,
                        fa: 'fas fa-exclamation-triangle faclr-red'
                    }));
                    if (global.lists.activeLists.my.length) {
                        global.lists.manager.checkListExpiral(global.lists.activeLists.my.map(source => ({ source }))).catch(err => console.error(err));
                    }
                }
            }
            if (entries.length) {
                let bookmarkable = { name: channelName, type: 'stream', label: e.group || '', url };
                if (this.bookmarks.has(bookmarkable)) {
                    entries.push({
                        type: 'action',
                        fa: 'fas fa-heart-broken',
                        name: lang.REMOVE_FROM.format(lang.BOOKMARKS),
                        action: () => {
                            this.bookmarks.remove(bookmarkable);
                            menu.refreshNow();
                            osd.show(lang.BOOKMARK_REMOVED.format(bookmarkable.name), 'fas fa-heart-broken', 'bookmarks', 'normal');
                        }
                    });
                } else {
                    entries.push({
                        type: 'action',
                        fa: 'fas fa-heart',
                        name: lang.ADD_TO.format(lang.BOOKMARKS),
                        action: () => {
                            this.bookmarks.add(bookmarkable);
                            menu.refreshNow();
                            osd.show(lang.BOOKMARK_ADDED.format(bookmarkable.name), 'fas fa-heart', 'bookmarks', 'normal');
                        }
                    });
                }
            }
            if (epgEntry) {
                entries.push(epgEntry);
            }
            if (streamsEntry) {
                moreOptions.push(this.shareChannelEntry(e));
                moreOptions.push(streamsEntry);
            }
            if (config.get('allow-edit-channel-list')) {
                const editEntry = this.editChannelEntry(e, category, { name: category ? lang.EDIT_CHANNEL : lang.EDIT, details: undefined, class: 'no-icon', fa: 'fas fa-edit', users: undefined, usersPercentage: undefined, path: undefined, url: undefined });
                moreOptions.push(editEntry);
            }
            moreOptions.push({
                type: 'action',
                fa: 'fas fa-globe',
                name: lang.CHANNEL_WEBSITE,
                action: () => {
                    this.goChannelWebsite(channelName).catch(e => menu.displayErr(e));
                }
            });
            entries.push({ name: lang.MORE_OPTIONS, type: 'select', fa: 'fas fa-ellipsis-v', entries: moreOptions });
            return entries.map(e => {
                if (e.renderer || e.entries) {
                    let originalRenderer = e.renderer || e.entries;
                    e.renderer = data => {
                        if (data.name != lang.WATCH_NOW) {
                            this.disableWatchNowAuto = true; // learn that the user is interested in other functions instead of watchNow directly
                        }
                        if (Array.isArray(originalRenderer)) {
                            return new Promise(resolve => resolve(originalRenderer));
                        } else {
                            return originalRenderer(data);
                        }
                    };
                }
                if (e.action) {
                    let originalAction = e.action;
                    e.action = data => {
                        if (data.name != lang.WATCH_NOW) {
                            this.disableWatchNowAuto = true; // learn that the user is interested in other functions instead of watchNow directly
                        }
                        return originalAction(data);
                    };
                }
                return e;
            });
        })(), `channels.toMetaEntryRenderer(${channelNameForTracking})`, 20000)
    }
    toMetaEntry(e, category, details) {
        if (!e || typeof e !== 'object') {
            return { name: 'Invalid Entry', type: 'action', fa: 'fas fa-exclamation-triangle' };
        }
        let meta = Object.assign({}, e), terms = this.entryTerms(e, true)
        if (typeof (meta.url) == 'undefined') {
            let name = e.name
            if (e.programme && e.programme.channel) {
                name = e.programme.channel
            }
            const ch = this.isChannel(name)
            if (ch && ch.name) {
                name = ch.name
                terms = ch.terms
            }
            meta.url = mega.build(name, { terms })
        }
        if (!meta.originalName) {
            meta.originalName = meta.name
        }
        const programme = meta.programme
        if (programme?.start > Date.now() / 1000) {
            const channel = programme.channel || meta.originalName
            meta.type = 'action'
            meta.fa = meta.fa || 'fas fa-play-circle'
            meta.action = () => this.epgProgramAction(programme.start, channel, programme, terms, programme.icon || meta.icon)
            delete meta.renderer
        } else if (mega.isMega(meta.url)) {
            const urlAtts = mega.parse(meta.url)
            let atts = Object.assign({}, urlAtts);
            Object.assign(atts, meta);
            if (['all', 'video'].includes(atts.mediaType)) {
                // terms used to look up the streams of this group; falls back to the
                // entry name when the mega:// url carries no terms
                let searchTerms = atts.terms
                if (typeof (searchTerms) == 'string') {
                    searchTerms = global.lists.tools.terms(searchTerms)
                }
                if (!Array.isArray(searchTerms) || !searchTerms.length) {
                    searchTerms = urlAtts.name ? global.lists.tools.terms(urlAtts.name) : null
                }
                if (!Array.isArray(searchTerms) || !searchTerms.length) {
                    searchTerms = terms
                }
                if (!Array.isArray(searchTerms) || !searchTerms.length) {
                    searchTerms = global.lists.tools.terms(atts.name)
                }
                Object.assign(meta, {
                    type: 'group',
                    class: 'entry-meta-stream',
                    fa: meta.fa || 'fas fa-play-circle', // keep the icon chosen by the caller (e.g. search terms use the magnifier)
                    renderer: async () => {
                        try {
                            const entries = await global.lists.search(searchTerms, {
                                type: atts.mediaType,
                                group: false,
                                safe: !global.lists.parentalControl.lazyAuth(),
                                limit: 1024
                            })
                            if (!entries || !entries.length) {
                                return [menu.emptyEntry(lang.NOT_FOUND)]
                            }
                            return entries
                        } catch (error) {
                            console.warn('Search failed in toMetaEntry renderer:', error.message);
                            return [menu.emptyEntry(lang.NOT_FOUND)]; // never open a blank page
                        }
                    }
                });
            } else {
                Object.assign(meta, {
                    type: 'select',
                    class: 'entry-meta-stream',
                    fa: meta.fa || 'fas fa-play-circle', // keep the icon chosen by the caller (e.g. search terms use the magnifier)
                    renderer: () => this.toMetaEntryRenderer(atts, category, details)
                });
            }
        }
        if (details) {
            meta.details = details
        }
        if (meta.path) {
            delete meta.path
        }
        return meta
    }
    async keywords() {
        let err, keywords = [], badChrs = ['|', '-']
        if (this.channelList) {
            const data = await this.channelList.get().catch(e => err = e)
            if (!err) {
                keywords.push(...Object.values(data).flat().map(n => this.channelList.expandName(n).terms).flat())
            }
            keywords = keywords.unique().filter(w => !badChrs.includes(w.charAt(0)))
        }
        return keywords
    }
    async entries() {
        if (!global.lists.loaded()) {
            return [global.lists.manager.updatingListsEntry()];
        }
        if (!this.channelList) {
            throw new Error('Channel list not loaded')
        }
        let list
        const publicMode = config.get('public-lists') && !(paths.ALLOW_ADDING_LISTS && global.lists.loaded(true))
        const editable = config.get('allow-edit-channel-list')
        const categories = await this.channelList.getCategories()
        if (publicMode) {
            list = []
            for (const category of Object.keys(categories)) {
                let chs = categories[category].entries.map(e => this.isChannel(e.name)).filter(e => !!e);
                const ret = await global.lists.has(chs, { partial: false });
                let entries = categories[category].entries.filter(e => ret[e.name]);
                entries = entries.map(e => this.toMetaEntry(e, categories[category]));
                list.push(...entries);
            }
            list = global.lists.tools.sort(list);
        } else {
            // A content profile narrows the app to its theme, so the Live page opens
            // straight on the profile category instead of a list of every category.
            const focused = await this.focusedProfileEntries()
            if (focused) {
                return focused
            }
            list = this.categoriesEntries()
        }
        editable && !publicMode && list.push(this.getCategoryEntry())
        publicMode || list.unshift(this.exportImportOption())
        publicMode && paths.ALLOW_ADDING_LISTS && list.unshift(global.lists.manager.noListsEntry())
        return list
    }
    categoriesEntries() { // category groups as shown by default on the Live page
        const categories = this.channelList.getCategories()
        let list = categories.map(category => {
            category.renderer = this.categoryRenderer(category)
            return category;
        });
        list = global.lists.tools.sort(list);
        list.push(this.allCategoriesEntry());
        return list
    }
    categoryRenderer(category) { // availability check + entry build for one category
        const editable = config.get('allow-edit-channel-list')
        return async (c, e) => {
            const start = Date.now();
            console.log('category.renderer', category.name, Date.now() - start);
            let chs = category.entries.map(e => this.isChannel(e.name)).filter(e => !!e);

            // Add timeout to prevent hanging on slow lists.has() calls
            let ret = {};
            try {
                const timeoutPromise = new Promise((_, reject) =>
                    setTimeout(() => reject(new Error(`lists.has timeout for category ${category.name}`)), 30000)
                );
                ret = await Promise.race([
                    global.lists.has(chs, { partial: false }),
                    timeoutPromise
                ]);
            } catch (err) {
                const isTimeout = err.message && err.message.includes('timeout');
                const errorMsg = isTimeout
                    ? `Timeout checking availability of channels in category "${category.name}". The operation took more than 30 seconds.`
                    : `Error checking availability of channels in category "${category.name}": ${err.message}`;

                console.warn(`category.renderer timeout/error for ${category.name}:`, err.message);

                // Show informative error message to user
                global.menu.displayErr(errorMsg);

                // Return empty result on timeout/error to prevent hanging
                ret = {};
            }

            console.log('global.lists.has', category.name, Date.now() - start);
            let entries = category.entries.filter(e => ret[e.name]);
            console.log('category.entries.filter', category.name, Date.now() - start);
            entries = entries.map(e => this.toMetaEntry(e, category));
            console.log('toMetaEntry', category.name, Date.now() - start);
            entries = this.sortCategoryEntries(entries);
            console.log('sortCategoryEntries', category.name, Date.now() - start);
            editable && entries.push(this.editCategoryEntry(c || category));
            console.log('editCategoryEntry', category.name, Date.now() - start);
            return entries;
        }
    }
    /**
     * Category matching the content profile in force, the one the Live page should
     * open on. When several categories match, the one with the most channels wins.
     */
    profileCategory(categories, code) {
        const profile = global.lists?.contentProfile
        if (!profile || typeof profile.compiled != 'function' || !code) {
            return null
        }
        const compiled = profile.compiled(code)
        const wanted = ((compiled && compiled.categories) || []).filter(Boolean)
        if (!wanted.length) {
            return null
        }
        const normalize = txt => String(txt || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
        const count = category => (Array.isArray(category?.entries) ? category.entries.length : 0)
        const hits = categories.filter(category => {
            const name = normalize(category?.name)
            return !!name && wanted.some(w => name == w || name.startsWith(w) || name.includes(' ' + w))
        })
        if (!hits.length) {
            return null
        }
        return hits.sort((a, b) => count(b) - count(a)).shift()
    }
    focusedCategoriesEntry() { // way back to every category while a profile is in force
        return {
            name: lang.ALL_CATEGORIES || lang.CATEGORIES || lang.ALL_CHANNELS,
            fa: 'fas fa-th-large',
            type: 'group',
            renderer: async () => this.categoriesEntries()
        }
    }
    async focusedProfileEntries() { // Live page opening straight on the profile category
        const profile = global.lists?.contentProfile
        if (!profile || typeof profile.effective != 'function') {
            return null
        }
        const code = profile.effective()
        if (!code) {
            return null // the general profile keeps every category listed
        }
        const focused = this.profileCategory(this.channelList.getCategories(), code)
        if (!focused) {
            return null
        }
        const entries = await this.categoryRenderer(focused)(null, null).catch(err => {
            console.error('focusedProfileEntries: failed to render category', focused.name, err)
            return null
        })
        if (!entries || !entries.length) {
            return null // nothing to show in this category: fall back to the full list
        }
        const editable = config.get('allow-edit-channel-list')
        const list = [this.focusedCategoriesEntry(), ...entries]
        editable && list.push(this.getCategoryEntry())
        list.unshift(this.exportImportOption())
        return list
    }
    allCategoriesEntry() {
        return {
            name: lang.ALL_CHANNELS,
            type: 'group',
            renderer: async () => {
                let entries = [], already = {};
                for (const category of this.channelList.getCategories()) {
                    category.entries.map(e => this.isChannel(e.name)).filter(e => {
                        if (!e || already[e.name])
                            return;
                        return already[e.name] = true;
                    }).forEach(e => {
                        const entry = this.toMetaEntry(e, category);
                        entry.details = category.name;
                        entries.push(entry);
                    });
                }
                entries = global.lists.tools.sort(entries);
                return entries;
            }
        };
    }
    sortCategoryEntries(entries) {
        entries = global.lists.tools.sort(entries);
        const policy = config.get('channels-list-smart-sorting')
        const adjust = e => {
            if (e.programme && e.programme.title) {
                if (!e.originalName) {
                    e.originalName = e.name
                }
                e.details = e.name
                e.name = e.programme.title
            }
            return e
        }
        /*
        0 = Focus on EPG data.
        1 = Focus on channels, without EPG images.
        2 = Focus on channels, with EPG images.
        */
        switch (policy) {
            case 1:
                break;
                entries = entries.map(e => {
                    delete e.programme;
                    return e;
                });
            case 2:
                break;
            default: // 0
                let noEPG = []
                entries = entries.filter(e => {
                    if (!e.programme) {
                        noEPG.push(e);
                        return false;
                    }
                    return true;
                });
                entries = global.lists.tools.sort(entries.map(adjust))
                entries.push(...noEPG);
                break;
        }
        return entries;
    }
    async importFile(data, channelList = this.channelList) {
        await channelList.setCategories(JSON.parse(String(data).replace(/^\uFEFF/, '')))
    }
    exportImportOption() {
        return {
            name: lang.EXPORT_IMPORT,
            type: 'group',
            fa: 'fas fa-file-import',
            entries: [
                {
                    name: lang.EXPORT,
                    type: 'action',
                    fa: 'fas fa-file-export',
                    action: async () => {
                        let err
                        const filename = 'categories.json', file = downloads.folder + '/' + filename
                        const json = JSON.stringify(this.channelList.getCategories(true), null, 3)
                        if (json) {
                            await fs.promises.writeFile(file, json, { encoding: 'utf-8' }).catch(e => err = e)
                            if (err) return menu.displayErr(err)
                            downloads.serve(file, true, false).catch(e => menu.displayErr(e))
                        } else {
                            menu.displayErr('No data to export')
                        }
                    }
                },
                {
                    name: lang.IMPORT,
                    type: 'action',
                    fa: 'fas fa-file-import',
                    action: async () => {
                        const channelList = this.channelList
                        try {
                            const file = await menu.chooseFile('application/json')
                            await this.importFile(await fs.promises.readFile(file, 'utf8'), channelList)
                            menu.refreshNow(true)
                        } catch (err) {
                            if (err !== 'File not selected') menu.displayErr(err)
                        }
                    }
                },
                {
                    name: lang.RESET,
                    type: 'action',
                    fa: 'fas fa-undo-alt',
                    action: async () => {
                        osd.show(lang.PROCESSING, 'fa-mega busy-x', 'options', 'persistent');
                        try {
                            await this.channelList.reset()
                            menu.refreshNow(true)
                            osd.show('OK', 'fas fa-check-circle faclr-green', 'options', 'normal')
                        } catch (err) {
                            osd.hide('options')
                            menu.displayErr(err)
                        }
                    }
                }
            ]
        };
    }
    options() {
        return new Promise((resolve, reject) => {
            let entries = [];
            if (config.get('allow-edit-channel-list')) {
                entries.push(this.editCategoriesEntry());
            }
            entries.push(this.exportImportOption());
            paths.ALLOW_ADDING_LISTS && entries.push(global.lists.manager.listsEntry(true));
            entries.push(...[
                {
                    name: lang.ALLOW_EDIT_CHANNEL_LIST,
                    type: 'check',
                    action: (e, checked) => {
                        config.set('allow-edit-channel-list', checked);
                        menu.refreshNow();
                    },
                    checked: () => {
                        return config.get('allow-edit-channel-list');
                    }
                },
                {
                    name: lang.ONLY_KNOWN_CHANNELS_IN_X.format(lang.TRENDING),
                    type: 'check',
                    action: (e, checked) => {
                        config.set('only-known-channels-in-trending', checked);
                        this.trending.update().catch(err => console.error(err));
                    },
                    checked: () => {
                        return config.get('only-known-channels-in-trending');
                    }
                },
                {
                    name: lang.SHOW_POPULAR_SEARCHES.format(lang.TRENDING),
                    type: 'check',
                    action: (e, checked) => {
                        config.set('popular-searches-in-trending', checked);
                        this.trending.update().catch(err => console.error(err));
                    },
                    checked: () => {
                        return config.get('popular-searches-in-trending');
                    }
                },
                {
                    name: lang.CHANNEL_LIST_SORTING,
                    type: 'select',
                    fa: 'fas fa-sort-alpha-down',
                    renderer: () => {
                        return new Promise((resolve, reject) => {
                            let def = config.get('channels-list-smart-sorting'), opts = [
                                {
                                    name: lang.FOCUS_ON_TV_SHOWS, type: 'action', selected: (def == 0), action: () => {
                                        config.set('channels-list-smart-sorting', 0);
                                    }
                                },
                                {
                                    name: lang.FOCUS_ON_CHANNELS_WITH_TV_SHOW_IMAGES, type: 'action', selected: (def == 1), action: () => {
                                        config.set('channels-list-smart-sorting', 1);
                                    }
                                },
                                {
                                    name: lang.FOCUS_ON_CHANNELS, type: 'action', selected: (def == 2), action: () => {
                                        config.set('channels-list-smart-sorting', 2);
                                    }
                                }
                            ];
                            resolve(opts);
                        });
                    }
                },
                {
                    name: lang.CHOOSE_WATCH_NOW_AUTOMATICALLY.format(lang.WATCH_NOW),
                    type: 'select',
                    fa: 'fas fa-step-forward',
                    renderer: () => {
                        return new Promise(resolve => {
                            let def = config.get('watch-now-auto'), opts = [
                                {
                                    name: lang.AUTO, type: 'action', selected: (def == 'auto'), action: data => {
                                        config.set('watch-now-auto', 'auto');
                                    }
                                },
                                {
                                    name: lang.ALWAYS, type: 'action', selected: (def == 'always'), action: data => {
                                        config.set('watch-now-auto', 'always');
                                    }
                                },
                                {
                                    name: lang.NEVER, type: 'action', selected: (def == 'never'), action: data => {
                                        config.set('watch-now-auto', 'never');
                                    }
                                }
                            ];
                            resolve(opts);
                        });
                    }
                }
            ]);
            resolve(entries);
        });
    }
    async groupsRenderer(type, opts = {}) {
        // Performance optimization: Early return for loading state
        if (!global.lists.loaded()) {
            return [global.lists.manager.updatingListsEntry()];
        }

        const isSeries = type == 'series';
        // Parental control is always active (block behavior) - acpolicy kept for compatibility
        const acpolicy = 'block';

        // Performance optimization: Async group loading
        let groups = await global.lists.groups(type ? [type] : ['series', 'vod'], opts.myListsOnly);

        if (!groups.length && !global.lists.loaded(true)) {
            if (paths.ALLOW_ADDING_LISTS) {
                return [global.lists.manager.noListsEntry()];
            }
            return [];
        }

        // Performance optimization: Apply parental filter early to reduce processing
        groups = this.applyParentalFilter(groups, acpolicy);

        // Remove standalone groups whose name matches the last segment of a nested group
        // (e.g. standalone '1ª TEMPORADA' is removed when 'AGENTE 86/1ª TEMPORADA' exists)
        const nestedLeaves = new Set();
        const seasonNameRe = /^(\d+[ª°]?\s*(TEMPORADA|SEASON|TEMP|SERIE|SÉRIE)|S\d{2}|T\d{2}|(TEMPORADA|SEASON)\s+\d+)$/i;
        groups.forEach(g => {
            const parts = (g.group || '').split('/');
            if (parts.length > 1) {
                nestedLeaves.add(parts[parts.length - 1].trim().toLowerCase());
            }
        });
        if (nestedLeaves.size > 0) {
            groups = groups.filter(g => {
                const isStandalone = !(g.group || '').includes('/');
                const nameLower = (g.name || '').trim().toLowerCase();
                if (!nameLower) return true;
                // Remove standalone groups whose name is a duplicate of a nested leaf
                if (isStandalone && nestedLeaves.has(nameLower)) return false;
                // Also remove nested groups whose last segment looks like a season name
                // (they clutter the top level; the parent series is shown via details)
                if (!isStandalone && seasonNameRe.test(nameLower)) return false;
                return true;
            });
        }

        // Folders that fit the content profile come first, and the folder wall is
        // capped so a huge community list does not open on hundreds of folders.
        const ranking = this.rankProfileGroups(groups);
        groups = ranking.visible;

        // Performance optimization: Async group processing with batching
        const groupToEntry = (group) => this.groupEntry(group, acpolicy, isSeries);

        // Performance optimization: Process groups in batches to avoid blocking
        const processGroupsBatch = async (groupsBatch) => {
            const batchSize = 10; // Process 10 groups at a time
            const results = [];

            for (let i = 0; i < groupsBatch.length; i += batchSize) {
                const batch = groupsBatch.slice(i, i + batchSize);
                const batchPromises = batch.map(group =>
                    Promise.resolve(groupToEntry(group)).catch(err => {
                        console.error('Error processing group:', group.name, err);
                        return null;
                    })
                );

                const batchResults = await Promise.all(batchPromises);
                results.push(...batchResults.filter(result => result !== null));

                // Performance optimization: Yield control to prevent blocking
                if (i + batchSize < groupsBatch.length) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }

            return results;
        };

        // Performance optimization: Process all groups asynchronously
        let pentries = await processGroupsBatch(groups);

        // Performance optimization: Conditional deepify with error handling
        if (opts.deepify !== false) {
            try {
                const deepEntries = await global.lists.tools.deepify(pentries).catch(err => {
                    console.error('Deepify error:', err);
                    return pentries; // Fallback to original entries
                });
                if (Array.isArray(deepEntries)) {
                    pentries = deepEntries;
                }
            } catch (err) {
                console.error('Deepify processing error:', err);
            }
        }

        // Folders left out of the first page stay reachable through one folder
        if (ranking.hidden.length) {
            pentries.push(this.moreGroupsEntry(ranking.hidden, acpolicy, isSeries));
        }

        return pentries;
    }

    /** Menu entry for a single list folder (group). */
    groupEntry(group, acpolicy, isSeries) {
        const name = group.name;

        // FIXED: Prevent recursive concatenation in details field
        let details = '';
        if (group.group && group.group !== name) {
            // Split the group path and filter out the current name to avoid recursion
            const pathParts = group.group.split('/');
            const filteredParts = pathParts.filter(n => n && n !== name);

            // Remove duplicate consecutive parts to prevent recursive concatenation
            const uniqueParts = [];
            let lastPart = '';
            for (const part of filteredParts) {
                if (part !== lastPart) {
                    uniqueParts.push(part);
                    lastPart = part;
                }
            }

            details = uniqueParts.join(' &middot; ');
        }

        return {
            name,
            details,
            type: 'group',
            icon: isSeries ? group.icon : undefined,
            safe: true,
            class: isSeries ? 'entry-cover' : undefined,
            fa: isSeries ? 'fas fa-play-circle' : undefined,
            renderer: async () => {
                // Performance optimization: Lazy loading with error handling
                return this.renderGroupEntries(group, acpolicy, isSeries);
            }
        };
    }

    /** Folder holding the folders that did not fit in the first page. */
    moreGroupsEntry(groups, acpolicy, isSeries) {
        return {
            name: lang.MORE + ' (' + groups.length + ')',
            details: '',
            type: 'group',
            fa: 'fas fa-folder-open',
            renderer: async () => {
                const entries = [];
                for (const group of groups) {
                    try {
                        entries.push(this.groupEntry(group, acpolicy, isSeries));
                    } catch (err) {
                        console.error('Error processing group:', group.name, err);
                    }
                }
                return entries;
            }
        };
    }

    /**
     * Order folders by how well they fit the content profile and cap how many
     * are shown at once. The rest stays reachable through the "More" folder.
     */
    rankProfileGroups(groups) {
        const limit = this.groupsLimit();
        const profile = global.lists && global.lists.contentProfile;
        if (!profile || typeof (profile.planGroups) != 'function') {
            return { visible: groups.slice(0, limit), hidden: groups.slice(limit) };
        }
        return profile.planGroups(groups, limit);
    }

    /** How many folders the "Movies & Series" category shows before "More". */
    groupsLimit() {
        const value = parseInt(config.get('category-groups-limit'), 10);
        if (isNaN(value) || value <= 0) {
            return 48;
        }
        return Math.max(8, Math.min(200, value));
    }

    // Performance optimization: Extracted parental filter function
    applyParentalFilter(entries, acpolicy) {
        return global.lists.parentalControl.filter(entries);
    }

    // Performance optimization: Extracted group rendering function with async processing
    async renderGroupEntries(group, acpolicy, isSeries) {
        try {
            let entries = await global.lists.group(group).catch(e => {
                console.error('Error loading group entries:', e);
                menu.displayErr(e);
                return [];
            });

            if (!Array.isArray(entries) || entries.length === 0) {
                // If no direct entries, still check for sub-groups
                entries = [];
            }

            // Find sub-groups (e.g. seasons) nested under this group
            // e.g. for group 'AGENTE 86', find 'AGENTE 86/1ª TEMPORADA'
            const groupPrefix = (group.group || '') + '/'
            const allGroups = await global.lists.groups(['series', 'vod'], false).catch(() => [])
            const subGroups = allGroups.filter(g => {
                return g.url === group.url && g.group.startsWith(groupPrefix) && g.group !== group.group
            })

            console.warn('entries before chunking', entries.length);

            // Performance optimization: Process entries in smaller chunks
            const CHUNK_SIZE = 20;
            let processedEntries = [];

            for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
                const chunk = entries.slice(i, i + CHUNK_SIZE);

                // Performance optimization: Process chunk asynchronously
                const processedChunk = await this.processEntriesChunk(chunk, group, isSeries);
                processedEntries.push(...processedChunk);

                // Performance optimization: Yield control between chunks
                if (i + CHUNK_SIZE < entries.length) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }

            console.warn('entries after chunking', processedEntries.length);

            // Performance optimization: Apply filters and sorting
            processedEntries = this.applyParentalFilter(processedEntries, acpolicy);
            processedEntries = processedEntries.sortByProp('name');

            console.warn('entries after filtering and sorting', processedEntries.length);

            // Performance optimization: Conditional deepify
            // Skip deepify for sub-groups (those whose group path already has '/')
            // because all entries are already scoped to that exact group — deepify
            // would try to re-nest them and create conflicting 'path' properties
            const isSubGroup = (group.group || '').includes('/')
            if (!isSubGroup && processedEntries.length > 0) {
                try {
                    const deepEntries = await global.lists.tools.deepify(processedEntries, { source: group.url }).catch(err => {
                        console.error('Deepify error in renderGroupEntries:', err);
                        return processedEntries;
                    });
                    if (Array.isArray(deepEntries)) {
                        console.warn('entries after deepify', deepEntries.length, deepEntries);
                        processedEntries = deepEntries.length === 1 && deepEntries[0]?.entries ? deepEntries[0].entries : deepEntries;
                    }
                } catch (err) {
                    console.error('Deepify processing error in renderGroupEntries:', err);
                }
            }

            // Append sub-group entries AFTER deepify (avoid path conflicts from deepify restructuring)
            if (subGroups.length > 0) {
                const subEntries = subGroups.map(sg => {
                    const sgName = sg.group.slice(groupPrefix.length)
                    return {
                        name: sgName,
                        details: '',
                        type: 'group',
                        safe: true,
                        icon: isSeries ? sg.icon : undefined,
                        renderer: async () => {
                            return this.renderGroupEntries(sg, acpolicy, isSeries)
                        }
                    }
                })
                subEntries.sortByProp('name')
                processedEntries.push(...subEntries)
            }

            return processedEntries;
        } catch (err) {
            console.error('Error in renderGroupEntries:', err);
            return [];
        }
    }

    // Performance optimization: Process entries chunk with error handling
    async processEntriesChunk(chunk, group, isSeries) {
        const results = [];

        for (const entry of chunk) {
            try {
                let processedEntry = entry;

                // Performance optimization: Handle nested entries efficiently
                if (entry.entries) {
                    processedEntry = entry.entries;
                } else if (typeof (entry.renderer) == 'function') {
                    processedEntry = await entry.renderer(entry);
                } else if (typeof (entry.renderer) == 'string') {
                    processedEntry = await storage.get(entry.renderer);
                }

                if (Array.isArray(processedEntry)) {
                    results.push(...processedEntry);
                } else if (processedEntry) {
                    results.push(processedEntry);
                }
            } catch (err) {
                console.error('Error processing entry:', entry.name, err);
                // Continue processing other entries
            }
        }

        return results;
    }
    async hook(entries, path) {
        if (!path) {
            const liveEntry = { name: lang.LIVE, side: true, fa: 'fas fa-broadcast-tower', details: lang.ALL_CHANNELS, type: 'group', renderer: this.entries.bind(this) }
            const searchEntry = {
                name: lang.SEARCH, side: true, fa: 'fas fa-search', type: 'action', action: () => {
                    process.nextTick(() => renderer.ui.emit('omni-show'))
                }
            };
            insertEntry(liveEntry, entries, [lang.MY_LISTS, lang.TOOLS, lang.SEARCH]);
            insertEntry(searchEntry, entries, [lang.MY_LISTS, lang.TOOLS], [lang.TRENDING, lang.LIVE, lang.CATEGORY_MOVIES_SERIES]);
            if (paths.ALLOW_ADDING_LISTS) {
                const moviesEntry = {
                    name: lang.CATEGORY_MOVIES_SERIES,
                    side: true, fa: 'fas fa-film', details: '', type: 'group',
                    renderer: () => this.groupsRenderer('')
                };
                insertEntry(moviesEntry, entries, [lang.OPTIONS, lang.TOOLS, lang.SEARCH], [lang.LIVE]);
            }
        }
        return entries;
    }
}

export default (global.channels || (global.channels = new Channels()))
