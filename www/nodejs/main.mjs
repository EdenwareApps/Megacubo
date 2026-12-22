import paths from './modules/paths/paths.js'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'

// Initialize paths immediately to avoid undefined __dirname
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Injected by Rollup replace in production/debug builds.
globalThis.__MEGACUBO_BUILD_MODE__ = __BUILD_MODE__

// Ensure storage folder exists before any module writes (avoids ENOENT on first write when packaged)
if (paths.data) {
    try {
        fs.mkdirSync(path.join(paths.data, 'storage'), { recursive: true })
    } catch (e) {
        console.warn('Storage folder creation:', e?.message)
    }
}

import crashlog from './modules/crashlog/crashlog.js'
import onexit from 'node-cleanup'
import streamer from './modules/streamer/main.js'
import lang from './modules/lang/lang.js'
import { getSystemLocaleInfo } from './modules/lang/system-locale.js'
import lists from './modules/lists/lists.js'
import Theme from './modules/theme/theme.js'
import options from './modules/options/options.js'
import recommendations from './modules/smart-recommendations/compatibility-wrapper.mjs'
import icons from './modules/icon-server/icon-server.js'
import np from './modules/network-ip/network-ip.js'
import energy from './modules/energy/energy.js'
import Wizard from './modules/wizard/wizard.js'
import downloads from './modules/downloads/downloads.js'
import cloud from './modules/cloud/cloud.js'
import './modules/analytics/analytics.js'
import omni from './modules/omni/omni.js'
import config from './modules/config/config.js'
import { createTelemetry, telemetryTransportFromEnv } from './modules/telemetry/telemetry.js'
import Download from './modules/download/download.js'
import renderer from './modules/bridge/bridge.js'
import storage from './modules/storage/storage.js'
import channels from './modules/channels/channels.js'
import menu from './modules/menu/menu.js'
import { moment, forwardSlashes, rmdirSync, ucWords, enablePromiseTracking } from './modules/utils/utils.js'
import osd from './modules/osd/osd.js'
import ffmpeg from './modules/ffmpeg/ffmpeg.js'
import promo from './modules/promoter/promoter.js'
import mega from './modules/mega/mega.js'
import ConnRacing from '@edenware/conn-racing'
import { resolveListDatabaseKey } from './modules/lists/tools.js'

const electronDistFile = path.join(__dirname, forwardSlashes(__dirname).includes('/dist') ? 'electron.js' : 'dist/electron.js')
let electron = {}

// Initialize electron module asynchronously
async function initializeElectron() {
    if (process.platform !== 'android') {
        try {
            console.log('🔄 Loading electron module...')
            const electronModule = await import(electronDistFile)
            electron = electronModule.default || electronModule
            console.log('✅ Electron module loaded successfully')
            
            // Initialize electron window after module is loaded
            if (electron.remote) {
                console.log('🚀 Initializing Electron window...')
                await initElectronWindow()
            } else {
                console.warn('⚠️ Electron remote not available')
            }
        } catch (error) {
            console.warn('❌ Could not load electron module:', error.message)
        }
    }
}

// Initialize Electron - detect if running as main app or imported as library
// Check multiple conditions to handle different execution contexts

const isMainModule = !process.env.MEGACUBO_AS_LIBRARY && !globalThis.MEGACUBO_AS_MODULE
const isAutostartLaunch = process.argv.includes('--autostart')
const getRendererConfig = () => ({ ...config.all(), _systemAutostart: isAutostartLaunch })

if (isMainModule) {
    console.log('🚀 Running as main module, initializing Electron...')
    initializeElectron().catch(err => console.warn('Electron initialization error:', err.message))
} else {
    console.log('📚 Running as imported library, skipping Electron initialization')
}

// Remote initialization moved to initElectronWindow function

// set globally available objects (including debug helpers)
Object.assign(global, {
    ConnRacing,
    resolveListDatabaseKey,
    channels,
    cloud,
    config,
    Download,
    downloads,
    energy,
    ffmpeg,
    icons,
    lang,
    lists,
    menu,
    moment,
    options,
    osd,
    paths,
    promo,
    recommendations,
    renderer,
    storage,
    streamer
})

// Anonymous, aggregated, opt-out telemetry. The anonymous aggregate
// endpoint is live (2026-12-22), so transport is ON by default in this
// build; MEGACUBO_TELEMETRY_ENABLED=0/false disables it, and the in-app
// opt-out toggle stops counting entirely. See modules/telemetry.
const telemetryTransport = telemetryTransportFromEnv(process.env)
global.telemetry = createTelemetry({
    config,
    enabled: !/^(0|false)$/i.test(String(process.env.MEGACUBO_TELEMETRY_ENABLED || '').trim()),
    endpoint: telemetryTransport.endpoint || 'https://edenware.app/stats/api/v1/anonymous-counts',
    appVersion: paths.manifest.version,
    platform: process.platform,
    locale: () => lang.locale
})
// Periodic aggregate flush (exit flush alone may not finish async fetch).
setInterval(() => { try { global.telemetry?.flush?.() } catch (e) {} }, 5 * 60 * 1000).unref?.()

process.env.UV_THREADPOOL_SIZE = 16

// Conditions the app recovers from on purpose (user network, credentials, HTTP status,
// file-descriptor noise). They are logged locally but must not be uploaded: they dominated
// the error collector and hid real defects (see BUG_REPORT_17.7.0_17581.md, bugs 1/7/9).
const isExpectedCondition = err => {
    const msg = String((err && err.message) || err || '')
    const code = err && err.code
    return (
        code === 'EBADF' ||
        msg.includes('Access forbidden (403)') ||
        msg.includes('Authentication required (401)') ||
        msg.includes('HTTP error') ||
        msg.includes('Max retries exceeded') ||
        msg.includes('Cannot resolve') ||
        msg.includes('socket hang up') ||
        msg.includes('Timeout [') ||
        msg === 'Timeout' ||
        msg.includes('Rejected suspicious HTML response')
    )
}

// Same as above but worth a single report per app run: a slow disk or a partial installation
// can still be told apart from a storm of duplicates this way.
const reportedHandled = new Set()
const reportHandled = (type, err, signature) => {
    if (isExpectedCondition(err) || reportedHandled.has(signature)) {
        return false
    }
    reportedHandled.add(signature)
    crashlog.save(type, err)
    return true
}

process.on('uncaughtException', (err, origin) => {
    console.error({err, origin})
    console.error('uncaughtException: ' + err.message, err.stack)

    // Handle database operation errors gracefully
    if (err && err.message && (
        err.message.includes('Mutex acquisition timeout') ||
        err.message.includes('file closed') ||
        err.message.includes('Database is destroyed')
    )) {
        console.warn('Database operation error handled gracefully, continuing...')
        reportHandled('uncaughtException', err, 'database')
        return false // Don't crash the process
    }
    
    // Handle file descriptor errors gracefully
    if (err && err.code && (
        err.code === 'EBADF' ||
        err.code === 'ENOENT' ||
        err.code === 'EACCES'
    )) {
        console.warn('File operation error handled gracefully:', err.message)
        reportHandled('uncaughtException', err, 'file/' + err.code)
        return false // Don't crash the process
    }

    if (err && err.message && err.message.includes('Rejected suspicious HTML response')) {
        console.warn('Suspicious download response handled gracefully:', err.message)
        return false
    }

    // Anything else is a real defect: uploaded only once the handled conditions above were
    // ruled out (was reported before them, which flooded the collector).
    crashlog.save('uncaughtException', err)
    return false
})

