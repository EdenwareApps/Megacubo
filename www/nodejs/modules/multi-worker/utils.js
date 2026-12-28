import { workerData, parentPort } from 'worker_threads'

const DEBUG = false;

let postMessage
if(parentPort) {
    if(DEBUG) {
        postMessage = (data) => {
            console.log('postMessage', data);
            return parentPort.postMessage(data);
        }
    } else {
        postMessage = parentPort.postMessage.bind(parentPort)
    }
} else {
    postMessage = () => {}
}

function loadGlobalVars() {
    Object.keys(workerData || {}).forEach(k => global[k] = workerData[k])
}

function makeCloneable(value, seen = new WeakSet()) {
    if (typeof value === 'function' || typeof value === 'symbol') return String(value)
    if (value === null || typeof value !== 'object') return value
    if (seen.has(value)) return '[Circular]'
    seen.add(value)

    if (Buffer.isBuffer(value)) return Uint8Array.from(value)
    if (value instanceof Date) return value.toISOString()
    if (value instanceof RegExp) return value.toString()
    if (value instanceof Error) {
        return { name: value.name, message: value.message, stack: value.stack }
    }
    if (value instanceof Map) {
        return Array.from(value, ([key, entry]) => [makeCloneable(key, seen), makeCloneable(entry, seen)])
    }
    if (value instanceof Set) {
        return Array.from(value, entry => makeCloneable(entry, seen))
    }
    if (ArrayBuffer.isView(value)) return value
    if (value instanceof ArrayBuffer) return value

    const result = Array.isArray(value) ? [] : {}
    for (const key of Object.keys(value)) {
        try {
            result[key] = makeCloneable(value[key], seen)
        } catch (error) {
            result[key] = `[Unserializable: ${error.message}]`
        }
    }
    return result
}

export default file => {
    file = file.replace(new RegExp('\\.jsc?$'), '')
    const emit = (type, content) => {
        const message = {id: 0, file, type: 'event', event: { type, content }}
        try {
            postMessage(message)
        } catch (error) {
            console.warn(`Worker event "${type}" was not cloneable; sending a safe representation:`, error)
            let safeContent
            try {
                safeContent = makeCloneable(content)
            } catch (fallbackError) {
                safeContent = `[Unserializable payload: ${fallbackError.message}]`
                console.error(`Could not create a safe representation for worker event "${type}":`, fallbackError)
            }
            postMessage({ ...message, event: { type, content: safeContent } })
        }
    }
    // Efficient binary event: avoids JSON.stringify of large Buffers, which serializes
    // every byte as a JSON number (~10-15x memory/CPU overhead and a major cause of
    // ERR_WORKER_OUT_OF_MEMORY in workers that emit binary data, e.g. mpegts processor).
    // Sends the raw Buffer, transferring the underlying ArrayBuffer (zero-copy) when it
    // is standalone; the receiving side gets a Buffer view with no extra copy.
    const emitBinary = (type, content) => {
        if (Buffer.isBuffer(content)) {
            let buf = content
            const transferList = []
            if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
                // Standalone buffer - transfer the ArrayBuffer (zero-copy)
                transferList.push(buf.buffer)
            } else {
                // Buffer is a view into a shared pool - copying with Buffer.from() would
                // STILL be pooled, and Node throws when transferring a shared pool
                // ArrayBuffer. allocUnsafeSlow() always allocates a standalone buffer.
                buf = Buffer.allocUnsafeSlow(buf.length)
                content.copy(buf)
                transferList.push(buf.buffer)
            }
            postMessage({ id: 0, file, type: 'event', data: type, buffer: buf }, transferList)
        } else {
            emit(type, content)
        }
    }
    const logErr = data => {
        postMessage({id: 0, file, type: 'event', data: 'worker-error:'+ JSON.stringify(data)})
    }
    return {logErr, postMessage, parentPort, emit, emitBinary, loadGlobalVars }
}