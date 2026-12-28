import { AccessTokenAuth, ApiKeyAuth, LocalAuth, OAuth2Auth, Options, SessionAuth, resolveAuth } from './options'

import { WorkerEndpoint } from './worker/worker_endpoint'
import { MAX_OPEN_SOURCES, PipelineConfigurationError } from './worker/pipeline_backend'
import { DataEndpoint } from './data/data_endpoint'

import { TransientPopId, WorkerOptions } from './worker/worker_options'
import { DataOptions } from './data/data_options'
import { WorkerSession, validatePop } from './worker/worker_types'
import { DataSession } from './data/data_types'

export { WorkerEndpoint } from './worker/worker_endpoint'
export { AutoAnnotateJobTimeoutError, DataApiError, DataEndpoint, EyePopDataWebSocketError } from './data/data_endpoint'

export {
    Session,
    EndpointState,
    StreamTime,
    Prediction,
    PredictedClass,
    PredictedText,
    PredictedEmbedding,
    PredictedObject,
    PredictedMesh,
    PredictedKeyPoint,
    PredictedKeyPoints,
    PredictedMotion,
    Contour,
    Mask,
    Depth,
    Point2d,
    Point3d,
} from './types'

export { DepthMap, decodeDepthMap } from './depth'
export { PointCloud, CloudBox, CloudBounds, Vector3, decodePointCloud, cloudOfObject, cloudOfDepth, cloudsOfPrediction } from './point_cloud'
export { Camera, CameraIntrinsics, CameraDistortion, CameraExtrinsics, Quaternion, Vector3d, QUATERNION_TOLERANCE, validateCamera } from './camera'

export {
    ChangeType,
    DataSession,
    ModelType,
    ChangeEvent,
    Asset,
    AnnotationType,
    Annotation,
    AssetStatus,
    OnChangeEvent,
    Model,
    ModelStatus,
    ModelUpdate,
    ModelCreate,
    DatasetCreate,
    Dataset,
    DatasetUpdate,
    DatasetHeroAssetUpdate,
    DatasetVersion,
    UserReview,
    TranscodeMode,
    AutoAnnotateParams,
    ModelTrainingStage,
    ModelTrainingProgress,
    ModelMetrics,
    ModelSample,
    AssetImport,
    ModelExport,
    ModelExportStatus,
    ModelPrecisionType,
    ModelFormat,
    QcAiHubExportParams,
    ExportedBy,
    ArtifactType,
    DatasetParent,
    CreateWorkflowConfig,
    CreateWorkflow,
    Workflow,
    DownloadResponse,
    AssetUrlType,
    AutoAnnotateStatus,
    DatasetAutoAnnotate,
    DatasetAutoAnnotateCreate,
    DatasetAutoAnnotateUpdate,
    InferRuntimeConfig,
    TransformInto,
    ResponseSchema,
    InferRequest,
    EvaluateFilter,
    EvaluateConfig,
    EvaluateRequest,
    EvaluationStatus,
    EvaluateRunInfo,
    EvaluateResponse,
    InferRunInfo,
    VlmAbilityStatus,
    AutoPromptConfig,
    AbilityAliasEntry,
    VlmAbilityCreate,
    VlmAbilityUpdate,
    VlmAbility,
    VlmAbilityGroupCreate,
    VlmAbilityGroupUpdate,
    VlmAbilityGroup,
    AliasResolution,
    AreaType,
    BaseArea,
    RectangleArea,
    ContourArea,
    TimeSpan,
    Roi,
    TaskType,
    TaskMode,
    BaseTask,
    ClassificationTask,
    AutoTask,
} from './data/data_types'

