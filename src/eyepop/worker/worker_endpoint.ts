import { Endpoint } from '../endpoint'
import { Session } from '../types'
import { LocalAuth, resolveAuth } from '../options'
import { WorkerOptions } from '../worker/worker_options'
import { AssetUuidSource, ComponentParams, FileSource, PathSource, Pop, ProcessParams, ProcessRequest, ResultStream, Source, StreamSource, UrlSource, WorkerSession, validatePop, captureProblem, validateTargetResolution } from '../worker/worker_types'
import { validateSourceOutputs } from './outputs'
import { datasetProblem, DatasetRecordingStatus, motionOnlyProblem } from './dataset'
import { RelayConfigurationError } from './relay'
import { validateCamera } from '../camera'
import { WorkerBackend, WorkerContext, WorkerWork } from './worker_backend'
import { SessionBackend } from './session_backend'
import { MAX_OPEN_SOURCES, PipelineBackend, PipelineCommandError, PipelineConfigurationError } from './pipeline_backend'
import { MediaClip, MediaClipOptions, MediaFrameOptions, MediaRange, MediaReader, MediaReads, Nanoseconds } from './media'

// every ProcessParams member; the record makes the compiler name a member added to ProcessParams and left out here
const PROCESS_PARAMS_MEMBERS: Record<keyof ProcessParams, true> = {
    componentParams: true,
    motionDetect: true,
    roi: true,
    fps: true,
    capture: true,
    targetResolution: true,
    camera: true,
    rtspForceNonCompliantUrl: true,
    mediaCacheSeconds: true,
    mediaCacheReencode: true,
    recordingQuality: true,
    recordMotionOnly: true,
    motionPreRoll: true,
    motionPostRoll: true,
    dataset: true,
    outputs: true,
    events: true,
}
const PROCESS_PARAMS_KEYS = Object.keys(PROCESS_PARAMS_MEMBERS)

/**
 * Endpoint to an EyePop.ai worker. Its jobs run on a backend: a worker session by default, or with
 * `isPipelineMode` the pipeline API's socket. The methods are the same either way; a backend that
 * cannot honour an option says so.
 */
export class WorkerEndpoint extends Endpoint<WorkerEndpoint> implements MediaReader {
    private readonly _backend: WorkerBackend
    private readonly _media: MediaReads

    constructor(options: WorkerOptions) {
        if (options.isPipelineMode) {
            // A socket takes 256 open sources, so that is the most jobs a pipeline mode endpoint holds;
            // a copy, so that the caller's options are left as they were.
            options = { ...options, jobQueueLength: options.jobQueueLength || MAX_OPEN_SOURCES }
            if ((options.jobQueueLength as number) > MAX_OPEN_SOURCES) {
                throw new PipelineConfigurationError('job_queue_length', `jobQueueLength ${options.jobQueueLength} exceeds ${MAX_OPEN_SOURCES}, the open sources a pipeline API socket takes`)
            }
            if (options.pipelineSockets !== undefined && !(Number.isInteger(options.pipelineSockets) && options.pipelineSockets > 0)) {
                throw new PipelineConfigurationError('pipeline_sockets', `pipelineSockets ${options.pipelineSockets} is not a positive whole number`)
            }
        }
        if (options.relay) {
            if (options.isPipelineMode) {
                throw new RelayConfigurationError('pipeline_mode', 'relay starts a relayed pipeline on an on-premise instance; pipeline mode already runs in the cloud, so it takes no relay')
            }
            if (!options.isLocalMode && (resolveAuth(options) as LocalAuth | undefined)?.isLocal === undefined) {
                throw new RelayConfigurationError('not_local', 'relay needs local mode (isLocalMode): only an on-premise instance relays a pipeline to the cloud')
            }
            if (!options.pop) {
                throw new RelayConfigurationError('no_pop', 'relay needs a pop for the cloud to run')
            }
        }
        super(options)
        const context: WorkerContext = {
            options: options,
            logger: this._logger,
            requestLogger: this._requestLogger,
            client: () => this._client,
            limit: () => this._limit,
            jobDone: () => {
                this._limit.release()
                this.updateState()
            },
            updateState: (state, message) => this.updateState(state, message),
            eyepopUrl: () => this.eyepopUrl(),
            eyepopWebApiUrl: () => this.eyepopWebApiUrl(),
            credentialHeader: () => super.authorizationHeader(),
            forgetCredential: () => this.statusHandler401(401),
            fetchWithRetry: (fetcher, retries) => this.fetchWithRetry(fetcher, retries),
            credentialSession: () => super.session(),
            media: () => this._media,
        }
        this._media = new MediaReads({
            client: () => this._client,
            route: () => this._backend,
            requestLogger: this._requestLogger,
        })
        this._backend = options.isPipelineMode ? new PipelineBackend(context) : new SessionBackend(context)
        this.setStatusRetryHandlers(new Map<number, Function>([[404, (statusCode: number) => this._backend.onStatus(statusCode)]]))
    }

