/**
 * A source's outputs: where its results go beside the caller's own stream (eyepop-instance ADR-0035, outputs belong
 * to the source; spec 027). The wire shape is camelCase and the same on the pipeline API's `setSource` and on an
 * instance's session routes.
 */

/** The events a source's predictions are taken as, each decided from the prediction alone. */
export type PredictionEventName = 'prediction.made' | 'prediction.tracked' | 'prediction.selected'

/** The events a source output can take: the prediction events and the source's start and end. */
export type SourceOutputEventName = PredictionEventName | 'stream.status_changed'

/** The prediction events, in the server's order. */
export const PREDICTION_EVENTS: readonly PredictionEventName[] = Object.freeze(['prediction.made', 'prediction.tracked', 'prediction.selected'] as const)

/** The events the cloud (the pipeline API, and a relayed pipeline) delivers. */
export const CLOUD_OUTPUT_EVENTS: readonly SourceOutputEventName[] = Object.freeze([...PREDICTION_EVENTS, 'stream.status_changed'] as SourceOutputEventName[])

/** How much of an event an output sends: the whole envelope (the default), the envelope only, or the content only. */
export type SourceOutputFormat = 'full' | 'envelopeOnly' | 'contentOnly'

/** Send up to `maxEvents` events (1 to 1000) in one request, once that many are queued or `maxDelay` after the first. */
export interface SourceOutputBatch {
    maxEvents: number
    /** A Go duration such as `500ms` or `2s`, at most `60s`; the server's default is `1s`. */
    maxDelay?: string | undefined
}

/**
 * The retry policy, Go durations each: backoff from `initialBackoff` (default `1s`) to `maxBackoff` (default `60s`),
 * given up `giveUpAfter` (default `10m`, at most `1h`) after the first attempt.
 */
export interface SourceOutputRetry {
    initialBackoff?: string | undefined
    maxBackoff?: string | undefined
    giveUpAfter?: string | undefined
}

/** What every output has, whatever its type. */
interface SourceOutputCommon {
    /** Unique among the source's outputs; names the output in warnings and metrics. */
    name: string
    /**
     * The events it takes. Without them it gets `prediction.made` and `stream.status_changed`. `prediction.made`
     * already holds every tracked prediction, so naming it with `prediction.tracked` is refused.
     */
    events?: SourceOutputEventName[] | undefined
    format?: SourceOutputFormat | undefined
    /** The events it queues, 0 to 100000 (default 1000); the oldest is dropped when it is full. */
    queue?: number | undefined
    /** Webhook and stdout outputs only. */
    batch?: SourceOutputBatch | undefined
    retry?: SourceOutputRetry | undefined
}

/** An http(s) endpoint that gets each event as a POST, or with `batch` a JSON array. */
export interface WebhookOutput extends SourceOutputCommon {
    type: 'webhook'
    webhook: {
        url: string
        /** A Go duration, the request's timeout. */
        timeout?: string | undefined
        /** Sent with every request, for instance an `Authorization`; never echoed or logged by the server. */
        headers?: Record<string, string> | undefined
    }
}

/** An MQTT broker. An instance's session routes only; the cloud refuses it. */
export interface MqttOutput extends SourceOutputCommon {
    type: 'mqtt'
    mqtt: {
        brokerUrl: string
        clientId?: string | undefined
        username?: string | undefined
        password?: string | undefined
        topicPrefix?: string | undefined
        qos?: 0 | 1 | 2 | undefined
        retained?: boolean | undefined
        connectTimeout?: string | undefined
        publishTimeout?: string | undefined
        keepAlive?: string | undefined
        maxReconnectInterval?: string | undefined
        cleanSession?: boolean | undefined
        tls?: { serverName?: string | undefined; insecureSkipVerify?: boolean | undefined } | undefined
    }
}

