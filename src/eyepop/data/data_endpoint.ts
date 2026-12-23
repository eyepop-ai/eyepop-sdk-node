import { SessionAuth, resolveAuth } from '../options'
import { EndpointState } from '../types'
import { createWebSocket } from '../shims/websockets'
import { Endpoint } from '../endpoint'
import urljoin from 'url-join'
import { DataOptions } from './data_options'
import {
    Annotation,
    AnnotationInclusionMode,
    ArtifactType,
    Asset,
    AssetSourceFilter,
    DatasetSourceGroup,
    DatasetTimeline,
    DatasetTimelineQuery,
    SourceGrouping,
    TimelineSegmentUrls,
    AssetImport,
    AssetInclusionMode,
    AssetUrlType,
    AutoAnnotate,
    AutoAnnotateParams,
    AutoPromptConfig,
    AutoTask,
    AutoAnnotateJob,
    AutoAnnotateJobCreate,
    AutoAnnotateJobItem,
    ChangeEvent,
    ChangeType,
    ListAutoAnnotateJobItemsOptions,
    ListAutoAnnotateJobsOptions,
    Page,
    TERMINAL_AUTO_ANNOTATE_JOB_STATUSES,
    WaitForAutoAnnotateJobOptions,
    CreateWorkflow,
    DataApiType,
    DataSession,
    Dataset,
    DatasetAutoAnnotate,
    DatasetAutoAnnotateCreate,
    DatasetAutoAnnotateUpdate,
    DatasetCreate,
    DatasetHeroAssetUpdate,
    DatasetUpdate,
    DownloadResponse,
    EvaluateRequest,
    ExportedBy,
    getBaseUrl,
    InferRequest,
    ListWorkFlowItem,
    Model,
    ModelCreate,
    ModelFormat,
    ModelTrainingProgress,
    ModelUpdate,
    OnChangeEvent,
    QcAiHubExportParams,
    Roi,
    TranscodeMode,
    UserReview,
    VlmAbility,
    VlmAbilityCreate,
    VlmAbilityGroup,
    VlmAbilityGroupCreate,
    VlmAbilityGroupUpdate,
    VlmAbilityUpdate,
    AutoAnnotateTask,
    MAX_TASK_INSTRUCTIONS_LENGTH,
    VLM_MODEL_WORKER_RELEASES,
    VlmModel,
    AliasResolution,
    Workflow,
    WorkflowPhase,
} from './data_types'
import { Prediction } from '@eyepop.ai/eyepop'
import { EvaluateDatasetJob, InferAssetJob } from './jobs'

interface DataConfig {
    dataset_api_url: string
    vlm_api_url: string
}

const WS_INITIAL_RECONNECT_DELAY = 1000
const WS_MAX_RECONNECT_DELAY = 60000

function ws_origin(url: string): string {
    try {
        return new URL(url).origin
    } catch {
        return url
    }
}

function ws_failure_reason(event: unknown, sourceError: unknown): string {
    if (sourceError instanceof Error) {
        return sourceError.message
    }
    if (typeof sourceError === 'string') {
        return sourceError
    }
    return (event as { message?: string })?.message ?? ''
}

/**
 * A non-2xx answer of the Data API. `detail` is the API's JSON `detail` (a string or an object), `code` its
 * `detail.code` when it has one, e.g. `token_validity_too_short`, whose `detail` also carries `expires_in_s` and
 * `required_s`. The message is the one a plain `Error` carried before.
 */
export class DataApiError extends Error {
    readonly status: number
    readonly code: string | undefined
    readonly detail: unknown

    constructor(status: number, statusText: string, body: string | undefined) {
        super(body !== undefined ? `Request failed with ${status} ${statusText}: ${body}` : `Request failed with ${status} ${statusText}`)
        this.name = 'DataApiError'
        this.status = status
        this.detail = apiErrorDetail(body)
        const code = (this.detail as { code?: unknown } | null)?.code
        this.code = typeof code === 'string' ? code : undefined
    }
}

function apiErrorDetail(body: string | undefined): unknown {
    if (body === undefined) {
        return undefined
    }
    try {
        const parsed = JSON.parse(body)
        return parsed !== null && typeof parsed === 'object' && 'detail' in parsed ? parsed.detail : parsed
    } catch {
        return body
    }
}

/** Rejects a `waitForAutoAnnotateJob` whose job did not finish in time. */
export class AutoAnnotateJobTimeoutError extends Error {
    readonly job: AutoAnnotateJob

    constructor(job: AutoAnnotateJob, timeoutMs: number) {
        super(`auto-annotate job ${job.uuid} is still ${job.status} after ${timeoutMs} ms`)
        this.name = 'TimeoutError'
        this.job = job
    }
}

export class EyePopDataWebSocketError extends Error {
    readonly code = 'DATA_WEBSOCKET_CONNECTION_FAILED'
    readonly endpoint: string
    readonly sourceError: unknown

    constructor(url: string, event: unknown) {
        const sourceError = (event as { error?: unknown })?.error ?? event
        const reason = ws_failure_reason(event, sourceError)
        super(reason ? `EyePop Dataset event WebSocket connection failed: ${reason}` : 'EyePop Dataset event WebSocket connection failed')
        this.name = 'EyePopDataWebSocketError'
        this.endpoint = ws_origin(url)
        this.sourceError = sourceError
    }
}

function omit_nulls(_: any, value: any) {
    if (value === null) {
        return undefined
    }
    return value
}

const TASK_EXCLUDED_FIELDS = ['text_prompt', 'transform_into', 'response_schema'] as const

/** Why `createVlmAbility` or `updateVlmAbility` refused an ability's mode fields. */
export enum VlmAbilityModeErrorReason {
    /** Neither a non-empty `text_prompt` nor `task` is set (create only). */
    missing_mode = 'missing_mode',
    /** `task` is not an `AutoAnnotateTask`. */
    unknown_task = 'unknown_task',
    /** `task` or `prompts` is set together with `text_prompt`, `transform_into` or `response_schema`. */
    task_excludes_free_form = 'task_excludes_free_form',
    /** `task` is set without `prompts` (create only). */
    task_without_prompts = 'task_without_prompts',
    /** `prompts` is set without `task` (create only). */
    prompts_without_task = 'prompts_without_task',
    /** `prompts` is empty or not a list. */
    empty_prompts = 'empty_prompts',
    /** An entry of `prompts` lacks a non-empty `label` or `prompt`. */
    invalid_prompt = 'invalid_prompt',
    /** `instructions` is set without `task` (create only). */
    instructions_without_task = 'instructions_without_task',
    /** `instructions` is not a string of 1 to {@link MAX_TASK_INSTRUCTIONS_LENGTH} characters. */
    invalid_instructions = 'invalid_instructions',
}

/** Thrown, before any request, for a VLM ability that is neither free-form nor a task, or mixes them. */
export class VlmAbilityModeError extends Error {
    readonly reason: VlmAbilityModeErrorReason
    /** The fields at fault, for example the free-form fields set next to a task, or `prompts[0]`. */
    readonly fields: string[]

    constructor(reason: VlmAbilityModeErrorReason, message: string, fields: string[] = []) {
        super(message)
        this.name = 'VlmAbilityModeError'
        this.reason = reason
        this.fields = fields
    }
}

function isSet(value: unknown): boolean {
    return value !== undefined && value !== null
}

/**
 * Checks the fields of a VLM ability that select its mode: free-form (`text_prompt`, optionally
 * `transform_into` and `response_schema`) or task (`task` with non-empty `prompts`, nothing else).
 * With `partial`, as for an update, a field left out is not required, but the fields that are set
 * must still not mix the two modes.
 */