export {
    WorkerSession,
    FileSource,
    MediaStreamSource,
    Source,
    PathSource,
    UrlSource,
    AssetUuidSource,
    StreamSource,
    ResultStream,
    PipelineWarning,
    VideoMode,
    RecordingQuality,
    CameraCapture,
    ComponentParams,
    ProcessParams,
    ProcessRequest,
    MotionDetectConfig,
    PredictionVersion,
    DEFAULT_PREDICTION_VERSION,
    PopDepthMap,
    SourceDefaults,
    validatePop,
} from './worker/worker_types'

export {
    SourceOutput,
    WebhookOutput,
    MqttOutput,
    NatsOutput,
    StdoutOutput,
    SourceOutputBatch,
    SourceOutputRetry,
    SourceOutputFormat,
    SourceOutputEventName,
    PredictionEventName,
    SourceOutputRules,
    SourceOutputError,
    PREDICTION_EVENTS,
    CLOUD_OUTPUT_EVENTS,
    validateSourceOutputs,
} from './worker/outputs'

export { RelayConfigurationError, RelayConfigurationProblem, RelayRefusedError } from './worker/relay'

export { DatasetRecording, DatasetRecordingStatus, DatasetChunkCounts, DatasetCredential, DATASET_MIN_MEDIA_CACHE_SECONDS, DATASET_MAX_POP_NAME_BYTES, DATASET_MAX_STREAM_CHARS } from './worker/dataset'

export { MediaReadError, PredictionFrameError, PredictionFrameErrorReason, MediaRange, MediaBox, MediaFrameOptions, MediaClipOptions, MediaClipMode, MediaClip, MediaReader, MediaWaitOptions, Nanoseconds } from './worker/media'

export { Options, Authentication, SessionAuth, ApiKeyAuth, AccessTokenAuth, OAuth2Auth, Auth0Options, HttpClient, PlatformSupport, LocalAuth } from './options'

export { DataOptions } from './data/data_options'

export { WorkerOptions, TransientPopId } from './worker/worker_options'

export { EyepopLineDecoder } from './streaming'

const readEnv = (env: string): string | undefined => {
    if (typeof process !== 'undefined') {
        return process.env?.[env] ?? undefined
    }
    return undefined
}

let warnedAccountIdEnv = false

const readAccountUuidEnv = (): string | undefined => {
    const accountUuid = readEnv('EYEPOP_ACCOUNT_UUID')
    if (accountUuid !== undefined) {
        return accountUuid
    }
    const accountId = readEnv('EYEPOP_ACCOUNT_ID')
    if (accountId !== undefined && !warnedAccountIdEnv) {
        warnedAccountIdEnv = true
        console.warn('EYEPOP_ACCOUNT_ID is deprecated, use EYEPOP_ACCOUNT_UUID instead')
    }
    return accountId
}

const stringToBooleanSafe = (str?: string): boolean => {
    if (typeof str == 'undefined') {
        return false
    }
    const loweCaseStr = str.toLowerCase()
    return loweCaseStr == 'true' || loweCaseStr == 'yes'
}

/** EYEPOP_PIPELINE_MODE: unset or empty is the pipeline default; anything else must say which mode. */
const pipelineModeFromEnv = (value?: string): boolean => {
    const mode = value?.toLowerCase()
    if (!mode || mode === 'true' || mode === 'yes') {
        return true
    }
    if (mode === 'false' || mode === 'no') {
        return false
    }
    throw new Error(`EYEPOP_PIPELINE_MODE=${value} is not one of true, yes, false, no`)
}

/**
 * The mode of an endpoint that did not say. EYEPOP_PIPELINE_MODE decides when it is set. Otherwise pipeline mode is
 * the default, except in local mode: an on-premise instance serves worker sessions only, so local mode reaches it
 * unless the options name a local pipeline API, with pipelineApiUrl or EYEPOP_ENV=local.
 */
const pipelineModeDefault = (isLocalMode: boolean | undefined, pipelineApiUrl: string | undefined): boolean => {
    const env = readEnv('EYEPOP_PIPELINE_MODE')
    if (env) {
        return pipelineModeFromEnv(env)
    }
    if (!isLocalMode) {
        return true
    }
    return pipelineApiUrl !== undefined || readEnv('EYEPOP_ENV')?.toLowerCase() === 'local'
}