process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection:', reason)

    if (reason && ((typeof reason === 'string' && reason.includes('Rejected suspicious HTML response')) ||
        (reason.message && reason.message.includes('Rejected suspicious HTML response')))) {
        console.warn('Suspicious download response handled gracefully:', reason.message || reason)
        return // Don't crash the process
    }
    
    // Handle HTTP 403 errors specifically
    if (reason && typeof reason === 'string' && reason.includes('Access forbidden (403)')) {
        console.warn('HTTP 403 error handled gracefully, continuing...')
        return // Don't crash the process
    }
    
    // Handle database operation errors gracefully
    if (reason && reason.message && (
        reason.message.includes('Mutex acquisition timeout') ||
        reason.message.includes('file closed') ||
        reason.message.includes('Database is destroyed')
    )) {
        console.warn('Database operation error handled gracefully, continuing...')
        reportHandled('unhandledRejection', reason, 'database')
        return // Don't crash the process
    }
    
    // Handle file descriptor errors gracefully
    if (reason && reason.code && (
        reason.code === 'EBADF' ||
        reason.code === 'ENOENT' ||
        reason.code === 'EACCES'
    )) {
        console.warn('File operation error handled gracefully:', reason.message)
        reportHandled('unhandledRejection', reason, 'file/' + reason.code)
        return // Don't crash the process
    }
    
    // Handle network/HTTP errors gracefully
    if (reason && (
        (reason.message && reason.message.includes('HTTP error')) ||
        (typeof reason === 'string' && reason.includes('HTTP error'))
    )) {
        console.warn('HTTP/Network error handled gracefully:', reason.message || reason)
        return // Don't crash the process
    }

    // Any other expected/network condition is logged but not uploaded (see bug 1/9)
    if (isExpectedCondition(reason)) {
        console.warn('Expected condition handled gracefully:', reason.message || reason)
        return // Don't crash the process
    }

    // Real defect: uploaded only after the handled conditions above were ruled out
    crashlog.save('unhandledRejection', reason)
})
onexit(() => {
    global.isExiting = true
    try {
        global.telemetry?.sessionSummary?.((Date.now() - startupStartedAt) / 1000)
        global.telemetry?.flush?.()
    } catch (e) {}
    console.error('APP_EXIT')
    
    
    if (typeof(streamer) != 'undefined' && streamer.active) {
        streamer.stop()
    }
    if (streamer.tuning) {
        streamer.tuning.destroy()
        streamer.tuning = null
    }
    rmdirSync(paths.temp, false)
    rmdirSync(streamer.opts.workDir, false)
    if (typeof(renderer) != 'undefined' && renderer) {
        renderer.ui.emit('exit', true)
        renderer.ui.destroy()
    }
})
console.log('App started')
let initialized, isStreamerReady, isMenuReady, playOnLoaded, tuningHintShown, showingSlowBroadcastDialog
let setupNeedsWizard = false
let premiumLoadStarted = false

const debug = !isMainModule || process.argv.includes('--inspect')

if (debug) {
    const originalConsole = {
        error: console.error.bind(console),
        warn: console.warn.bind(console),
        log: console.log.bind(console),
        info: console.info.bind(console),
        debug: console.debug.bind(console)
    }
    console.error = originalConsole.error.bind(originalConsole)
    console.warn = originalConsole.warn.bind(originalConsole)
    console.log = originalConsole.log.bind(originalConsole)
    console.info = originalConsole.info.bind(originalConsole)
    console.debug = originalConsole.debug.bind(originalConsole)
    
    // Enable global promise tracking to detect orphaned promises (only in debug mode)
    // Checks every 60 seconds and alerts if promises are pending for more than 5 minutes
    enablePromiseTracking(60000, 300000)
} else {
    console.log = () => {}
    console.warn = () => {}
    console.info = () => {}
    console.debug = () => {}
}

