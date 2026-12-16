/**
 * A fake pipeline API and compute API for pipeline mode, the TypeScript port of the Python SDK's
 * fake (eyepop-sdk-python #286), on one http server.
 *
 * The socket follows eyepop-instance spec 019, `contracts/socket.md`: setPop, setSource (url,
 * assetUuid, upload, group, whip; combined and chunked), uploaded, the WHIP commands and quit.
 * The compute routes are `/v1/auth/authenticate`, which mints a new token each time, and
 * `/v1/configs`, which names this server as the pipeline API.
 */
import * as http from 'node:http'
import { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'

export function prediction(n: number): Record<string, any> {
    return { timestamp: n, source_width: 640, source_height: 480, objects: [{ classLabel: 'person' }] }
}

type Message = Record<string, any>

export interface FakeSocket {
    authorization: string | undefined
    protocols: string[]
    commands: Message[]
    media: Map<string, Map<number | null, Buffer>>
    combined: string[]
}

export function sources(socket: FakeSocket): Message[] {
    return socket.commands.filter(c => c['type'] === 'setSource')
}

export function pops(socket: FakeSocket): unknown[] {
    return socket.commands.filter(c => c['type'] === 'setPop').map(c => c['pop'])
}

/**
 * A source plays `frames` predictions and ends eos; a url with `bad` in it ends with reason error; a
 * live source predicts until the socket closes. Scripted behaviour: `upgradeAnswers` refuse
 * upgrades first, `refusals` answer setSources with an error, `closes` close a socket after that
 * many of its setSources were answered, `idleAfterDone` closes it `1000 idle` once it has no open
 * source, `overloadedLive` refuses that many live setSources `overloaded` and closes
 * `1011 overloaded`, `closeOnOpen` closes every socket as soon as it opens, `popDelayMs` holds
 * each setPop's answer that long, `queueFullAt` refuses a setSource `queue_full` while the socket
 * has that many open sources (counted in `queueFullRefused`), `queueFullDelayMs` holds that refusal
 * that long, `sourceDelayMs` holds each source that long before its predictions, and `closeOnPop`
 * closes the socket at that index `1000 idle` instead of answering its next setPop, and `upgradeDelayMs`
 * holds each upgrade that long, `configAnswers` answer `/v1/configs` with those statuses first, and `sourceGate` holds every source until it settles. `upgrades` counts the upgrade requests, `openSockets` the sockets still open,
 * and `closeSocket` closes the socket at that index `1000 idle`. `usages` are the running totals of
 * milli compute units a source reports after its predictions, and `milliComputeUnits` its end's total.
 * `warnings` are sent about every source right after its start.
 *
 * Chunked uploads go one at a time, as on the pipeline API: an upload that got its `send` stays at the
 * head of the line until its `uploaded`, also once its source ended, and the bytes that still arrive
 * for an ended source are discarded; an `uploaded` for no upload that is sending is answered
 * `invalid_request`. `failUploadAfter` ends an upload's source with reason error once that many of its
 * bytes arrived, `returnCredit` false returns no credit for the bytes, and `dropEndedUploads` takes
 * the sending upload out of the line as soon as its source ends, so a late `uploaded` is refused.
 */
export class FakePipelineApi {
    frames = 2
    window = 16
    sockets: FakeSocket[] = []
    upgradeAnswers: Array<{ status: number; headers?: Record<string, string> }> = []
    configAnswers: number[] = []
    refusals: string[] = []
    popError: string | null = null
    closes = new Map<number, [number, string]>()
    idleAfterDone = false
    overloadedLive = 0
    closeOnOpen: [number, string] | null = null
    popDelayMs = 0
    queueFullAt: number | null = null
    queueFullRefused = 0
    queueFullDelayMs = 0
    closeOnPop: number | null = null
    upgradeDelayMs = 0
    upgrades = 0
    sourceGate: Promise<void> | null = null
    sourceDelayMs = 0
    usages: number[] = []
    // sent about every source right after its start, as the pipeline API warns about one (spec 024)
    warnings: Record<string, unknown>[] = []
    milliComputeUnits: number | null = null
    // False plays a pipeline API from before stopSource, which answers it unknown_command.
    knowsStopSource = true
    // False plays a pipeline API from before eyepop-pipeline#480, which refuses realTime as an unknown member.
    knowsRealTime = true
    // False plays a pipeline API from before eyepop-pipeline#507, which refuses paced as an unknown member.
    knowsPaced = true
    pipelineApiUrl: string | null | undefined = undefined
    exchanges: Array<string | undefined> = []
    exchangeQueries: string[] = []
    exchangeAnswers: Array<{ status: number; body: string }> = []
    configAuthorizations: Array<string | undefined> = []
    expiresIn = 3600
    failUploadAfter: number | null = null
    returnCredit = true
    dropEndedUploads = false
    // Reads by mediaId (spec 025): each request, and scripted answers taken in order before the default ones.
    mediaRequests: Array<{ path: string; query: URLSearchParams; authorization: string | undefined; accept: string | undefined }> = []
    mediaAnswers: Array<{ status: number; headers?: Record<string, string>; body?: string | Buffer }> = []

    private readonly _server = http.createServer((request, response) => this.route(request, response))
    private readonly _wss = new WebSocketServer({ noServer: true, handleProtocols: protocols => (protocols.has('eyepop.v1') ? 'eyepop.v1' : false) })
    private readonly _open = new Set<WebSocket>()
    private readonly _ws = new Map<FakeSocket, WebSocket>()

    constructor() {
        this._server.on('upgrade', (request, socket, head) => {
            this.upgrades += 1
            const answer = this.upgradeAnswers.shift()
            if (answer !== undefined) {
                const headers = Object.entries(answer.headers ?? {})
                    .map(([k, v]) => `${k}: ${v}\r\n`)
                    .join('')
                socket.end(`HTTP/1.1 ${answer.status} Refused\r\n${headers}Content-Length: 0\r\n\r\n`)
                return
            }
            const upgrade = () => this._wss.handleUpgrade(request, socket, head, ws => {
                const fake: FakeSocket = {
                    authorization: request.headers['authorization'],
                    protocols: (request.headers['sec-websocket-protocol'] ?? '')
                        .split(',')
                        .map(p => p.trim())
                        .filter(p => p),
                    commands: [],
                    media: new Map(),
                    combined: [],
                }
                this.sockets.push(fake)
                this._open.add(ws)
                this._ws.set(fake, ws)
                ws.on('close', () => this._open.delete(ws))
                if (this.closeOnOpen !== null) {
                    ws.close(...this.closeOnOpen)
                    return
                }
                new Run(this, fake, ws)
            })
            if (this.upgradeDelayMs > 0) {
                setTimeout(upgrade, this.upgradeDelayMs)
            } else {
                upgrade()
            }
        })
    }

    closeSocket(index: number): void {
        this._ws.get(this.sockets[index]!)!.close(1000, 'idle')
    }

    get openSockets(): number {
        return this._open.size
    }

    get url(): string {
        return `http://127.0.0.1:${(this._server.address() as AddressInfo).port}`
    }

    async start(): Promise<void> {
        await new Promise<void>(resolve => this._server.listen(0, '127.0.0.1', resolve))
    }

    async stop(): Promise<void> {
        this._open.forEach(ws => ws.terminate())
        this._wss.close()
        await new Promise<void>(resolve => this._server.close(() => resolve()))
    }

    get minted(): string[] {
        return this.exchanges.map((_, i) => `minted-${i + 1}`)
    }

    private route(request: http.IncomingMessage, response: http.ServerResponse): void {
        const json = (body: unknown) => {
            response.writeHead(200, { 'Content-Type': 'application/json' })
            response.end(JSON.stringify(body))
        }
        if (request.method === 'POST' && request.url?.split('?')[0] === '/v1/auth/authenticate') {
            this.exchanges.push(request.headers['authorization'])
            this.exchangeQueries.push(request.url.split('?')[1] ?? '')
            const answer = this.exchangeAnswers.shift()
            if (answer !== undefined) {
                response.writeHead(answer.status)
                response.end(answer.body)
                return
            }
            json({ access_token: `minted-${this.exchanges.length}`, expires_in: this.expiresIn, token_type: 'Bearer' })
        } else if (request.method === 'GET' && request.url?.startsWith('/v1/configs')) {
            this.configAuthorizations.push(request.headers['authorization'])
            const status = this.configAnswers.shift()
            if (status !== undefined) {
                response.writeHead(status)
                response.end()
                return
            }
            const config: Message = { dataset_api_url: 'https://dataset-api.example' }
            const url = this.pipelineApiUrl === undefined ? this.url : this.pipelineApiUrl
            if (url !== null) {
                config['pipeline_api_url'] = url
            }
            json(config)
        } else if (request.method === 'GET' && request.url?.startsWith('/api/v1/media/')) {
            this.mediaRead(request, response)
        } else {
            response.writeHead(404)
            response.end()
        }
    }

    /**
     * A read by mediaId: a scripted answer, else the range 1000 to 9000, a frame of the bytes `frame:<timestamp>` in
     * the accepted format, or a clip of the bytes `clip:<start>-<end>` with its bounds and units in headers.
     */
    private mediaRead(request: http.IncomingMessage, response: http.ServerResponse): void {
        const url = new URL(request.url ?? '', 'http://fake')
        this.mediaRequests.push({ path: url.pathname, query: url.searchParams, authorization: request.headers['authorization'], accept: request.headers['accept'] })
        const answer = this.mediaAnswers.shift()
        if (answer !== undefined) {
            response.writeHead(answer.status, answer.headers ?? {})
            response.end(answer.body ?? '')
            return
        }
        const kind = url.pathname.split('/').pop()
        if (kind === 'range') {
            response.writeHead(200, { 'Content-Type': 'application/json', 'X-Milli-Compute-Units': '0' })
            response.end(JSON.stringify({ start_ns: 1000, end_ns: 9000 }))
        } else if (kind === 'frame') {
            const png = (request.headers['accept'] ?? '').includes('image/png')
            response.writeHead(200, { 'Content-Type': png ? 'image/png' : 'image/jpeg', 'X-Milli-Compute-Units': '7' })
            response.end(`frame:${url.searchParams.get('timestamp')}`)
        } else if (kind === 'clip') {
            const start = url.searchParams.get('start')
            const end = url.searchParams.get('end')
            response.writeHead(200, { 'Content-Type': 'video/mp4', 'X-Start-Ns': String(start), 'X-End-Ns': String(end), 'X-Milli-Compute-Units': '42' })
            response.write(`clip:${start}`)
            response.end(`-${end}`)
        } else if (kind === 'dataset') {
            response.writeHead(200, { 'Content-Type': 'application/json' })
            response.end(JSON.stringify(datasetStatusOf(decodeURIComponent(url.pathname.split('/')[4] ?? ''))))
        } else {
            response.writeHead(404, { 'Content-Type': 'application/json' })
            response.end(JSON.stringify({ error: 'not found', reason: 'stream_not_found', message: 'no such read' }))
        }
    }
}

/** The status the fake answers for a dataset recording, as the pipeline API writes it (AIW-236, spec 029). */
export function datasetStatusOf(mediaId: string): Record<string, unknown> {
    return {
        mediaId,
        datasetUuid: '06b22d203f8f776b80006951157417ea',
        annotate: true,
        popName: 'people',
        credential: 'caller',
        startedAt: '2026-12-15T10:00:00Z',
        endedAt: null,
        lastSeenAt: '2026-12-15T10:03:00Z',
        coveredNs: 42000000000,
        lostFlushes: 0,
        chunks: { pending: 2, done: 5, dropped: 3 },
        drops: { media_expired: 2, dataset_refused: 1 },
        assets: 5,
        bytesUploaded: 5242880,
    }
}

/** One socket's server side. */
class Run {
    private readonly _open: string[] = []
    private _answered = 0
    private readonly _queue: Array<[string, Message]> = []
    private _playing = false
    // Chunked uploads in line, as [id, member]; the first one is sending once it got its send.
    private readonly _uploads: Array<[string, number | null]> = []
    private _headSending = false
    // The sources that ended, whose late upload bytes are discarded.
    private readonly _ended = new Set<string>()
    private readonly _missing = new Map<string, number>()
    private readonly _commands = new Map<string, Message>()
    // Sources the client stopped, and the live one playing, which ends at its next frame once stopped.
    private readonly _stopped = new Set<string>()
    private _live: string | null = null

    constructor(
        private readonly _fake: FakePipelineApi,
        private readonly _socket: FakeSocket,
        private readonly _ws: WebSocket,
    ) {
        _ws.on('message', (data: Buffer, isBinary: boolean) => {
            if (isBinary) {
                this.binary(data)
            } else {
                this.command(JSON.parse(data.toString()))
            }
        })
    }

    private send(message: Message): void {
        if (this._ws.readyState === WebSocket.OPEN) {
            this._ws.send(JSON.stringify(message))
        }
    }

    private close(code: number, reason: string): void {
        this._ws.close(code, reason)
    }

    private command(command: Message): void {
        this._socket.commands.push(command)
        const id = command['id']
        switch (command['type']) {
            case 'setPop': {
                if (this._fake.closeOnPop !== null && this._fake.sockets.indexOf(this._socket) === this._fake.closeOnPop) {
                    this._fake.closeOnPop = null
                    this.close(1000, 'idle')
                    break
                }
                const answer = () => {
                    if (this._fake.popError) {
                        this.send({ type: 'error', id, error: this._fake.popError, message: 'no such ability' })
                    } else {
                        this.send({ type: 'result', id })
                    }
                }
                if (this._fake.popDelayMs > 0) {
                    setTimeout(answer, this._fake.popDelayMs)
                } else {
                    answer()
                }
                break
            }
            case 'setSource':
                this.setSource(command, null)
                break
            case 'uploaded': {
                const head = this._uploads[0]
                if (head === undefined || !this._headSending || head[0] !== id || head[1] !== (command['member'] ?? null)) {
                    this.send({ type: 'error', id, error: 'invalid_request', message: 'uploaded names no upload that is sending' })
                    break
                }
                this._uploads.shift()
                this._headSending = false
                if (!this._ended.has(id)) {
                    const missing = (this._missing.get(id) ?? 1) - 1
                    this._missing.set(id, missing)
                    if (missing === 0) {
                        this.play(id, this._commands.get(id) as Message)
                    }
                }
                this.nextUpload()
                break
            }
            case 'whipIceServers':
                this.send({ type: 'result', id, iceServers: ['<stun:stun.example:3478>; rel="ice-server"'] })
                break
            case 'whipOffer':
                this.send({ type: 'result', id, sdp: `answer to ${command['sdp']}` })
                break
            case 'whipIce':
                this.send({ type: 'result', id })
                break
            case 'stopSource':
                if (!this._fake.knowsStopSource) {
                    this.send({ type: 'error', id, error: 'unknown_command', message: 'stopSource' })
                } else {
                    this.stopSource(id)
                }
                break
            case 'quit':
                this._ws.close()
                break
            default:
                this.send({ type: 'error', id, error: 'unknown_command', message: command['type'] })
        }
    }

    private binary(data: Buffer): void {
        if (data[0] === 0x01) {
            const head = this._uploads[0]
            if (head === undefined || !this._headSending) {
                this.close(1008, 'unexpected_bytes')
                return
            }
            const [id, member] = head
            if (this._ended.has(id)) {
                return
            }
            const media = this._socket.media.get(id) as Map<number | null, Buffer>
            const received = Buffer.concat([media.get(member) ?? Buffer.alloc(0), data.subarray(1)])
            media.set(member, received)
            if (this._fake.returnCredit) {
                this.send({ type: 'credit', id, bytes: data.length - 1, ...(member === null ? {} : { member }) })
            }
            if (this._fake.failUploadAfter !== null && received.length >= this._fake.failUploadAfter) {
                this.end(id, 'error', 'stream error')
            }
            return
        }
        const length = data.readUInt32BE(1)
        const command = JSON.parse(data.subarray(5, 5 + length).toString())
        this._socket.commands.push(command)
        this._socket.combined.push(command['id'])
        this.setSource(command, data.subarray(5 + length))
    }

    private setSource(command: Message, combined: Buffer | null): void {
        const id = command['id']
        if ('realTime' in command) {
            if (!this._fake.knowsRealTime) {
                // as eyepop-worker 4.31.1 and older answer it: setSource is decoded strictly
                this.send({ type: 'error', id, error: 'invalid_request', message: 'json: unknown field "realTime"' })
                return
            }
            if (command['live'] !== true || command['upload'] === undefined) {
                this.send({ type: 'error', id, error: 'invalid_request', message: 'realTime is taken on a live upload only' })
                return
            }
        }
        if ('paced' in command) {
            if (!this._fake.knowsPaced) {
                this.send({ type: 'error', id, error: 'invalid_request', message: 'json: unknown field "paced"' })
                return
            }
            if (command['live'] !== true || command['upload'] === undefined || 'realTime' in command) {
                this.send({ type: 'error', id, error: 'invalid_request', message: 'paced is taken on a live upload only, and not with realTime' })
                return
            }
        }
        const refusal = this._fake.refusals.shift()
        if (refusal !== undefined) {
            this.send({ type: 'error', id, error: refusal, message: 'refused' })
            return
        }
        if (this._fake.queueFullAt !== null && this._open.length >= this._fake.queueFullAt) {
            this._fake.queueFullRefused += 1
            const refuse = () => this.send({ type: 'error', id, error: 'queue_full', message: 'socket full' })
            if (this._fake.queueFullDelayMs > 0) {
                setTimeout(refuse, this._fake.queueFullDelayMs)
            } else {
                refuse()
            }
            return
        }
        if (isLive(command) && this._fake.overloadedLive > 0) {
            this._fake.overloadedLive -= 1
            this.send({ type: 'error', id, error: 'overloaded', message: 'max-live' })
            this.close(1011, 'overloaded')
            return
        }
        this._open.push(id)
        this._commands.set(id, command)
        this._socket.media.set(id, new Map())
        this.send({ type: 'result', id })
        this._answered += 1
        const close = this._fake.closes.get(this._answered)
        if (close !== undefined) {
            this._fake.closes.delete(this._answered)
            this.close(...close)
            return
        }
        const members = uploadMembers(command)
        if (combined !== null) {
            let rest = combined
            for (const [member, size] of members) {
                const n = size ?? rest.length
                this._socket.media.get(id)?.set(member, rest.subarray(0, n))
                rest = rest.subarray(n)
            }
            this.play(id, command)
        } else if (members.length > 0) {
            this._missing.set(id, members.length)
            const waiting = this._uploads.length > 0
            members.forEach(([member]) => this._uploads.push([id, member]))
            if (!waiting) {
                this.nextUpload()
            }
        } else {
            this.play(id, command)
        }
    }

    private nextUpload(): void {
        const head = this._uploads[0]
        if (head !== undefined && !this._headSending) {
            this._headSending = true
            this.send({ type: 'send', id: head[0], credit: this._fake.window, ...(head[1] === null ? {} : { member: head[1] }) })
        }
    }

    private play(id: string, command: Message): void {
        this._queue.push([id, command])
        if (!this._playing) {
            this._playing = true
            setImmediate(() => this.playNext())
        }
    }

    /** End a source at the client's word: a playing live one at its next frame, any other at once. */
    private stopSource(id: string): void {
        if (!this._open.includes(id) || this._stopped.has(id)) {
            this.send({ type: 'error', id, error: 'invalid_request', message: 'no open source' })
            return
        }
        this._stopped.add(id)
        if (this._live !== id) {
            this.end(id, 'stopped')
        }
    }

    private playNext(): void {
        const next = this._queue.shift()
        if (next === undefined) {
            this._playing = false
            return
        }
        const [id, command] = next
        if (this._stopped.has(id)) {
            setImmediate(() => this.playNext())
            return
        }
        // a source that records to the media cache gets a mediaId on its start, as the pipeline API gives it (spec 024)
        // and so does a dataset source, which records for 3600 s without one, unless it is a Dataset API asset (AIW-236)
        const records = (typeof command['mediaCacheSeconds'] === 'number' && command['mediaCacheSeconds'] > 0) || (command['dataset'] !== undefined && command['assetUuid'] === undefined)
        this.send({ type: 'start', id, ...(records ? { mediaId: `v1.media-of-${id}` } : {}) })
        for (const warning of this._fake.warnings) {
            this.send({ type: 'warning', id, ...warning })
        }
        if (isLive(command)) {
            let n = 0
            this._live = id
            const timer = setInterval(() => {
                if (this._ws.readyState !== WebSocket.OPEN) {
                    clearInterval(timer)
                    return
                }
                if (this._stopped.has(id)) {
                    clearInterval(timer)
                    this._live = null
                    this.end(id, 'stopped')
                    this.playNext()
                    return
                }
                this.send({ type: 'prediction', id, prediction: prediction(n++) })
            }, 5)
            return
        }
        const finish = () => {
            if (this._stopped.has(id)) {
                // stopSource ended it already
                setImmediate(() => this.playNext())
                return
            }
            if (String(command['url'] ?? '').includes('bad')) {
                this.end(id, 'error', 'bad media')
            } else {
                for (let n = 0; n < this._fake.frames; n++) {
                    this.send({ type: 'prediction', id, prediction: prediction(n) })
                }
                for (const usage of this._fake.usages) {
                    this.send({ type: 'usage', id, milliComputeUnits: usage })
                }
                this.end(id, 'eos')
            }
            setImmediate(() => this.playNext())
        }
        if (this._fake.sourceGate !== null) {
            this._fake.sourceGate.then(finish)
        } else if (this._fake.sourceDelayMs > 0) {
            setTimeout(finish, this._fake.sourceDelayMs)
        } else {
            finish()
        }
    }

    private end(id: string, reason: string, message: string = ''): void {
        this._open.splice(this._open.indexOf(id), 1)
        this._ended.add(id)
        // An ended source's uploads leave the line, except the one that is sending: it stays until its
        // uploaded, so that its last chunks are not taken for the next upload's.
        const head = this._uploads[0]
        const keepHead = head !== undefined && this._headSending && (head[0] !== id || !this._fake.dropEndedUploads)
        const rest = this._uploads.slice(keepHead ? 1 : 0).filter(([upload]) => upload !== id)
        this._uploads.splice(0, this._uploads.length, ...(keepHead ? [head as [string, number | null]] : []), ...rest)
        if (!keepHead) {
            this._headSending = false
        }
        const total = this._fake.milliComputeUnits
        this.send({ type: 'end', id, reason, ...(message ? { message } : {}), ...(total !== null ? { milliComputeUnits: total } : {}) })
        if (this._open.length === 0) {
            this.send({ type: 'done' })
            if (this._fake.idleAfterDone) {
                this.close(1000, 'idle')
            }
        }
        this.nextUpload()
    }
}

function isLive(command: Message): boolean {
    return command['live'] === true || command['whip'] !== undefined || /^(rtsp|rtmp):\/\//.test(String(command['url'] ?? ''))
}

/** Each upload member's index (null for a single upload) and its combined bytes. */
function uploadMembers(command: Message): Array<[number | null, number | undefined]> {
    if (command['upload'] !== undefined) {
        return [[null, undefined]]
    }
    return ((command['group'] as Message[] | undefined) ?? []).flatMap(
        (member, i): Array<[number | null, number | undefined]> => (member['upload'] !== undefined ? [[i, member['upload']['bytes']]] : []),
    )
}
