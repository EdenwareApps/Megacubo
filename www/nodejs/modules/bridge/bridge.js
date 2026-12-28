import { EventEmitter } from 'node:events'
import http from 'http'
import path from 'path'
import fs from 'fs'
import { prepareCORS, traceback } from '../utils/utils.js'
import url from 'node:url'
import formidable from 'formidable'
import closed from '../on-closed/on-closed.js'
import paths from '../paths/paths.js'
import { createRequire } from 'node:module'
import { getFilename } from 'cross-dirname'
import { prepare } from '../serialize/serialize.js'
import { randomBytes } from 'node:crypto'

EventEmitter.defaultMaxListeners = 100

const mimes = {
    '.ico': 'image/x-icon',
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.css': 'text/css',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.mp4': 'video/mp4',
    '.svg': 'image/svg+xml'
}

class BaseChannel extends EventEmitter {
    constructor() {
        super()
        this.originalEmit = this.emit
        this.emit = this.customEmit
        this.setMaxListeners(20)
    }
    onMessage(args) {
        process.nextTick(() => this.originalEmit.apply(this, args)) // prevent to block renderer
    }
}

class AndroidChannel extends BaseChannel {
    constructor() {
        super()
        this.attach()
    }
    customEmit(...args) {
        this.attach()
        try {
            this.channel.send('message', ...args)
        } catch (err) {
            console.error('CANNOT SEND MESSAGE ' + JSON.stringify(args) + ' ' + err, err)
        }
    }
    attach() {
        if (!this.channel && paths.android.channel) {
            this.channel = paths.android.channel
            this.channel.addListener('message', (...args) => this.onMessage(args))
        }
    }
}

class ElectronChannel extends BaseChannel {
    constructor() {
        super()
        const require = createRequire(getFilename())
        require('electron').ipcMain.on('message', (...args) => this.onMessage(args[1]))
    }
    customEmit(...args) {
        // Use structured clone when args contain no Electron-unsupported types
        // and caps simplicity: keep current prepare() path for compatibility
        this.window && !this.window.closed && this.window.webContents.send('message', prepare(args))
    }
}

class NodeChannel extends BaseChannel {
    constructor() {
        super();
        this.renderer = new BaseChannel();
        this.renderer.customEmit = (...args) => {
            process.nextTick(() => this.onMessage(args));
        };
    }
    customEmit(...args) {
        process.nextTick(() => this.renderer.onMessage(args));
    }
}