global.activeEPG = ''
global.wizardPending = true
streamer.tuning = null
const startupStartedAt = Date.now()
// Keep startup diagnostics visible in normal runs, where routine logs are muted.
const diagnosticLog = (...args) => process.stderr.write(`${args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')}\n`)
const markStartup = (name, details) => diagnosticLog('[startup-timing]', name, `${Date.now() - startupStartedAt} ms`, details || '')
let previousHeartbeat = Date.now()
const heartbeatTimer = setInterval(() => {
    const now = Date.now()
    const delay = now - previousHeartbeat - 1000
    previousHeartbeat = now
    if (delay >= 500) markStartup('event-loop-delay', { delayMs: delay })
}, 1000)
heartbeatTimer.unref?.()
renderer.ui.on('wizard-visible', () => {
    markStartup('wizard-visible')
    schedulePremiumLoad()
})
const schedulePremiumLoad = () => {
    if (premiumLoadStarted || paths.android) return
    premiumLoadStarted = true
    // Let the first home/wizard paint and respond before loading the Premium bundle
    // and the native Bright SDK on the main process.
    const timer = setTimeout(() => {
        markStartup('premium-load-start')
        import('./modules/premium-helper/premium-helper.js').then(Premium => {
            if (Premium) {
                const p = typeof(Premium.default) == 'function' ? Premium.default : Premium
                global.premium = new p()
            }
            markStartup('premium-load-end')
        }).catch(err => {
            console.error('Premium initialization failed:', err)
        })
    }, 1000)
    timer.unref?.()
}
const setupCompleted = () => {
    const l = config.get('lists')
    const hasLists = Boolean(l && l.length)
    const hasCommunity = Boolean(config.get('community-mode-lists-amount'))
    const hasPublicMode = config.get('public-lists') === 'only'
    const current = config.get('setup-completed')
    const fine = Boolean(hasLists || hasCommunity || (current && hasPublicMode))
    console.log('setupCompleted', { fine, current, hasLists, hasCommunity, hasPublicMode })
    if (fine !== current) {
        config.set('setup-completed', fine)
    }
    return fine
}
let setupWizardPromise = null
const startSetupWizard = () => {
    if (setupWizardPromise || !setupNeedsWizard || !isMenuReady) return setupWizardPromise
    setupWizardPromise = (async () => {
        try {
            global.wizard = new Wizard()
            await global.wizard.init()
        } catch (err) {
            console.error('Setup wizard failed:', err)
            menu.displayErr(err)
        } finally {
            setupNeedsWizard = false
            global.wizardPending = false
            renderer.ui.emit('wizard-pending', false)
            lists.manager?.handleWizardComplete?.()
        }
    })()
    return setupWizardPromise
}
const setNetworkConnectionState = state => {
    if (state && isStreamerReady) {
        lists.loader.reset()
    }
}
const callAction = (e, value) => {
    const ret = e.action?.(e, value)
    ret?.catch(err => console.error(err))
}
// Chromium/MSE refuses to decode some H.264 bitstreams (f.ex. interlaced streams that never emit
// IDR frames), even though the demuxer accepts them and hls.js reports nothing wrong. The renderer
// notices that not a single frame was rendered and reports DECODE_UNSUPPORTED. Reloading can't fix
// it and re-encoding is expensive, so we only offer it as an option and let the user decide.
const isDecodeUnsupported = errData => {
    const details = typeof errData == 'string' ? errData : ((errData && errData.details) || '')
    return typeof details == 'string' && details.indexOf('DECODE_UNSUPPORTED') !== -1
}
let decodeFailureDialogOpen = false
const decodeFailureDialog = async () => {
    const active = streamer.active
    if (decodeFailureDialogOpen || !active) return
    decodeFailureDialogOpen = true
    if (showingSlowBroadcastDialog) {
        // the missing frames are the real problem, don't stay queued behind the "slow broadcast" dialog
        showingSlowBroadcastDialog = false
        renderer.ui.emit('dialog-close', 'playback-timeout')
    }
    try {
        const transcoding = active.isTranscoding()
        let opts = [
            { template: 'question', text: lang.PLAYBACK_UNSUPPORTED_STREAM, fa: 'fas fa-exclamation-triangle faclr-red' },
            { template: 'message', text: lang.DECODE_UNSUPPORTED_HINT }
        ], def = transcoding ? 'retry' : 'transcode'
        const isCH = active.type != 'video' &&
            (channels.isChannel(active.data.nameTerms || active.data.name)
            || mega.isMega(active.data.originalUrl || active.data.url))
        if (isCH) {
            opts.push({ template: 'option', text: lang.PLAY_ALTERNATE, fa: config.get('tuning-icon'), id: 'try-other' })
            def = 'try-other'
        }
        if (!transcoding && typeof active.transcode == 'function') {
            opts.push({ template: 'option', text: lang.FIX_AUDIO_OR_VIDEO + ' &middot; ' + lang.TRANSCODE, fa: 'fas fa-wrench', id: 'transcode' })
        }
        opts.push({ template: 'option', text: lang.RELOAD_THIS_BROADCAST, fa: 'fas fa-redo', id: 'retry' })
        if (!paths.android) {
            opts.push({ template: 'option', text: lang.OPEN_EXTERNAL_PLAYER, fa: 'fas fa-window-restore', id: 'external' })
        }
        opts.push({ template: 'option', text: lang.STOP, fa: 'fas fa-stop', id: 'stop' })
        const ret = await menu.dialog(opts, def, true)
        videoErrorTimeoutCallback(ret, true)
    } catch (err) {
        console.error(err)
    } finally {
        decodeFailureDialogOpen = false
    }
}
const handleVideoError = async (type, errData) => {
    console.error('VIDEO ERROR', { type, errData })
    if (streamer.zap.isZapping) {
        await streamer.zap.go()
    } else if (streamer.active && !paths.android && isDecodeUnsupported(errData)) {
        return decodeFailureDialog()
    } else if (streamer.active && !streamer.active.isTranscoding()) {
        if (type == 'timeout') {
            if (!showingSlowBroadcastDialog && !decodeFailureDialogOpen) {
                let opts = [{ template: 'question', text: lang.SLOW_BROADCAST }], def = 'wait'
                let isCH = streamer.active.type != 'video' && channels.isChannel(streamer.active.data.nameTerms || streamer.active.data.name)
                if (isCH) {
                    opts.push({ template: 'option', text: lang.PLAY_ALTERNATE, fa: config.get('tuning-icon'), id: 'try-other' })
                    def = 'try-other'
                }
                opts.push({ template: 'option', text: lang.RELOAD_THIS_BROADCAST, fa: 'fas fa-redo', id: 'retry' })
                opts.push({ template: 'option', text: lang.WAIT, fa: 'fas fa-clock', id: 'wait' })
                if (!isCH) {
                    opts.push({ template: 'option', text: lang.STOP, fa: 'fas fa-stop', id: 'stop' })
                }
                showingSlowBroadcastDialog = true
                let ret = await menu.dialog(opts, def, true, 'playback-timeout')
                showingSlowBroadcastDialog = false
                videoErrorTimeoutCallback(ret)
            }
        } else {
            const active = streamer.active
            if (active) {
                if (type == 'playback') {
                    if (errData && errData.details && errData.details == 'NetworkError') {
                        type = 'request error'
                    }
                    if (type == 'playback') { // if type stills being 'playback'
                        const data = active.data
                        Object.assign(data, {
                            allowBlindTrust: false,
                            skipSample: false
                        })
                        const info = await streamer.info(data.url, 2, data).catch(e => {
                            type = 'request error'
                        })
                        const ret = await streamer.typeMismatchCheck(info).catch(err => console.error(err))
                        if (ret === true)
                            return
                    }
                }
                if (!paths.android && type == 'playback') {
                    // skip if it's not a false positive due to tuning-blind-trust
                    const openedExternal = await streamer.askExternalPlayer(active.codecData).catch(err => console.error(err))
                    if (openedExternal === true) return
                }
                streamer.handleFailure(null, type).catch(e => menu.displayErr(e))
            }
        }
    }
}
const videoErrorTimeoutCallback = (ret, reencode) => {
    console.log('video-error-timeout-callback', ret, reencode)
    if (ret == 'try-other') {
        streamer.handleFailure(null, 'timeout', true, true).catch(e => menu.displayErr(e))
    } else if (ret == 'retry') {
        streamer.reload()
    } else if (ret == 'transcode') {
        if (reencode && streamer.active) {
            // copying the video stream would keep the very bitstream the decoder rejects
            streamer.active.opts.forceVideoReencode = true
        }
        if (streamer.transcode() !== true && reencode && streamer.active) {
            streamer.active.opts.forceVideoReencode = false
        }
    } else if (ret == 'external') {
        renderer.ui.emit('external-player')
    } else if (ret == 'stop') {
        streamer.stop()
    } else {
        renderer.ui.emit('streamer-reset-timeout')
    }
}
const setupRendererHandlers = () => {
    const { ui } = renderer
    ui.on('menu-update-range', icons.renderRange.bind(icons))
    ui.on('config-set', (k, v) => config.set(k, v))
    ui.on('crash', (...args) => crashlog.save(...args))
    if (process.platform == 'android') {
        ui.on('android-update-available', info => {
            androidUpdatePrompt(info || {}).catch(err => menu.displayErr(err))
        })
        ui.on('android-update-permission', async () => {
            const chosen = await menu.dialog([
                { template: 'question', text: lang.HOW_TO_UPDATE, fa: 'fas fa-question-circle' },
                { template: 'message', text: lang.UPDATE_APP_INFO },
                { template: 'option', text: lang.YES, id: 'yes', fa: 'fas fa-check-circle' },
                { template: 'option', text: lang.NO_THANKS, id: 'no', fa: 'fas fa-times-circle' }
            ], 'yes').catch(err => console.error(err))
            if (chosen == 'yes') {
                renderer.ui.emit('android-update-open-settings')
            }
        })
        ui.on('android-update-progress', info => {
            const percent = info && typeof info.percent == 'number' ? info.percent : -1
            if (percent < 0) return
            osd.show(lang.INSTALLING + ' ' + percent + '%', 'fas fa-download', 'app-update', 30000)
        })
        ui.on('android-update-error', info => {
            osd.hide('app-update')
            const message = info && info.message ? info.message : 'unknown'
            menu.displayErr(lang.UPDATE_APP_INFO + ' (' + message + ')')
        })
    }
    ui.on('lists-manager', ret => {
        switch (ret) {
            case 'agree':
                menu.open('', 0).catch(e => menu.displayErr(e))
                config.set('community-mode-lists-amount', lists.opts.defaultCommunityModeReach)
                menu.info(lang.LEGAL_NOTICE, lang.TOS_CONTENT)
                lists.loader.reset()
                break
            case 'retry':
                lists.loader.reset()
                break
            case 'add-list':
                menu.prompt({
                    question: lang[paths.ALLOW_ADDING_LISTS ? 'ASK_IPTV_LIST' : 'OPEN_URL'],
                    placeholder: 'http://.../example.m3u',
                    defaultValue: '',
                    callback: 'lists-manager',
                    fa: 'fas fa-cloud-download-alt'
                }).catch(err => console.error(err))
                break
            case 'back':
                menu.refresh()
                break
            default:
                lists.manager.addList(ret).catch(e => menu.displayErr('Error adding list: ' + e))
                break
        }
    })
    ui.on('reload', ret => {
        console.log('reload', ret)
        switch (ret) {
            case 'agree':
                break
            default:
                lists.manager.addList(ret).catch(e => menu.displayErr(e))
                break
        }
    })
    ui.on('reload-dialog', async () => {
        console.log('reload-dialog')
        if (!streamer.active)
            return
        let opts = [{ template: 'question', text: lang.RELOAD }], def = 'retry'
        let isCH = streamer.active.type != 'video' &&
            (channels.isChannel(streamer.active.data.nameTerms || streamer.active.data.name)
            || mega.isMega(streamer.active.data.originalUrl || streamer.active.data.url))
        if (isCH) {
            opts.push({ template: 'option', text: lang.PLAY_ALTERNATE, fa: config.get('tuning-icon'), id: 'try-other' })
            def = 'try-other'
        }
        opts.push({ template: 'option', text: lang.RELOAD_THIS_BROADCAST, fa: 'fas fa-redo', id: 'retry' })
        if (!paths.android) {
            opts.push({ template: 'option', text: lang.OPEN_EXTERNAL_PLAYER, fa: 'fas fa-window-restore', id: 'external' })
        }
        if (typeof(streamer.active.transcode) == 'function' && !streamer.active.isTranscoding()) {
            opts.push({ template: 'option', text: lang.FIX_AUDIO_OR_VIDEO + ' &middot; ' + lang.TRANSCODE, fa: 'fas fa-wrench', id: 'transcode' })
        }
        if (opts.length > 2) {
            let ret = await menu.dialog(opts, def)
            videoErrorTimeoutCallback(ret)
        } else { // only reload action is available
            streamer.reload()
        }
    })
    ui.on('testing-stop', () => {
        console.warn('TESTING STOP')
        streamer.state.cancelTests()
    })
    ui.on('tuning-stop', () => {
        console.warn('TUNING ABORT')
        streamer.tuning && streamer.tuning.destroy()
    })
    ui.on('tune', () => {
        let data = streamer.active ? streamer.active.data : streamer.lastActiveData
        console.warn('RETUNNING', data)
        if (data) {
            streamer.tune(data).catch(e => menu.displayErr(e))
        } else {
            streamer.zap.go().catch(e => menu.displayErr(e))
        }
    })
    ui.on('retry', () => {
        console.warn('RETRYING')
        streamer.reload()
    })
    ui.on('video-error', handleVideoError)
    ui.on('share', () => streamer.share())
    ui.on('stop', () => {
        if (streamer.active) {
            console.warn('STREAMER STOP FROM CLIENT')
            streamer.emit('stop-from-client')
            streamer.stop()
            streamer.tuning && streamer.tuning.pause()
        }
        let isEPGEnabledPath = !channels.search.isSearching() && [lang.TRENDING, lang.BOOKMARKS, lang.LIVE].some(p => menu.path.startsWith(p))
        if (isEPGEnabledPath) { // update current section data for epg freshness
            menu.refresh()
        }
    })
    ui.on('open-url', url => {
        console.log('OPENURL', {url})
        url && omni.open(url).catch(e => menu.displayErr(e))
    })
    ui.on('open-name', name => {
        console.log('OPEN STREAM BY NAME', name)
        if (name) {            
            const e = { name, url: mega.build(name) }
            if (isStreamerReady) {
                streamer.play(e).catch(err => {
                    if (err !== 'another play intent in progress') {
                        console.error('streamer.play error:', err)
                    }
                })
            } else {
                playOnLoaded = e
            }
        }
    })
    ui.on('about', async () => {
        if (streamer.active) {
            await streamer.about()
        } else {
            options.about()
        }
    })
    ui.on('network-state-up', () => setNetworkConnectionState(true))
    ui.on('network-state-down', () => setNetworkConnectionState(false))
    ui.on('network-ip', ip => {
        if (ip && np.isNetworkIP(ip)) {
            np.networkIP = () => ip
        }
    })
    ui.once('menu-ready', () => {
        isMenuReady = true
        markStartup('menu-ready')
        setupNeedsWizard = !setupCompleted()
        if (setupNeedsWizard) {
            global.wizardPending = true
            renderer.ui.emit('wizard-pending', true)
            lists.loader.reset()
            startSetupWizard()
            icons.refresh()
            return
        }
        global.wizardPending = false
        renderer.ui.emit('wizard-pending', false)
        menu.start()
        icons.refresh()
        schedulePremiumLoad()
    })
    ui.once('streamer-ready', async () => {
        markStartup('streamer-ready')
        isStreamerReady = true
        streamer.state.sync()

        // Aguardar tanto streamer quanto lang estarem prontos
        await lang.ready().catch(console.error)
        renderer.ready() || renderer.ready(null, true)

        if (!streamer.active) {
            await lists.ready().catch(err => console.error(err))
            if (playOnLoaded) {
                streamer.play(playOnLoaded).catch(err => {
                    if (err !== 'another play intent in progress') {
                        console.error('streamer.play error:', err)
                    }
                })
            } else if (config.get('resume')) {
                if (menu.path) {
                    console.log('resume skipped, user navigated away')
                } else {
                    console.log('resuming', channels.history.resumed, streamer)
                    channels.history.resume()
                }
            }
        }
    })
    ui.once('close', () => {
        console.warn('Client closed!')
        energy.exit()
    })
    ui.once('exit', () => {
        console.error('Immediate exit called from client.')
        process.exit(0)
    })
    ui.on('suspend', () => {
        streamer.tuning && streamer.tuning.destroy()
        streamer.state && streamer.state.cancelTests()
    })
}

