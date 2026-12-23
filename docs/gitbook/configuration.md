---
description: Credentials and session options
icon: gear
---

# Configuration

Set `EYEPOP_API_KEY` in your server environment. API keys are secrets — keep them out of browser bundles, mobile app bundles, and public repositories.

```shell
export EYEPOP_API_KEY=eyp_...
```

The SDK reads it automatically. You can also pass credentials explicitly at the **top level** of the endpoint options:

```typescript
const endpoint = await EyePop.workerEndpoint({
    apiKey: process.env.EYEPOP_API_KEY,
}).connect()
```

`apiKey`, `accessToken`, `session`, and `oAuth2` are all accepted this way.

{% hint style="warning" %}
The nested `auth` option is deprecated. Pass the credential at the top level in new code.
{% endhint %}

### Login tokens

`accessToken` and `oAuth2` hold a login token, as from your dashboard.eyepop.ai account. The SDK exchanges it at the compute API (`POST /v1/auth/authenticate`) for a token that carries your account, sends that token, and exchanges again when it expires or a request or a pipeline mode socket is answered 401, retrying once. Name the account with `accountId` when your login has more than one. A token that already carries an account (the `https://ident.eyepop.ai/account-uuid` claim, read without checking the signature) is used as it is, with no exchange, and so is a token the compute API refuses with "API key or user login required". Any other refusal is raised, including an expired or invalid login (`AUTH_001`, "Authentication failed"), `AUTHZ_001` for an account you may not use, and a server error.

In pipeline mode a `session` that names no worker session (no `popId`, `baseUrl` or `pipelineId`) holds a login token too, as the dashboard passes it, and is exchanged the same way. Its `validUntil` is the login's: once it has passed, the endpoint raises "temporary access token expired" rather than exchanging it. A session handed over from a pipeline mode endpoint names its `baseUrl` and is used as is.

### Pipeline mode, transient and persistent sessions

By default the endpoint runs in **pipeline mode**: it opens a socket to the pipeline API and sets your `pop` there, and no worker session is created. Point it at a local pipeline API with `EYEPOP_ENV=local`. This is the flow every example here uses, and the right default for building and testing.

{% hint style="warning" %}
The worker session flow is deprecated: transient and persistent sessions, `isPipelineMode: false`, `sessionUuid` and the options that go with them. Use pipeline mode.
{% endhint %}

With `isPipelineMode: false` (or `EYEPOP_PIPELINE_MODE=false`) and no session UUID, the SDK works with a worker session instead. With a `pop` it creates a new **transient** session each time it connects, and deletes the pipeline it created on disconnect; it does not delete the session itself. With no `pop`, it reuses your first live non-persistent session if you have one, and creates a new session otherwise.

### Account

Work runs and is billed under one account. When your credential belongs to more than one account, name the account with `EYEPOP_ACCOUNT_UUID` or the `accountId` option — the same option the data endpoint takes. In pipeline mode `accountId` is sent with the exchange of the credential, an API key or a login token (`accessToken`, `oAuth2`, or a login `session`), and with the `/v1/configs` request when the compute API names the pipeline API (no `EYEPOP_ENV` or `pipelineApiUrl`). Without it, a credential with several accounts gets a token that names none, and the pipeline API refuses what needs one, such as `mediaCacheSeconds`. With `isPipelineMode: false` it sends it as `account_uuid` when it creates a worker session, and reuses only a live session of that account; without it, the compute API refuses to create a session it cannot attribute, with `VAL_001: account_uuid is required`.

```typescript
const endpoint = await EyePop.workerEndpoint({
    accountId: '<your-account-uuid>',
}).connect()
```

Pipeline mode is the default; it runs no worker session. To run against a persistent Deployment (a deprecated flow), turn it off (`isPipelineMode: false` or `EYEPOP_PIPELINE_MODE=false`) and set `EYEPOP_SESSION_UUID` or pass `sessionUuid`. The Pop normally comes from the Deployment, so you do not pass one:

```typescript
const endpoint = await EyePop.workerEndpoint({
    sessionUuid: '<your-session-uuid>',
    isPipelineMode: false,
}).connect()
```

### Browser and mobile clients

Never ship an API key in client code. Connect on a trusted backend, call `endpoint.session()`, and pass only the session JSON to the client, which connects with `session`. A session from a pipeline mode endpoint makes the client run in pipeline mode too.

### Local mode

An [on-premise instance](https://docs.eyepop.ai/developer-documentation/cli/on-premise) serves the EyePop runtime on your own machine. **Local mode** points the SDK at `http://127.0.0.1:8080` instead of the cloud and needs no account credentials — the instance is already registered to your account, and reaching the loopback port is what authorizes the client. An `EYEPOP_API_KEY` in the environment is still sent if it is set; unset it to connect anonymously.

Whether you pass a `pop` depends on how the instance was set up; `eyepop instance status` shows it.

**Without a boot Pop**, set up with `eyepop instance init` and neither `--pop` nor `--ability` (EyePop CLI 0.33.0 or later): pass your Pop, as you would in the cloud. The endpoint runs it on a pipeline of its own and stops it when it disconnects. Endpoints with different Pops run side by side:

```typescript
import { EyePop, PopComponentType } from '@eyepop.ai/eyepop'

const endpoint = await EyePop.workerEndpoint({
    isLocalMode: true,
    pop: { components: [{ type: PopComponentType.INFERENCE, ability: 'eyepop.person:latest' }] },
}).connect()
```

The first endpoint with a new model waits while the instance downloads it.

**With a boot Pop**, chosen with `eyepop instance init --pop` or `--ability` and changed with `eyepop instance set`: every endpoint shares that Pop, so do not pass one:

```typescript
import { EyePop } from '@eyepop.ai/eyepop'

const endpoint = await EyePop.workerEndpoint({
    isLocalMode: true,
}).connect()
```

`EYEPOP_LOCAL_MODE=true` in the environment selects it without the option. An instance serves worker sessions, not a pipeline API, so local mode turns pipeline mode off unless you ask for it. It always uses port `8080`, so leave the instance on its default port when Node clients connect to it. To reach a local pipeline API instead, on `http://127.0.0.1:9002` or `EYEPOP_URL` when set, pass `isPipelineMode: true` (or `EYEPOP_PIPELINE_MODE=true`), a `pipelineApiUrl`, or `EYEPOP_ENV=local`. Without local mode, `EYEPOP_ENV=local` picks `http://127.0.0.1:9002` too.

With a boot Pop, the endpoint runs on the instance's own pipeline and leaves it running when it disconnects. Either way, disconnect in a `finally`, and reuse one connected endpoint for many images rather than connecting for each.

### Next steps

* [Running Inference](inference.md) — submit files, streams, and URLs
* [Composable Pops](composable-pops.md) — chain models into a pipeline
* [On-Premise Instances](https://docs.eyepop.ai/developer-documentation/cli/on-premise) — set up an instance with the CLI to run local mode against