class BridgeServer extends EventEmitter {
    constructor(opts) {
        super()
        this.ua = 'Megacubo ' + paths.manifest.version
        if (!paths.android) {
            this.ua += ' ' + this.secret(8)
        }
        this.map = {}
        this.opts = {
            addr: '127.0.0.1',
            port: 0
        }
        if (opts) {
            Object.keys(opts).forEach((k) => {
                this.opts[k] = opts[k]
            })
        }
        this.closed = false
        this.setMaxListeners(20)
        this.server = http.createServer(async (req, response) => {
            const parsedUrl = url.parse(req.url, false)
            if (!parsedUrl.pathname.endsWith('.map') && !this.checkUA(req.headers)) {
                response.writeHead(400, prepareCORS({ 'content-type': 'text/plain' }, req))
                return response.end()
            }
            prepareCORS(response, req)
            response.setHeader('Connection', 'close')
            response.setHeader('Feature-Policy', 'clipboard-read; clipboard-write; fullscreen; autoplay;')
            if (parsedUrl.pathname == '/upload') {
                const form = formidable({ multiples: true })
                form.parse(req, (err, fields, files) => {
                    response.writeHead(200, prepareCORS({ 'content-type': 'text/plain' }, req))
                    response.end('OK')
                    if (fields && fields.cbid && fields.cbid.length) {
                        this.localEmit(fields.cbid, files)
                    } else {
                        this.localEmit(fields.cbid, null)
                    }
                })
            } else {
                let mapped, pathname = `.${parsedUrl.pathname}`
                if (pathname == './') {
                    pathname = './index.html'
                }
                if (typeof (this.map[pathname]) != 'undefined') {
                    pathname = this.map[pathname]
                    mapped = true
                } else {
                    pathname = path.join(paths.cwd, pathname)
                }
                pathname = path.normalize(pathname)
                if (mapped) {
                    const allowed = pathname
                    const tempRoot = path.resolve(paths.temp)
                    if (!allowed.startsWith(tempRoot + path.sep)) {
                        const dataRoot = path.resolve(paths.data)
                        if (!allowed.startsWith(dataRoot + path.sep)) {
                            response.statusCode = 403;
                            response.end();
                            return;
                        }
                    }
                    await this.servePath(allowed, req, response)
                    return
                }
                const root = path.resolve(paths.cwd)
                if (!pathname.startsWith(root + path.sep)) {
                    response.statusCode = 403;
                    response.end();
                    return;
                }
                await this.servePath(pathname, req, response)
            }
        })
        this.server.listen(0, this.opts.addr, err => {
            if (!err && !this.serve) {
                err = new Error('Bridge server not started')
            }
            if (err) console.error(err)
            if (this.server) {
                this.opts.port = this.server.address().port
                console.log('Bridge server started', err || null)
                this.uploadURL = 'http://' + this.opts.addr + ':' + this.opts.port + '/upload'
            }
            this.emit('connected', err, this.opts.port)
        })
    }
    secret(length) {
        return randomBytes(length).toString('hex')
    }
    checkUA(headers) {
        if (paths.android)
            return true
        return headers && headers['user-agent'] && headers['user-agent'] == this.ua
    }
    serve(file) {
        if (fs.existsSync(file)) {
            let stat = fs.statSync(file)
            if (stat) {
                const ext = file.match(new RegExp('\\.[A-Za-z0-9]{0,5}$'))
                let path = './' + (stat ? stat.size : file.split('/').pop())
                if (ext) {
                    path += ext[0]
                }
                this.map[path] = file
                return 'http://' + this.opts.addr + ':' + this.opts.port + '/' + path.substr(2)
            }
        }
    }
    async servePath(pathname, req, response) {
        let err;
        await fs.promises.access(pathname, fs.constants.R_OK).catch(e => err = e)
        if (err) {
            response.statusCode = 404
            response.end(`File ${pathname} not found!`)
            return
        }
        const ext = path.parse(pathname).ext || ''
        response.setHeader('Content-type', mimes[ext] || 'text/plain')
        response.setHeader('Cache-Control', 'max-age=0, no-cache, no-store')
        let stream = fs.createReadStream(pathname)
        closed(req, response, stream, () => {
            console.log(`${req.method} ${req.url} CLOSED`)
            if (stream) {
                stream.destroy()
                stream = null
            }
            response.end()
        }, { closeOnError: true })
        stream.pipe(response)
    }
    destroy() {
        if (this.opts.debug) {
            console.log('closing...')
        }
        this.closed = true
        this.removeAllListeners()
    }
}

class BridgeUtils extends BridgeServer {
    constructor(opts) {
        super(opts)
    }
    async clipboard(text, successMessage) {
        if (typeof (text) == 'string') { // write
            this.emit('clipboard-write', text, successMessage)
        } else { // read
            const uid = 'clipboard-read-'+ this.secret(9)
            const promise = new Promise((resolve, reject) => {
                this.once(uid, (err, text) => {
                    if (err) {
                        console.error('Clipboard error', err)
                        return reject(err)
                    }
                    resolve(text)
                })
            })
            this.emit('clipboard-read', uid)
            const ret = await promise
            return ret
        }
    }
    async resolveFileFromClient(data) {
        const check = async (file) => {
            await fs.promises.access(file, fs.constants.R_OK)
            return file
        }
        console.warn('!!! RESOLVE FILE !!!', data)
        if (data) {
            // Handle file path string (Electron)
            if (typeof data === 'string') {
                return check(data)
            }
            // Handle array with file path from upload response
            if (Array.isArray(data) && data.length) {
                const item = data[0]
                // Check if it has filepath property (from upload response)
                if (item && item.filepath) {
                    return check(item.filepath)
                }
                // Or if it's just a string file path
                if (typeof item === 'string') {
                    return check(item)
                }
            }
            // Handle object with filepath property
            if (data.filepath) {
                return check(data.filepath)
            } else if (data.file && data.file.filepath) {
                return check(data.file.filepath)
            } else if (data.filename && data.filename.path) {
                return check(data.filename.path)
            } else {
                throw new Error('invalid file data')
            }
        } else {
            throw new Error('invalid file data')
        }
    }
    async importFileFromClient(data, target) {
        console.warn('!!! IMPORT FILE !!!' + target + ' | ' + JSON.stringify(data, null, 2))
        const resolveFile = await this.resolveFileFromClient(data).catch(err => {
            console.error('DATA=' + JSON.stringify(data) + ' ' + err)
        })
        if (!resolveFile)
            throw 'Resolve error'
        if (target) {
            await fs.promises.copyFile(resolveFile, target)
            return target
        } else {
            return fs.promises.readFile(resolveFile)
        }
    }
    setElectronWindow(win) {
        this.channel.window = win
    }
}