const updatePrompt = async (c) => {
    let chosen = await menu.dialog([
        { template: 'question', text: ucWords(paths.manifest.name) + ' v' + paths.manifest.version + ' > v' + c.version, fa: 'fas fa-star' },
        { template: 'message', text: lang.NEW_VERSION_AVAILABLE },
        { template: 'option', text: lang.YES, id: 'yes', fa: 'fas fa-check-circle' },
        { template: 'option', text: lang.HOW_TO_UPDATE, id: 'how', fa: 'fas fa-question-circle' },
        { template: 'option', text: lang.WHATS_NEW, id: 'changelog', fa: 'fas fa-info-circle' },
        { template: 'option', text: lang.NO_THANKS, id: 'no', fa: 'fas fa-times-circle' }
    ], 'yes')
    console.log('update callback', chosen)
    if (chosen == 'yes') {
        renderer.ui.emit('open-external-url', 'https://megacubo.net/update?ver=' + paths.manifest.version)
    } else if (chosen == 'how') {
        await menu.dialog([
            { template: 'question', text: lang.HOW_TO_UPDATE, fa: 'fas fa-question-circle' },
            { template: 'message', text: lang.UPDATE_APP_INFO },
            { template: 'option', text: 'OK', id: 'submit', fa: 'fas fa-check-circle' }
        ], 'yes')
        await updatePrompt(c)
    } else if (chosen == 'changelog') {
        renderer.ui.emit('open-external-url', 'https://github.com/EdenwareApps/Megacubo/releases/latest')
        await updatePrompt(c)
    }
}
/**
 * Android updates are downloaded and installed in-app by the native
 * AppUpdater plugin, so the prompt only decides whether to start it.
 */
