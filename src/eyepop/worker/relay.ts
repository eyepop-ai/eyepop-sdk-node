/**
 * Relayed ad-hoc pipelines (eyepop-instance ADR-0034, spec 026): an on-premise instance starts a pipeline whose pop
 * runs in the cloud, on the pipeline API, paid for by the account of the instance's compute-API login.
 */

/** Why an endpoint refused `relay` before sending anything. */
export type RelayConfigurationProblem = 'not_local' | 'pipeline_mode' | 'no_pop'

/** `relay` cannot run as configured: it needs local mode on a worker session, and a pop. */
export class RelayConfigurationError extends Error {
    readonly problem: RelayConfigurationProblem

    constructor(problem: RelayConfigurationProblem, message: string) {
        super(message)
        this.name = 'RelayConfigurationError'
        this.problem = problem
    }
}

/**
 * The instance refused to start a relayed pipeline. `status` and `serverMessage` are its answer. It refuses one with
 * `400` when its pop is fixed (an instance set up with a boot pipeline, such as by `eyepop instance init`), and when it
 * has no compute-API login or no `pipeline-api-url`.
 */
export class RelayRefusedError extends Error {
    readonly status: number
    readonly serverMessage: string

    constructor(status: number, serverMessage: string) {
        const detail = serverMessage.trim().slice(0, 300)
        super(
            `the instance refused to start a relayed pipeline (${status}${detail ? ` ${detail}` : ''}); ` +
                'relay needs an instance without a fixed pop, with a compute-API login and a pipeline-api-url',
        )
        this.name = 'RelayRefusedError'
        this.status = status
        this.serverMessage = serverMessage
    }
}
