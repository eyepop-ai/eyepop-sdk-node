import { Options } from '../options'
import type { Pop } from './worker_types'

/**
 * @deprecated Configure transient sessions with `WorkerOptions.pop`.
 * Support for pop id will be removed in 3.16.
 */
export enum TransientPopId {
    Transient = 'transient',
}

export interface WorkerOptions extends Options {
    /**
     * @deprecated Pass `pop` for transient sessions or `sessionUuid` for persistent sessions.
     * Support for pop id will be removed in 3.16. The worker session flow is deprecated: use pipeline mode.
     */
    popId?: string | TransientPopId | undefined

    /** @deprecated The worker session flow is deprecated: use pipeline mode, which runs no session. */
    sessionUuid?: string | undefined
    /** @deprecated The worker session flow is deprecated: use pipeline mode, which runs no session. */
    sessionName?: string | undefined
    /**
     * The account the compute session runs and is billed under, sent to compute-api as
     * `account_uuid`. Required when the credential does not name one account.
     * Defaults to process.env['EYEPOP_ACCOUNT_UUID'], then the deprecated process.env['EYEPOP_ACCOUNT_ID'].
     */
    accountId?: string | undefined
    /** @deprecated The worker session flow is deprecated: use pipeline mode, which runs no session. */
    pipelineImage?: string | undefined
    /** @deprecated The worker session flow is deprecated: use pipeline mode, which runs no session. */
    pipelineVersion?: string | undefined
    pop?: Pop | undefined
    /** @deprecated Worker session only; the worker session flow is deprecated. Pipeline mode ignores it. */
    sessionReadyTimeoutSeconds?: number | undefined
    /** @deprecated Worker session only; the worker session flow is deprecated. Pipeline mode ignores it. */
    autoStart?: boolean
    /** @deprecated Worker session only; the worker session flow is deprecated. Pipeline mode ignores it. */
    stopJobs?: boolean
    isLocalMode?: boolean
    /**
     * In local mode on a worker session, start the endpoint's pipeline relayed: the on-premise instance runs no
     * model, sends each source to the cloud's pipeline API under the account of its own compute-API login, and
     * hands the predictions back as a local pipeline's (`POST /pipelines {pop, relay: true}`). Needs `pop`, and an
     * instance without a fixed pop: one set up with a boot pipeline refuses it (`RelayRefusedError`). Predictions
     * are version 4. Pipeline mode, or a cloud endpoint, throws `RelayConfigurationError` at construction.
     */
    relay?: boolean
    /**
     * Run the endpoint's jobs on the pipeline API's socket instead of a worker session. The
     * compute API at `eyepopUrl` names the pipeline API in its `/v1/configs`; with `isLocalMode`,
     * `eyepopUrl` is the pipeline API itself. Takes no option that names a session or a pop id.
     * On by default. Setting `false`, or EYEPOP_PIPELINE_MODE=false, selects the worker session flow, which is deprecated.
     */
    isPipelineMode?: boolean
    /** In pipeline mode, the pipeline API's url. Defaults from EYEPOP_ENV (production, local); unset, the compute API names it. */
    pipelineApiUrl?: string
    /**
     * In pipeline mode, the most sockets the endpoint opens. Each runs its own pipeline, which plays its
     * sources one after another; a new one opens only while every open one has a source. Defaults to 4.
     */
    pipelineSockets?: number
}