    private options(): WorkerOptions {
        return this._options as WorkerOptions
    }

    /** What runs this endpoint's jobs. */
    public backend(): WorkerBackend {
        return this._backend
    }

    public override async disconnect(wait: boolean = true): Promise<void> {
        await this._backend.disconnect(() => super.disconnect(wait))
    }

    public override async session(): Promise<WorkerSession> {
        return await this._backend.session()
    }

    // The pipeline API bills only the account a token claims, and a login token claims none. A
    // session that names a worker session, or was handed over from a pipeline mode endpoint, holds
    // a token minted for it.
    protected override isLoginSession(session: Session): boolean {
        const shared = session as WorkerSession
        return this.options().isPipelineMode === true && shared.popId === undefined && shared.baseUrl === undefined && shared.pipelineId === undefined
    }

    public popName(): string | null {
        return this._backend.popName()
    }

    public pop(): Pop | null {
        return this._backend.pop()
    }

    public async changePop(pop: Pop): Promise<void> {
        // locally, so a Pop that cannot mean what it says fails here rather
        // than as a 400 from the worker that compiles it
        validatePop(pop)
        await this._backend.changePop(pop)
    }

    /**
     * @deprecated Pop ids are only retained for backwards compatibility.
     * Configure transient sessions with `WorkerOptions.pop`.
     */
    public popId(): string | null {
        return this.options().popId || null
    }

    /**
     * V1 call to process media as a source with optional component params
     *
     * @deprecated use V2 call process() with named parameters
     * @param source
     * @param params
     */
    public async process(source: Source, params?: ComponentParams[]): Promise<ResultStream>

    /**
     * V2 call to process media as a source with extensible named parameters
     *
     * @param source
     * @param componentParams
     * @param motionDetect
     * @param roi
     */
    public async process({ source, componentParams, motionDetect, roi }: ProcessRequest): Promise<ResultStream>

    public async process(param1: any, param2?: any): Promise<ResultStream> {
        if ((param1 as ProcessRequest).source !== undefined) {
            const request = param1 as ProcessRequest
            this.validateProcessParams(request, isImageUpload(request.source), {
                asset: (request.source as AssetUuidSource).assetUuid !== undefined,
                group: false,
                sessionUpload: this.options().isPipelineMode !== true && isUpload(request.source),
                camera: (request.source as UrlSource).url?.startsWith('v4l2://') === true,
            })
            return await this.submit({ kind: 'source', source: request.source, params: request })
        } else {
            // an object with ProcessParams members and no source would be taken as the V1 source, and every member dropped
            const stray = PROCESS_PARAMS_KEYS.filter(key => param1 !== null && typeof param1 === 'object' && key in param1)
            if (stray.length > 0) {
                throw new Error(`process() takes ${stray.map(key => `"${key}"`).join(', ')} with a "source": process({ source: { ... }, ${stray[0]}: ... }); an object without "source" is the deprecated V1 source and its ProcessParams members would be dropped`)
            }
            return await this.submit({ kind: 'source', source: param1 as Source, params: { componentParams: param2 } })
        }
    }

    /**
     * Reject a source's calibration, target resolution, outputs, events or dataset before any work is started for it.
     * `still` is a source of still images, a group or an image upload; `asset` a Dataset API asset.
     *
     * Called by every entry point that takes ProcessParams, before the
     * concurrency limit is acquired, so a request that can never be sent
     * does not hold a slot.
     */
    private validateProcessParams(params: ProcessParams, still: boolean, source: { asset: boolean; group: boolean; sessionUpload: boolean; camera?: boolean }): void {
        // the cloud delivers the outputs of pipeline mode and of a relayed pipeline
        validateSourceOutputs(params.outputs, params.events, { cloud: this.options().isPipelineMode === true || this.options().relay === true, still })
        if (params.camera !== undefined) {
            validateCamera(params.camera)
        }
        if (params.capture !== undefined) {
            const problem = source.camera !== true || this.options().isPipelineMode === true ? 'capture is for a camera: a v4l2:// url source on a worker session' : captureProblem(params.capture)
            if (problem !== null) {
                throw new PipelineCommandError('invalid_request', problem)
            }
        }
        if (params.targetResolution !== undefined) {
            validateTargetResolution(params.targetResolution)
        }
        if (params.dataset !== undefined) {
            const problem = datasetProblem(params.dataset, params.mediaCacheSeconds, source)
            if (problem !== null) {
                // as the servers answer it, in either mode
                throw new PipelineCommandError('invalid_request', problem)
            }
        }
        // A worker session's upload routes take none of the motion members; the session backend warns that they
        // have no effect instead
        const motionProblem = source.sessionUpload ? null : motionOnlyProblem(params, source.group)
        if (motionProblem !== null) {
            throw new PipelineCommandError('invalid_request', motionProblem)
        }
    }

