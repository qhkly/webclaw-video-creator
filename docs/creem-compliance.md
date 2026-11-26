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
