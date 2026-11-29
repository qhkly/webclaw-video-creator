# Creem Gen AI review gate

Status: NOT ready for live Creem payments. Do not claim moderation is active until a production generation traverses the real API. The account-service moderation adapter is tested locally; the generation path is not yet wired to it.

Official references:
- https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-requirements
- https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-technical-integration-guide
- https://docs.creem.io/features/moderation

## Integration acceptance gates

1. Audit every image/video generation and edit path, including agent tools, fixed prompts and re-runs. The current `video_image_generate` handler in `mcp/tools.mjs` invokes the user's own OAuth image provider; the agent's external CLI workflows must also be reviewed. Local deterministic timeline rendering should be distinguished from generative model calls, not silently treated as exempt.
2. Use authenticated account-service requests and server-side store-specific Creem credentials; never put merchant keys into the desktop app, tool environment, URL, or source. Add per-user and global request ceilings, and redact prompt text from logs. Disclose prompt transfer to Creem in the privacy policy and user-facing notice before enabling it.
3. Screen each real prompt before generation. Fail closed on deny, flag, missing IDs, invalid responses, network errors and timeouts. Confirm no alternate generation path bypasses the gate.
4. Ask Creem to confirm treatment of the current BYOK model: free AI generation is the same for Free and Pro; Pro sells resolution, watermark removal and commercial-use rights, not bundled model generation. The published requirements still mandate credits for Gen AI products. Do not assume exemption or change paid entitlements/limits without a reviewed design. If credits are required, link Creem customer IDs to Auth user IDs, use the generation wallet, attach moderation IDs to idempotent debits and reverse failed generations. Purchased grants must not be duplicated by our webhooks. Verify refund and cancellation semantics.
5. Verify in sandbox and production (store-specific credentials), run end-to-end allow/block/outage/retry/refund tests, capture genuine screenshots from clean sample projects, and deploy a new signed release. Do not request review until live proof exists. Personal identity verification and required merchant attestations remain separate from engineering completion.

## 2026-11-27 implementation checkpoint — NOT approved for review / live sales

Implemented in local worktree:
- Creem customer linkage using verified Auth subject and email; generation wallet, balance, moderation, debit, and reversal API adapter.
- Authenticated account-service routes and a per-user Durable Object journal: one active operation, server-selected cost and generation ID, replay prevention, rate limiting, pending debit/reversal reconciliation.
- OAuth image provider calls through the new local generation guard; failure closes the path before any model request. The app has a bilingual opt-in notice and wallet status.
- Store companion worktree binds Video Creator checkout to the same customer ID, disallows default-store credential fallback, and disables live Creem checkout unless VIDEO_CREATOR_CREEM_LIVE_READY=1.
- Updated bilingual terms and privacy disclosures (not deployed).

Official source of truth: https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-requirements and https://docs.creem.io/merchant-of-record/account-reviews/gen-ai-technical-integration-guide.

Release gates still OPEN:
1. Obtain dedicated sandbox and production credentials via the user's approved secure setup, never chat or source. A compliance agreement dialog currently blocks access to sandbox configuration. Do not bypass or attest before actual compliance.
2. Set approved per-image and per-video cost, signup grant, and monthly/yearly generation credit amounts, with clear plan descriptions. Configure the AI generation credits product delivery on both environments; Creem grants purchases automatically. No manual duplicate grants. Test grant/renewal/refund/cancel with matching Auth identity. Decide CNY checkout treatment separately.
3. Deploy isolated sandbox account-service config with CREEM_GENERATION_MODE=test, CREEM_GENERATION_API_KEY (secret), CREEM_IMAGE_CREDIT_COST, CREEM_VIDEO_CREDIT_COST, and explicit rate/cost limits; prove real sandbox API response formats and wallet linkage. Current production service must stay unchanged until this passes. Configure live secrets and mode only after real end-to-end tests. Test approved/denied/flagged/outage/insufficient balance/concurrent/reversal/reconciliation paths. Mock tests are not sandbox proof.
4. Audit deterministic template generation, local editing, preview/export/upscaling, and external CLI generation routes under the full Creem scope. The built-in OAuth image generation and shared final template video renderer are wired; the remaining local editing, preview, asset and external-agent paths require further review. Prevent agent bypass within the product; ask Creem to confirm scope for purely deterministic local editing if needed.
5. Local desktop failure reports are not independent proof of provider failure. Harden abuse limits and reconciliation before enabling live credits; audit crash/timeout edge cases and define retention/cleanup and operator reconciliation. Do not expose generic refund endpoints.
6. Confirm whether the registered video.qhkly.com storefront may use store.qhkly.com checkout; if not, provide actual registered-domain checkout backed by the shared Store. Never rely on a referral header or misleading redirect to claim compliance.
7. Publish signed app and truthful bilingual website, verify checkout and customer-visible credit amounts. Only enable live sale after all checks, and request review/re-review only when requirements are actually met. Creem merchant attestation stays with the user.