    public async uploadGroup(paths: string[], params: ProcessParams = {}): Promise<ResultStream> {
        if (paths.length === 0) {
            throw new Error('upload group requires at least one path')
        }
        this.validateProcessParams(params, true, { asset: false, group: true, sessionUpload: false })
        return await this.submit({ kind: 'uploadGroup', paths, params })
    }

    public async uploadStreamGroup(streams: Array<ReadableStream<Uint8Array> | Blob | BufferSource>, mimeTypes?: string[], params: ProcessParams = {}): Promise<ResultStream> {
        if (streams.length === 0) {
            throw new Error('upload stream group requires at least one stream')
        }
        if (mimeTypes !== undefined && mimeTypes.length !== streams.length) {
            throw new Error('mimeTypes must have the same length as streams')
        }
        this.validateProcessParams(params, true, { asset: false, group: true, sessionUpload: false })
        return await this.submit({ kind: 'uploadStreamGroup', streams, mimeTypes, params })
    }

    public async loadFromGroup(urls: string[], params: ProcessParams = {}): Promise<ResultStream> {
        if (urls.length === 0) {
            throw new Error('load from group requires at least one url')
        }
        this.validateProcessParams(params, true, { asset: false, group: true, sessionUpload: false })
        return await this.submit({ kind: 'loadFromGroup', urls, params })
    }

    // Reads of a recording by mediaId. A worker session asks its instance, pipeline mode
    // the pipeline API; a recording outlives its session, and once the session is gone a pipeline mode endpoint of
    // the same account reads it.

    /** The first and last nanosecond the media cache holds of the recording; throws `MediaReadError` when refused. */
    public async mediaRange(mediaId: string, options?: { signal?: AbortSignal | undefined }): Promise<MediaRange> {
        return await this._media.mediaRange(mediaId, options)
    }

    /**
     * The recording's frame at `timestampNs`, a prediction's `timestamp`, as JPEG bytes (PNG with `png`), optionally
     * cropped to `bbox` in the frame's pixels and fit to `maxWidth` and `maxHeight`. A moment not cached yet is waited
     * for, by the server for `waitMs` and then by the SDK after each `425` until `deadlineMs`; any refusal throws
     * `MediaReadError`. A job's `mediaFrame(prediction, object)` reads this for one of its predictions.
     */
    public async mediaFrame(mediaId: string, timestampNs: Nanoseconds, options?: MediaFrameOptions): Promise<Uint8Array> {
        return await this._media.mediaFrame(mediaId, timestampNs, options)
    }

    /**
     * The recording between `startNs` and `endNs` as an MP4 that streams, with its real bounds: `mode` `exact` (the
     * default) re-encodes it to the exact bounds, `keyframe` copies it from the keyframe at or before `startNs`. Waits
     * as `mediaFrame` does; any refusal throws `MediaReadError`, `clip_too_long` for a window over the server's cap.
     */
    public async mediaClip(mediaId: string, startNs: Nanoseconds, endNs: Nanoseconds, options?: MediaClipOptions): Promise<MediaClip> {
        return await this._media.mediaClip(mediaId, startNs, endNs, options)
    }

    /**
     * How the dataset recording of a job with `dataset` is doing: its chunks by state, its drops by
     * reason, the assets it created and how far its predictions are written. `mediaId` is the job's. Pipeline mode
     * reads `GET {pipeline API url}/api/v1/media/{mediaId}/dataset`, a worker session its instance's
     * `GET {session base url}/media/{mediaId}/dataset`; both answer the same shape. Any refusal throws
     * `MediaReadError`: `dataset_recording_not_found` (404) for a recording the caller's account does not hold, or one
     * made without `dataset`; `dataset_not_configured` or `dataset_unavailable` (503). A 503 `overloaded` is asked
     * again after its `Retry-After` until `deadlineMs`, 30000 by default.
     */
    public async datasetStatus(mediaId: string, options?: { deadlineMs?: number | undefined; signal?: AbortSignal | undefined }): Promise<DatasetRecordingStatus> {
        return await this._media.datasetStatus(mediaId, options)
    }

    private async submit(work: WorkerWork): Promise<ResultStream> {
        return await this._backend.submit(work)
    }

    protected override async reconnect(): Promise<WorkerEndpoint> {
        await this._backend.reconnect()
        return this
    }

    protected override async authorizationHeader(): Promise<string> {
        return await this._backend.authorizationHeader()
    }
}

/** Whether a worker session uploads the source: a file, a stream, a path or a `file://` url. */
function isUpload(source: Source): boolean {
    return (
        (source as FileSource).file !== undefined ||
        (source as StreamSource).stream !== undefined ||
        (source as PathSource).path !== undefined ||
        (typeof (source as UrlSource).url === 'string' && (source as UrlSource).url.startsWith('file://'))
    )
}

/** Whether a source is an upload of an image, by the content type it names: its predictions never start a track. */
function isImageUpload(source: Source): boolean {
    const type = (source as FileSource).file?.type ?? (source as StreamSource).mimeType ?? (source as PathSource).mimeType
    return typeof type === 'string' && type.startsWith('image/')
}