/** The compute API per EYEPOP_ENV, which mints the token the pipeline API of that environment takes. */
const COMPUTE_API_URLS: ReadonlyMap<string, string> = new Map([
    ['staging', 'https://compute.staging.eyepop.xyz'],
    ['production', 'https://compute.eyepop.ai'],
])

/** The pipeline API per EYEPOP_ENV. */
const PIPELINE_API_URLS: ReadonlyMap<string, string> = new Map([
    ['staging', 'https://pipeline.staging.eyepop.xyz'],
    ['production', 'https://pipeline.eyepop.ai'],
    ['local', 'http://127.0.0.1:9002'],
])

export namespace EyePop {
    const envApiKey = readEnv('EYEPOP_API_KEY')

    const defaultAuth: ApiKeyAuth | undefined = envApiKey
        ? {
              apiKey: envApiKey,
          }
        : undefined

    /**
     * @deprecated use workerEndpoint() instead
     */
    export const endpoint = workerEndpoint

    export function workerEndpoint(options: WorkerOptions = {}): WorkerEndpoint {
        // Defaults are filled into a copy, so a caller who reuses one options object
        // gets each endpoint resolved afresh, the account included.
        const opts: WorkerOptions = { ...options }
        if (opts.pop !== undefined) {
            // the initial Pop is serialized into the session-creation body, so
            // changePop()'s check never sees it - and this is the common way to
            // set one. Synchronous here, so a Pop that cannot mean what it says
            // fails at construction rather than at connect().
            validatePop(opts.pop)
        }
        if (opts.isLocalMode === undefined) {
            opts.isLocalMode = stringToBooleanSafe(readEnv('EYEPOP_LOCAL_MODE'))
        }
        if (opts.isPipelineMode === undefined) {
            // A session handed over from a pipeline mode endpoint carries a token for the pipeline
            // API, so its mode wins over the environment; an explicit isPipelineMode wins over both.
            // A session that does not say its mode is a worker session if it names one (a popId,
            // baseUrl or pipelineId). A login token session names none, so it gets the default.
            const shared = (resolveAuth(opts) as SessionAuth | undefined)?.session as WorkerSession | undefined
            const namesWorkerSession = shared?.popId !== undefined || shared?.baseUrl !== undefined || shared?.pipelineId !== undefined
            opts.isPipelineMode =
                shared?.isPipelineMode ?? (namesWorkerSession ? false : pipelineModeDefault(opts.isLocalMode, opts.pipelineApiUrl))
        }
        if (opts.isPipelineMode) {
            return pipelineEndpoint(opts)
        }
        if (opts.isLocalMode) {
            opts.eyepopUrl = 'http://127.0.0.1:8080'
        }
        _fill_default_options(opts)
        if (resolveAuth(opts) === undefined) {
            if (opts.isLocalMode) {
                opts.auth = { isLocal: true } as LocalAuth
            } else {
                throw new Error('apiKey/accessToken/session/oAuth2 option or EYEPOP_API_KEY environment variable is required')
            }
        }

        if (opts.sessionUuid === undefined) {
            opts.sessionUuid = readEnv('EYEPOP_SESSION_UUID')
        }
        if (opts.sessionName === undefined) {
            opts.sessionName = readEnv('EYEPOP_SESSION_NAME')
        }
        if (opts.accountId === undefined) {
            opts.accountId = readAccountUuidEnv()
        }
        if (opts.pipelineImage === undefined) {
            opts.pipelineImage = readEnv('EYEPOP_PIPELINE_IMAGE')
        }
        if (opts.pipelineVersion === undefined) {
            opts.pipelineVersion = readEnv('EYEPOP_PIPELINE_VERSION')
        }

        // TODO remove pop id support in 3.16
        if (opts.popId === undefined && opts.sessionUuid === undefined) {
            opts.popId = readEnv('EYEPOP_POP_ID') || TransientPopId.Transient
        }

        if (opts.autoStart === undefined) {
            opts.autoStart = true
        }

        if (opts.stopJobs === undefined) {
            opts.stopJobs = true
        }

        const auth = resolveAuth(opts)
        if (auth !== undefined) {
            if ((auth as SessionAuth).session !== undefined) {
                if (((auth as SessionAuth).session as WorkerSession) !== undefined) {
                    if (((auth as SessionAuth).session as WorkerSession).popId) {
                        opts.popId = ((auth as SessionAuth).session as WorkerSession).popId
                    }
                    if (((auth as SessionAuth).session as WorkerSession).accountId) {
                        opts.accountId = ((auth as SessionAuth).session as WorkerSession).accountId
                    }
                }
            }
        }
        return new WorkerEndpoint(opts)
    }