function validateVlmAbilityMode(ability: VlmAbilityCreate | VlmAbilityUpdate, partial: boolean): void {
    const kind = partial ? 'VLM ability update' : 'VLM ability'
    const taskSet = isSet(ability.task)
    const promptsSet = isSet(ability.prompts)
    const instructionsSet = isSet(ability.instructions)
    if (taskSet && !(Object.values(AutoAnnotateTask) as unknown[]).includes(ability.task)) {
        throw new VlmAbilityModeError(VlmAbilityModeErrorReason.unknown_task, `${kind}: unknown task '${String(ability.task)}', expected one of ${Object.values(AutoAnnotateTask).join(', ')}`, [
            'task',
        ])
    }
    if (taskSet || promptsSet || instructionsSet) {
        const conflicting = TASK_EXCLUDED_FIELDS.filter(field => isSet(ability[field]))
        if (conflicting.length > 0) {
            throw new VlmAbilityModeError(
                VlmAbilityModeErrorReason.task_excludes_free_form,
                `${kind}: a task derives the prompt and output schema, so ${conflicting.join(', ')} must be unset with task, prompts and instructions`,
                [...conflicting],
            )
        }
    }
    if (promptsSet) {
        if (!Array.isArray(ability.prompts) || ability.prompts.length === 0) {
            throw new VlmAbilityModeError(VlmAbilityModeErrorReason.empty_prompts, `${kind}: prompts must be a non-empty list of {label, prompt}`, ['prompts'])
        }
        ability.prompts.forEach((entry, i) => {
            if (!entry || typeof entry.label !== 'string' || entry.label.length === 0 || typeof entry.prompt !== 'string' || entry.prompt.length === 0) {
                throw new VlmAbilityModeError(VlmAbilityModeErrorReason.invalid_prompt, `${kind}: prompts[${i}] needs a non-empty label and prompt`, [`prompts[${i}]`])
            }
        })
    }
    if (instructionsSet) {
        const instructions = ability.instructions
        if (typeof instructions !== 'string' || instructions.length === 0 || instructions.length > MAX_TASK_INSTRUCTIONS_LENGTH) {
            throw new VlmAbilityModeError(
                VlmAbilityModeErrorReason.invalid_instructions,
                `${kind}: instructions must be a string of 1 to ${MAX_TASK_INSTRUCTIONS_LENGTH} characters`,
                ['instructions'],
            )
        }
    }
    if (partial) {
        return
    }
    if (!taskSet && instructionsSet) {
        throw new VlmAbilityModeError(VlmAbilityModeErrorReason.instructions_without_task, `${kind}: instructions are only used with a task`, ['instructions'])
    }
    if (taskSet && !promptsSet) {
        throw new VlmAbilityModeError(VlmAbilityModeErrorReason.task_without_prompts, `${kind}: task '${ability.task}' requires a non-empty prompts list of {label, prompt}`, ['prompts'])
    }
    if (!taskSet && promptsSet) {
        throw new VlmAbilityModeError(VlmAbilityModeErrorReason.prompts_without_task, `${kind}: prompts are only used with a task; set task, or use text_prompt for a free-form ability`, ['prompts'])
    }
    if (!taskSet && !(typeof ability.text_prompt === 'string' && ability.text_prompt.length > 0)) {
        throw new VlmAbilityModeError(VlmAbilityModeErrorReason.missing_mode, `${kind}: set either text_prompt (free-form) or task with non-empty prompts`, ['text_prompt', 'task'])
    }
}

/** Why `createVlmAbility` or `updateVlmAbility` refused an ability's `model` or `worker_release`. */
export enum VlmAbilityModelErrorReason {
    /** `model` is not a {@link VlmModel}. */
    unknown_model = 'unknown_model',
    /** `worker_release` is not the release of a {@link VlmModel}. */
    unknown_worker_release = 'unknown_worker_release',
    /** `model` and `worker_release` are both set and name different models. */
    model_conflict = 'model_conflict',
}

/** Thrown, before any request, for a VLM ability whose `model` or deprecated `worker_release` the Dataset API would refuse. */
export class VlmAbilityModelError extends Error {
    readonly reason: VlmAbilityModelErrorReason
    /** The fields at fault: `model`, `worker_release` or both. */
    readonly fields: string[]

    constructor(reason: VlmAbilityModelErrorReason, message: string, fields: string[] = []) {
        super(message)
        this.name = 'VlmAbilityModelError'
        this.reason = reason
        this.fields = fields
    }
}

const VLM_MODELS = Object.keys(VLM_MODEL_WORKER_RELEASES) as VlmModel[]

/** The model of an ability that names neither `model` nor `worker_release`. */
export const DEFAULT_VLM_MODEL: VlmModel = 'qwen3'

function isVlmModel(value: unknown): value is VlmModel {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(VLM_MODEL_WORKER_RELEASES, value)
}

/**
 * The comparable form of a worker release name: lowercase, `_` replaced by `-`.
 * `qwen3_instruct` and `Qwen3-Instruct` both normalize to `qwen3-instruct`.
 */
export function normalizeWorkerRelease(workerRelease: string): string {
    return workerRelease.toLowerCase().replace(/_/g, '-')
}

/** The model a worker release runs: `qwen3` for `null` or `undefined`, `null` for a release that is no model's. */
export function modelForWorkerRelease(workerRelease: string | null | undefined): VlmModel | null {
    if (workerRelease === undefined || workerRelease === null) {
        return DEFAULT_VLM_MODEL
    }
    const normalized = normalizeWorkerRelease(workerRelease)
    return VLM_MODELS.find(model => normalizeWorkerRelease(VLM_MODEL_WORKER_RELEASES[model]) === normalized) ?? null
}

/**
 * The model that `model` and `worker_release` name together, `null` when neither is set. Throws a
 * {@link VlmAbilityModelError} for an unknown model, a release that is no model's, or a release of another model.
 */
function checkModelAndWorkerRelease(model: unknown, workerRelease: unknown, prefix: string): VlmModel | null {
    const modelSet = isSet(model)
    if (modelSet && !isVlmModel(model)) {
        throw new VlmAbilityModelError(VlmAbilityModelErrorReason.unknown_model, `${prefix}unknown model '${String(model)}'; set \`model\` to one of ${VLM_MODELS.join(', ')}`, ['model'])
    }
    if (!isSet(workerRelease)) {
        return modelSet ? (model as VlmModel) : null
    }
    const releaseModel = typeof workerRelease === 'string' ? modelForWorkerRelease(workerRelease) : null
    if (releaseModel === null) {
        throw new VlmAbilityModelError(
            VlmAbilityModelErrorReason.unknown_worker_release,
            `${prefix}unknown worker_release '${String(workerRelease)}'; worker_release is deprecated, set \`model\` to one of ${VLM_MODELS.join(', ')}`,
            ['worker_release'],
        )
    }
    if (modelSet && releaseModel !== model) {
        throw new VlmAbilityModelError(
            VlmAbilityModelErrorReason.model_conflict,
            `${prefix}worker_release '${String(workerRelease)}' runs model ${releaseModel}, not ${String(model)}; worker_release is deprecated, set only \`model\``,
            ['model', 'worker_release'],
        )
    }
    return releaseModel
}

/**
 * The worker release to store for an ability: the canonical release of the model the fields name,
 * `qwen3_instruct` when neither is set. Throws a {@link VlmAbilityModelError} like `createVlmAbility` does.
 */
export function resolveWorkerRelease(model: VlmModel | null | undefined, workerRelease: string | null | undefined): string {
    return VLM_MODEL_WORKER_RELEASES[checkModelAndWorkerRelease(model, workerRelease, '') ?? DEFAULT_VLM_MODEL]
}

/**
 * A VLM ability as the Dataset API returned it, with `model` set: one that has no `model`, from a Dataset
 * API before it, derives it from `worker_release`, and a model this SDK does not know reads as `null`.
 */
function withVlmModel(ability: VlmAbility): VlmAbility {
    if (!ability || typeof ability !== 'object') {
        return ability
    }
    if (!('model' in ability)) {
        return { ...ability, model: modelForWorkerRelease(ability.worker_release) }
    }
    if (isSet(ability.model) && !isVlmModel(ability.model)) {
        return { ...ability, model: null }
    }
    return ability
}

// Module-level on purpose: the deprecation warning is once per process, not per endpoint, and goes
// to console.warn like the EYEPOP_ACCOUNT_ID warning in index.ts. The Python SDK's DeprecationWarning
// behaves the same way.
let warnedWorkerRelease = false

/** `WebSocket.OPEN`; the constant is not on every runtime's shim. */
const WS_OPEN = 1
let warnedAutoAnnotateDatasetVersion = false

/**
 * Checks `model` and the deprecated `worker_release` of a VLM ability create or update, warns once
 * per process when `worker_release` is used, and returns the body to send. Until the next major
 * release, a body with `model` also carries the model's `worker_release`, so it works against a
 * Dataset API that still requires `worker_release`.
 */
function prepareVlmAbilityModel<T extends VlmAbilityCreate | VlmAbilityUpdate>(ability: T, partial: boolean): T {
    if (isSet(ability.worker_release) && !warnedWorkerRelease) {
        warnedWorkerRelease = true
        console.warn('worker_release is deprecated, set model to a VlmModel instead')
    }
    checkModelAndWorkerRelease(ability.model, ability.worker_release, partial ? 'VLM ability update: ' : 'VLM ability: ')
    if (isSet(ability.model) && !isSet(ability.worker_release)) {
        return { ...ability, worker_release: VLM_MODEL_WORKER_RELEASES[ability.model as VlmModel] }
    }
    return ability
}

