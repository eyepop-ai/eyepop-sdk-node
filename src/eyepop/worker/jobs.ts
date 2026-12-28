import { PredictedObject, Prediction } from '../types'
import { Stream, StreamEvent, readableStreamFromString, MultipartPart, randomMultipartBoundary, encodeMultipartFormData } from '../streaming'
import { Logger } from 'pino'
import { ComponentParams, DEFAULT_PREDICTION_VERSION, PipelineWarning, PredictionVersion, ProcessParams, ResultStream, VideoMode, WorkerSession } from '../worker/worker_types'
import { MediaFrameOptions, MediaReader, predictionFrame } from './media'
import { HttpClient } from '../options'
import { WebrtcWhip } from './webrtc_whip'
import { Area } from 'EyePop/data/data_types'
import { sourceOutputMembers } from './outputs'
import { datasetMember, datasetRefusalOf } from './dataset'
import { PipelineCommandError } from './pipeline_backend'

type UploadBody = ReadableStream<Uint8Array> | Blob | BufferSource

/** The media cache members a source sends, the instance's names; an unset one is left out. */
function mediaCacheMembers(params: ProcessParams): Record<string, number | boolean | string> {
    const members: Record<string, number | boolean | string> = {}
    if (params.mediaCacheSeconds !== undefined) {
        members['mediaCacheSeconds'] = params.mediaCacheSeconds
    }
    if (params.mediaCacheReencode !== undefined) {
        members['mediaCacheReencode'] = params.mediaCacheReencode
    }
    if (params.recordingQuality !== undefined) {
        members['recordingQuality'] = params.recordingQuality
    }
    if (params.recordMotionOnly !== undefined) {
        members['recordMotionOnly'] = params.recordMotionOnly
    }
    if (params.motionPreRoll !== undefined) {
        members['motionPreRoll'] = params.motionPreRoll
    }
    if (params.motionPostRoll !== undefined) {
        members['motionPostRoll'] = params.motionPostRoll
    }
    return members
}

/** A source body's `motionDetect` members; a roll set on the source itself wins over the one in there. */
function motionDetectMembers(params: ProcessParams): Record<string, unknown> {
    const members: Record<string, unknown> = { ...params.motionDetect }
    for (const name of ['motionPreRoll', 'motionPostRoll'] as const) {
        if (params[name] !== undefined) {
            delete members[name]
        }
    }
    return members
}

/** The `dataset` member a source's body sends, the pipeline API's shape; none when unset. */
function datasetMembers(params: ProcessParams): Record<string, unknown> {
    return params.dataset !== undefined ? { dataset: datasetMember(params.dataset) } : {}
}

/**
 * A refusal of a source by its instance: a `PipelineCommandError` with the code for a dataset refusal
 * (`dataset_refused`, `dataset_unavailable`, `dataset_not_configured`), and for `invalid_request` when the request
 * carried `dataset`, as pipeline mode throws them; else the message it was before.
 */
function sourceRefusal(prefix: string, status: number, text: string, withDataset: boolean): Error | string {
    const refusal = datasetRefusalOf(text, withDataset)
    if (refusal !== null) {
        return new PipelineCommandError(refusal.code, refusal.message)
    }
    return `${prefix} ${status}: ${text}`
}

/**
 * The media cache query parameters an upload sends. The instance's upload routes do not read recordMotionOnly or
 * the source's rolls, so they are not sent; the session backend tells the caller they have no effect there.
 */
export function uploadMediaCacheQuery(params: ProcessParams): Record<string, string> {
    const query: Record<string, string> = {}
    if (params.mediaCacheSeconds !== undefined) {
        query['mediaCacheSeconds'] = String(params.mediaCacheSeconds)
    }
    if (params.mediaCacheReencode !== undefined) {
        query['mediaCacheReencode'] = String(params.mediaCacheReencode)
    }
    if (params.recordingQuality !== undefined) {
        query['recordingQuality'] = params.recordingQuality
    }
    return query
}

/** How long the end of a result stream waits for its side request (the upload beside it) to settle. */
const SIDE_SETTLE_MS = 5_000

export class AbstractJob implements ResultStream {
    protected _getSession: () => Promise<WorkerSession>

    protected _params: ProcessParams

