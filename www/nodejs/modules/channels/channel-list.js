import osd from '../osd/osd.js'
import lang from '../lang/lang.js'
import storage from '../storage/storage.js'
import { EventEmitter } from 'node:events'
import { getChannels, generate } from '@edenware/tv-channels-by-country'
import Limiter from '../limiter/limiter.js'
import renderer from '../bridge/bridge.js'
import ready from '../ready/ready.js'
import { affiliateNameKeys, normalizeChannelName, translateCategoryName } from '../utils/utils.js'

const CHANNEL_GENERATION_TIMEOUT_MS = 30000;

export class ChannelsList extends EventEmitter {
    constructor(countries, options = {}) {
        super();
        const { onlyFree = false, includeAdult = false, profile = '' } = options
        this.countries = countries
        this.onlyFree = onlyFree
        this.includeAdult = includeAdult
        this.profile = profile
        this.isChannelCache = {}
        this.generatedCache = new Map();
        this.channelsIndex = {}
        this.channelsIndexAll = {}
        this.referenceBase = null
        this.affiliatesIndex = null
        this.affiliateChannelKeys = new Set()
        this.networkChannelNames = new Map()
        this.categories = {}
        this.savedCategories = {}
        this.userMods = {}
        this.baseCache = null
        this.editRevision = 0
        this.pendingWrite = Promise.resolve()
        this.limiter = new Limiter(async () => {
            await this.load().catch(err => console.error(err))
        }, { intervalMs: 3000, async: true })
        this.setupListeners()
        this.ready = ready()
    }
    get key() {
        return 'categories-' + this.countries.join('-') + (this.onlyFree ? '-free' : '') + (this.includeAdult ? '-adult' : '') + (this.profile ? '-p' + this.profile : '')
    }
    get userModsKey() {
        return this.key + '-mods'
    }
    setupListeners() {
        renderer.ready(() => {
            if (!this.destroyed && !this.loaded) this.limiter.call()
        })
    }
    async load(refresh) {
        const revision = this.editRevision
        await this.pendingWrite.catch(() => {})
        if (this.destroyed || revision !== this.editRevision) return false
        let changed = false
        try {
            await this.getAffiliatesIndex()
            const base = await this.get()
            const mods = await storage.get(this.userModsKey) || {}
            // Paid channels are hidden from the list in public mode, but identification
            // still needs them: 'Globo News' is a different channel from 'Globo', and its
            // terms ('news') are what keeps the two from being confused.
            const referenceBase = this.onlyFree ? await this.get(false).catch(err => {
                console.error('channelsList.load: failed to build the reference list: ' + err)
                return base
            }) : base
            if (this.destroyed || revision !== this.editRevision) return false
            this.userMods = mods
            this.referenceBase = referenceBase
            this.savedCategories = this.orderCategories(this.collapseAffiliates(this.applyMods(base, mods)))
            this.categories = this.copyCategories(this.savedCategories)
            this.baseCache = base
            this.updateChannelsIndex(true)
            clearTimeout(this.retryTimer)
            changed = !!refresh
        } catch (err) {
            if (this.destroyed || revision !== this.editRevision) return false
            console.error('channel.load error: ' + err)
            this.scheduleRetry(15)
        }
        this.loaded = true
        this.emit('loaded', changed)
        this.ready.done()
        return changed
    }
    scheduleRetry(secs) {
        this.retryTimer && clearTimeout(this.retryTimer)
        this.retryTimer = setTimeout(() => {
            this.load(true).catch(err => console.error(err))
        }, (secs || 15) * 1000)
    }
    async reset() {
        ++this.editRevision
        await this.queueWrite(async () => {
            await storage.delete(this.key)
            await storage.delete(this.userModsKey)
            this.userMods = {}
        })
        if (await this.load(true)) this.emit('changed')
    }
    /** Convert package format (category -> [{ name }]) to category -> [name strings] */
    channelsByCategoryToNames(data) {
        if (!data || typeof data !== 'object') return {}
        return Object.fromEntries(
            Object.entries(data).map(([cat, channels]) => [
                cat,
                Array.isArray(channels) ? channels.map(ch => (ch && ch.name) || ch).filter(Boolean) : []
            ])
        )
    }
    // Categories applying the user edits, keeping the channels left out of the
    // displayed list (public mode) so they can still be told apart.
    referenceCategories() {
        if (!this.onlyFree) return this.categories
        const names = data => Object.values(data || {}).flat().map(channel => this.channelName(channel))
        const excluded = new Set([...names(this.categories), ...names(this.baseCache)])
        const result = { ...this.categories }
        for (const [category, channels] of Object.entries(this.referenceBase || {})) {
            const referenceOnly = channels.filter(channel => !excluded.has(this.channelName(channel)))
            if (referenceOnly.length) {
                result[category] = Object.hasOwn(result, category) ? result[category].concat(referenceOnly) : referenceOnly
            }
        }
        return result
    }
    async getKeywords(size = 64) {
        // generated without the free-only filter so the keywords of paid siblings
        // (and their exclusions) are not lost in public mode
        const list = await this.generate({ freeOnly: false })
        const keywords = []
        for (const ch of list) {
            const ts = ch.keywords.split(' ')
            const terms = ts.filter(t => t && typeof t === 'string' && t.length > 2 && !t.startsWith('-'))
            const excludes = ts.filter(t => t && typeof t === 'string' && t.startsWith('-')).map(t => t.substr(1).toLowerCase())
            keywords.push({terms, excludes})
            if (keywords.length >= size) break
        }
        return keywords
    }
    async generate(additionalOpts = {}) {
        // Merge default options with additional ones
        const opts = {
            countries: this.countries,
            mainCountryFull: true,
            freeOnly: this.onlyFree === true,
            retransmits: 'parents',
            limit: 1536,
            minPerCategory: 24,
            ...additionalOpts
        };

        // Create a deterministic cache key from sorted options
        const cacheKey = this.createCacheKey(opts);

        // Return cached result if available
        if (this.generatedCache.has(cacheKey)) {
            return this.generatedCache.get(cacheKey);
        }

        // Generate channels with error handling
        let generated;
        try {
            const generateStartedAt = Date.now()
            let generationTimer;
            try {
                generated = await Promise.race([
                    generate(opts),
                    new Promise((_, reject) => {
                        generationTimer = setTimeout(() => reject(new Error(`Channel generation timed out after ${CHANNEL_GENERATION_TIMEOUT_MS}ms`)), CHANNEL_GENERATION_TIMEOUT_MS);
                        generationTimer.unref?.();
                    })
                ]);
            } finally {
                clearTimeout(generationTimer);
            }
            if (!Array.isArray(generated)) {
                console.warn('generate() did not return an array:', generated);
                generated = [];
            }
            if (opts.retransmits === 'parents') {
                await this.getAffiliatesIndex()
                generated = generated.filter(ch => this.canonicalChannelName(ch.name) === ch.name)
            }
        } catch (err) {
            console.error('Error generating channels:', err);
            generated = [];
        }

        if (this.includeAdult) {
            try {
                const data = await getChannels('adult')
                const adultCategories = this.channelsByCategoryToNames(data);
                const adultChannels = Object.values(adultCategories).flat();
                const existingNames = new Set(generated.map(ch => ch.name));
                for (const chName of adultChannels) {
                    if (!existingNames.has(chName)) {
                        generated.push({ name: chName, category: 'Adult', keywords: chName.toLowerCase() });
                    }
                }
            } catch (err) {
                console.error('Error including adult channels:', err);
            }
        }

        const categoryNameTranslationCache = new Map();
        for (const ch of generated) {
            if (ch.category) {
                if (!categoryNameTranslationCache.has(ch.category)) {
                    categoryNameTranslationCache.set(ch.category, translateCategoryName(ch.category));
                }
                ch.category = categoryNameTranslationCache.get(ch.category);
            }
        }

        // Country-based channels are public (not community lists), so they are
        // only narrowed when a theme profile is in force.
        const contentProfile = global.lists?.contentProfile
        if (contentProfile) {
            generated = contentProfile.filterChannels(generated)
        }

        // Cache the result
        this.generatedCache.set(cacheKey, generated);

        // Limit cache size to prevent memory leaks (keep last 10 entries)
        if (this.generatedCache.size > 10) {
            const firstKey = this.generatedCache.keys().next().value;
            this.generatedCache.delete(firstKey);
        }

        return generated;
    }