export class DataEndpoint extends Endpoint<DataEndpoint> {
    private datasetApiUrl: string | null
    private vlmApiUrl: string | null
    private _accountId: string | null

    private _ws: WebSocket | null
    private _ws_current_reconnect_delay: number | null
    private _ws_reconnect_timeout: ReturnType<typeof setTimeout> | null
    private _ws_reconnect_enabled: boolean
    private _ws_connecting: Promise<void> | null

    private _account_event_handlers: OnChangeEvent[]
    private _dataset_uuid_to_event_handlers: Map<string, OnChangeEvent[]>

    constructor(options: DataOptions) {
        super(options)
        this.datasetApiUrl = null
        this.vlmApiUrl = null
        this._ws = null
        this._ws_current_reconnect_delay = null
        this._ws_reconnect_timeout = null
        this._ws_reconnect_enabled = false
        this._ws_connecting = null
        this._accountId = options.accountId || null
        this._account_event_handlers = []
        this._dataset_uuid_to_event_handlers = new Map<string, OnChangeEvent[]>()
        const sessionAuth = resolveAuth(options) as SessionAuth | undefined
        if (sessionAuth?.session !== undefined) {
            const dataSession = sessionAuth.session as DataSession
            if (dataSession.accountId) {
                this._accountId = dataSession.accountId
            }
        }
    }

    public override async session(): Promise<DataSession> {
        const session = await super.session()
        return {
            eyepopUrl: session.eyepopUrl,
            accessToken: session.accessToken,
            validUntil: session.validUntil,
            accountId: this.options().accountId as string,
            datasetApiUrl: this.datasetApiUrl as string,
            vlmApiUrl: this.vlmApiUrl as string,
        }
    }

    public override async disconnect(wait: boolean = true): Promise<void> {
        this._ws_reconnect_enabled = false
        if (this._ws_reconnect_timeout) {
            clearTimeout(this._ws_reconnect_timeout)
            this._ws_reconnect_timeout = null
        }
        this.datasetApiUrl = null
        this.vlmApiUrl = null
        if (this._ws) {
            this.close_ws(this._ws, 'unsubscribe')
            this._ws = null
        }
        await super.disconnect(wait)
    }

    protected override async reconnect(): Promise<DataEndpoint> {
        if (!this._client) {
            return Promise.reject('endpoint not initialized')
        }
        const accountUuidQuery = this._accountId ? `?account_uuid=${this._accountId}` : ''
        const config_url = `${this.eyepopUrl()}/v1/configs${accountUuidQuery}`
        let headers = {
            Authorization: await this.authorizationHeader(),
        }
        this.updateState(EndpointState.FetchConfig)
        let response = await this._client.fetch(config_url, { headers: headers })
        if (response.status == 401) {
            this._requestLogger.debug('GET %s: 401, about to retry with fresh access token', config_url)
            // one retry, the token might have just expired
            this.statusHandler401(response.status)
            headers = {
                Authorization: await this.authorizationHeader(),
            }
            this.updateState(EndpointState.FetchConfig)
            response = await this._client.fetch(config_url, {
                headers: headers,
            })
        }

        if (response.status != 200) {
            this.updateState(EndpointState.Error)
            const message = await response.text()
            return Promise.reject(`Unexpected status ${response.status} for ${config_url}: ${message}`)
        }
        let config = (await response.json()) as DataConfig

        const datasetApiUrl = new URL(config.dataset_api_url, this.eyepopUrl())
        this.datasetApiUrl = datasetApiUrl.toString()
        const vlmApiUrl = new URL(config.vlm_api_url, this.eyepopUrl())
        this.vlmApiUrl = vlmApiUrl.toString()

        if (this.options().disableWs) {
            this._ws_reconnect_enabled = false
            this._logger.info('disabled ws connection')
        } else {
            await this.reconnect_ws()
        }

        if (this.options().useCookie) {
            const client = this._client
            const url = urljoin(this.datasetApiUrl, 'security', 'check?set_cookie=true')
            const headers = {
                Authorization: await this.authorizationHeader(),
            }
            response = await client.fetch(url, {
                headers: headers,
            })
            if (response.status != 204) {
                this.updateState(EndpointState.Error)
                const message = await response.text()
                return Promise.reject(`Unexpected status ${response.status}: ${message}`)
            }
        }

        this.updateState()
        return Promise.resolve(this)
    }

    private async reconnect_ws(): Promise<void> {
        if (this._ws_connecting) {
            return this._ws_connecting
        }
        const connecting = this.open_ws()
        this._ws_connecting = connecting
        try {
            await connecting
        } finally {
            this._ws_connecting = null
        }
    }

    private async open_ws(): Promise<void> {
        if (this._ws) {
            this.close_ws(this._ws, 'unsubscribe')
            this._ws = null
        }
        const baseUrl = this.datasetApiUrl?.replace('https://', 'wss://').replace('http://', 'ws://')
        if (!baseUrl) {
            return
        }
        const ws_url = urljoin(baseUrl, 'events')
        this._requestLogger.debug('about to connect ws to: %s', ws_url)
        return new Promise((resolve, reject) => {
            let settled = false
            const settle_ok = () => {
                settled = true
                resolve()
            }
            const settle_err = (error: unknown) => {
                settled = true
                reject(error)
            }

            const ws = createWebSocket(ws_url)
            if (!ws) {
                return settle_ok()
            }
            this._ws = ws

            ws.onopen = () => {
                void this.authorizationHeader()
                    .then(auth_header => {
                        if (this._ws !== ws) {
                            this.close_ws(ws, 'unsubscribe')
                            settle_ok()
                            return
                        }
                        let msg = JSON.stringify({ authorization: auth_header })
                        this._requestLogger.debug('ws send: %s', msg)
                        ws.send(msg)
                        msg = JSON.stringify({ subscribe: { account_uuid: this._accountId } })
                        this._requestLogger.debug('ws send: %s', msg)
                        ws.send(msg)
                        for (const dataset_uuid of this._dataset_uuid_to_event_handlers.keys()) {
                            const msg = JSON.stringify({ subscribe: { dataset_uuid: dataset_uuid } })
                            this._requestLogger.debug('ws send: %s', msg)
                            ws.send(msg)
                        }
                        this._ws_current_reconnect_delay = WS_INITIAL_RECONNECT_DELAY
                        // enabling here rather than before connecting keeps a rejected connect()
                        // from leaving a reconnect timer behind for a caller that already gave up
                        this._ws_reconnect_enabled = true
                        settle_ok()
                    })
                    .catch(error => {
                        this.close_ws(ws, 'authorization failed', 1011)
                        settle_err(error)
                    })
            }

            ws.onmessage = event => {
                const data = JSON.parse(event.data)
                this._requestLogger.debug('received ws: %s', JSON.stringify(data))
                const change_event = data as ChangeEvent
                this.dispatchChangeEvent(change_event)
            }

            ws.onclose = (event: CloseEvent) => {
                const { code, reason } = event
                this._requestLogger.debug('ws closed: %d %s', code, reason)
                if (!settled) {
                    settle_err(new EyePopDataWebSocketError(ws_url, new Error(`closed before the connection was established: ${code} ${reason}`)))
                }
                if (this._ws !== ws) {
                    return
                }
                this._ws = null
                this.schedule_ws_reconnect()
            }

            ws.onerror = (event: Event): any => {
                const error = new EyePopDataWebSocketError(ws_url, event)
                this._logger.error({ err: error }, 'dataset event WebSocket connection failed')
                settle_err(error)
                return null
            }
        })
    }

    private close_ws(ws: WebSocket, reason: string, code: number = 1000): void {
        try {
            ws.close(code, reason)
        } catch (e) {
            this._logger.warn({ err: e }, 'ignored exception closing the dataset event WebSocket')
        }
    }

    private schedule_ws_reconnect(): void {
        if (!this._ws_reconnect_enabled || this._ws_reconnect_timeout) {
            return
        }
        if (!this._ws_current_reconnect_delay) {
            this._ws_current_reconnect_delay = WS_INITIAL_RECONNECT_DELAY
        } else if (this._ws_current_reconnect_delay < WS_MAX_RECONNECT_DELAY) {
            this._ws_current_reconnect_delay *= 1.5
        }
        this._ws_reconnect_timeout = setTimeout(() => {
            if (!this._ws_reconnect_enabled) {
                this._ws_reconnect_timeout = null
                return
            }
            void this.reconnect_ws()
                .catch(error => {
                    this._requestLogger.debug('dataset event WebSocket reconnect failed: %s', error)
                })
                .finally(() => {
                    this._ws_reconnect_timeout = null
                    if (!this._ws) {
                        this.schedule_ws_reconnect()
                    }
                })
        }, this._ws_current_reconnect_delay)
    }