    protected _responseStream: Promise<ReadableStream<Uint8Array>> | null = null
    protected _controller: AbortController = new AbortController()

    protected _client: HttpClient

    protected _requestLogger: Logger

    protected _version: PredictionVersion;

    // A failure on a side request (the async upload beside a prepared result stream). It aborts the result
    // stream, and the iterator throws it instead of ending as if the job had been cancelled.
    protected _sideFailure: Error | undefined = undefined
    // The side request's outcome, settled whether it failed or not. The result stream can end before the upload's
    // response is in, so its end waits for this, at most SIDE_SETTLE_MS: a live upload can still be going.
    protected _sideSettled: Promise<void> | undefined = undefined

    // The recording's mediaId, from the instance's recording event, and the pipeline's warnings.
    private _mediaId: string | undefined = undefined
    private readonly _warnings: PipelineWarning[] = []
    private _media: MediaReader | undefined = undefined
    private _logger: Logger | undefined = undefined;

    [Symbol.asyncIterator](): AsyncIterator<Prediction> {
        if (!this._responseStream) {
            throw Error('logical bug')
        }
        const predictions = Stream.iterFromReadableStream<Prediction>(this._responseStream, this._controller, async (event: StreamEvent) => {
            return await this.onEvent(event)
        })
        const job = this
        async function* withSideFailure(): AsyncGenerator<Prediction> {
            try {
                while (true) {
                    const next = await predictions.next()
                    if (next.done) break
                    yield next.value
                }
            } catch (e) {
                throw job._sideFailure ?? e
            }
            await job.sideSettled()
            if (job._sideFailure) {
                throw job._sideFailure
            }
        }
        return withSideFailure()
    }

    /**
     * Wait for the side request's outcome, at most SIDE_SETTLE_MS; a cancel settles it at once, as its abort ends
     * the request.
     */
    private async sideSettled(): Promise<void> {
        if (this._sideSettled === undefined) {
            return
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
            await Promise.race([this._sideSettled, new Promise<void>(resolve => (timer = setTimeout(resolve, SIDE_SETTLE_MS)))])
        } finally {
            clearTimeout(timer)
        }
    }

    protected failSide(failure: Error): void {
        if (this._sideFailure === undefined) {
            this._sideFailure = failure
            this._controller.abort(failure)
        }
    }

    protected constructor(params: ProcessParams, getSession: () => Promise<WorkerSession>, client: HttpClient, requestLogger: Logger, version: PredictionVersion = DEFAULT_PREDICTION_VERSION) {
        this._getSession = getSession
        this._params = params
        this._client = client
        this._requestLogger = requestLogger
        this._version = version
    }

    protected async startJob(): Promise<Response> {
        return Promise.reject('abstract class')
    }

    /** The endpoint's reads by mediaId and its logger, which the job's warnings go to. */
    public bindEndpoint(media: MediaReader, logger: Logger): void {
        this._media = media
        this._logger = logger
    }

    /**
     * The recording's id, from the `recording` event that starts the result stream of a source that records to the
     * media cache (`mediaCacheSeconds` or `dataset`); undefined until then and for a source that does not record.
     */
    get mediaId(): string | undefined {
        return this._mediaId
    }

    /** The pipeline's warnings about the source, in order; the source runs on. */
    get warnings(): readonly PipelineWarning[] {
        return this._warnings
    }

    /**
     * The frame `prediction` was made on, cropped to `object` when given, through the endpoint's `mediaFrame`;
     * see `ResultStream.mediaFrame`.
     */
    public async mediaFrame(prediction: Prediction, object?: PredictedObject, options?: MediaFrameOptions): Promise<Uint8Array> {
        if (this._media === undefined) {
            throw new Error('this job is not bound to an endpoint that reads media')
        }
        return await predictionFrame(this._media, this._mediaId, prediction, object, options)
    }

    /** Keep what an event says about the recording: its mediaId, or a warning, which is also logged. */
    protected noteEvent(event: StreamEvent): void {
        if (event.type == 'recording') {
            if (typeof event.mediaId === 'string' && event.mediaId !== '') {
                this._mediaId = event.mediaId
            }
        } else if (event.type == 'warning') {
            const info = event.info
            const warning: PipelineWarning = {
                message: typeof event.message === 'string' ? event.message : '',
                ...(info !== null && typeof info === 'object' && !Array.isArray(info) ? { info: info as Record<string, unknown> } : {}),
            }
            this._warnings.push(warning)
            ;(this._logger ?? this._requestLogger).warn('the pipeline warns about source %s: %s', event.source_id ?? '', warning.message)
        }
    }