### Sandbox smoke (operator only)
Use a dedicated, already-funded test customer (fund through test checkout), no concurrent wallet activity, and inject the test key securely into the process environment. Set `CREEM_GENERATION_MODE=test`, `CREEM_GENERATION_API_KEY` (a `creem_test_` secret), `CREEM_SMOKE_USER_ID` (the Auth subject) and `CREEM_SMOKE_USER_EMAIL` (dedicated test address), then run `node scripts/creem-sandbox-smoke.mjs --execute`. It screens a harmless prompt, debits exactly one test credit, checks the original transaction, reverses it and checks the restored balance. A timeout is not a pass; the operator must reconcile the reported generation ID before retrying. Live keys and missing explicit execution are rejected before API access. This checks real Creem API compatibility, not desktop generation or payment/renewal itself; those remain separate release gates.

### Isolated sandbox Worker deployment
The sandbox config generator (`account-service/sandbox-config.mjs`) writes a distinct Worker, Durable Object namespace (owned by that Worker), KV binding and test hostname. It refuses the production KV ID, requires explicit test cost/rate settings, and sets a sandbox-only guard that rejects live Creem mode. The generated file contains no merchant or Store credentials and is ignored by Git. Run from `account-service/` after provisioning an independent KV namespace and approving the test cost and rate:

```sh
node sandbox-config.mjs > wrangler.sandbox.generated.json
npx wrangler deploy --dry-run --config wrangler.sandbox.generated.json
```

Set `VIDEO_CREATOR_SANDBOX_KV_ID`, `CREEM_IMAGE_CREDIT_COST`, `CREEM_VIDEO_CREDIT_COST`, and `CREEM_GENERATION_HOURLY_LIMIT` in the operator environment first. Use only a dedicated test merchant key and test identities, and configure secrets securely for the sandbox Worker, not the production Worker. The sandbox still reads Auth and Store membership using the existing read-only account-service contract; do not use real customers for test activity. After dry-run and secret/config review, an authorized operator may deploy with that explicit sandbox config. The test hostname is already allowed by the desktop generation guard. No production deployment or payment enablement is implied.

### Scope audit and open merchant questions
Creem includes fixed templates, reruns, upload-only edits and upscaling in its AI generation scope. The built-in OAuth image request and final Remotion template renderer are gated; FFmpeg cutting/export, preview playback and deterministic local transforms are distinct paths and have not been represented as fully compliant. Obtain written clarification for purely deterministic, local rendering/editing that invokes no AI model, and for the separate registered product website and shared checkout domain. Do not introduce a new charge for ordinary local editing or claim an exemption without this clarification. The merchant agreement remains blocked until actual requirements are satisfied.


### Template video render enforcement (implemented locally)
The shared `scripts/render.mjs` entrypoint used by the desktop and the MCP director now gates every final template render (including repeated runs and media-only templates) with the same authenticated moderation-and-credit transaction as image generation. The prompt is assembled from the actual scene snapshot, visible template text, narration and captions; local asset paths and binary media are not sent. Unsupported templates, malformed text, and over-limit prompts fail closed. The Worker independently selects the image or video cost and stores the kind in its audit journal. Both costs must be explicitly configured; no production quantity is selected here. The updated desktop consent (version 2) must be granted again before broader scene text sharing, and both prices are shown in Account settings.

Ordinary FFmpeg cuts and preview playback remain distinct, not newly charged; whether non-generative local editing is excluded by Creem must still be confirmed. Text screening cannot certify the content of imported visual assets or independently verify model output; additional safeguards and review are required. External agent capabilities, untrusted client completion/refund claims, live merchant configuration, registered-domain checkout and a real sandbox-to-production verification are still open. This is not a merchant compliance attestation.


### Director isolation and live refund safeguards
Codex CLI directing is temporarily blocked before spawning and is marked unavailable in the desktop selector. Do not treat its read-only filesystem sandbox as a generation-tool allowlist. Claude Code's restricted MCP route and ChatGPT's external session still require end-to-end scope validation. Codex OAuth image generation remains separate and uses the existing moderated path.

The live Worker refuses to activate unless CREEM_GENERATION_LIVE_READY=1, in addition to the live API key and explicit costs. Keep it unset before approval. Sandbox retains automatic exact-transaction reversal; a live client-reported failure after a permit has been issued is recorded as failure_review_required, with the original transaction and a generation reference. A customer must be able to submit that reference to support and receive a verified reversal when generation actually failed. The live operator reconciliation workflow and its SLA still need implementation/validation before enabling live mode; this is a safeguard, not a completed refund service. Never claim a refund merely from a desktop message. Ambiguous debits before a permit retain the existing reconciliation logic.