    private options(): DataOptions {
        return this._options as DataOptions
    }

    private async request(path: string, options: RequestInit = {}, disableAuth: boolean = false, dataApiType: DataApiType = DataApiType.dataset) {
        const client = this._client
        if (!client) {
            return Promise.reject('endpoint not connected')
        }
        let response = await this.fetchWithRetry(async () => {
            const session = await this.session()

            const baseUrl = getBaseUrl(session, dataApiType)
            const headers = {
                ...(disableAuth ? {} : { Authorization: `Bearer ${session.accessToken}` }),
                ...(options.headers || {}),
            }

            if (!options.body) {
                options.body = null
            }

            const ri = {
                headers: headers,
                method: options.method || 'GET',
                body: options.body,
            }
            this._requestLogger.debug('Request - ' + ri.method + ' ' + path + ' BODY: ' + (ri.body ? ri.body : ''))

            return await client.fetch(urljoin(baseUrl ?? '', path), ri)
        })

        if (response.status === 204) {
            return null // Return null if the response is completely empty
        }

        const contentType = response.headers.get('Content-Type')
        this._requestLogger.debug('Response - ' + response.status + ' ' + response.statusText)

        if (!response.ok) {
            if (contentType && (contentType.toLowerCase().startsWith('application/json') || contentType.toLowerCase().startsWith('text/'))) {
                throw new DataApiError(response.status, response.statusText, await response.text())
            } else {
                throw new DataApiError(response.status, response.statusText, undefined)
            }
        }

        if (contentType && contentType.toLowerCase().startsWith('application/json')) {
            return await response.json()
        }

        return await response.blob()
    }

    async listDatasets(include_stats: boolean = true, modifiable_version_only?: boolean): Promise<Dataset[]> {
        const modifiableVersionQuery = typeof modifiable_version_only !== 'undefined' ? `&modifiable_version_only=${modifiable_version_only}` : ''
        return this.request(`/datasets?account_uuid=${this._accountId}&include_stats=${include_stats}${modifiableVersionQuery}`, {
            method: 'GET',
        })
    }