    /** A worker endpoint on the pipeline API (SDK-27), refusing what only a worker session has. */
    function pipelineEndpoint(opts: WorkerOptions): WorkerEndpoint {
        const popId = opts.popId ?? readEnv('EYEPOP_POP_ID')
        const sessionOnly: Record<string, unknown> = {
            popId: popId === TransientPopId.Transient ? undefined : popId,
            sessionUuid: opts.sessionUuid ?? readEnv('EYEPOP_SESSION_UUID'),
            sessionName: opts.sessionName ?? readEnv('EYEPOP_SESSION_NAME'),
            pipelineImage: opts.pipelineImage ?? readEnv('EYEPOP_PIPELINE_IMAGE'),
            pipelineVersion: opts.pipelineVersion ?? readEnv('EYEPOP_PIPELINE_VERSION'),
        }
        const named = Object.entries(sessionOnly)
            .filter(([, value]) => value)
            .map(([name]) => name)
        if (named.length > 0) {
            throw new PipelineConfigurationError('session_options', `pipeline mode runs no worker session; it takes no ${named.join(', ')}`, named)
        }
        const envName = readEnv('EYEPOP_ENV')
        if (envName && envName.toLowerCase() === 'local' && !opts.pipelineApiUrl && !opts.eyepopUrl) {
            // A local environment is local mode: no compute API mints a token for it, and the HTTP
            // calls and the socket share the one origin.
            opts.isLocalMode = true
        }
        // Local mode names the pipeline API itself (eyepopUrl below), so EYEPOP_ENV does not
        // point the socket somewhere else than the HTTP calls.
        if (envName && !opts.isLocalMode) {
            const url = PIPELINE_API_URLS.get(envName.toLowerCase())
            if (!url) {
                throw new PipelineConfigurationError('no_pipeline_api_url', `EYEPOP_ENV=${envName} is not one of ${[...PIPELINE_API_URLS.keys()].join(', ')}`)
            }
            opts.pipelineApiUrl ??= url
            // The token must come from the same environment as the pipeline API, however that API was
            // named. A session, EYEPOP_URL or eyepopUrl names the compute API itself and wins.
            const hasSession = (resolveAuth(opts) as SessionAuth | undefined)?.session !== undefined
            if (!opts.eyepopUrl && !hasSession && !readEnv('EYEPOP_URL')) {
                opts.eyepopUrl = COMPUTE_API_URLS.get(envName.toLowerCase())
            }
        }
        if (opts.isLocalMode && !opts.eyepopUrl) {
            // Local mode talks to the pipeline API itself, on its default listener.
            opts.eyepopUrl = readEnv('EYEPOP_URL') || 'http://127.0.0.1:9002'
        }
        if (!opts.jobQueueLength) {
            opts.jobQueueLength = MAX_OPEN_SOURCES
        }
        _fill_default_options(opts)
        if (resolveAuth(opts) === undefined) {
            if (opts.isLocalMode) {
                opts.auth = { isLocal: true } as LocalAuth
            } else {
                throw new Error('apiKey/accessToken/session/oAuth2 option or EYEPOP_API_KEY environment variable is required')
            }
        }
        if (opts.accountId === undefined) {
            opts.accountId = ((resolveAuth(opts) as SessionAuth | undefined)?.session as WorkerSession | undefined)?.accountId ?? readAccountUuidEnv()
        }
        return new WorkerEndpoint(opts)
    }

