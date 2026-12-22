import osd from '../../osd/osd.js'
import lang from '../../lang/lang.js';
import { EventEmitter } from 'node:events';
import countries from '@edenware/countries';
import cloud from '../../cloud/cloud.js';
import config from '../../config/config.js';
import renderer from '../../bridge/bridge.js';
import storage from '../../storage/storage.js';
import { insertEntry, kfmt, listNameFromURL } from '../../utils/utils.js';
import pLimit from 'p-limit';
import ready from '../../ready/ready.js';
import list from 'postcss/lib/list';

const FreeTVMap = {
    'al': ['playlist_albania.m3u8'],
    'ad': ['playlist_andorra.m3u8'],
    'ar': ['playlist_argentina.m3u8', 'playlist_zz_news_ar.m3u8', 'playlist_zz_documentaries_ar.m3u8'],
    'am': ['playlist_armenia.m3u8'],
    'au': ['playlist_australia.m3u8'],
    'at': ['playlist_austria.m3u8'],
    'az': ['playlist_azerbaijan.m3u8'],
    'by': ['playlist_belarus.m3u8'],
    'be': ['playlist_belgium.m3u8'],
    'ba': ['playlist_bosnia_and_herzegovina.m3u8'],
    'br': ['playlist_brazil.m3u8'],
    'bg': ['playlist_bulgaria.m3u8'],
    'ca': ['playlist_canada.m3u8'],
    'td': ['playlist_chad.m3u8'],
    'cl': ['playlist_chile.m3u8'],
    'cn': ['playlist_china.m3u8'],
    'cr': ['playlist_costa_rica.m3u8'],
    'hr': ['playlist_croatia.m3u8'],
    'cy': ['playlist_cyprus.m3u8'],
    'cz': ['playlist_czech_republic.m3u8'],
    'dk': ['playlist_denmark.m3u8'],
    'do': ['playlist_dominican_republic.m3u8'],
    'eg': ['playlist_egypt.m3u8'],
    'ee': ['playlist_estonia.m3u8'],
    'fo': ['playlist_faroe_islands.m3u8'],
    'fi': ['playlist_finland.m3u8'],
    'fr': ['playlist_france.m3u8'],
    'ge': ['playlist_georgia.m3u8'],
    'de': ['playlist_germany.m3u8'],
    'gr': ['playlist_greece.m3u8'],
    'gl': ['playlist_greenland.m3u8'],
    'hk': ['playlist_hong_kong.m3u8', 'playlist_hongkong.m3u8'],
    'hu': ['playlist_hungary.m3u8'],
    'is': ['playlist_iceland.m3u8'],
    'id': ['playlist_indonesia.m3u8'],
    'in': ['playlist_india.m3u8'],
    'ir': ['playlist_iran.m3u8'],
    'iq': ['playlist_iraq.m3u8'],
    'ie': ['playlist_ireland.m3u8'],
    'il': ['playlist_israel.m3u8'],
    'it': ['playlist_italy.m3u8'],
    'jp': ['playlist_japan.m3u8'],
    'kz': ['playlist_kazakhstan.m3u8'],
    'ke': ['playlist_kenya.m3u8'],
    'kr': ['playlist_korea.m3u8'],
    'xk': ['playlist_kosovo.m3u8'],
    'lv': ['playlist_latvia.m3u8'],
    'lb': ['playlist_lebanon.m3u8'],
    'lt': ['playlist_lithuania.m3u8'],
    'lu': ['playlist_luxembourg.m3u8'],
    'mo': ['playlist_macau.m3u8'],
    'mt': ['playlist_malta.m3u8'],
    'mx': ['playlist_mexico.m3u8'],
    'md': ['playlist_moldova.m3u8'],
    'mc': ['playlist_monaco.m3u8'],
    'mn': ['playlist_mongolia.m3u8'],
    'me': ['playlist_montenegro.m3u8'],
    'nl': ['playlist_netherlands.m3u8'],
    'ng': ['playlist_nigeria.m3u8'],
    'kp': ['playlist_north_korea.m3u8'],
    'mk': ['playlist_north_macedonia.m3u8'],
    'no': ['playlist_norway.m3u8'],
    'py': ['playlist_paraguay.m3u8'],
    'pe': ['playlist_peru.m3u8'],
    'pl': ['playlist_poland.m3u8'],
    'pt': ['playlist_portugal.m3u8'],
    'qa': ['playlist_qatar.m3u8'],
    'ro': ['playlist_romania.m3u8'],
    'ru': ['playlist_russia.m3u8'],
    'sm': ['playlist_san_marino.m3u8'],
    'sa': ['playlist_saudi_arabia.m3u8'],
    'rs': ['playlist_serbia.m3u8'],
    'sk': ['playlist_slovakia.m3u8'],
    'si': ['playlist_slovenia.m3u8'],
    'so': ['playlist_somalia.m3u8'],
    'es': ['playlist_spain.m3u8', 'playlist_spain_vod.m3u8', 'playlist_zz_news_es.m3u8'],
    'se': ['playlist_sweden.m3u8'],
    'ch': ['playlist_switzerland.m3u8'],
    'tw': ['playlist_taiwan.m3u8'],
    'tt': ['playlist_trinidad.m3u8'],
    'tr': ['playlist_turkey.m3u8'],
    'tm': ['playlist_turkmenistan.m3u8'],
    'gb': ['playlist_uk.m3u8'],
    'ua': ['playlist_ukraine.m3u8'],
    'ae': ['playlist_united_arab_emirates.m3u8'],
    'us': ['playlist_usa.m3u8', 'playlist_usa_vod.m3u8'],
    've': ['playlist_venezuela.m3u8']
}