    async createDataset(data: DatasetCreate): Promise<Dataset> {
        return this.request(`/datasets?account_uuid=${this._accountId}`, {
            method: 'POST',
            body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async getDataset(dataset_uuid: string, include_stats: boolean = true, dataset_version?: number, modifiable_version_only?: boolean): Promise<Dataset> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const modifiableVersionQuery = typeof modifiable_version_only !== 'undefined' ? `&modifiable_version_only=${modifiable_version_only}` : ''
        return this.request(`/datasets/${dataset_uuid}?include_stats=${include_stats}${versionQuery}${modifiableVersionQuery}`, {
            method: 'GET',
        })
    }

    async updateDataset(dataset_uuid: string, data: DatasetUpdate, start_auto_annotate: boolean = true): Promise<Dataset> {
        return this.request(`/datasets/${dataset_uuid}?start_auto_annotate=${start_auto_annotate}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async updateDatasetHeroAsset(dataset_uuid: string, update: DatasetHeroAssetUpdate): Promise<Dataset> {
        return this.request(`/datasets/${dataset_uuid}/hero_asset`, {
            method: 'PATCH',
            body: JSON.stringify(update),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async deleteDataset(dataset_uuid: string): Promise<void> {
        return this.request(`/datasets/${dataset_uuid}`, {
            method: 'DELETE',
        })
    }

    async freezeDatasetVersion(dataset_uuid: string, dataset_version?: number): Promise<Dataset> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        return this.request(`/datasets/${dataset_uuid}/freeze?${versionQuery}`, {
            method: 'POST',
        })
    }

    async analyzeDatasetVersion(dataset_uuid: string, dataset_version?: number): Promise<void> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        return this.request(`/datasets/${dataset_uuid}/analyze?${versionQuery}`, {
            method: 'POST',
        })
    }

    /** @deprecated Use `createAutoAnnotateJob`, a job you can watch, stop and resume. */
    async autoAnnotateDatasetVersion(dataset_uuid: string, dataset_version?: number, max_assets?: number): Promise<void> {
        if (!warnedAutoAnnotateDatasetVersion) {
            warnedAutoAnnotateDatasetVersion = true
            console.warn('autoAnnotateDatasetVersion is deprecated, use createAutoAnnotateJob instead')
        }
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const maxAssetsQuery = max_assets ? `&max_assets=${max_assets}` : ''
        return this.request(`/datasets/${dataset_uuid}/auto_annotate?${versionQuery}${maxAssetsQuery}`, {
            method: 'POST',
        })
    }

    // Auto-annotate jobs

    /**
     * Creates a job annotating the dataset's modifiable version, or `dataset_version` when it is modifiable. A
     * token that expires too soon for the job is answered 401 `token_validity_too_short`: the endpoint refreshes
     * its token once and retries, then throws the `DataApiError`.
     */
    async createAutoAnnotateJob(dataset_uuid: string, create: AutoAnnotateJobCreate, dataset_version?: number): Promise<AutoAnnotateJob> {
        const versionQuery = dataset_version != null ? `?dataset_version=${dataset_version}` : ''
        return this.request(`/datasets/${encodeURIComponent(dataset_uuid)}/auto-annotate-jobs${versionQuery}`, {
            method: 'POST',
            body: JSON.stringify(create),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    /** One page of the dataset's jobs, newest first unless sorted otherwise. */
    async listAutoAnnotateJobs(dataset_uuid: string, options: ListAutoAnnotateJobsOptions = {}): Promise<Page<AutoAnnotateJob>> {
        const params = pageParams(options)
        if (options.sort != null) params.set('sort', options.sort)
        if (options.order != null) params.set('order', options.order)
        return this.request(`/datasets/${encodeURIComponent(dataset_uuid)}/auto-annotate-jobs?${params.toString()}`, { method: 'GET' })
    }

    async getAutoAnnotateJob(job_uuid: string): Promise<AutoAnnotateJob> {
        return this.request(`/auto-annotate-jobs/${encodeURIComponent(job_uuid)}`, { method: 'GET' })
    }

    /** One page of the job's assets in processing order, e.g. `status: failed` with their errors. */
    async listAutoAnnotateJobItems(job_uuid: string, options: ListAutoAnnotateJobItemsOptions = {}): Promise<Page<AutoAnnotateJobItem>> {
        return this.request(`/auto-annotate-jobs/${encodeURIComponent(job_uuid)}/items?${pageParams(options).toString()}`, { method: 'GET' })
    }

    /** Asks the job to stop; it ends `stopped` once its in-flight assets are done. */
    async stopAutoAnnotateJob(job_uuid: string): Promise<AutoAnnotateJob> {
        return this.request(`/auto-annotate-jobs/${encodeURIComponent(job_uuid)}/stop`, { method: 'POST' })
    }

    /** Resumes a stopped job with this endpoint's token, refreshed and retried like on create. */
    async resumeAutoAnnotateJob(job_uuid: string): Promise<AutoAnnotateJob> {
        return this.request(`/auto-annotate-jobs/${encodeURIComponent(job_uuid)}/resume`, { method: 'POST' })
    }

    /** Deletes a finished job's record; the annotations it wrote stay. */
    async deleteAutoAnnotateJob(job_uuid: string): Promise<void> {
        await this.request(`/auto-annotate-jobs/${encodeURIComponent(job_uuid)}`, { method: 'DELETE' })
    }

    /**
     * Resolves with the job once it is `completed`, `stopped` or `failed`. With events enabled the job is fetched
     * again on each of its change events, and every `pollIntervalMs` in case one was lost; without, it is polled.
     * Rejects with an `AutoAnnotateJobTimeoutError` after `timeoutMs`.
     */
    async waitForAutoAnnotateJob(job_uuid: string, options: WaitForAutoAnnotateJobOptions = {}): Promise<AutoAnnotateJob> {
        const pollIntervalMs = options.pollIntervalMs ?? 30_000
        const deadline = options.timeoutMs != null ? Date.now() + options.timeoutMs : undefined
        let job = await this.getAutoAnnotateJob(job_uuid)
        if (TERMINAL_AUTO_ANNOTATE_JOB_STATUSES.includes(job.status)) {
            return job
        }
        let changed = false
        let wake: (() => void) | undefined
        const onChange: OnChangeEvent = async event => {
            if (event.auto_annotate_job_uuid === job_uuid) {
                changed = true
                wake?.()
            }
        }
        const dataset_uuid = job.dataset_uuid
        try {
            this.addDatasetEventHandler(dataset_uuid, onChange)
            while (true) {
                const remainingMs = deadline != null ? deadline - Date.now() : Infinity
                if (remainingMs <= 0) {
                    throw new AutoAnnotateJobTimeoutError(job, options.timeoutMs as number)
                }
                if (!changed) {
                    await new Promise<void>(resolve => {
                        const timer = setTimeout(resolve, Math.min(pollIntervalMs, remainingMs))
                        wake = () => {
                            clearTimeout(timer)
                            resolve()
                        }
                    })
                    wake = undefined
                }
                changed = false
                job = await this.getAutoAnnotateJob(job_uuid)
                if (TERMINAL_AUTO_ANNOTATE_JOB_STATUSES.includes(job.status)) {
                    return job
                }
            }
        } finally {
            this.removeDatasetEventHandler(dataset_uuid, onChange)
        }
    }

    async deleteDatasetVersion(dataset_uuid: string, dataset_version: number): Promise<Dataset> {
        return this.request(`/datasets/${dataset_uuid}/versions?dataset_version=${dataset_version}`, {
            method: 'DELETE',
        })
    }

    async deleteAnnotations(dataset_uuid: string, dataset_version: number, user_reviews: UserReview[] = [UserReview.unknown]): Promise<void> {
        let userReviewsQuery = ''
        for (let userReview in user_reviews) {
            userReviewsQuery += `&user_review=${userReview}`
        }
        await this.request(`/datasets/${dataset_uuid}/annotations?dataset_version=${dataset_version}${userReviewsQuery}`, {
            method: 'DELETE',
        })
    }

    async createDatasetAutoAnnotate(create: DatasetAutoAnnotateCreate, dataset_uuid: string, dataset_version?: number): Promise<void> {
        const versionQuery = dataset_version ? `dataset_version=${dataset_version}&` : ''
        return this.request(`/datasets/${dataset_uuid}/auto_annotates?${versionQuery}`, {
            method: 'POST',
            body: JSON.stringify(create),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async updateDatasetAutoAnnotate(update: DatasetAutoAnnotateUpdate, dataset_uuid: string, auto_annotate: string, source: string, dataset_version?: number): Promise<void> {
        const versionQuery = dataset_version ? `dataset_version=${dataset_version}&` : ''
        return this.request(`/datasets/${dataset_uuid}/auto_annotates?auto_annotate=${encodeURIComponent(auto_annotate)}&source=${encodeURIComponent(source)}&${versionQuery}`, {
            method: 'PATCH',
            body: JSON.stringify(update),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async listDatasetAutoAnnotates(dataset_uuid: string, auto_annotate?: string, source?: string, dataset_version?: number): Promise<DatasetAutoAnnotate[]> {
        const query = new URLSearchParams()
        if (dataset_version) query.set('dataset_version', String(dataset_version))
        if (auto_annotate) query.set('auto_annotate', auto_annotate)
        if (source) query.set('source', source)
        return this.request(`/datasets/${dataset_uuid}/auto_annotates?${query}`, {
            method: 'GET',
        })
    }

    // Asset methods
    async uploadAsset(dataset_uuid: string, dataset_version: number | undefined, blob: Blob, external_id: string | undefined = undefined): Promise<Asset> {
        const post_path = `/assets?${assetCreateQuery(dataset_uuid, dataset_version, external_id)}`

        return this.request(post_path, {
            method: 'POST',
            body: blob,
            headers: {
                'Content-Type': blob.type || 'application/octet-stream',
            },
        })
    }

    async importAsset(dataset_uuid: string, dataset_version: number | undefined, asset_import: AssetImport, external_id: string | undefined = undefined): Promise<Asset> {
        const post_path = `/assets/imports?${assetCreateQuery(dataset_uuid, dataset_version, external_id)}`

        return this.request(post_path, {
            method: 'POST',
            body: JSON.stringify(asset_import),
            headers: {
                'Content-Type': 'application/json',
            },
        })
    }

    async listAssets(
        dataset_uuid: string,
        dataset_version?: number,
        include_annotations: boolean = false,
        top_k?: number,
        inclusion_mode?: AssetInclusionMode,
        annotation_inclusion_mode?: AnnotationInclusionMode,
        include_partitions?: string[],
        include_auto_annotates?: AutoAnnotate[],
        include_sources?: string[],
        source?: AssetSourceFilter,
    ): Promise<Asset[]> {
        const params = new URLSearchParams()
        params.set('dataset_uuid', dataset_uuid)
        if (dataset_version != null) params.set('dataset_version', String(dataset_version))
        if (include_annotations) params.set('include_annotations', 'true')
        if (inclusion_mode != null) params.set('inclusion_mode', inclusion_mode)
        if (annotation_inclusion_mode != null) params.set('annotation_inclusion_mode', annotation_inclusion_mode)
        for (const p of include_partitions ?? []) params.append('include_partition', p)
        for (const a of include_auto_annotates ?? []) params.append('include_auto_annotate', a)
        for (const s of include_sources ?? []) params.append('include_source', s)
        if (top_k != null) params.set('top_k', String(top_k))
        if (source?.stream_id != null) params.set('stream_id', source.stream_id)
        if (source?.source_id != null) params.set('source_id', source.source_id)
        if (source?.captured_at_from_ns != null) params.set('captured_at_from_ns', String(source.captured_at_from_ns))
        if (source?.captured_at_to_ns != null) params.set('captured_at_to_ns', String(source.captured_at_to_ns))
        for (const t of source?.tags ?? []) params.append('include_tag', t)
        return this.request(`/assets?${params.toString()}`, {
            method: 'GET',
        })
    }

    /**
     * The recorded streams, or sources, of a dataset version (its modifiable one by default), with their counts and the
     * time they cover; the latest capture first. Assets without a `stream_id` or `source_id` are not listed.
     */
    async listDatasetSources(dataset_uuid: string, group_by?: SourceGrouping, dataset_version?: number): Promise<DatasetSourceGroup[]> {
        const params = new URLSearchParams()
        if (dataset_version != null) params.set('dataset_version', String(dataset_version))
        if (group_by != null) params.set('group_by', group_by)
        const query = params.toString()
        return this.request(`/datasets/${encodeURIComponent(dataset_uuid)}/sources${query ? `?${query}` : ''}`, {
            method: 'GET',
        })
    }

    /**
     * One stream's or source's assets along one clock: chunks joined into spans, the gaps between them, chunks recorded
     * twice set aside, images as stills. Give `stream_id` or `source_id`.
     */
    async getDatasetTimeline(dataset_uuid: string, query: DatasetTimelineQuery): Promise<DatasetTimeline> {
        return this.request(`/datasets/${encodeURIComponent(dataset_uuid)}/timeline?${timelineParams(query).toString()}`, {
            method: 'GET',
        })
    }

    /**
     * The timeline's MPEG-TS chunks as an HLS VOD playlist (`#EXT-X-DISCONTINUITY` at gaps and changes of source,
     * `#EXT-X-PROGRAM-DATE-TIME` on a capture-time clock). With `segment_urls` `proxy`, the default, the segments are
     * relative URLs of this API's asset download, fetched with the bearer token; resolve them against
     * `datasetTimelinePlaylistUrl`. With `signed`, Cloud Storage URLs good for 10 minutes.
     */
    async getDatasetTimelinePlaylist(dataset_uuid: string, query: DatasetTimelineQuery, segment_urls?: TimelineSegmentUrls): Promise<string> {
        const params = timelineParams(query)
        if (segment_urls != null) params.set('segment_urls', segment_urls)
        const body = await this.request(`/datasets/${encodeURIComponent(dataset_uuid)}/timeline.m3u8?${params.toString()}`, {
            method: 'GET',
        })
        return typeof body === 'string' ? body : await (body as Blob).text()
    }

    /**
     * The absolute URL of the timeline's playlist, for a player that loads it itself, such as hls.js: with `proxy`
     * segments it must send `Authorization: Bearer <session().accessToken>` on the playlist and on every segment.
     */
    async datasetTimelinePlaylistUrl(dataset_uuid: string, query: DatasetTimelineQuery, segment_urls?: TimelineSegmentUrls): Promise<string> {
        const params = timelineParams(query)
        if (segment_urls != null) params.set('segment_urls', segment_urls)
        const baseUrl = getBaseUrl(await this.session(), DataApiType.dataset)
        return urljoin(baseUrl, `/datasets/${encodeURIComponent(dataset_uuid)}/timeline.m3u8?${params.toString()}`)
    }

    /**
     * `include_sources` limits the asset's annotations to those with these sources: pass an auto-annotate job's
     * `annotation_source` with `include_annotations` for the annotation that job wrote, even when another one is the
     * asset's default.
     */
    async getAsset(
        asset_uuid: string,
        dataset_uuid?: string,
        dataset_version?: number,
        include_annotations: boolean = false,
        top_k?: number,
        include_sources?: string[],
    ): Promise<Asset> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const annotationsQuery = include_annotations ? '&include_annotations=true' : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        const topKQuery = top_k ? `&top_k=${top_k}` : ''
        const sourcesQuery = (include_sources ?? []).map(source => `&include_source=${encodeURIComponent(source)}`).join('')
        return this.request(`/assets/${asset_uuid}?${datasetQuery}${versionQuery}${annotationsQuery}${topKQuery}${sourcesQuery}`, {
            method: 'GET',
        })
    }

    async deleteAsset(asset_uuid: string, dataset_uuid?: string, dataset_version?: number): Promise<void> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        return this.request(`/assets/${asset_uuid}?${datasetQuery}${versionQuery}`, {
            method: 'DELETE',
        })
    }

    async resurrectAsset(asset_uuid: string, dataset_uuid: string, from_dataset_version: number, into_dataset_version?: number): Promise<void> {
        const intoVersionQuery = into_dataset_version ? `&into_dataset_version=${into_dataset_version}` : ''
        return this.request(`/assets/${asset_uuid}/resurrect?dataset_uuid=${dataset_uuid}&from_dataset_version=${from_dataset_version}${intoVersionQuery}`, {
            method: 'POST',
        })
    }

    async updateAssetGroundTruth(asset_uuid: string, dataset_uuid?: string, dataset_version?: number, predictions?: Prediction[]): Promise<void> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        return this.request(`/assets/${asset_uuid}/ground_truth?${datasetQuery}${versionQuery}`, {
            method: 'PATCH',
            body: JSON.stringify(predictions),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async deleteAssetGroundTruth(asset_uuid: string, dataset_uuid?: string, dataset_version?: number): Promise<void> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        return this.request(`/assets/${asset_uuid}/ground_truth?${datasetQuery}${versionQuery}`, {
            method: 'DELETE',
        })
    }

    async updateAutoAnnotationStatus(asset_uuid: string, auto_annotate: string, user_review: UserReview, approved_threshold?: number): Promise<void> {
        const validStatuses = ['approved', 'rejected', 'unknown']
        if (!validStatuses.includes(user_review)) {
            throw new Error('Invalid status')
        }
        const thresholdQuery = approved_threshold ? `?approved_threshold=${approved_threshold}` : ''
        return this.request(`/assets/${asset_uuid}/auto_annotations/${encodeURIComponent(auto_annotate)}/user_review/${user_review}${thresholdQuery}`, {
            method: 'PATCH',
        })
    }

    async addAssetAnnotation(
        asset_uuid: string,
        dataset_uuid?: string,
        dataset_version?: number,
        predictions?: Prediction[],
        auto_annotate?: string,
        source?: string,
        user_review?: UserReview,
        approved_threshold?: number,
    ): Promise<void> {
        const datasetQuery = dataset_uuid ? `dataset_uuid=${dataset_uuid}&` : ''
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}&` : ''
        const autoAnnotateQuery = auto_annotate ? `&auto_annotate=${encodeURIComponent(auto_annotate)}&` : ''
        const sourceQuery = source ? `&source=${encodeURIComponent(source)}&` : ''
        const userReviewQuery = user_review ? `&user_review=${user_review}&` : ''
        const approvedThresholdQuery = typeof approved_threshold !== 'undefined' ? `&approved_threshold=${approved_threshold}&` : ''
        return this.request(`/assets/${asset_uuid}/annotations?${datasetQuery}${versionQuery}${autoAnnotateQuery}${sourceQuery}${userReviewQuery}${approvedThresholdQuery}`, {
            method: 'POST',
            body: JSON.stringify(predictions),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async updateAssetAnnotationApproval(
        asset_uuid: string,
        dataset_uuid?: string,
        dataset_version?: number,
        auto_annotate?: string,
        source?: string,
        user_review?: UserReview,
        approved_threshold?: number,
    ): Promise<void> {
        const datasetQuery = dataset_uuid ? `dataset_uuid=${dataset_uuid}&` : ''
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}&` : ''
        const autoAnnotateQuery = auto_annotate ? `&auto_annotate=${encodeURIComponent(auto_annotate)}&` : ''
        const sourceQuery = source ? `&source=${encodeURIComponent(source)}&` : ''
        const userReviewQuery = user_review ? `&user_review=${user_review}&` : ''
        const approvedThresholdQuery = approved_threshold ? `&approved_threshold=${approved_threshold}&` : ''
        return this.request(`/assets/${asset_uuid}/annotations?${datasetQuery}${versionQuery}${autoAnnotateQuery}${sourceQuery}${userReviewQuery}${approvedThresholdQuery}`, {
            method: 'PATCH',
        })
    }

    async downloadAsset(
        asset_uuid: string,
        dataset_uuid?: string,
        dataset_version?: number,
        transcode_mode: TranscodeMode = TranscodeMode.original,
        start_timestamp?: number,
        end_timestamp?: number,
        url_type?: AssetUrlType,
    ): Promise<Blob | DownloadResponse> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        const startTimestampQuery = start_timestamp ? `&start_timestamp=${start_timestamp}` : ''
        const endTimestampQuery = end_timestamp ? `&end_timestamp=${end_timestamp}` : ''
        const urlTypeQuery = url_type ? `&url_type=${url_type}` : ''

        return this.request(`/assets/${asset_uuid}/download?transcode_mode=${transcode_mode}${datasetQuery}${versionQuery}${startTimestampQuery}${endTimestampQuery}${urlTypeQuery}`, {
            method: 'GET',
        })
    }