    protected async onEvent(event: StreamEvent): Promise<void> {
        this.noteEvent(event)
        if (event.type == 'error') {
            return Promise.reject(`Error event for source ${event.source_id}: ${event.message}`)
        }
        return Promise.resolve()
    }

    static n: number = 0

    public start(done: () => void, status: (statusCode: number) => void): AbstractJob {
        this._responseStream = new Promise<ReadableStream<Uint8Array>>(async (resolve, reject) => {
            try {
                let retries = 1
                while (true) {
                    try {
                        const response = await this.startJob()
                        if (response.status == 401) {
                            status(response.status)
                            if (retries--) {
                                this._requestLogger.info('received 401 response, attempt to reauthorize once')
                            } else {
                                reject(`response ${response.status}: ${response.statusText}`)
                                break
                            }
                        } else if (response.status == 404) {
                            status(response.status)
                            if (retries--) {
                                this._requestLogger.info('received 404 response, attempt to restart pop')
                            } else {
                                reject(`response ${response.status}: ${response.statusText}`)
                                break
                            }
                        } else if (!response.ok) {
                            reject(sourceRefusal('upload error', response.status, await response.text(), this._params.dataset !== undefined))
                            break
                        } else if (response.body) {
                            resolve(response.body)
                            break
                        } else {
                            const text = await response.text()
                            if (text) {
                                resolve(readableStreamFromString(text))
                                break
                            } else {
                                reject('response body is empty')
                                break
                            }
                        }
                    } catch (error) {
                        if (retries--) {
                            this._requestLogger.info('unknown, attempt to restart pop (as if we received 404)', error)
                            status(404)
                        } else {
                            status(500)
                            reject(error)
                            break
                        }
                    }
                }
            } catch (reason) {
                reject(reason)
            } finally {
                done()
            }
        })
        return this
    }

    public cancel(): void {
        this._controller.abort('cancelled')
    }
}

/** The JSON parts an upload carries beside its file parts; none means a single upload can go up as its raw body. */
function uploadMetadataParts(params: ProcessParams): MultipartPart[] {
    const parts: MultipartPart[] = []
    const json = (name: string, value: unknown) => parts.push({ name, contentType: 'application/json', content: JSON.stringify(value) })
    if (params.componentParams) {
        json('params', params.componentParams)
    }
    if (params.roi) {
        json('roi', params.roi)
    }
    if (params.fps) {
        json('fps', params.fps)
    }
    if (params.camera) {
        json('camera', params.camera)
    }
    if (params.targetResolution) {
        json('targetResolution', params.targetResolution)
    }
    if (params.dataset !== undefined) {
        // the instance's upload routes take dataset as a JSON part, with the url source's shape (AIW-229)
        json('dataset', datasetMember(params.dataset))
    }
    return parts
}

export class UploadJob extends AbstractJob {
    private readonly _uploadStream: UploadBody
    private readonly _uploadBodyFactory: (() => Promise<UploadBody>) | undefined
    private readonly _mimeType: string
    private readonly _size: number | undefined
    private readonly _needsFullDuplex: boolean
    private readonly _videoMode: VideoMode | undefined
    private readonly _live: boolean | undefined
    private readonly _paced: boolean
    get [Symbol.toStringTag](): string {
        return 'uploadJob'
    }

    constructor(
        stream: UploadBody,
        mimeType: string,
        size: number | undefined,
        videoMode: VideoMode | undefined,
        params: ProcessParams,
        getSession: () => Promise<WorkerSession>,
        client: HttpClient,
        requestLogger: Logger,
        uploadBodyFactory?: () => Promise<UploadBody>,
        version: PredictionVersion = DEFAULT_PREDICTION_VERSION,
        liveUpload: { live?: boolean | undefined; paced?: boolean | undefined } = {},
    ) {
        super(params, getSession, client, requestLogger, version)
        this._uploadStream = stream
        this._uploadBodyFactory = uploadBodyFactory
        this._mimeType = mimeType
        this._size = size
        this._videoMode = videoMode
        this._live = liveUpload.live
        // a live upload is not paced to its timestamps unless it says so
        this._paced = liveUpload.live === true && liveUpload.paced === true
        // A streamed video gets results while it is still uploading. Behind the session ingress (Traefik) a
        // response that starts before the request body ends cuts the rest of the upload, whatever the client
        // can do, so a streamed video always goes up as an async upload beside a prepareSource result stream
        // The Python SDK does the same.
        // A live video is never buffered, so it is streamed too.
        this._needsFullDuplex = mimeType.startsWith('video/') && (videoMode == VideoMode.STREAM || liveUpload.live === true)
    }

