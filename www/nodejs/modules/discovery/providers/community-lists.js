import lang from "../../lang/lang.js";
import pLimit from "p-limit";
import cloud from "../../cloud/cloud.js";
import { EventEmitter } from 'node:events';
import { insertEntry, kfmt, listNameFromURL } from "../../utils/utils.js";
import config from "../../config/config.js"
import renderer from '../../bridge/bridge.js'
import menu from '../../menu/menu.js'

class CommunityLists extends EventEmitter {
    constructor(master) {
        super()
        this.master = master
        this.type = 'community'
        this.id = 'community-lists'
        this.forceRefreshFlag = false
        renderer.ready(() => menu.addFilter(this.hook.bind(this)));
    }
    setForceRefresh(enable = true) {
        this.forceRefreshFlag = enable === true
    }
    async discovery(adder) {
        let ret = []
        if (paths.ALLOW_COMMUNITY_LISTS) {
            const limit = pLimit(2)
            const parseUsersCount = s => parseInt(s.split(' ').shift().replace('.', ''));
            let locs = await lang.getActiveCountries().catch(err => {
                console.warn('[CommunityLists] active country lookup failed; falling back to interface country:', err);
                return [];
            });
            if (!Array.isArray(locs) || !locs.length) locs = [lang.countryCode].filter(Boolean);
            const solved = [];
            await Promise.allSettled(locs.map((loc, i) => {
                return async () => {
                    const scoreLimit = 1 - (i * (1 / locs.length));
                    const cloudOpts = this.forceRefreshFlag ? { bypassCache: true } : undefined
                    let maxUsersCount = -1, lists = await cloud.get('sources/'+ loc, cloudOpts).catch(err => console.error(err));
                    solved.push(loc)
                    if(Array.isArray(lists)) {
                        lists = lists.map(list => {
                            const usersCount = parseUsersCount(list.label);
                            if (maxUsersCount == -1) {
                                maxUsersCount = usersCount;
                            }
                            list.type = 'community';
                            list.health = scoreLimit * (usersCount / maxUsersCount);
                            return list;
                        })
                        adder && adder(lists)
                        ret = ret.concat(lists)
                    }
                }
            }).map(limit))
        }
        this.forceRefreshFlag = false
        return ret
    }
    showInfo() {
        menu.dialog([
            { template: 'question', text: lang.COMMUNITY_LISTS, fa: 'fas fa-users' },
            { template: 'message', text: lang.IPTV_INFO + "\r\n" + lang.TOS_CONTENT },
            { template: 'option', text: 'OK', id: 'ok', fa: 'fas fa-check-circle' },
            { template: 'option', text: lang.KNOW_MORE, id: 'know', fa: 'fas fa-info-circle' }
        ], 'ok').then(ret => {
            if (ret == 'know') {
                renderer.ui.emit('open-external-url', 'https://megacubo.net/tos');
            }
        }).catch(err => console.error(err));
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
            .filter(list => list.origin === 'community')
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
        if (paths.ALLOW_COMMUNITY_LISTS && path.split('/').pop() == lang.MY_LISTS) {
            insertEntry(this.entry(), entries, [], [lang.ADD_LIST, lang.PUBLIC_LISTS]);
        }
        return entries;
    }
    entry() {
        return {
            name: lang.COMMUNITY_LISTS, type: 'group', fa: 'fas fa-users', details: lang.LIST_SHARING,
            renderer: async () => {
                let options = [
                    { name: lang.ACCEPT_LISTS, type: 'check', details: lang.LIST_SHARING, action: (data, checked) => {
                            if (checked) {
                                renderer.ui.emit('dialog', [
                                    { template: 'question', text: lang.COMMUNITY_LISTS, fa: 'fas fa-users' },
                                    { template: 'message', text: lang.ASK_COMMUNITY_LIST },
                                    { template: 'option', id: 'back', fa: 'fas fa-times-circle', text: lang.BACK },
                                    { template: 'option', id: 'agree', fa: 'fas fa-check-circle', text: lang.I_AGREE }
                                ], 'lists-manager', 'back', true)
                            } else {
                                config.set('community-mode-lists-amount', 0)
                                menu.refreshNow(true) // epg options path
                            }
                        }, checked: () => {
                            return config.get('community-mode-lists-amount') > 0
                        } }
                ]
                if (config.get('community-mode-lists-amount') > 0) {
                    options.push({
                        name: lang.RECEIVED_LISTS,
                        details: lang.SHARED_AND_LOADED,
                        fa: 'fas fa-users',
                        type: 'group',
                        renderer: this.receivedListsEntries.bind(this)
                    })
                    options.push({
                        name: lang.AMOUNT_OF_LISTS,
                        'dialog-details': lang.AMOUNT_OF_LISTS_HINT,
                        type: 'slider',
                        fa: 'fas fa-cog',
                        mask: '{0} ' + lang.COMMUNITY_LISTS.toLowerCase(),
                        value: () => {
                            return config.get('community-mode-lists-amount');
                        },
                        range: { start: 5, end: 72 },
                        action: (data, value) => {
                            config.set('community-mode-lists-amount', value);
                        }
                    })
                    options.push({
                        name: lang.LEGAL_NOTICE,
                        fa: 'fas fa-info-circle',
                        type: 'action',
                        action: this.showInfo.bind(this)
                    })
                }
                return options
            }
        };
    }
}
export default CommunityLists;
