import lang from "../lang/lang.js";
import storage from '../storage/storage.js'
import { EventEmitter } from 'node:events';
import Limiter from "../limiter/limiter.js";
import PublicListsProvider from "./providers/public-lists.js";
import CommunityListsProvider from "./providers/community-lists.js";
import CommunityListsIPTVOrgProvider from "./providers/community-lists-iptv-org.js";
import config from "../config/config.js"
import renderer from '../bridge/bridge.js'
import ready from '../ready/ready.js'

class ListsDiscovery extends EventEmitter {
    constructor(lists) {
        super()
        this.lists = lists
        this.factor = 0.1;
        this.key = 'lists-discovery';
        this.opts = {
            limit: 256
        }
        this.providers = [];
        this.knownLists = [];
        this.allowedAtts = ['url', 'name', 'image', 'length', 'health', 'type', 'perceivedHealth', 'perceivedHealthTestCount', 'lastModified'];
        this.on('registered', () => {
            process.nextTick(() => {
                if (this.providers.length > 1 && this.providers.every(p => p[0]._isLoaded)) {
                    this.ready.done()
                    this.save().catch(err => console.error(err));
                }
            });
        });
        this.on('found', () => this.save().catch(err => console.error(err)));
        this.ready = ready()
        this.saver = new Limiter(async () => {
            await storage.set(this.key, this.knownLists, {
                personal: true,
                permanent: true,
                expiration: true
            });
        }, { intervalMs: 10000, async: true });
        this.restore().catch(err => console.error(err));
        renderer.ready(async () => {
            [
                [new PublicListsProvider(this), 'public'],
                [new CommunityListsProvider(this), 'community'],
                [new CommunityListsIPTVOrgProvider(this), 'community']
            ].forEach(row => this.register(...row))
        })
    }
    getProvider(type, id) {
        if(id) {
            const e = this.providers.find(p => p[0].type == type && p[0].id == id)
            if(e) return e[0]
        }
        const e = this.providers.find(p => p[0].type == type)
        if(e) return e[0]
    }
    async restore() {
        const data = await storage.get(this.key);
        Array.isArray(data) && this.add(data);
    }
    async reset(force) {
        // Only reset discovery if necessary to avoid unnecessary network requests and processing
        const shouldResetDiscovery = force === true || await this.shouldResetDiscovery();

        if (shouldResetDiscovery) {
            if (force === true) this.lastFullDiscovery = Date.now();
            console.log('🔄 Complete reset: clearing discovery cache and rediscovering lists');
            const previousLists = this.knownLists.slice();
            this.knownLists = [];
            await this.save();
            await this.update(); // forced rediscovery
            // A transient provider or network failure must not erase the last
            // usable source set. Keep the previous entries for any provider type
            // that returned nothing during this refresh.
            const discoveredTypes = new Set(this.knownLists.map(list => list.type));
            const missingTypes = new Set(previousLists.map(list => list.type).filter(type => !discoveredTypes.has(type)));
            if (missingTypes.size) {
                this.add(previousLists.filter(list => missingTypes.has(list.type)));
                console.warn('[discovery] preserved cached sources for providers with no refresh results:', [...missingTypes]);
            }
            await this.save();
        } else {
            console.log('🔄 Partial reset: maintaining discovery cache, only forcing reprocessing');
            // Does not clear knownLists, only forces reprocessing of already discovered lists
        }
    }

