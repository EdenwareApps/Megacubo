import fs from "fs";
import renderer from '../bridge/bridge.js';
import paths from '../paths/paths.js';
import lang from "../lang/lang.js";
import menu from '../menu/menu.js';
import { createRequire } from 'node:module';
import { getFilename } from 'cross-dirname';
import { insertEntry } from '../utils/utils.js';

import { PremiumPlaceholders } from './premium-placeholders.js';

// Check if bytenode is available at runtime
let bytenodeAvailable = false;
try {
    const req = createRequire(getFilename());
    req('bytenode');
    bytenodeAvailable = true;
    console.log('Bytenode loaded successfully');
} catch (e) {
    console.warn('Bytenode not available:', e.message);
}

const placeholders = new PremiumPlaceholders();

// This module can replace its PremiumHelper export with the Premium class
// below. In that case PremiumHelper's constructor never runs, so arm the
// placeholder singleton as soon as this module is evaluated.
placeholders.arm();

class PremiumHelper {
    constructor() {
        this.config = {};
        this.placeholders = placeholders;
        // The hook is handled by PremiumPlaceholders which manages all placeholder bindings
        // We only need to set up the menu filter for OPTIONS and RECORDINGS entries
        menu.prependFilter(this.hook.bind(this));
        // The helper is loaded after the renderer is already ready on the
        // normal startup path. renderer.ready() only registers a callback,
        // so setupUpsell() could otherwise never run and leave placeholders
        // unarmed. Arm now; renderer UI events are available at this point.
        this.setupUpsell();
    }

    setupUpsell() {
        if (this.upsellReady) {
            return;
        }
        this.upsellReady = true;
        this.placeholders.arm();
    }

    // Menu hook - delegates to placeholders for placeholder management
    async hook(entries, path) {
        // Bind EPG and channel scheduling entries through placeholders
        this.placeholders.bindEPGEntries();
        this.placeholders.bindChannelSchedulingEntries();
        if (path === lang.OPTIONS) {
            entries.push(this.placeholders.entry());
        } else if (!path) {
            insertEntry({
                name: lang.RECORDINGS,
                prepend: '<i class="fas fa-star faclr-purple"></i> ',
                type: 'action', side: true,
                fa: 'fas fa-play-circle',
                action: this.placeholders.action.bind(this.placeholders)
            }, entries, [lang.TOOLS, lang.OPTIONS]);
        } else if (global.lang.SCHEDULES && path === global.lang.SCHEDULES) {
            entries.splice(entries.length - 1, 0, {
                name: global.lang.AUTOMATIC_RECORDINGS || global.lang.RECORDINGS,
                prepend: '<i class="fas fa-star faclr-purple"></i> ',
                fa: 'fas fa-magnet', type: 'action',
                action: this.placeholders.action.bind(this.placeholders)
            });
        }
        return entries;
    }
}

// Initialize the default export as PremiumHelper class
// The actual module loading happens in the try/catch below

try {
    let Premium;
    const isAndroidArm = process.platform == 'android' && process.arch.startsWith('arm');
    const distFolder = paths.cwd + '/dist/';
    console.log('Premium helper: checking dist folder:', distFolder);

    let distFiles;
    try {
        distFiles = new Set(fs.readdirSync(distFolder));
        console.log('Premium helper: dist files found:', Array.from(distFiles).filter(f => f.includes('premium')));
    } catch (e) {
        console.error('Premium helper: cannot read dist folder:', distFolder, e.message);
        throw e;
    }

    const req = typeof(module) == 'undefined' ? createRequire(getFilename()) : require;
    const candidates = ['premium.js'];
    if (isAndroidArm) {
        const is64 = process.arch.endsWith('64');
        if (is64) {
            candidates.push('premium-arm64.jsc');
        } else {
            candidates.push('premium-arm.jsc');
        }
    } else {
        candidates.push('premium.jsc');
    }

    for (const file of candidates) {
        if (!distFiles.has(file)) {
            console.log('Premium helper: file not found:', file);
            continue;
        }

        // Skip .jsc files if bytenode is not available
        if (file.endsWith('.jsc') && !bytenodeAvailable) {
            console.warn('Premium helper: skipping', file, '- bytenode not available');
            continue;
        }

        try {
            const loadStartedAt = Date.now();
            Premium = req(distFolder + file);
            console.log('Premium loaded successfully from:', file);
            break;
        } catch (e) {
            console.error('Premium load error for', file + ':', e.message, e.stack);
        }
    }

    if (Premium) {
        PremiumHelper = Premium;
        console.log('Premium helper initialized successfully');
    } else {
        console.warn('Premium helper: no premium module could be loaded');
    }
} catch (e) {
    console.error('Premium not loaded: ' + e.message, e.stack);
}

// Export the placeholders singleton globally for premium.js to access
global.premiumPlaceholders = placeholders;

export default PremiumHelper;