class PublicLists extends EventEmitter {
    constructor(master) {
        super()
        this.master = master
        this.data = {}
        this.baseListsLoaded = false
        this.type = 'public'
        this.id = 'public-lists'
        this.ready = ready()
        this.countries = countries

        this._unsubConfigure = cloud.sync('configure', c => {
            this.mergeConfiguredLists(c);
        });

        this.load().catch(err => console.error(err))
        renderer.ready(async () => {
            global.menu.addFilter(this.hook.bind(this))
        })
    }
    mergeConfiguredLists(configure) {
        const extras = configure && configure['Free-IPTV-Extras'];
        if (!extras || typeof extras !== 'object') return;
        Object.entries(extras).forEach(([code, value]) => {
            const urls = Array.isArray(value) ? value : [value];
            if (!this.data[code]) this.data[code] = [];
            urls.filter(url => typeof url === 'string' && url.trim()).forEach(url => {
                if (!this.data[code].includes(url)) this.data[code].push(url);
            });
        });
    }
    async load() {
        if (!this.baseListsLoaded) {
            Object.keys(FreeTVMap).forEach(code => {
                if (!this.data[code])
                    this.data[code] = [];
                FreeTVMap[code].map(n => 'https://github.com/Free-TV/IPTV/raw/master/playlists/' + n).forEach(url => {
                    if (!this.data[code].includes(url)) this.data[code].push(url);
                });
            });
            this.baseListsLoaded = true;
            await cloud.get('configure').then(c => {
                this.mergeConfiguredLists(c);
            }).catch(err => console.error(err));
        }
        this.ready.done()
    }
    // Playlists that are not tied to a country (news, movies, documentaries...). They are
    // used when none of the active countries has a playlist of its own.
    genericLists() {
        const base = 'https://github.com/Free-TV/IPTV/raw/master/playlists/'
        const files = [
            'playlist_zz_news_en.m3u8',
            'playlist_zz_documentaries_en.m3u8',
            'playlist_zz_movies.m3u8',
            'playlist_zz_music_en.m3u8'
        ]
        if (lang.locale == 'es') files.push('playlist_zz_news_es.m3u8')
        if (lang.locale == 'ar') files.push('playlist_zz_news_ar.m3u8', 'playlist_zz_documentaries_ar.m3u8')
        if (lang.locale == 'it') files.push('playlist_zz_vod_it.m3u8')
        return files.map(file => base + file)
    }
    async discovery(adder) {
        await this.ready()
        let locs = await lang.getActiveCountries().catch(err => console.error(err));
        if (!Array.isArray(locs) || !locs.length) {
            locs = [lang.countryCode]
        }
        let lists = locs.map(code => this.data[code]).flat().filter(c => c);
        if (!lists.length) { // no playlist for these countries, fall back to the worldwide lists
            lists = this.genericLists()
        }
        if (lists.length) {
            const maxLists = 48, factor = 0.9 // factor here adds some gravity to grant higher priority to community lists instead
            if (lists.length > maxLists) {
                lists = lists.slice(0, maxLists)
            }
            if (!adder) return lists
            const ret = lists.map((list, i) => {
                return { type: 'public', url: list, health: factor * (1 - (i * (1 / lists.length))) }
            })
            adder && adder(ret)
            return ret
        }
        return []
    }
    async entries(local, silent, flat = false) {
        await this.ready();
        let entries = Object.keys(this.data);
        entries.unshift(lang.countryCode);
        if (local === true) {
            let locs = await lang.getActiveCountries().catch(err => console.error(err));
            entries = entries.filter(e => locs.includes(e));
        }
        entries = entries.unique().map(countryCode => {
            return {
                name: this.countries.getCountryName(countryCode, lang.locale),
                type: 'group',
                url: this.data[countryCode],
                countryCode,
                renderer: async () => {
                    let err, finished
                    const ret = [], limit = pLimit(2)
                    const promises = this.data[countryCode].map(url => {
                        return limit(async () => {
                            if (finished) return
                            let es = await this.master.lists.manager.renderList({url}, {
                                flat,
                                raw: true,
                                fetch: true,
                                expand: true,
                                silent: silent === true
                            }).catch(e => err = e)
                            if (Array.isArray(es)) {
                                ret.push(...es.filter(e => e.name != lang.EMPTY));
                            }
                        })
                    })
                    await Promise.allSettled(promises)
                    finished = true
                    silent || osd.hide('list-open');
                    if (err) throw err;
                    const ret2 = this.master.lists.tools.sort(ret)
                    return ret2
                }
            };
        });
        paths.ALLOW_ADDING_LISTS || entries.unshift(this.infoEntry());
        return entries;
    }
    entry() {
        return {
            name: lang.PUBLIC_LISTS, type: 'group', fa: 'fas fa-broadcast-tower',
            renderer: async () => {
                const toggle = config.get('public-lists') ? 'fas fa-toggle-on' : 'fas fa-toggle-off';
                const options = [
                    {
                        name: lang.ACCEPT_LISTS, details: '', type: 'select', fa: toggle, renderer: async () => {
                            const def = config.get('public-lists')
                            return [
                                {
                                    name: lang.YES,
                                    value: 'yes'
                                },
                                {
                                    name: lang.ONLY,
                                    value: 'only'
                                },
                                {
                                    name: lang.NO,
                                    value: ''
                                }
                            ].map(n => {
                                return {
                                    name: n.name,
                                    type: 'action',
                                    selected: def == n.value,
                                    action: async () => {
                                        config.set('public-lists', n.value)
                                        await global.channels.load(true).catch(err => console.error(err))
                                        process.nextTick(() => global.menu.refreshNow())
                                    }
                                }
                            })
                        }
                    }
                ];
                if(config.get('public-lists')) {
                    options.push({
                        name: lang.RECEIVED_LISTS,
                        details: lang.SHARED_AND_LOADED,
                        fa: 'fas fa-users',
                        type: 'group',
                        renderer: this.receivedListsEntries.bind(this)
                    })
                    options.push(this.countriesEntry())
                }
                options.push(this.infoEntry())
                return options
            }
        };
    }
    infoEntry() {
        return {
            name: lang.LEGAL_NOTICE,
            fa: 'fas fa-info-circle',
            type: 'action',
            action: this.showInfo.bind(this)
        };
    }
    countriesEntry() {
        return {
            name: lang.COUNTRIES,
            fa: 'fas fa-globe',
            details: lang.ALL,
            type: 'group',
            renderer: this.entries.bind(this)
        };
    }
    equalizeListsRelevance(lists) { // should return ordered array by relevance/score descending
        if (!Object.keys(lists).length) return []
        const max = Math.max(...Object.values(lists).map(l => l.score || 0))
        return Object.entries(lists)
            .sort(([, a], [, b]) => (b.score || 0) - (a.score || 0))
            .map(([key, value]) => ({
                key,
                ...value,
                score: value.score ? value.score / max : 0
            }))
    }
    async receivedListsEntries() {
        const info = await this.master.lists.info()
        const equalizedLists = this.equalizeListsRelevance(info)
            .filter(list => list.origin === 'public')
            .map(({ key: url, score, length }) => {
                const data = this.master.details(url)
                if (!data) {
                    console.error('LIST NOT FOUND ' + url)
                    return null
                }

                const name = data.name || listNameFromURL(url)
                const details = [
                    data.author,
                    `${lang.RELEVANCE}: ${Math.round(score * 100)}%`,
                    `<i class="fas fa-play-circle" aria-label="hidden"></i> ${kfmt(data.length || length || 0, 1)}`
                ].filter(Boolean).join(' &middot; ')

                return {
                    name,
                    url,
                    icon: data.icon,
                    details,
                    fa: 'fas fa-satellite-dish',
                    type: 'group', 
                    class: 'skip-testing',
                    renderer: this.master.lists.manager.renderList.bind(this.master.lists.manager)
                }
            })
            .filter(Boolean)

        if (!equalizedLists.length) {
            if (!this.master.lists.loaded()) {
                return [this.master.lists.manager.updatingListsEntry()]
            }
            
            if (Object.keys(this.master.lists.lists).length) {
                return [{ 
                    name: lang.EMPTY,
                    fa: 'fas fa-info-circle',
                    type: 'action',
                    class: 'entry-empty'
                }]
            }

            return [this.master.lists.manager.noListsRetryEntry()]
        }

        return equalizedLists
    }
    async hook(entries, path) {
        if (path.split('/').pop() == lang.MY_LISTS) {
            insertEntry(this.entry(), entries, [], lang.ADD_LIST);
        } else if (path == '') {
            if (!paths.ALLOW_ADDING_LISTS) {
                insertEntry(this.countriesEntry(), entries, [lang.TOOLS], [lang.TREENDING]);
            }
        }
        return entries;
    }
    async showInfo() {
        global.menu.dialog([
            { template: 'question', text: lang.PUBLIC_LISTS, fa: 'fas fa-users' },
            { template: 'message', text: lang.PUBLIC_LISTS_INFO },
            { template: 'option', text: 'OK', id: 'ok', fa: 'fas fa-check-circle' },
            { template: 'option', text: lang.KNOW_MORE, id: 'know', fa: 'fas fa-info-circle' }
        ], 'ok').then(ret => {
            if (ret == 'know') {
                renderer.ui.emit('open-external-url', 'https://github.com/EdenwareApps/Free-IPTV-Extras');
            }
        }).catch(err => console.error(err));
    }
}
export default PublicLists;