    async previewAutoAnnotateAsset(asset_uuid: string, auto_annotate: string, auto_annotate_params?: AutoAnnotateParams): Promise<Annotation> {
        return this.request(`/assets/${asset_uuid}/preview_auto_annotate?auto_annotate=${encodeURIComponent(auto_annotate)}`, {
            method: 'POST',
            body: auto_annotate_params ? JSON.stringify(auto_annotate_params) : null,
            headers: auto_annotate_params ? { 'Content-Type': 'application/json' } : {},
        })
    }

    async addAssetRoi(asset_uuid: string, roi: Roi, dataset_uuid?: string, dataset_version?: number, predictions?: Prediction[]): Promise<void> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        return this.request(`/assets/${asset_uuid}/rois?${datasetQuery}${versionQuery}`, {
            method: 'POST',
            body: JSON.stringify(roi),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async deleteAssetRoi(asset_uuid: string, name: string, dataset_uuid?: string, dataset_version?: number): Promise<void> {
        const versionQuery = dataset_version ? `&dataset_version=${dataset_version}` : ''
        const datasetQuery = dataset_uuid ? `&dataset_uuid=${dataset_uuid}` : ''
        return this.request(`/assets/${asset_uuid}/rois/${encodeURIComponent(name)}?${datasetQuery}${versionQuery}`, {
            method: 'DELETE',
        })
    }

    // Model methods
    async listModels(): Promise<Model[]> {
        return this.request(`/models?account_uuid=${this._accountId}`, {
            method: 'GET',
        })
    }

    async findModelsForDataset(dataset_uuid: string): Promise<Model[]> {
        return this.request(`/models?dataset_uuid=${dataset_uuid}`, {
            method: 'GET',
        })
    }

    async createModel(dataset_uuid: string, dataset_version: number, data: ModelCreate, start_training: boolean = true): Promise<Model> {
        return this.request(`/models?dataset_uuid=${dataset_uuid}&dataset_version=${dataset_version}&start_training=${start_training}`, {
            method: 'POST',
            body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async getModel(model_uuid: string): Promise<Model> {
        return this.request(`/models/${model_uuid}`, {
            method: 'GET',
        })
    }

    async getModelTrainingProgress(model_uuid: string): Promise<ModelTrainingProgress> {
        return this.request(`/models/${model_uuid}/progress`, {
            method: 'GET',
        })
    }

    async updateModel(model_uuid: string, data: ModelUpdate): Promise<Model> {
        return this.request(`/models/${model_uuid}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async deleteModel(model_uuid: string): Promise<void> {
        return this.request(`/models/${model_uuid}`, {
            method: 'DELETE',
        })
    }

    async trainModel(model_uuid: string): Promise<Model> {
        return this.request(`/models/${model_uuid}/train`, {
            method: 'POST',
        })
    }

    async publishModel(model_uuid: string): Promise<Model> {
        return this.request(`/models/${model_uuid}/publish`, {
            method: 'POST',
        })
    }

    async exportModel(model_uuid: string, export_by: ExportedBy, params: QcAiHubExportParams[]): Promise<void> {
        if (export_by != ExportedBy.qc_ai_hub) {
            return Promise.reject(`Unexpected export_by ${export_by}, must be 'qc_ai_hub'`)
        }
        await this.request(`/models/${model_uuid}/exports/qc_ai_hub`, {
            method: 'POST',
            body: JSON.stringify(params),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async downloadModelArtifacts(model_uuid: string, model_formats?: ModelFormat[], device_name?: string, artifact_type?: ArtifactType) {
        const artifactTypeQuery = artifact_type ? `artifact_type=${artifact_type}&` : ''
        const deviceNameQuery = device_name ? `device_name=${encodeURIComponent(device_name)}&` : ''
        let modelFormatQuery = ''
        if (model_formats) {
            for (const model_format of model_formats) {
                modelFormatQuery += `model_format=${model_format}&`
            }
        }
        return this.request(`/exports/model_artifacts/?model_uuid=${model_uuid}&${artifactTypeQuery}${deviceNameQuery}${modelFormatQuery}`, {
            method: 'GET',
        })
    }

    public addAccountEventHandler(eventHandler: OnChangeEvent) {
        this._account_event_handlers.push(eventHandler)
    }

    public removeAccountEventHandler(eventHandler: OnChangeEvent) {
        this._account_event_handlers = this._account_event_handlers.filter(h => h !== eventHandler)
    }

    public addDatasetEventHandler(dataset_uuid: string, eventHandler: OnChangeEvent) {
        let event_handlers = this._dataset_uuid_to_event_handlers.get(dataset_uuid)
        this._logger.debug('addDatasetEventHandler %s', event_handlers)
        if (event_handlers === undefined) {
            event_handlers = []
            this._dataset_uuid_to_event_handlers.set(dataset_uuid, event_handlers)
            this.sendIfOpen({ subscribe: { dataset_uuid: dataset_uuid } })
        }
        if (event_handlers.find(h => h === eventHandler) !== eventHandler) {
            this._logger.debug('addDatasetEventHandler event_handlers=%s', event_handlers)
            event_handlers.push(eventHandler)
        }
    }

    public removeDatasetEventHandler(dataset_uuid: string, eventHandler: OnChangeEvent) {
        let event_handlers = this._dataset_uuid_to_event_handlers.get(dataset_uuid)
        if (event_handlers === undefined) {
            return
        }
        event_handlers = event_handlers.filter(h => h !== eventHandler)
        this._dataset_uuid_to_event_handlers.set(dataset_uuid, event_handlers)
        if (event_handlers.length == 0) {
            this.sendIfOpen({ unsubscribe: { dataset_uuid: dataset_uuid } })
            this._dataset_uuid_to_event_handlers.delete(dataset_uuid)
        }
    }

    public removeAllDatasetEventHandlers(dataset_uuid: string) {
        let event_handlers = this._dataset_uuid_to_event_handlers.get(dataset_uuid)
        if (event_handlers === undefined) {
            return
        }
        this.sendIfOpen({ unsubscribe: { dataset_uuid: dataset_uuid } })
        this._dataset_uuid_to_event_handlers.delete(dataset_uuid)
    }

    /**
     * Sends a (un)subscribe message only on an open socket: `send()` throws while it is connecting, and the socket
     * subscribes every registered dataset once it opens.
     */
    private sendIfOpen(message: object): void {
        const ws = this._ws
        if (ws && ws.readyState === WS_OPEN) {
            const msg = JSON.stringify(message)
            this._requestLogger.debug('ws send: %s', msg)
            ws.send(msg)
        }
    }

    public async startWorkflow(account_uuid: string, template_name: string, workflow: CreateWorkflow): Promise<Workflow> {
        return this.request(`/workflows?account_uuid=${account_uuid}&template_name=${template_name}`, {
            method: 'POST',
            body: JSON.stringify(workflow),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    public async getWorkflow(workflow_id: string, account_uuid: string): Promise<ListWorkFlowItem> {
        return this.request(`/workflows/${workflow_id}?account_uuid=${account_uuid}`, {
            method: 'GET',
        })
    }

    public async listWorkflows(account_uuid: string, dataset_uuids?: string[], model_uuids?: string[], phases?: WorkflowPhase[]): Promise<ListWorkFlowItem[]> {
        const datasetQuery = dataset_uuids?.map(uuid => `dataset_uuid=${uuid}`).join('&') || ''
        const modelQuery = model_uuids?.map(uuid => `model_uuid=${uuid}`).join('&') || ''
        const phaseQuery = phases?.map(p => `phase=${p}`).join('&') || ''
        const queryParams = [datasetQuery, modelQuery, phaseQuery].filter(q => q).join('&')

        return this.request(`/workflows?account_uuid=${account_uuid}${queryParams ? `&${queryParams}` : ''}`, {
            method: 'GET',
        })
    }

    public async inferAsset(
        asset_uuid: string,
        infer_request: InferRequest,
        dataset_uuid?: string,
        dataset_version?: number,
        transcode_mode?: TranscodeMode,
        start_timestamp?: number,
        end_timestamp?: number,
    ): Promise<InferAssetJob> {
        const datasetQuery = dataset_uuid ? `dataset_uuid=${dataset_uuid}&` : ''
        const versionQuery = dataset_version ? `dataset_version=${dataset_version}&` : ''
        const transcodeModeQuery = transcode_mode ? `transcode_mode=${transcode_mode}&` : ''
        const startTimestampQuery = start_timestamp ? `start_timestamp=${start_timestamp}&` : ''
        const endTimestampQuery = end_timestamp ? `end_timestamp=${end_timestamp}&` : ''

        const assetUrl = `ai.eyepop://data/assets/${asset_uuid}?${transcodeModeQuery}${datasetQuery}${versionQuery}${startTimestampQuery}${endTimestampQuery}`

        if (!this.vlmApiUrl || !this._client || !this._limit) {
            throw new Error('endpoint not connected, use connect()')
        }
        await this._limit.acquire()
        try {
            this.updateState()
            const job = new InferAssetJob(
                assetUrl,
                infer_request,
                async (path: string, options: any) => {
                    return await this.request(path, options, false, DataApiType.vlm)
                },
                this._requestLogger,
            )
            return job.start(() => {
                this.jobDone(job)
            })
        } catch (e) {
            // we'll have to reset our queue counter in case the job cannot be started
            this._limit.release()
            throw e
        }
    }

    public async evaluateDataset(evaluate_request: EvaluateRequest, worker_release?: string): Promise<EvaluateDatasetJob> {
        if (!this.vlmApiUrl || !this._client || !this._limit) {
            throw new Error('endpoint not connected, use connect()')
        }
        await this._limit.acquire()
        try {
            this.updateState()
            const job = new EvaluateDatasetJob(
                evaluate_request,
                worker_release ?? null,
                async (path: string, options: any) => {
                    return await this.request(path, options, false, DataApiType.vlm)
                },
                this._requestLogger,
            )
            return job.start(() => {
                this.jobDone(job)
            })
        } catch (e) {
            // we'll have to reset our queue counter in case the job cannot be started
            this._limit.release()
            throw e
        }
    }

    private jobDone(_job: object) {
        this._limit?.release()
    }

    private async dispatchChangeEvent(change_event: ChangeEvent): Promise<void> {
        switch (change_event.change_type) {
            // account event types
            case ChangeType.dataset_added:
            case ChangeType.dataset_modified:
            case ChangeType.dataset_removed:
            case ChangeType.dataset_version_modified:
            case ChangeType.workflow_started:
            case ChangeType.workflow_succeeded:
            case ChangeType.workflow_failed:
            case ChangeType.workflow_task_started:
            case ChangeType.workflow_task_succeeded:
            case ChangeType.workflow_task_failed:
                this._logger.debug('dispatchChangeEvent account_event_handlers=%s', this._account_event_handlers)
                for (let handler of this._account_event_handlers) {
                    await handler(change_event)
                }
                break
            // account and dataset event type
            case ChangeType.auto_annotate_job_modified:
                for (let handler of [...this._account_event_handlers]) {
                    await handler(change_event)
                }
                for (let handler of [...(this._dataset_uuid_to_event_handlers.get(change_event.dataset_uuid) ?? [])]) {
                    await handler(change_event)
                }
                break
            // dataset event types
            case ChangeType.asset_added:
            case ChangeType.asset_removed:
            case ChangeType.asset_status_modified:
            case ChangeType.asset_annotation_modified:
            case ChangeType.model_added:
            case ChangeType.model_modified:
            case ChangeType.model_removed:
            case ChangeType.model_status_modified:
            case ChangeType.model_progress:
                const event_handlers = this._dataset_uuid_to_event_handlers.get(change_event.dataset_uuid)
                this._logger.debug('dispatchChangeEvent event_handlers=%s', event_handlers)
                if (event_handlers !== undefined) {
                    for (let handler of event_handlers) {
                        await handler(change_event)
                    }
                }
                break
        }
    }

    // Vlm Ability Management

    async listVlmAbilityGroups(): Promise<VlmAbilityGroup[]> {
        return this.request(`/vlm_ability_groups?account_uuid=${this._accountId}`, {
            method: 'GET',
        })
    }

    async createVlmAbilityGroup(create: VlmAbilityGroupCreate): Promise<VlmAbilityGroup> {
        return this.request(`/vlm_ability_groups?account_uuid=${this._accountId}`, {
            method: 'POST',
            body: JSON.stringify(create, omit_nulls),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async getVlmAbilityGroup(vlm_ability_group_uuid: string): Promise<VlmAbilityGroup> {
        return this.request(`/vlm_ability_groups/${vlm_ability_group_uuid}`, {
            method: 'GET',
        })
    }

    async deleteVlmAbilityGroup(vlm_ability_group_uuid: string): Promise<void> {
        return this.request(`/vlm_ability_groups/${vlm_ability_group_uuid}`, {
            method: 'DELETE',
        })
    }

    async updateVlmAbilityGroup(vlm_ability_group_uuid: string, update: VlmAbilityGroupUpdate): Promise<VlmAbilityGroup> {
        return this.request(`/vlm_ability_groups/${vlm_ability_group_uuid}`, {
            method: 'PATCH',
            body: JSON.stringify(update),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async listVlmAbilities(): Promise<VlmAbility[]> {
        return this.request(`/vlm_abilities?account_uuid=${this._accountId}`, {
            method: 'GET',
        }).then((abilities: VlmAbility[]) => (Array.isArray(abilities) ? abilities.map(withVlmModel) : abilities))
    }

    async createVlmAbility(create: VlmAbilityCreate, vlm_ability_group_uuid?: string): Promise<VlmAbility> {
        validateVlmAbilityMode(create, false)
        const body = prepareVlmAbilityModel(create, false)
        const groupQuery = vlm_ability_group_uuid ? `&vlm_ability_group_uuid=${vlm_ability_group_uuid}` : ''
        return this.request(`/vlm_abilities?account_uuid=${this._accountId}${groupQuery}`, {
            method: 'POST',
            body: JSON.stringify(body, omit_nulls),
            headers: { 'Content-Type': 'application/json' },
        }).then(withVlmModel)
    }

    async getVlmAbility(vlm_ability_uuid: string): Promise<VlmAbility> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}`, {
            method: 'GET',
        }).then(withVlmModel)
    }

    async deleteVlmAbility(vlm_ability_uuid: string): Promise<void> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}`, {
            method: 'DELETE',
        })
    }

    async updateVlmAbility(vlm_ability_uuid: string, update: VlmAbilityUpdate): Promise<VlmAbility> {
        validateVlmAbilityMode(update, true)
        const body = prepareVlmAbilityModel(update, true)
        return this.request(`/vlm_abilities/${vlm_ability_uuid}`, {
            method: 'PATCH',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json' },
        }).then(withVlmModel)
    }

    async refineVlmAbility(vlm_ability_uuid: string, auto_prompt: AutoPromptConfig | undefined, auto_task?: AutoTask | undefined): Promise<VlmAbility> {
        if (auto_prompt !== undefined) {
            return this.request(`/vlm_abilities/${vlm_ability_uuid}/refine`, {
                method: 'POST',
                body: JSON.stringify(auto_prompt, omit_nulls),
                headers: { 'Content-Type': 'application/json' },
            }).then(withVlmModel)
        } else if (auto_task !== undefined) {
            return this.request(`/vlm_abilities/${vlm_ability_uuid}/refine_task`, {
                method: 'POST',
                body: JSON.stringify(auto_task, omit_nulls),
                headers: { 'Content-Type': 'application/json' },
            }).then(withVlmModel)
        } else {
            return Promise.reject('refine vlm ability requires auto_prompt or auto_config parameter')
        }
    }

    async cloneVlmAbility(vlm_ability_uuid: string, account_uuid?: string, name?: string, default_alias_name?: string): Promise<VlmAbility> {
        const params = new URLSearchParams()
        if (account_uuid) {
            params.set('account_uuid', account_uuid)
        } else if (this._accountId) {
            params.set('account_uuid', this._accountId)
        }
        if (name) {
            params.set('name', name)
        }
        if (default_alias_name) {
            params.set('default_alias_name', default_alias_name)
        }
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/clone?${params.toString()}`, {
            method: 'POST',
        }).then(withVlmModel)
    }

    async publishVlmAbility(vlm_ability_uuid: string, alias_name?: string, tag_name?: string): Promise<VlmAbility> {
        const alias_name_query = alias_name ? `alias_name=${encodeURIComponent(alias_name)}&` : ''
        const tag_name_query = tag_name ? `tag_name=${encodeURIComponent(tag_name)}&` : ''
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/publish?${alias_name_query}${tag_name_query}`, {
            method: 'POST',
        }).then(withVlmModel)
    }

    async addVlmAbilityAlias(vlm_ability_uuid: string, alias_name: string, tag_name?: string): Promise<VlmAbility> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/alias/${encodeURIComponent(alias_name)}/tag/${tag_name ? encodeURIComponent(tag_name) : ''}`, {
            method: 'POST',
        }).then(withVlmModel)
    }

    async removeVlmAbilityAlias(vlm_ability_uuid: string, alias_name: string, tag_name: string): Promise<VlmAbility> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/alias/${encodeURIComponent(alias_name)}/tag/${encodeURIComponent(tag_name)}`, {
            method: 'DELETE',
        }).then(withVlmModel)
    }

    async listVlmAbilityEvaluations(vlm_ability_uuid: string): Promise<DatasetAutoAnnotate[]> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/evaluations`, {
            method: 'GET',
        })
    }

    async getVlmAbilityEvaluation(vlm_ability_uuid: string, source: string): Promise<DatasetAutoAnnotate> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/evaluations/${source}`, {
            method: 'GET',
        })
    }

    async startVlmAbilityEvaluation(vlm_ability_uuid: string, evaluate_request: EvaluateRequest): Promise<DatasetAutoAnnotate> {
        return this.request(`/vlm_abilities/${vlm_ability_uuid}/evaluations`, {
            method: 'POST',
            body: JSON.stringify(evaluate_request),
            headers: { 'Content-Type': 'application/json' },
        })
    }

    async resolveAliases(aliases: string[]): Promise<AliasResolution[]> {
        const params = new URLSearchParams()
        aliases.forEach(alias => {
            params.append('alias', alias)
        })
        return this.request(`/exports/aliases?${params.toString()}`, {
            method: 'GET',
        })
    }
}

function assetCreateQuery(dataset_uuid: string, dataset_version: number | undefined, external_id: string | undefined): URLSearchParams {
    const query = new URLSearchParams({ dataset_uuid })
    if (dataset_version) query.set('dataset_version', String(dataset_version))
    if (external_id) query.set('external_id', external_id)
    return query
}

function pageParams(options: { status?: string; limit?: number; offset?: number }): URLSearchParams {
    const params = new URLSearchParams()
    if (options.status != null) params.set('status', options.status)
    if (options.limit != null) params.set('limit', String(options.limit))
    if (options.offset != null) params.set('offset', String(options.offset))
    return params
}

/** A timeline query as the timeline routes take it: only the members given. */
function timelineParams(query: DatasetTimelineQuery): URLSearchParams {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) params.set(key, String(value))
    }
    return params
}