    /** isLive as the caller gave it, and paced for a live upload the pipeline paces to its timestamps. */
    private setLiveQuery(queryParams: URLSearchParams): void {
        if (this._live !== undefined) {
            queryParams.set('isLive', String(this._live))
        }
        if (this._paced) {
            queryParams.set('paced', 'true')
        }
    }

    private async uploadBody(): Promise<UploadBody> {
        return this._uploadBodyFactory ? await this._uploadBodyFactory() : this._uploadStream
    }

    protected override async onEvent(event: StreamEvent): Promise<void> {
        this.noteEvent(event)
        if (event.type == 'prepared') {
            if (!event.source_id) {
                return Promise.reject('did not get a prepared sourceId to simulate full duplex')
            }
            const session = await this._getSession()
            if (!session.baseUrl) {
                return Promise.reject('session.baseUrl must not ne null')
            }
            let request
            const queryParams = new URLSearchParams({
                mode: 'queue',
                processing: 'async',
                sourceId: event.source_id,
            })
            if (this._videoMode !== undefined) {
                queryParams.set('videoMode', this._videoMode)
            }
            this.setLiveQuery(queryParams)
            if (this._version !== undefined) {
                queryParams.set('version', this._version.toString())
            }
            if (this._params.motionDetect) {
                for (const [key, value] of Object.entries(this._params.motionDetect)) {
                    queryParams.set(key, value)
                }
            }
            for (const [key, value] of Object.entries(uploadMediaCacheQuery(this._params))) {
                queryParams.set(key, value)
            }
            const postUrl: string = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?${queryParams.toString()}`
            const metadataParts = uploadMetadataParts(this._params)
            if (metadataParts.length > 0) {
                // streamed, as a raw upload is: the file part is never read into memory first
                const parts: MultipartPart[] = [
                    ...metadataParts,
                    // the worker only finds a file part that has a filename
                    { name: 'file', filename: 'blob', contentType: this._mimeType, content: await this.uploadBody() },
                ]
                const boundary = randomMultipartBoundary()
                const headers = {
                    ...session.authenticationHeaders(),
                    Accept: 'application/jsonl',
                    'Content-Type': `multipart/form-data; boundary=${boundary}`,
                }

                request = this._client.fetch(postUrl, {
                    headers: headers,
                    method: 'POST',
                    body: encodeMultipartFormData(parts, boundary),
                    signal: this._controller.signal,
                    // @ts-ignore
                    duplex: 'half',
                    eyepop: { responseStreaming: true },
                })
            } else {
                const headers = {
                    ...session.authenticationHeaders(),
                    Accept: 'application/jsonl',
                    'Content-Type': this._mimeType,
                }
                if (this._size) {
                    headers['Content-Length'] = `${this._size}`
                }
                request = this._client.fetch(postUrl, {
                    headers: headers,
                    method: 'POST',
                    body: await this.uploadBody(),
                    signal: this._controller.signal,
                    // @ts-ignore
                    duplex: 'half',
                    eyepop: { responseStreaming: true },
                })
            }
            // The upload's outcome reaches the result stream: without it, the prepared stream would end or wait
            // with no word of why (AIW-163 made every streamed video take this path).
            this._sideSettled = request
                .then(async value => {
                    if (!value.ok) {
                        const text = await value.text().catch(() => '')
                        const refusal = sourceRefusal('upload error', value.status, text, this._params.dataset !== undefined)
                        this.failSide(refusal instanceof Error ? refusal : new Error(refusal))
                    } else if (value.status != 204) {
                        this._requestLogger.debug(`unexpected status ${value.status} for POST ${postUrl}`)
                    }
                })
                .catch(reason => {
                    if (this._controller.signal.aborted && this._sideFailure === undefined) {
                        // the job was cancelled; its upload going with it is not a failure
                        return
                    }
                    this.failSide(new Error(`upload request failed: ${reason}`))
                })
        }
        return Promise.resolve()
    }

    protected override async startJob(): Promise<Response> {
        const session = await this._getSession()
        if (!session.baseUrl) {
            return Promise.reject('session.baseUrl must not be null')
        }
        let response
        if (this._needsFullDuplex) {
            const prepareUrl: string = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/prepareSource?timeout=10s`
            const headers = {
                ...session.authenticationHeaders(),
                Accept: 'application/jsonl',
            }
            response = await this._client.fetch(prepareUrl, {
                headers: headers,
                method: 'POST',
                signal: this._controller.signal,
                // @ts-ignore
                duplex: 'half',
                eyepop: { responseStreaming: true },
            })
        } else {
            const queryParams = new URLSearchParams({
                mode: 'queue',
                processing: 'sync',
            })
            if (this._videoMode !== undefined) {
                queryParams.set('videoMode', this._videoMode)
            }
            this.setLiveQuery(queryParams)
            if (this._version !== undefined) {
                queryParams.set('version', this._version.toString())
            }
            if (this._params.motionDetect) {
                for (const [key, value] of Object.entries(this._params.motionDetect)) {
                    queryParams.set(key, value)
                }
            }
            for (const [key, value] of Object.entries(uploadMediaCacheQuery(this._params))) {
                queryParams.set(key, value)
            }
            const postUrl: string = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?${queryParams.toString()}`
            const metadataParts = uploadMetadataParts(this._params)
            if (metadataParts.length > 0) {
                // streamed, as a raw upload is: the file part is never read into memory first
                const parts: MultipartPart[] = [
                    ...metadataParts,
                    // the worker only finds a file part that has a filename
                    { name: 'file', filename: 'blob', contentType: this._mimeType, content: await this.uploadBody() },
                ]
                const boundary = randomMultipartBoundary()
                const headers = {
                    ...session.authenticationHeaders(),
                    Accept: 'application/jsonl',
                    'Content-Type': `multipart/form-data; boundary=${boundary}`,
                }

                response = await this._client.fetch(postUrl, {
                    headers: headers,
                    method: 'POST',
                    body: encodeMultipartFormData(parts, boundary),
                    signal: this._controller.signal,
                    // @ts-ignore
                    duplex: 'half',
                    eyepop: { responseStreaming: true },
                })
            } else {
                const headers = {
                    ...session.authenticationHeaders(),
                    Accept: 'application/jsonl',
                    'Content-Type': this._mimeType,
                }
                if (this._size) {
                    headers['Content-Length'] = `${this._size}`
                }
                response = await this._client.fetch(postUrl, {
                    headers: headers,
                    method: 'POST',
                    body: await this.uploadBody(),
                    signal: this._controller.signal,
                    // @ts-ignore
                    duplex: 'half',
                })
            }
        }
        return response
    }
}

export class LoadFromJob extends AbstractJob {
    private readonly _location: string

    constructor(location: string, params: ProcessParams, getSession: () => Promise<WorkerSession>, client: HttpClient, requestLogger: Logger, version: PredictionVersion = DEFAULT_PREDICTION_VERSION) {
        super(params, getSession, client, requestLogger, version)
        this._location = location
    }

    get [Symbol.toStringTag](): string {
        return 'loadFromJob'
    }

    protected override async startJob(): Promise<Response> {
        const session = await this._getSession()
        if (!session.baseUrl) {
            return Promise.reject('session.baseUrl must not ne null')
        }
        const body = {
            sourceType: 'URL',
            url: this._location,
            params: this._params.componentParams,
            roi: this._params.roi,
            fps: this._params.fps,
            capture: this._params.capture,
            targetResolution: this._params.targetResolution,
            camera: this._params.camera,
            version: this._version,
            // undefined is dropped by JSON.stringify, so an unset option leaves
            // the worker's own default to decide rather than pinning it here.
            rtspForceNonCompliantUrl: this._params.rtspForceNonCompliantUrl,
            ...mediaCacheMembers(this._params),
            ...datasetMembers(this._params),
            ...sourceOutputMembers(this._params),
        }
        if (this._params.motionDetect) {
            Object.assign(body, motionDetectMembers(this._params))
        }
        const headers = {
            ...session.authenticationHeaders(),
            Accept: 'application/jsonl',
            'Content-Type': 'application/json',
        }
        const patchUrl: string = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?mode=queue&processing=sync`
        return await this._client.fetch(patchUrl, {
            headers: headers,
            method: 'PATCH',
            body: JSON.stringify(body),
            signal: this._controller.signal,
            // @ts-ignore
            eyepop: { responseStreaming: true },
        })
    }
}

export interface UploadSource {
    readonly stream: ReadableStream<Uint8Array> | Blob | BufferSource
    readonly mimeType: string | null
}

export class UploadGroupJob extends AbstractJob {
    private readonly _sources: UploadSource[]