class Bridge extends BridgeUtils {
    constructor(opts) {
        super(opts)
        if (process.platform == 'android') {
            this.channel = new AndroidChannel()
        } else {                
            try {
                const require = createRequire(getFilename())
                const electron = require('electron')
                if(!electron?.BrowserWindow) {
                    throw new Error('Electron is not installed')
                }
                this.channel = new ElectronChannel()
            } catch (e) {
                this.channel = new NodeChannel()
            }
        }
        this.channel.setMaxListeners && this.channel.setMaxListeners(20)
    }
    on(...args) {
        this.channel.on(...args)
    }
    once(...args) {
        this.channel.once(...args)
    }
    emit(...args) {
        return this.channel.emit(...args)
    }
    listenerCount(type) {
        return this.listeners(type).length
    }
    listeners(type) {
        return this.channel.listeners(type)
    }
    removeListener(...args) {
        return this.channel.removeListener(...args)
    }
    removeAllListeners(...args) {
        return this.channel.removeAllListeners(...args)
    }
    localEmit(...args) {
        this.channel.originalEmit(...args)
    }
    destroy() {
        if (this.server) {
            this.server.close()
            this.server = null
        }
        this.removeAllListeners()
    }
}

if (typeof global.bridgeInstanceReady !== 'boolean') {
    global.bridgeInstanceReady = false
}
if (!global.bridgeInstanceReady && !Array.isArray(global.bridgeInstanceCallbacks)) {
    global.bridgeInstanceCallbacks = []
}

class BridgeController {
    constructor() { }
    bridgeReady(f) {
        if (global.bridgeInstance && global.bridgeInstance.opts.port) {
            f(null, global.bridgeInstance.opts.port)
        } else {
            global.bridgeInstance.once('connected', f)
        }
    }
    ready(f, done) {
        const isReady = global.bridgeInstanceReady
        if (typeof (f) == 'function') {
            if (isReady) {
                f()
            } else {
                global.bridgeInstanceCallbacks.push(f)
            }
            return
        } else if (f === true) { // promisify
            return new Promise(resolve => {
                if (isReady) {
                    resolve()
                } else {
                    global.bridgeInstanceCallbacks.push(resolve)
                }
            })
        }
        if (!isReady && done === true) {
            const cbs = Array.isArray(global.bridgeInstanceCallbacks) ? global.bridgeInstanceCallbacks : []
            global.bridgeInstanceReady = true
            global.bridgeInstanceCallbacks = null
            cbs.map(f => {
                try {
                    const p = f()
                    if (p && typeof (p.catch) == 'function') {
                        p.catch(err => console.error(err))
                    }
                }
                catch (e) {
                    console.error(e)
                }
            })
        }
        return isReady
    }
    get ui() {
        if (!global.bridgeInstance) {
            if (paths.inWorker) {
                console.error('!!! Tried to create a Bridge instance from a worker !!!', traceback())
                // Return a dummy EventEmitter-like object for workers
                return {
                    on: () => {},
                    emit: () => {},
                    once: () => {},
                    removeListener: () => {},
                    removeAllListeners: () => {}
                }
            } else {
                global.bridgeInstance = new Bridge()
            }
        }
        return global.bridgeInstance || {
            on: () => {},
            emit: () => {},
            once: () => {},
            removeListener: () => {},
            removeAllListeners: () => {}
        }
    }
}

const instance = new BridgeController
export const ready = instance.ready.bind(instance)
export default instance