/** A NATS server. An instance's session routes only; the cloud refuses it. */
export interface NatsOutput extends SourceOutputCommon {
    type: 'nats'
    nats: {
        url: string
        subjectPrefix?: string | undefined
        connectTimeout?: string | undefined
    }
}

/** The instance's own log. Refused unless the instance runs with `outputs-allow-stdout`; the cloud refuses it. */
export interface StdoutOutput extends SourceOutputCommon {
    type: 'stdout'
}

/** Where a source's results go beside the caller's stream. */
export type SourceOutput = WebhookOutput | MqttOutput | NatsOutput | StdoutOutput

/** An output or caller event the server would refuse; `path` names the member, as the server does (`outputs[0].webhook.url`). */
export class SourceOutputError extends Error {
    readonly path: string

    constructor(path: string, message: string) {
        super(`${path} ${message}`)
        this.name = 'SourceOutputError'
        this.path = path
    }
}

/** Under whose rules a source's outputs are checked. */
export interface SourceOutputRules {
    /** The pipeline API, or a relayed pipeline, whose outputs the cloud delivers: webhooks and the four cloud events only. */
    cloud: boolean
    /** Still images, a group or an image upload: their predictions never start a track, so the caller's `events` must take `prediction.made`. */
    still: boolean
}

const OUTPUT_TYPES = ['webhook', 'mqtt', 'nats', 'stdout']
const OUTPUT_FORMATS = ['full', 'envelopeOnly', 'contentOnly', 'envelope_only', 'content_only']
const MAX_QUEUE = 100_000
const MAX_BATCH_EVENTS = 1000

function checkMadeAndTracked(events: readonly string[], at: string): void {
    const made = events.findIndex(event => event.trim() === 'prediction.made')
    const tracked = events.findIndex(event => event.trim() === 'prediction.tracked')
    if (made >= 0 && tracked >= 0) {
        throw new SourceOutputError(`${at}[${Math.max(made, tracked)}]`, 'prediction.made already holds every tracked prediction; name one of prediction.made and prediction.tracked')
    }
}

function checkWebhookUrl(raw: string): string | null {
    let parsed: URL
    try {
        parsed = new URL(raw.trim())
    } catch {
        return 'is not a url'
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return 'must be an http or https url'
    }
    if (parsed.hostname === '') {
        return 'has no host'
    }
    return null
}

/**
 * Throw `SourceOutputError` for a source's `outputs` or caller `events` that the server refuses as written.
 *
 * Only what the server refuses, by the same rules: the caller's events are prediction events, never
 * `prediction.made` with `prediction.tracked`, and take `prediction.made` for still images; an output has a unique
 * name, a known type and format, the members its type needs and limits on `queue` and `batch`; under the cloud's
 * rules an output is a webhook and takes the four cloud events only. What depends on the server's settings (a
 * webhook to a private address, a stdout output) and durations are left to the server.
 */