    get [Symbol.toStringTag](): string {
        return 'uploadGroupJob'
    }

    constructor(sources: UploadSource[], params: ProcessParams, getSession: () => Promise<WorkerSession>, client: HttpClient, requestLogger: Logger, version: PredictionVersion = DEFAULT_PREDICTION_VERSION) {
        super(params, getSession, client, requestLogger, version)
        if (sources.length === 0) {
            throw new Error('upload group requires at least one source')
        }
        this._sources = sources
    }

    protected override async startJob(): Promise<Response> {
        const session = await this._getSession()
        if (!session.baseUrl) {
            return Promise.reject(new Error('session.baseUrl must not be null'))
        }
        const queryParams = new URLSearchParams({
            mode: 'queue',
            processing: 'sync',
        })
        if (this._version !== undefined) {
            queryParams.set('version', this._version.toString())
        }
        if (this._params.motionDetect) {
            for (const [key, value] of Object.entries(this._params.motionDetect)) {
                queryParams.set(key, value)
            }
        }
        for (const [key, value] of Object.entries(uploadMediaCacheQuery(this._params))) {
            queryParams.set(key, value)
        }
        const postUrl = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?${queryParams.toString()}`

        const parts: MultipartPart[] = uploadMetadataParts(this._params)
        for (const source of this._sources) {
            // the worker only finds a file part that has a filename, the same "blob" FormData gives a single upload
            parts.push({ name: 'file', filename: 'blob', contentType: source.mimeType, content: source.stream })
        }
        const boundary = randomMultipartBoundary()
        const headers = {
            ...session.authenticationHeaders(),
            Accept: 'application/jsonl',
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
        }
        return await this._client.fetch(postUrl, {
            headers,
            method: 'POST',
            body: encodeMultipartFormData(parts, boundary),
            signal: this._controller.signal,
            // @ts-ignore
            duplex: 'half',
            eyepop: { responseStreaming: true },
        })
    }
}

export class LoadFromGroupJob extends AbstractJob {
    private readonly _urls: string[]

    get [Symbol.toStringTag](): string {
        return 'loadFromGroupJob'
    }

    constructor(urls: string[], params: ProcessParams, getSession: () => Promise<WorkerSession>, client: HttpClient, requestLogger: Logger, version: PredictionVersion = DEFAULT_PREDICTION_VERSION) {
        super(params, getSession, client, requestLogger, version)
        if (urls.length === 0) {
            throw new Error('load from group requires at least one url')
        }
        this._urls = urls
    }

    protected override async startJob(): Promise<Response> {
        const session = await this._getSession()
        if (!session.baseUrl) {
            return Promise.reject(new Error('session.baseUrl must not be null'))
        }
        const body: Record<string, any> = {
            sourceType: 'GROUP',
            sources: this._urls.map(url => ({ sourceType: 'URL', url })),
            version: this._version,
            // the group records as one source: one asset per image (AIW-231)
            ...mediaCacheMembers(this._params),
            ...datasetMembers(this._params),
            ...sourceOutputMembers(this._params),
        }
        if (this._params.componentParams) {
            body['params'] = this._params.componentParams
        }
        if (this._params.roi) {
            body['roi'] = this._params.roi
        }
        if (this._params.targetResolution) {
            body['targetResolution'] = this._params.targetResolution
        }
        if (this._params.camera) {
            body['camera'] = this._params.camera
        }
        if (this._params.motionDetect) {
            Object.assign(body, motionDetectMembers(this._params))
        }
        const headers = {
            ...session.authenticationHeaders(),
            Accept: 'application/jsonl',
            'Content-Type': 'application/json',
        }
        const patchUrl = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?mode=queue&processing=sync`
        return await this._client.fetch(patchUrl, {
            headers,
            method: 'PATCH',
            body: JSON.stringify(body),
            signal: this._controller.signal,
            // @ts-ignore
            eyepop: { responseStreaming: true },
        })
    }
}

export class LoadFromAssetUuidJob extends AbstractJob {
    private readonly _assetUuid: string