The bilingual website now distinguishes license rights, provider usage, and generation credits; no free unlimited generation claim is intended. The new site and desktop changes remain unshipped pending complete acceptance.

### Operator reconciliation and payment acceptance
The operator endpoint is disabled unless a separate high-entropy GENERATION_REVIEW_SECRET is configured as a Worker secret. Use an independent secret for each environment; never ship it in desktop resources, Git, or Store checkout. Configure it securely outside the repository. The operator must verify the actual failed provider/render evidence and customer support ticket before approving; the tool cannot independently authenticate that evidence. Do not use it to reverse successful generations or unrelated charges.

Read-only inspection:
```sh
node scripts/generation-review.mjs test inspect AUTH_USER_ID GENERATION_ID
```
After validating evidence and recording the support ticket:
```sh
node scripts/generation-review.mjs test approve_refund AUTH_USER_ID GENERATION_ID TICKET_ID --verified-failure
```
The exact original debit is looked up and checked against its audit record before reversal. Approval is persisted before calling Creem. A failed or ambiguous reversal remains pending and can be retried with the same ticket. Completed generation records are ineligible. The operator workflow still requires staffed support, a published refund SLA, and real environment validation; the secret is not provisioned by this commit.

Payment acceptance evidence (per environment, not mock tests):
- Confirm both subscription product IDs, actual prices, billing periods and moderated credit delivery features. Choose the amount granted and carry-over policy before accepting sales.
- Buy using a dedicated sandbox identity; verify Creem automatically credits the same wallet bound to the Auth user. Confirm no webhook duplicates the grant.
- Verify every image/video spend has a unique reference and a moderation ID, rejected requests do not spend, and a real failed generation restores the original balance. Verify renewal and cancellation/refund behavior separately.
- Keep live activation disabled until production moderation and the payment chain have been verified with approved credentials and the website/release accurately reflect the service.
- A future hosted video-model adapter must call the same authorization and settlement workflow; enforce the provider's safety settings, inspect outputs, and set a price that covers model cost before making it available. Do not advertise or sell it before implementation.

### Actual sandbox environment (2026-11-29)
Cloudflare sandbox Worker `webclaw-video-creator-account-sandbox` was deployed from commit `100e8e7` with an independent KV namespace `VIDEO_CREATOR_SANDBOX_SESSIONS` (ID `c2804dcb84d042a6a5b852d41e07a882`) and its own Durable Object journal. Custom domain: `https://video-api-test.qhkly.com`. Deployed version: `f6edb36e-5449-4c65-8e1c-88ea2a654c74`. Production worker and KV were not modified. Test costs are explicitly 1 credit/image, 2 credits/template video, maximum 3 attempts/hour; these are sandbox values only.

Actual Creem sandbox product IDs (do not use in live):
- Monthly USD 5.99: `prod_3MTYTNGzFaYE6jzzwVNPuG`, 100 test credits per monthly period.
- Yearly USD 49.00: `prod_3cC3IxGOrRiThIk7b3xJU`, 1200 test credits per annual period.
- Both use unit label credits, period reset enabled and require moderation IDs. The dedicated test API key and test webhook were created in Creem; their secrets still require secure provisioning.
- The Store sandbox-only checkout implementation is commit `42a98b2`; it permits explicitly configured test product IDs for allowlisted accounts without opening live checkout. It has not been deployed at this observation.

Observed live health: production `/healthz` returned HTTP 200 with no missing configuration. After publishing the test custom domain, local DNS caching temporarily prevented ordinary curl; using a currently resolved A record with hostname-preserving TLS, sandbox `/healthz` returned HTTP 503 (missing Store credential), and unauthenticated `POST /v1/generation/begin` returned HTTP 503 service_misconfigured. This is infrastructure evidence, not a successful paid or funded-wallet test.

Secure provisioning steps: configure the test Creem API key in the sandbox Worker as CREEM_GENERATION_API_KEY and a product-scoped read-only Store client credential in STORE_CLIENT_SECRET (match STORE_CLIENT_ID); configure a separate GENERATION_REVIEW_SECRET for operator review. Never copy secrets into Git, command arguments, logs or chat. In Store, use the dedicated WEBCLAW_VIDEO_CREATOR test API key and test webhook secret, and configure the above test product refs after the sandbox-only Store change is published. Use a dedicated, allowlisted test identity; Store sandbox orders can grant real software entitlements to that identity, so never use a normal customer's account. Verify purchase, wallet credit grant, debit, deny, failed generation reversal, renewal/cancellation and actual webhook processing before enabling any live sales. The live grant quantity, registered checkout domain and remaining safety controls are still unverified.