    createCacheKey(opts) {
        // Create a stable string key from options
        return Object.keys(opts)
            .sort()
            .map(key => `${key}:${JSON.stringify(opts[key])}`)
            .join('|');
    }
    async get(onlyFree = this.onlyFree === true) {
        const list = await this.generate({
            freeOnly: onlyFree === true
        }).catch(e => console.error(e)) || []
        const categories = new Map()
        for (const ch of list) {
            if (!ch?.category || !ch?.name) continue
            if (!categories.has(ch.category)) categories.set(ch.category, new Set())
            categories.get(ch.category).add(ch.name)
        }
        return Object.fromEntries(Array.from(categories, ([category, names]) => [category, [...names]]))
    }
    updateChannelsIndex(refresh) {
        if (refresh === true || !this.channelsIndex || !Object.keys(this.channelsIndex).length || !this.channelsIndexAll || !Object.keys(this.channelsIndexAll).length) {
            this.generatedCache.clear();
            this.isChannelCache = {};
            const displayed = this.buildChannelsIndex(this.categories);
            // the identification vocabulary always covers the full list, even in
            // public mode, where paid channels are missing from the displayed one
            this.channelsIndexAll = this.applySiblingExclusions(this.buildChannelsIndex(this.referenceCategories()));
            this.channelsIndex = {};
            Object.keys(this.channelsIndexAll).forEach(name => {
                if (displayed[name]) this.channelsIndex[name] = this.channelsIndexAll[name];
            });
        }
    }
    // Appends the keywords of every sibling channel as '-exclusions' (the same
    // disambiguation channels.isChannel() builds), so a paid sibling such as
    // 'Globo News' can never be scored as its free parent 'Globo' just because it
    // is not part of the displayed list.
    applySiblingExclusions(index) {
        const names = Object.keys(index);
        const byTerm = {};
        names.forEach(name => {
            (index[name] || []).forEach(t => {
                if (!t || t.charAt(0) == '-') return;
                if (!byTerm[t]) byTerm[t] = [];
                byTerm[t].push(name);
            });
        });
        const ret = {};
        names.forEach(name => {
            const terms = index[name] || [];
            const candidates = new Set();
            terms.forEach(t => {
                (byTerm[t] || []).forEach(other => {
                    if (other != name) candidates.add(other);
                });
            });
            const excludes = [];
            const push = t => {
                if (!t || !/^[a-z0-9]/i.test(t) || terms.includes(t) || excludes.includes(t)) return;
                excludes.push(t);
            };
            candidates.forEach(other => {
                const otherTerms = index[other];
                if (!global.lists.tools.match(terms, otherTerms, false)) return;
                otherTerms.forEach(push);
                // EPG channel names often run the sibling name together ('GloboNews HD'),
                // which the plain word-by-word exclusion cannot see
                push(otherTerms.join(''));
            });
            ret[name] = terms.concat(excludes.map(t => '-' + t));
        });
        return ret;
    }
    // Whether a channel belongs to the list actually being displayed. In public
    // mode paid channels are filtered out of it: they stay identifiable (so they
    // can be told apart) but must not be offered back to the user.
    isDisplayed(name) {
        if (!this.loaded && !this.baseCache) return true
        return Object.hasOwn(this.channelsIndex, name)
    }
    buildChannelsIndex(data) {
        const index = {};
        this.expand(data && typeof (data) == 'object' ? data : {}).forEach(cat => {
            cat.entries.forEach(e => {
                index[e.name] = e.terms;
            });
        });
        let keys = Object.keys(index);
        keys.sort((a, b) => { return index[a].length > index[b].length ? -1 : (index[a].length < index[b].length) ? 1 : 0; });
        const ret = {};
        keys.forEach(k => ret[k] = index[k]);
        return ret;
    }
    compareChannelNames(a, b) {
        a = String(a || '')
        b = String(b || '')
        try {
            return a.localeCompare(b, lang.locale || undefined, { sensitivity: 'base' })
        } catch (e) {
            return a.localeCompare(b)
        }
    }
    async getAffiliatesIndex() {
        if (this.affiliatesIndex) return this.affiliatesIndex
        if (this.affiliatesPromise) return this.affiliatesPromise
        this.affiliatesPromise = (async () => {
            const labels = new Map()
            const parents = new Map()
            const aliases = new Map()
            const register = (name, parent) => {
                const key = normalizeChannelName(name)
                if (!labels.has(key)) labels.set(key, name)
                if (!parent) return
                const parentKey = normalizeChannelName(parent)
                if (!labels.has(parentKey)) labels.set(parentKey, parent)
                if (key !== parentKey && !parents.has(key)) parents.set(key, parentKey)
            }
            for (const code of this.countries) {
                const data = await getChannels(code).catch(err => {
                    console.error('getChannels(' + code + ') error: ' + err)
                    return null
                })
                if (!data || typeof (data) != 'object') continue
                for (const list of Object.values(data)) {
                    if (!Array.isArray(list)) continue
                    for (const ch of list) {
                        if (!ch?.name) continue
                        register(ch.name, ch.retransmits)
                        const target = normalizeChannelName(ch.name)
                        for (const alias of ch.aliases || []) {
                            const key = normalizeChannelName(alias)
                            if (key && key !== target) aliases.set(key, target)
                        }
                    }
                }
                // The Indonesian catalog still lists these as separate channels.
                if (code === 'id') aliases.set('tvri', 'tvri nasional')
            }
            const rootOf = key => {
                const seen = new Set()
                while (parents.has(key) || aliases.has(key)) {
                    if (seen.has(key)) return
                    seen.add(key)
                    key = parents.get(key) || aliases.get(key)
                }
                return key
            }
            const index = Object.create(null)
            const names = new Map()
            const affiliateKeys = new Set()
            for (const [station] of parents) {
                const root = rootOf(station)
                if (!root) continue
                if (!index[root]) index[root] = []
                index[root].push(labels.get(station))
                names.set(root, labels.get(root))
                names.set(station, labels.get(root))
                affiliateKeys.add(station)
            }
            for (const [name, target] of aliases) {
                const root = rootOf(name)
                if (!root || !labels.has(root)) continue
                names.set(name, labels.get(root))
                if (parents.has(target)) affiliateKeys.add(name)
            }
            for (const [key, name] of names) {
                const joined = key.replaceAll(' ', '')
                if (!names.has(joined) && !labels.has(joined)) {
                    names.set(joined, name)
                    if (affiliateKeys.has(key)) affiliateKeys.add(joined)
                }
            }
            this.networkChannelNames = names
            this.affiliateChannelKeys = affiliateKeys
            this.affiliatesIndex = index
            return index
        })().finally(() => {
            this.affiliatesPromise = null
        })
        return this.affiliatesPromise
    }
    canonicalChannelName(name) {
        for (const key of affiliateNameKeys(name)) {
            if (this.networkChannelNames.has(key)) return this.networkChannelNames.get(key)
        }
        return name
    }
    isAffiliate(name) {
        return affiliateNameKeys(name).some(key => this.affiliateChannelKeys.has(key))
    }
    collapseAffiliates(categories) {
        const entries = Object.entries(categories)
        const represented = new Set()
        const replacements = new Map()
        // Prefer the network entry already in the list, retaining its category
        // and terms. An affiliate-only import can still name its network.
        for (const [, channels] of entries) {
            for (const channel of channels) {
                const head = channel.split(',')[0].trim()
                const canonical = this.canonicalChannelName(channel)
                const network = canonical === channel ? this.canonicalChannelName(head) : canonical
                if (network === head) represented.add(network)
                else replacements.set(channel, network)
            }
        }
        return Object.fromEntries(entries.map(([category, channels]) => {
            const visible = []
            for (const channel of channels) {
                if (!replacements.has(channel)) {
                    visible.push(channel)
                    continue
                }
                const network = replacements.get(channel)
                if (represented.has(network)) continue
                represented.add(network)
                visible.push(network)
            }
            return [category, visible]
        }))
    }
    async getAffiliates(name, limit = Infinity) {
        if (!name || typeof (name) != 'string') return []
        const index = await this.getAffiliatesIndex().catch(err => {
            console.error('getAffiliatesIndex error: ' + err)
            return null
        })
        if (!index) return []
        const canonical = this.canonicalChannelName(name)
        const head = canonical === name ? this.canonicalChannelName(name.split(',')[0]) : canonical
        const names = (index[normalizeChannelName(head)] || []).filter(affiliate => {
            return normalizeChannelName(affiliate) !== normalizeChannelName(name)
        })
        names.sort((a, b) => this.compareChannelNames(a, b))
        const ret = []
        for (const affiliate of names) {
            if (ret.length >= limit) break
            const terms = global.lists.tools.terms(affiliate)
            ret.push({ name: affiliate, terms, type: 'option' })
        }
        return ret
    }
    mapSize(n) {
        return Object.values(n).map(k => Array.isArray(k) ? k.length : 0).reduce((s, v) => s + v, 0);
    }
    getCategories(compact) {
        return compact ? this.categories : this.expand(this.categories);
    }
    async setCategories(data, silent) {
        if (!data || typeof data !== 'object' || Array.isArray(data) || Object.entries(data).some(([category, channels]) => {
            return !this.validCategoryName(category) || !Array.isArray(channels) || channels.some(channel => {
                return typeof channel !== 'string' || !this.channelName(channel)
            })
        })) {
            throw new Error('Invalid channel list. Expected an object with an array of channel names for each category.')
        }
        await this.getAffiliatesIndex()
        await this.save(data, true)
        if (silent !== true) {
            osd.show(lang.IMPORTED_FILE, 'fas fa-check-circle', 'options', 'normal');
        }
    }
    validCategoryName(name) {
        return typeof name === 'string' && !!name.trim() && !['__proto__', 'constructor', 'prototype'].includes(name)
    }
    channelName(compactName) {
        return compactName.split(',')[0].trim()
    }
    orderCategories(categories) {
        return Object.fromEntries(Object.keys(categories).sort().map(category => {
            const channels = [...categories[category]].sort((a, b) => {
                const left = this.channelName(a), right = this.channelName(b)
                return left === right ? 0 : (left < right ? -1 : 1)
            })
            return [category, channels]
        }))
    }
    copyCategories(categories) {
        return Object.fromEntries(Object.entries(categories).map(([category, channels]) => [category, channels.slice()]))
    }
    compactName(name, terms) {
        const value = Array.isArray(terms) ? terms.join(' ') : terms
        return value && value !== name ? name + ', ' + value : name
    }
    expandName(name) {
        if (!name || typeof name !== 'string') {
            return { name: '', terms: [] };
        }
        let terms
        if (name.includes(',')) {
            terms = name.split(',').map(s => s = s.trim());
            name = terms.shift();
            if (!terms.length) {
                terms = name;
            } else {
                terms = terms.join(' ');
            }
        } else {
            terms = name;
        }
        terms = global.lists.tools.terms(terms)
        return { name, terms };
    }
    compact(data, withTerms) {
        if (!Array.isArray(data)) {
            return data
        }
        let ret = {};
        data.forEach(c => {
            ret[c.name] = c.entries.map(e => {
                return this.compactName(e.name, withTerms ? e.terms : false);
            });
        });
        return ret;
    }
    expand(data) {
        if (Array.isArray(data)) {
            return data
        }
        return Object.keys(data).filter(name => Array.isArray(data[name])).map(name => {
            return {
                name,
                type: 'group',
                group: name,
                entries: data[name].map(name => {
                    return Object.assign(this.expandName(name), { type: 'option' })
                })
            }
        })
    }
    computeMods(base, current) {
        const mods = {
            additions: {},
            removals: {},
            addedCategories: Object.keys(current).filter(category => !Object.hasOwn(base, category)),
            removedCategories: Object.keys(base).filter(category => !Object.hasOwn(current, category))
        }
        for (const [cat, channels] of Object.entries(current)) {
            const baseChannels = new Set(Object.hasOwn(base, cat) ? base[cat] : [])
            const currentChannels = new Set(channels)
            const additions = channels.filter(ch => !baseChannels.has(ch))
            if (additions.length) {
                mods.additions[cat] = additions
            }
            const removals = [...baseChannels].filter(ch => !currentChannels.has(ch))
            if (removals.length) {
                mods.removals[cat] = removals
            }
        }
        return mods
    }
    applyMods(base, mods) {
        if (Object.hasOwn(mods, 'replacement')) return mods.replacement
        const result = this.copyCategories(base)
        for (const category of (mods.addedCategories || [])) {
            if (this.validCategoryName(category) && !Object.hasOwn(result, category)) result[category] = []
        }
        // Apply removals
        for (const [cat, channels] of Object.entries(mods.removals || {})) {
            if (Object.hasOwn(result, cat)) {
                result[cat] = result[cat].filter(ch => !channels.includes(ch))
            }
        }
        // Apply additions
        for (const [cat, channels] of Object.entries(mods.additions || {})) {
            if (!this.validCategoryName(cat)) continue
            if (!Object.hasOwn(result, cat)) result[cat] = []
            for (const ch of channels) {
                if (!result[cat].includes(ch)) {
                    result[cat].push(ch)
                }
            }
        }
        // Apply renames (if any, but currently not used in computeMods)
        for (const [cat, renames] of Object.entries(mods.renames || {})) {
            if (Object.hasOwn(result, cat)) {
                result[cat] = result[cat].map(ch => {
                    const expanded = this.expandName(ch)
                    const newName = Object.hasOwn(renames, expanded.name) && renames[expanded.name]
                    if (newName) {
                        return this.compactName(newName, expanded.terms.join(' '))
                    }
                    return ch
                })
            }
        }
        // Apply term changes
        for (const [cat, changes] of Object.entries(mods.termChanges || {})) {
            if (Object.hasOwn(result, cat)) {
                result[cat] = result[cat].map(ch => {
                    const expanded = this.expandName(ch)
                    if (Object.hasOwn(changes, expanded.name)) {
                        return this.compactName(expanded.name, changes[expanded.name])
                    }
                    return ch
                })
            }
        }
        for (const category of (mods.removedCategories || [])) {
            delete result[category]
        }
        return result
    }
    queueWrite(operation) {
        this.pendingWrite = this.pendingWrite.catch(() => {}).then(operation)
        return this.pendingWrite
    }
    save(data = this.categories, replace = false) {
        const revision = ++this.editRevision
        const categories = this.orderCategories(this.collapseAffiliates(data))
        this.categories = this.copyCategories(categories)
        return this.queueWrite(async () => {
            try {
                const mods = replace || Object.hasOwn(this.userMods, 'replacement')
                    ? { replacement: categories }
                    : this.computeMods(this.baseCache || await this.get(), categories)
                await storage.set(this.userModsKey, mods, { permanent: true, expiration: true })
                const saved = await storage.get(this.userModsKey)
                if (JSON.stringify(saved) !== JSON.stringify(mods)) throw new Error('Unable to save the channel list')
                this.userMods = mods
                this.savedCategories = categories
            } catch (err) {
                if (revision === this.editRevision) this.categories = this.copyCategories(this.savedCategories)
                throw err
            }
            if (!this.destroyed && revision === this.editRevision) {
                this.updateChannelsIndex(true)
                this.emit('changed')
            }
        })
    }
    destroy() {
        this.destroyed = true
        this.loaded = true
        this.limiter.destroy()
        this.retryTimer && clearTimeout(this.retryTimer)
        this.emit('loaded')
        this.ready.done()
    }
}