export function validateSourceOutputs(outputs: readonly SourceOutput[] | undefined, events: readonly string[] | undefined, rules: SourceOutputRules): void {
    if (events !== undefined && events.length > 0) {
        events.forEach((event, i) => {
            if (!(PREDICTION_EVENTS as readonly string[]).includes(event.trim())) {
                throw new SourceOutputError(`events[${i}]`, `"${event}" is not a prediction event; allowed: ${PREDICTION_EVENTS.join(', ')}`)
            }
        })
        checkMadeAndTracked(events, 'events')
        if (rules.still && !events.some(event => event.trim() === 'prediction.made')) {
            throw new SourceOutputError('events', 'must take prediction.made for still images: their predictions never start a track, so nothing else would come back')
        }
    }
    if (outputs === undefined) {
        return
    }
    const names = new Map<string, number>()
    outputs.forEach((output, i) => {
        const at = `outputs[${i}]`
        const name = typeof output.name === 'string' ? output.name.trim() : ''
        if (name === '') {
            throw new SourceOutputError(`${at}.name`, 'is required')
        }
        const first = names.get(name)
        if (first !== undefined) {
            throw new SourceOutputError(`${at}.name`, `"${name}" is also the name of outputs[${first}]`)
        }
        names.set(name, i)
        if (output.format !== undefined && !OUTPUT_FORMATS.includes(output.format)) {
            throw new SourceOutputError(`${at}.format`, `has an unsupported format "${output.format}"`)
        }
        if (output.queue !== undefined && (!Number.isInteger(output.queue) || output.queue < 0 || output.queue > MAX_QUEUE)) {
            throw new SourceOutputError(`${at}.queue`, `must be between 0 and ${MAX_QUEUE}`)
        }
        const type = typeof output.type === 'string' ? output.type.trim().toLowerCase() : ''
        if (rules.cloud && type !== 'webhook') {
            throw new SourceOutputError(`${at}.type`, `"${output.type}" is not allowed here; allowed: webhook`)
        }
        if (!OUTPUT_TYPES.includes(type)) {
            throw new SourceOutputError(`${at}.type`, `has an unsupported output type "${output.type}"`)
        }
        const outputEvents = output.events ?? []
        if (rules.cloud) {
            outputEvents.forEach((event, j) => {
                if (!(CLOUD_OUTPUT_EVENTS as readonly string[]).includes(event.trim())) {
                    throw new SourceOutputError(`${at}.events[${j}]`, `"${event}" is not delivered here; allowed: ${CLOUD_OUTPUT_EVENTS.join(', ')}`)
                }
            })
        }
        checkMadeAndTracked(outputEvents, `${at}.events`)
        if (type === 'webhook') {
            const url = (output as WebhookOutput).webhook?.url
            if (typeof url !== 'string' || url.trim() === '') {
                throw new SourceOutputError(`${at}.webhook.url`, 'is required')
            }
            const problem = checkWebhookUrl(url)
            if (problem !== null) {
                throw new SourceOutputError(`${at}.webhook.url`, problem)
            }
        } else if (type === 'mqtt') {
            const brokerUrl = (output as MqttOutput).mqtt?.brokerUrl
            if (typeof brokerUrl !== 'string' || brokerUrl.trim() === '') {
                throw new SourceOutputError(`${at}.mqtt.brokerUrl`, 'is required')
            }
            const qos = (output as MqttOutput).mqtt.qos
            if (qos !== undefined && ![0, 1, 2].includes(qos as number)) {
                throw new SourceOutputError(`${at}.mqtt.qos`, 'must be 0, 1 or 2')
            }
        } else if (type === 'nats') {
            const url = (output as NatsOutput).nats?.url
            if (typeof url !== 'string' || url.trim() === '') {
                throw new SourceOutputError(`${at}.nats.url`, 'is required')
            }
        }
        if (output.batch !== undefined) {
            if (type !== 'webhook' && type !== 'stdout') {
                throw new SourceOutputError(`${at}.batch`, 'is for webhook and stdout outputs only')
            }
            const maxEvents = output.batch.maxEvents
            if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_BATCH_EVENTS) {
                throw new SourceOutputError(`${at}.batch.maxEvents`, `must be between 1 and ${MAX_BATCH_EVENTS}`)
            }
        }
    })
}

/** The `outputs` and `events` members a source sends; an unset or empty one is left out. */
export function sourceOutputMembers(params: { outputs?: readonly SourceOutput[] | undefined; events?: readonly string[] | undefined }): Record<string, unknown> {
    const members: Record<string, unknown> = {}
    if (params.outputs !== undefined && params.outputs.length > 0) {
        members['outputs'] = params.outputs
    }
    if (params.events !== undefined && params.events.length > 0) {
        members['events'] = params.events
    }
    return members
}

/** Whether a source names outputs or caller events. */
export function hasSourceOutputs(params: { outputs?: readonly SourceOutput[] | undefined; events?: readonly string[] | undefined }): boolean {
    return (params.outputs?.length ?? 0) > 0 || (params.events?.length ?? 0) > 0
}