    export function dataEndpoint(opts: DataOptions = {}): DataEndpoint {
        _fill_default_options(opts)
        const auth = resolveAuth(opts)
        if (auth === undefined) {
            throw new Error('apiKey/accessToken/session/oAuth2 option or EYEPOP_API_KEY environment variable is required')
        }
        if (opts.accountId === undefined) {
            opts.accountId = readAccountUuidEnv()
        }
        if ((auth as SessionAuth).session !== undefined) {
            if (((auth as SessionAuth).session as DataSession) !== undefined) {
                if (((auth as SessionAuth).session as DataSession).accountId) {
                    opts.accountId = ((auth as SessionAuth).session as DataSession).accountId
                }
            }
        }
        return new DataEndpoint(opts)
    }

    function _fill_default_options(opts: Options) {
        if (resolveAuth(opts) === undefined && defaultAuth) {
            opts.apiKey = defaultAuth.apiKey
        }

        const auth = resolveAuth(opts)
        if (!opts.eyepopUrl && auth && (auth as SessionAuth).session && (auth as SessionAuth).session.eyepopUrl) {
            opts.eyepopUrl = (auth as SessionAuth).session.eyepopUrl
        }

        if (!opts.eyepopUrl) {
            opts.eyepopUrl = readEnv('EYEPOP_URL')
        }

        if (!opts.eyepopUrl) {
            opts.eyepopUrl = 'https://compute.eyepop.ai'
        }

        if (auth) {
            if ((auth as OAuth2Auth).oAuth2 !== undefined) {
                if (typeof (auth as OAuth2Auth).oAuth2 === 'boolean') {
                    const oAuth2: OAuth2Auth =
                        opts.eyepopUrl && opts.eyepopUrl.match(/https:(.*).staging.eyepop.xyz/i)
                            ? {
                                  oAuth2: {
                                      domain: 'auth0.eyepop.xyz',
                                      clientId: 'jktx3YO2UnbkNPvr05PQWf26t1kNTJyg',
                                      audience: 'https://dev-app.eyepop.ai',
                                      scope: 'access:inference-api access:datasets',
                                  },
                              }
                            : {
                                  oAuth2: {
                                      domain: 'auth0.eyepop.ai',
                                      clientId: 'Lb9ubA9Hf3jlaqWLUx8XgA0zvotgViCl',
                                      audience: 'https://api.eyepop.ai',
                                      scope: 'access:inference-api access:datasets',
                                  },
                              }
                    if (opts.oAuth2 !== undefined) {
                        opts.oAuth2 = oAuth2.oAuth2
                    } else {
                        opts.auth = oAuth2
                    }
                }
            }
        }
        if (!opts.jobQueueLength) {
            opts.jobQueueLength = 128
        }
    }
}

export * from './types'
export * from './endpoint'
export * from './options'
export * from './semaphore'
export * from './streaming'
export * from './data/data_types'
export * from './data/data_options'
export * from './data/data_endpoint'
export * from './worker/worker_types'
export * from './worker/worker_options'
export { ComputeAccountMismatchError, ComputeApiError } from './compute/compute_session'
export * from './worker/worker_endpoint'
export * from './worker/worker_backend'
export * from './worker/session_backend'
export * from './worker/pipeline_backend'
export * from './worker/jobs'
export * from './worker/media'
export * from './worker/webrtc_base'
export * from './worker/webrtc_whep'
export * from './worker/webrtc_whip'
export default EyePop