    async shouldResetDiscovery() {
        // Check if a full rediscovery is necessary based on criteria such as time since last discovery, changes in active countries, or if the cache is empty or very small
        const now = Date.now();

        // Criterion 1: Time since last full discovery (> 24h)
        if (!this.lastFullDiscovery) {
            this.lastFullDiscovery = now;
            return true; // first time, force discovery
        }

        const hoursSinceLastDiscovery = (now - this.lastFullDiscovery) / (1000 * 60 * 60);
        if (hoursSinceLastDiscovery > 24) {
            this.lastFullDiscovery = now;
            return true; // more than 24h, rediscover
        }

        // Criterion 2: Change in active countries
        try {
            const currentCountries = await lang.getActiveCountries().catch(() => []);
            const countriesChanged = !this.lastDiscoveryCountries ||
                this.lastDiscoveryCountries.sort().join(',') !== currentCountries.sort().join(',');

            if (countriesChanged) {
                console.log('🌍 Active countries changed, forcing rediscovery:', {
                    previous: this.lastDiscoveryCountries,
                    current: currentCountries
                });
                this.lastFullDiscovery = now;
                return true;
            }
        } catch (err) {
            console.warn('❌ Error checking for active countries change:', err.message);
        }

        // Criterion 3: Cache empty or very small
        if (!this.knownLists || this.knownLists.length < 10) {
            this.lastFullDiscovery = now;
            return true;
        }

        return false; // maintain existing cache
    }
    async save() {
        this.saver.call();
    }
    register(provider, type) {
        provider._isLoaded = false
        this.providers.push([provider, type])
        provider.discovery(lists => this.add(lists)).catch(err => console.error(err)).finally(() => {
            provider._isLoaded = true
            this.emit('registered')
        })
    }
    async update(provider, type) {
        // Store current countries to detect future changes
        try {
            this.lastDiscoveryCountries = await lang.getActiveCountries().catch(() => []);
        } catch (err) {
            console.warn('❌ Error saving discovery countries:', err.message);
            this.lastDiscoveryCountries = [];
        }

        for (const provider of this.providers) {
            provider[0]._isLoaded = false
            await provider[0].discovery(lists => this.add(lists)).catch(err => console.error(err)).finally(() => {
                provider[0]._isLoaded = true
                this.emit('registered')
            })
        }
    }
    async get(amount = 20, types = ['public', 'community'], ignoreSettings = false) {
        await this.ready();
        this.sort();
        const active = {
            public: ignoreSettings || config.get('public-lists'),
            community: ignoreSettings || config.get('community-mode-lists-amount') > 0
        };
        return this.domainCap(this.knownLists.filter(list => active[list.type] && types.includes(list.type)), amount)
    }
    getDomain(u) {
        if (u && u.includes('//')) {
            var domain = u.split('//')[1].split('/')[0];
            if (domain == 'localhost' || domain.includes('.')) {
                return domain;
            }
        }
        return '';
    }
    domainCap(lists, limit) {
        let currentLists = lists.slice(0);
        const ret = [], domains = {} // limit each domain up to 20% of selected links, except if there are no other domains enough
        while (currentLists.length && ret.length < limit) {
            currentLists = currentLists.filter(l => {
                let pick = l.type != 'community' // public and own lists are always picked as trusted sources
                if(!pick) {
                    const dn = this.getDomain(l.url)
                    if (!domains[dn]) {
                        domains[dn] = true
                        pick = true
                    }
                }
                pick && ret.push(l)
                return !pick            
            })
            Object.keys(domains).forEach(dn => domains[dn] = false) // reset counts and go again until fill limit
        }
        return ret.slice(0, limit)
    }
    details(url, key) {
        const list = this.knownLists.find(l => l.url === url);
        if (list) {
            if (key) {
                return list[key];
            }
            return list;
        }
    }
    add(lists) {
        const now = new Date().getTime() / 1000;
        const aYear = 365 * (30 * 24); // approx
        const oneYearAgo = now - aYear, newOnes = [];
        Array.isArray(lists) && lists.forEach(list => {
            if (!list || !list.url)
                return;
            const existingListIndex = this.knownLists.findIndex(l => l.url === list.url);
            if (existingListIndex === -1) {
                this.knownLists.push(Object.assign({
                    health: -1,
                    perceivedHealth: 0,
                    perceivedHealthTestCount: 0
                }, {
                    ...this.cleanAtts(list),
                    lastModified: Math.max(oneYearAgo, list.lastModified || 0)
                }));
                newOnes.push(list.url);
            } else {
                this.assimilate(existingListIndex, this.cleanAtts(list));
            }
        });
        if (newOnes.length) {
            this.alignKnownLists();
            this.emit('found', newOnes);
        }
    }
    cleanAtts(list) {
        Object.keys(list).forEach(k => {
            if (!this.allowedAtts.includes(k)) {
                delete list[k];
            }
        });
        return list;
    }
    assimilate(existingListIndex, list) {
        const existingList = this.knownLists[existingListIndex];
        const health = this.averageHealth({
            health: existingList.health,
            perceivedHealth: list.health
        }); // average health from both
        if (list.type == 'community' && this.knownLists[existingListIndex].type == 'public') {
            list.type = 'public'; // prefer it as public list
        }
        this.knownLists[existingListIndex] = {
            ...list,
            health,
            name: existingList.name || list.name,
            image: existingList.image || list.image,
            countries: this.mergeCountries(existingList, list),
            perceivedHealth: existingList.perceivedHealth,
            perceivedHealthTestCount: existingList.perceivedHealthTestCount,
            lastModified: list.lastModified
        };
    }
    mergeCountries(a, b) {
        const c = a.countries || [];
        return c.concat((b.countries || []).filter(g => !c.includes(g)));
    }
    reportHealth(sourceListUrl, success) {
        return this.knownLists.some((list, i) => {
            if (list.url === sourceListUrl) {
                const value = typeof(success) == 'number' ? success : success ? 1 : 0;
                if (typeof(list.perceivedHealthTestCount) != 'number') {
                    list.perceivedHealthTestCount = 0;
                }
                if (list.perceivedHealthTestCount < (1 / this.factor)) {
                    list.perceivedHealthTestCount++;
                }
                if (typeof(list.perceivedHealth) == 'number' && list.perceivedHealthTestCount > 1) {
                    this.knownLists[i].perceivedHealth = ((list.perceivedHealth * (list.perceivedHealthTestCount - 1)) + value) / list.perceivedHealthTestCount;
                } else {
                    this.knownLists[i].perceivedHealth = value;
                }
                this.save().catch(err => console.error(err));
                return true;
            }
        });
    }
    averageHealth(list) {
        let health = 0
        const i = this.knownLists.findIndex(l => l.url == list.url)
        const values = [
            list.health || this.knownLists[i].health, 
            list.perceivedHealth || this.knownLists[i].perceivedHealth
        ].filter(n => {
            return typeof(n) == 'number' && n >= 0 && n <= 1;
        });
        if (values.length) {
            values.forEach(v => health += v);
            health /= values.length;
        }
        return health;
    }
    sort() {
        this.knownLists = this.knownLists.map(a => {
            a.averageHealth = this.averageHealth(a);
            return a;
        });
        this.knownLists.sort((a, b) => b.averageHealth - a.averageHealth);
    }
    alignKnownLists() {
        if (this.knownLists.length > this.opts.limit) {
            this.sort();
            this.knownLists.splice(this.opts.limit);
        }
    }
    async interests() {
        const badTerms = ['m3u8', 'ts', 'mp4', 'tv', 'channel'];
        let terms = [], addTerms = (tms, score) => {
            if (typeof(score) != 'number') {
                score = 1;
            }
            tms.forEach(term => {
                if (badTerms.includes(term)) {
                    return;
                }
                const has = terms.some((r, i) => {
                    if (r.term == term) {
                        terms[i].score += score;
                        return true;
                    }
                });
                if (!has) {
                    terms.push({ term, score });
                }
            });
        };
        let bterms = global.channels.bookmarks.get();
        if (bterms.length) { // bookmarks terms
            bterms = bterms.slice(-24);
            bterms = bterms.map(e => global.channels.entryTerms(e)).flat().unique().filter(c => c[0] != '-');
            addTerms(bterms);
        }
        let sterms = await channels.search.history.terms();
        if (sterms.length) { // searching terms history
            sterms = sterms.slice(-24);
            sterms = sterms.map(e => global.channels.entryTerms(e)).flat().unique().filter(c => c[0] != '-');
            addTerms(sterms);
        }
        let hterms = global.channels.history.get();
        if (hterms.length) { // user history terms
            hterms = hterms.slice(-24);
            hterms = hterms.map(e => global.channels.entryTerms(e)).flat().unique().filter(c => c[0] != '-');
            addTerms(hterms);
        }
        addTerms(await global.channels.keywords());
        const max = Math.max(...terms.map(t => t.score));
        const manualInterests = this.getInterestsTerms();
        if (manualInterests.length) {
            addTerms(manualInterests, max);
        }
        terms = terms.sortByProp('score', true).map(t => t.term);
        if (terms.length > 24) {
            terms = terms.slice(0, 24);
        }
        return terms;
    }
    getInterestsRaw() {
        return config.get('interests');
    }
    getInterestsString() {
        const raw = this.getInterestsRaw();
        if (!raw) {
            return '';
        }
        if (typeof raw === 'string') {
            return raw;
        }
        if (typeof raw === 'object') {
            return Object.keys(raw).sort().join(', ');
        }
        return '';
    }
    getInterestsTerms() {
        const raw = this.getInterestsRaw();
        if (!raw) {
            return [];
        }
        if (typeof raw === 'string') {
            return this.lists.tools.terms(raw, true).filter(c => c && c[0] !== '-');
        }
        if (typeof raw === 'object') {
            return Object.keys(raw).filter(Boolean);
        }
        return [];
    }
}
export default ListsDiscovery;