    constructor(assetUuid: string, params: ProcessParams, getSession: () => Promise<WorkerSession>, client: HttpClient, requestLogger: Logger, version: PredictionVersion = DEFAULT_PREDICTION_VERSION) {
        super(params, getSession, client, requestLogger, version)
        this._assetUuid = assetUuid
    }

    get [Symbol.toStringTag](): string {
        return 'loadFromAssetUuidJob'
    }

    protected override async startJob(): Promise<Response> {
        const session = await this._getSession()
        if (!session.baseUrl) {
            return Promise.reject('session.baseUrl must not ne null')
        }
        const body = {
            sourceType: 'ASSET_UUID',
            assetUuid: this._assetUuid,
            params: this._params.componentParams,
            roi: this._params.roi,
            fps: this._params.fps,
            targetResolution: this._params.targetResolution,
            camera: this._params.camera,
            version: this._version,
            ...mediaCacheMembers(this._params),
            ...datasetMembers(this._params),
            ...sourceOutputMembers(this._params),
        }
        if (this._params.motionDetect) {
            Object.assign(body, motionDetectMembers(this._params))
        }
        const headers = {
            ...session.authenticationHeaders(),
            Accept: 'application/jsonl',
            'Content-Type': 'application/json',
        }
        const patchUrl: string = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?mode=queue&processing=sync`
        return await this._client.fetch(patchUrl, {
            headers: headers,
            method: 'PATCH',
            body: JSON.stringify(body),
            signal: this._controller.signal,
            // @ts-ignore
            eyepop: { responseStreaming: true },
        })
    }
}

export class LoadMediaStreamJob extends AbstractJob {
    private readonly _mediaStream: MediaStream

    constructor(mediaStream: MediaStream, params: ProcessParams, getSession: () => Promise<WorkerSession>, client: HttpClient, requestLogger: Logger, version: PredictionVersion = DEFAULT_PREDICTION_VERSION) {
        super(params, getSession, client, requestLogger, version)
        this._mediaStream = mediaStream
    }

    get [Symbol.toStringTag](): string {
        return 'loadLiveIngressJob'
    }

    protected override async startJob(): Promise<Response> {
        const session = await this._getSession()
        if (!session.baseUrl) {
            return Promise.reject('session.baseUrl must not ne null')
        }

        const whip = new WebrtcWhip(
            this._mediaStream,
            async () => {
                return session
            },
            this._client,
            true,
            this._requestLogger,
        )

        whip.start()
            .then(_ => {
                this._requestLogger.debug('direct whip for ingressId=%s successful', whip.ingressId())
            })
            .catch((reason: any) => {
                this._controller.abort(reason)
            })

        const body = {
            sourceType: 'WHIP',
            whipIngressId: whip.ingressId(),
            params: this._params.componentParams,
            roi: this._params.roi,
            fps: this._params.fps,
            targetResolution: this._params.targetResolution,
            camera: this._params.camera,
            version: this._version,
            ...mediaCacheMembers(this._params),
            ...datasetMembers(this._params),
            ...sourceOutputMembers(this._params),
        }
        if (this._params.motionDetect) {
            Object.assign(body, motionDetectMembers(this._params))
        }
        const headers = {
            ...session.authenticationHeaders(),
            Accept: 'application/jsonl',
            'Content-Type': 'application/json',
        }
        const patchUrl: string = `${session.baseUrl.replace(/\/+$/, '')}/pipelines/${session.pipelineId}/source?mode=preempt&processing=sync`
        return await this._client.fetch(patchUrl, {
            headers: headers,
            method: 'PATCH',
            body: JSON.stringify(body),
            signal: this._controller.signal,
            // @ts-ignore
            eyepop: { responseStreaming: true },
        })
    }
}