const androidUpdatePrompt = async (info) => {
    const versionName = info.versionName || ''
    const chosen = await menu.dialog([
        { template: 'question', text: ucWords(paths.manifest.name) + ' v' + (info.currentVersionName || paths.manifest.version) + ' > v' + versionName, fa: 'fas fa-star' },
        { template: 'message', text: lang.NEW_VERSION_AVAILABLE },
        { template: 'option', text: lang.YES, id: 'yes', fa: 'fas fa-check-circle' },
        { template: 'option', text: lang.WHATS_NEW, id: 'changelog', fa: 'fas fa-info-circle' },
        { template: 'option', text: lang.NO_THANKS, id: 'no', fa: 'fas fa-times-circle' }
    ], 'yes')
    console.log('android update callback', chosen)
    if (chosen == 'yes') {
        osd.show(lang.INSTALLING + ' v' + versionName, 'fas fa-download', 'app-update', 30000)
        renderer.ui.emit('android-update-install', {
            url: info.url,
            versionName: versionName,
            versionCode: info.versionCode || 0,
            sha256: info.sha256 || ''
        })
    } else if (chosen == 'changelog') {
        if (info.notes) {
            await menu.dialog([
                { template: 'question', text: lang.WHATS_NEW, fa: 'fas fa-info-circle' },
                { template: 'message', text: info.notes },
                { template: 'option', text: 'OK', id: 'submit', fa: 'fas fa-check-circle' }
            ], 'submit')
        } else if (info.releaseUrl) {
            renderer.ui.emit('open-external-url', info.releaseUrl)
        }
        await androidUpdatePrompt(info)
    }
}
const initElectronWindow = async () => {
    console.log('🪟 Starting Electron window initialization...')
    const { app, BrowserWindow, globalShortcut, Menu, shell } = electron
    
    // Initialize remote before creating window
    if (electron.remote) {
        console.log('🔗 Initializing Electron remote...')
        electron.remote.initialize()
        console.log('✅ Electron remote initialized')
    }
    
    const isLinux = process.platform == 'linux', appCmd = app.commandLine    
    const tcpFastOpen = config.get('tcp-fast-open') ? 'true' : 'false'

    // Enable Remote Debugging for MCP Electron Desktop Automation
    appCmd.appendSwitch('remote-debugging-port', '9222')

    let gpuFlags = config.get('gpu-flags')
    if (config.get('gpu')) {
        if (!gpuFlags) {
            gpuFlags = Object.keys(options.availableGPUFlags.enable)
        }
        gpuFlags.forEach(f => {
            if (f == 'use-gl') {
                appCmd.appendSwitch(f, 'desktop')
            } else {
                appCmd.appendSwitch(f)
            }
        })
    } else {
        if (!gpuFlags) {
            gpuFlags = Object.keys(options.availableGPUFlags.disable)
        }
        gpuFlags.forEach(f => {
            appCmd.appendSwitch(f)
        })
        try {
            app.disableHardwareAcceleration()
        } catch (e) {
            console.error('Error disabling hardware acceleration', e)
        }
    }

    const features = ['SharedImageManager', 'PlatformHEVCDecoderSupport', 'VaapiVideoDecoder'];

    // The in-process GPU decision belongs to the config, never to the command line:
    // legacy Windows shortcuts still carry `--in-process-gpu` and would force the GPU
    // (and any GPU crash) into the main process. Drop whatever came from argv here and
    // let the config decide below - `disable-gpu-sandbox` is kept on purpose (MSIX fix).
    if (appCmd.hasSwitch('in-process-gpu')) {
        appCmd.removeSwitch('in-process-gpu')
        console.error('[gpu] "in-process-gpu" came from the command line and was dropped - config value: ' + (config.get('in-process-gpu') !== false))
    };
    ['in-process-gpu', 'disable-gpu-sandbox'].forEach(f => {
        if(config.get(f) !== false) {
            appCmd.appendSwitch(f)
        }
    })

    if (process.platform == 'darwin' && config.get('use-metal')) {
        features.unshift('Metal')
    } else if (process.platform == 'linux' && config.get('use-vaapi')) {
        features.unshift('VaapiVideoDecoder')
    } else if (config.get('use-vulkan')) {
        features.unshift('Vulkan')
    }

    appCmd.appendSwitch('password-store', 'basic')
    appCmd.appendSwitch('enable-tcp-fast-open', tcpFastOpen) // networking environments that do not fully support the TCP Fast Open standard may have problems connecting to some websites
    appCmd.appendSwitch('disable-transparency', 'true')
    appCmd.appendSwitch('enable-smooth-scrolling', 'true')
    appCmd.appendSwitch('enable-experimental-web-platform-features') // audioTracks support
    appCmd.appendSwitch('enable-features', features.join(',')) // TODO: Allow user to activate Metal (macOS) and VaapiVideoDecoder (Linux) features
    appCmd.appendSwitch('disable-features', 'IsolateOrigins,NetworkPrediction,OpenVR,UseSkiaRenderer')
    appCmd.appendSwitch('autoplay-policy', 'no-user-gesture-required')
    appCmd.appendSwitch('gtk-version', '4') // https://www.reddit.com/r/Gentoo/comments/yu2s3j/comment/l8pxlz7/

    if(!app.requestSingleInstanceLock()) {
        console.error('Already running.')
        app.quit()
    }
        
    Menu.setApplicationMenu(null)
    onexit(() => app.quit())
        
    await channels.updateUserTasks(app).catch(err => console.error(err))
    await app.whenReady()

    const applyAutostart = enabled => {
        try {
            if (process.platform === 'linux') {
                const desktopDir = path.join(app.getPath('appData'), 'autostart')
                const desktopFile = path.join(desktopDir, 'megacubo.desktop')
                if (enabled) {
                    fs.mkdirSync(desktopDir, { recursive: true })
                    const executable = app.getPath('exe').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
                    fs.writeFileSync(desktopFile, `[Desktop Entry]\nType=Application\nName=Megacubo\nExec="${executable}" --autostart\nX-GNOME-Autostart-enabled=true\n`)
                } else if (fs.existsSync(desktopFile)) fs.unlinkSync(desktopFile)
            } else if (app.setLoginItemSettings) app.setLoginItemSettings({ openAtLogin: !!enabled, args: ['--autostart'] })
        } catch (err) { console.error('Could not update automatic startup:', err.message || err) }
    }
    if (config.userSet('autostart-enabled')) applyAutostart(config.get('autostart-enabled'))
    config.on('change', (keys, data) => { if (keys.includes('autostart-enabled')) applyAutostart(data['autostart-enabled']) })
    const startupWindow = config.get('startup-window')
    const autostartFullscreen = isAutostartLaunch && startupWindow === 'fullscreen'
    const keepWindowHidden = isAutostartLaunch && !autostartFullscreen
    renderer.ui.once('renderer-app-ready', () => {
        if (isAutostartLaunch && !autostartFullscreen) {
            renderer.ui.emit('system-startup-tray')
        }
    })

    app.on('browser-window-created', (_, window) => {
        console.log('Browser window created')
        electron.remote.enable(window.webContents)

        // Harden navigation: the UI is served from http://127.0.0.1 and must never
        // navigate to third-party origins. External URLs are opened in the system
        // browser instead of being loaded inside the window (which could otherwise
        // read cross-origin localhost resources when webSecurity is disabled).
        const isLocalURL = url => {
            try {
                const { protocol, hostname } = new URL(url)
                return (protocol === 'http:' || protocol === 'https:') &&
                    (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1')
            } catch {
                return false
            }
        }
        window.webContents.on('will-navigate', (event, url) => {
            if (!isLocalURL(url)) {
                event.preventDefault()
                shell.openExternal(url)
            }
        })
        window.webContents.setWindowOpenHandler(({ url }) => {
            if (!isLocalURL(url)) {
                shell.openExternal(url)
            }
            return { action: 'deny' }
        })

        // Capture renderer console logs and errors (only warnings and errors by default)
        window.webContents.on('console-message', (event, level, message, line, sourceId) => {
            // Only log warnings and errors, skip info and debug messages
            if (level >= 2) { // 2 = warning, 3 = error
                const levelName = ['debug', 'info', 'warning', 'error'][level] || 'unknown'
                const sourceStr = sourceId ? `${sourceId}:${line}` : 'unknown'
                const logFn = level === 3 ? console.error : console.warn
                logFn(`🖥️ [Renderer ${levelName}] ${message} ${sourceStr}`)
            }
        })
        
        // Capture renderer errors
        window.webContents.on('crashed', (event, killed) => {
            console.error('💥 Renderer process crashed:', killed ? 'killed' : 'crashed')
        })
        
        // Capture uncaught exceptions in renderer
        window.webContents.on('unresponsive', () => {
            global.rendererUnresponsiveAt = Date.now()
            markStartup('renderer-unresponsive', { sinceStartupMs: Date.now() - startupStartedAt })
        })
        
        window.webContents.on('responsive', () => {
            const unresponsiveDurationMs = global.rendererUnresponsiveAt ? Date.now() - global.rendererUnresponsiveAt : null
            global.rendererUnresponsiveAt = null
            markStartup('renderer-responsive', { sinceStartupMs: Date.now() - startupStartedAt, unresponsiveDurationMs })
        })

        let rendererProbeId = 0
        const rendererProbes = new Map()
        const rendererProbeTimer = setInterval(() => {
            if (window.isDestroyed() || window.webContents.isLoading()) return
            const now = Date.now()
            for (const [id, sentAt] of rendererProbes) {
                if (now - sentAt >= 10000) {
                    rendererProbes.delete(id)
                    markStartup('renderer-probe-timeout', { probeId: id, elapsedMs: now - sentAt })
                }
            }
            const id = ++rendererProbeId
            rendererProbes.set(id, now)
            window.webContents.send('megacubo-diagnostic-probe', id)
        }, 3000)
        rendererProbeTimer.unref?.()
        window.webContents.on('ipc-message', (event, channel, id) => {
            if (channel !== 'megacubo-diagnostic-pong' || !rendererProbes.has(id)) return
            const elapsedMs = Date.now() - rendererProbes.get(id)
            rendererProbes.delete(id)
            if (elapsedMs >= 500) markStartup('renderer-probe-slow', { probeId: id, elapsedMs })
        })
        
        // Capture preload script errors
        window.webContents.on('preload-error', (event, preloadPath, error) => {
            console.error('❌ Preload script error:', preloadPath)
            console.error('   Error:', error.message)
            console.error('   Stack:', error.stack)
        })
        
        // Capture IPC errors
        window.webContents.on('ipc-message', (event, channel, ...args) => {
            if (channel === 'error' || channel === 'console-error') {
                console.error('🖥️ [Renderer IPC Error]', ...args)
            }
        })
    })
    
    console.log('🪟 Creating BrowserWindow...')
    
    // Verify preload script exists
    const preloadPath = path.join(paths.cwd, 'dist/preload.js')
    console.log('📄 Preload script path:', preloadPath)
    try {
        const fs = require('fs')
        const preloadExists = fs.existsSync(preloadPath)
        console.log('📄 Preload script exists:', preloadExists)
        if (preloadExists) {
            const stats = fs.statSync(preloadPath)
            console.log('📄 Preload script size:', stats.size, 'bytes')
        }
    } catch (error) {
        console.error('❌ Error checking preload script:', error.message)
    }
    
    global.window = new BrowserWindow({
        width: 240,
        height: 180,
        show: false,
        frame: false,
        maximizable: false,
        minimizable: false,
        titleBarStyle: 'hidden',
        // Same tone as the renderer background (--nf-black) so the native window
        // doesn't flash white/grey before the HTML paints.
        backgroundColor: '#0b0b0e',
        minimized: true,  // Start minimized
        webPreferences: {
            cache: false,
            sandbox: false,
            contextIsolation: true,
            fullscreenable: true,
            disablePreconnect: true,
            dnsPrefetchingEnabled: false,
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: false,
            preload: path.join(paths.cwd, 'dist/preload.js'),
            experimentalFeatures: true,
            // Must stay true: with false, Electron does not accept OS drag-and-drop at all
            // (shows the "not allowed" cursor), so DragDrop.svelte never receives the drop.
            // DragDrop.svelte handles drops via DOM events + preventDefault, and the
            // will-navigate / setWindowOpenHandler guards below still prevent any actual
            // window navigation when a link or file is dropped.
            navigateOnDragDrop: true,
            devTools: debug,
            // The renderer UI is served from 127.0.0.1 and all cross-origin I/O goes through
            // the local node backend (which already sends CORS headers via prepareCORS), so
            // webSecurity stays ENABLED. If some legacy feature ever needs it off, set
            // "web-security": false in config.json to test.
            webSecurity: config.get('web-security', true)
        }
    })
    console.log('✅ BrowserWindow created successfully')
    
    // Show window immediately after creation for debugging
    console.log('🪟 Showing window immediately for debugging...')
    if (!keepWindowHidden) {
        window.show()
        window.focus()
    }

    app.on('browser-window-focus', () => {
        // We'll use Ctrl+M to enable Miniplayer instead of minimizing
        globalShortcut.registerAll(['CommandOrControl+M'], () => { return })
        globalShortcut.registerAll(['F11'], () => { return })
    })
    app.on('browser-window-blur', () => {
        globalShortcut.unregisterAll()
    })
    app.on('second-instance', (event, commandLine) => {
        if (window) {
            window.isMinimized() || window.restore()
            window.show()
            window.focus()
            renderer.ui.emit('arguments', commandLine)
        }
    })
    window.once('closed', () => window.closed = true) // prevent bridge IPC error
    renderer.ui.setElectronWindow(window)
    renderer.bridgeReady((err, port) => {
        if (err) {
            console.error('❌ Bridge ready error:', err)
            return
        }
        if (!port) {
            console.error('❌ Bridge port unavailable, cannot load renderer')
            return
        }
        console.log('🌉 Bridge ready, loading URL on port:', port)
        window.loadURL('http://127.0.0.1:'+ port +'/renderer/electron.html', { userAgent: renderer.ui.ua })
        if (!keepWindowHidden) {
            window.setAlwaysOnTop(true) // trick to take focus
            window.focus()
            window.setAlwaysOnTop(false)
        console.log('🌐 URL loaded, showing window again...')
            window.show()
        }
        console.log('✅ Window should be visible now!')
    })
}
console.log('Main module loaded.')
const init = async (locale, timezone, systemRegion, deferCountryDetection = false) => {
    if (initialized) return
    
    // Check startup window configuration
    const startupWindow = config.get('startup-window')
    console.log('🔧 Startup window configuration:', startupWindow)
    const openAtStartup = startupWindow === 'fullscreen' || (!isAutostartLaunch && startupWindow !== 'miniplayer')
    if (openAtStartup) {
        console.log('🪟 Showing window (not miniplayer mode)')
        if (global?.window) {
            global.window.show()
            console.log('✅ Window shown successfully')
        } else {
            console.warn('⚠️ Global window not available')
        }
    } else {
        console.log(isAutostartLaunch ? 'Starting in system tray' : 'Starting in miniplayer mode')
    }
    
    initialized = true
    await lang.load(locale, config.get('locale'), paths.cwd + '/lang', timezone, systemRegion, { deferCountry: deferCountryDetection }).catch(e => menu.displayErr(e))
    markStartup('translations-loaded')
    console.log('Language loaded.')
    global.telemetry?.appOpen?.()
    moment.locale([
        lang.locale +'-'+ lang.countryCode,
        lang.locale
    ])
    
    global.theme = new Theme()
    
    if (!paths.android) {
        renderer.ready(() => {
            const updateExitPage = () => {
                const profile = lists.contentProfile?.effective() || 'general'
                const params = new URLSearchParams({
                    ver: paths.manifest.version,
                    inf: '',
                    'content-profile': profile
                })
                const url = options.prm()
                    ? null
                    : cloud.server + '/out.php?' + params
                renderer.ui.emit('exit-page', url)
            }
            renderer.ui.on('premium-state', updateExitPage)
            lists.contentProfile?.on('changed', updateExitPage)
            config.on('change', keys => {
                if (keys.includes('premium-license') || keys.includes('premium-disable')) updateExitPage()
            })
            updateExitPage()
        })
    }

    streamer.state.on('state', (url, state, source) => {
        if (source) {
            lists.discovery.reportHealth(source, state != 'offline')
        }
    })
    menu.addFilter(channels.hook.bind(channels))
    menu.addFilter(channels.bookmarks.hook.bind(channels.bookmarks))
    menu.addFilter(channels.history.hook.bind(channels.history))
    menu.addFilter(channels.trending.hook.bind(channels.trending))
    menu.addFilter(lists.manager.hook.bind(lists.manager))
    menu.addFilter(options.hook.bind(options))
    menu.addFilter(theme.hook.bind(theme))
    menu.addFilter(channels.search.getMenuHook.bind(channels.search))
    menu.addOutputFilter(recommendations.hook.bind(recommendations))
    // Register promoter output filter AFTER recommendations to ensure it runs last
    // (promoter needs to see the complete list including "Recomendado para Você")
    if (!promo._outputFilterRegistered) {
        menu.addOutputFilter(promo.applyOutputFilter.bind(promo))
        promo._outputFilterRegistered = true
    }
    menu.on('render', icons.render.bind(icons))
    menu.on('action', async e => {
        await menu.withBusy(e.path, async () => {
            if (typeof (e.type) == 'undefined') {
                if (typeof (e.url) == 'string') {
                    e.type = 'stream'
                } else if (typeof (e.action) == 'function') {
                    e.type = 'action'
                }
            }
            switch (e.type) {
                case 'stream':
                    if (streamer.tuning) {
                        streamer.tuning.destroy()
                        streamer.tuning = null
                    }
                    streamer.zap.setZapping(false, null, true)
                    if (typeof (e.action) == 'function') { // execute action for stream, if any
                        callAction(e)
                    } else {
                        streamer.play(e).catch(err => {
                            if (err !== 'another play intent in progress') {
                                console.error('streamer.play error:', err)
                            }
                        })
                    }
                    break
                case 'input':
                    if (typeof (e.action) == 'function') {
                        let defaultValue = typeof (e.value) == 'function' ? e.value() : (e.value || undefined)
                        let val = await menu.prompt({
                            question: e.name,
                            placeholder: '',
                            defaultValue,
                            multiline: e.multiline,
                            fa: e.fa
                        })
                        callAction(e, val)
                    }
                    break
                case 'action':
                    if (typeof (e.action) == 'function') {
                        callAction(e)
                    } else if (e.url && mega.isMega(e.url)) {
                        if (streamer.tuning) {
                            streamer.tuning.destroy()
                            streamer.tuning = null
                        }
                        streamer.zap.setZapping(false, null, true)
                        streamer.play(e).catch(err => {
                            if (err !== 'another play intent in progress') {
                                console.error('streamer.play error:', err)
                            }
                        })
                    }
                    break
            }
        })
    })
    setupRendererHandlers()
    options.on('devtools-open', () => {
        if (process.platform == 'android') {
            console.warn('DevTools: Not available on Android')
            return
        }
        const { BrowserWindow } = electron
        if (!BrowserWindow || typeof BrowserWindow.getAllWindows !== 'function') {
            console.warn('DevTools: BrowserWindow unavailable on this platform')
            return
        }
        const win = BrowserWindow.getAllWindows().shift()
        if (win && typeof win.openDevTools === 'function') {
            win.openDevTools()
        }
    })
    recommendations.on('updated', () => {
        console.log('🔄 Recommendations updated. Now: ' + parseInt(new Date().getTime()/1000))
        setTimeout(() => {
            // Update home filters to clear outdated recommendation entries
            menu.updateHomeFilters().catch(err => console.error('Menu updateHomeFilters after recommendations update failed:', err))
        }, 500)
    })
    streamer.on('streamer-connect', async (src, codecs, info) => {
        if (!streamer.active)
            return
        console.error('CONNECT', src, codecs, info)
        let cantune
        if (streamer.active.mediaType == 'live') {
            if (streamer.tuning) {
                if (streamer.tuning.tuner && streamer.tuning.tuner.entries.length > 1) {
                    cantune = true
                }
            } else if (channels.isChannel(info.name)) {
                cantune = true
            }
        }
        renderer.ui.emit('streamer-connect', src, codecs, '', streamer.active.mediaType, info, cantune)
        if (cantune) {
            if (!tuningHintShown && channels.history.get().length) {
                tuningHintShown = true
            }
            if (!tuningHintShown) {
                tuningHintShown = true
                renderer.ui.emit('streamer-show-tune-hint')
            }
        }
    })
    streamer.on('streamer-disconnect', err => {
        console.warn('DISCONNECT', err, streamer.tuning !== false)
        renderer.ui.emit('streamer-disconnect', err, streamer.tuning !== false)
    })
    streamer.on('stop', (err, data) => {
        renderer.ui.emit('remove-status-flag-from-all', 'fas fa-play-circle faclr-green')
        renderer.ui.emit('streamer-stop')
    })
    config.on('change', (keys, data) => {
        renderer.ui.emit('config', keys, data)
        if (['lists', 'community-mode-lists-amount', 'interests'].some(k => keys.includes(k))) {
            menu.refresh()
            lists.loader.reset()
        }
    })
    renderer.ready(async () => {
        const setupComplete = setupCompleted()
        // remember if wizard still needs to run
        global.wizardPending = !setupComplete;
        setupNeedsWizard = !setupComplete
        markStartup('language-and-main-ready')
        menu.addFilter(downloads.hook.bind(downloads))
        renderer.ui.emit('wizard-pending', !setupComplete)
        if (!setupComplete) {
            startSetupWizard()
        } else {
            lists.loader.reset()
        }
        await crashlog.send().catch(err => console.error(err))

        let c = {}
        const promises = []
        if (setupComplete) promises.push(lists.ready())
        promises.push(recommendations.initialize())
        promises.push(cloud.get('configure').then(n => c = n).catch(e => err = e))
        await Promise.allSettled(promises)
        console.log('WaitListsReady resolved!')
        console.log('checking update...')
        if (!config.get('hide-updates') && process.platform != 'android') {
            if (c.version > paths.manifest.version) {
                console.log('new version found', c.version)
                await updatePrompt(c)
            } else {
                console.log('updated')
            }
        }
        renderer.ui.emit('arguments', process.argv)
    })
    console.warn('Prepared to connect.')
    renderer.ui.emit('main-ready', getRendererConfig(), lang.getTexts())
    await storage.cleanup()
}
// Language hints reported by the OS through Electron. They are fresher than
// navigator.languages, which Chromium caches in the user profile and can stay
// stale after the system language is changed.
const getSystemLanguageHints = () => {
    const hints = []
    const push = lng => {
        if (typeof lng != 'string') return
        lng = lng.trim().replace(/_/g, '-')
        if (lng && !hints.includes(lng)) hints.push(lng)
    }
    const app = (electron && (electron.app || (electron.remote && electron.remote.app))) || null
    if (app && typeof app.getPreferredSystemLanguages == 'function') {
        const langs = app.getPreferredSystemLanguages()
        if (Array.isArray(langs)) langs.forEach(push)
    }
    if (app && typeof app.getLocale == 'function') {
        try { push(app.getLocale()) } catch (e) {}
    }
    return hints
}
const mergeLanguageHints = (primary, secondary) => {
    const hints = []
    const push = lng => {
        if (typeof lng != 'string') return
        lng = lng.trim()
        if (lng && !hints.includes(lng)) hints.push(lng)
    }
    const toList = hint => Array.isArray(hint) ? hint : String(hint || '').split(',')
    toList(primary).concat(toList(secondary)).forEach(push)
    return hints
}
// The OS keeps the user country/region apart from the display language, so
// reading it avoids guessing the country from the language list.
const getOperatingSystemLocale = () => {
    return getSystemLocaleInfo().catch(e => {
        console.warn('[main] could not read the system locale:', e.message)
        return { languages: [], region: null }
    })
}
renderer.ui.once('get-lang-callback', async (locale, timezone, ua, online, nativeLocalePromise) => {
    console.log('[main] get-lang-callback', timezone, ua, online)
    markStartup('language-hints-received')
    if (timezone) {
        moment.tz.setDefault(timezone.name)
    }
    if (ua && ua != config.get('default-user-agent')) {
        config.set('default-user-agent', ua)
    }
    if (typeof(online) == 'boolean') {
        setNetworkConnectionState(online)
    }
    if (!initialized) {
        const nativeLocale = nativeLocalePromise && typeof nativeLocalePromise.then === 'function'
            ? await nativeLocalePromise.catch(() => null)
            : nativeLocalePromise
        const sys = paths.android && nativeLocale?.languages?.length
            ? { languages: nativeLocale.languages, region: nativeLocale.region || null }
            : await getOperatingSystemLocale()
        const hints = mergeLanguageHints(mergeLanguageHints(sys.languages, getSystemLanguageHints()), locale)
        console.log('get-lang-callback 1', hints, sys.region)
        init(hints, timezone, sys.region, true)
    } else {
        console.log('get-lang-callback 2')
        lang.ready().catch(e => menu.displayErr(e)).finally(() => {
            renderer.ui.emit('main-ready', getRendererConfig(), lang.getTexts())
        })
    }
})

if (isMainModule && paths.android) {
    renderer.ui.emit('get-lang')
}
// Electron window initialization is now handled in initializeElectron() function

export {
    channels, cloud, config, Download, downloads, energy, ffmpeg, icons, lang, lists, menu, moment, options, osd, 
    paths, promo, recommendations, renderer, storage, streamer, init
}
