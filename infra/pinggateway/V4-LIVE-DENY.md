# V4 — Live policy deny demo: exact console steps

The money-shot demo: authorization changes at the policy layer and the
gateway enforces it within seconds — no restarts, no client changes.

## Where to click (AM native console, AIC)

The AM native console (not the AIC admin UI): from the AIC admin console,
open the realm's **native console**, then:

```
Realms > alpha > Authorization > Policy Sets > bxhealth-mcp > read-tools-allow
```

Menu path in the older/standalone AM console naming:
`REALMS > alpha > AUTHORIZATION > POLICY SETS > bxhealth-mcp`
then click the policy named **`read-tools-allow`**.

(The same objects are also visible under `Applications > OAuth 2.0` in the
AIC admin UI's authorization section, but the native console is where
policy editing is unambiguous.)

## The exact setting to flip

On the `read-tools-allow` policy, there is **no "Deny" toggle** — a policy
is Permit-shaped; denial is achieved by one of:

**Option 1 — Deactivate the policy (recommended for the demo).** On the
policy's main/configure page, set **Active** from the toggle/checkbox to
**inactive** (AM shows an "Active"/"Inactive" toggle at the top of the
policy editor, or a Status dropdown). Save.

Effect: no applicable policy permits `tools/call` on `tool/fhir_*` →
deny-by-absence → the gateway 403s the call. Cleanest demo semantics: the
PERMIT simply disappears.

**Option 2 — Change the decision.** Edit the policy's rule: the decision
dropdown on the rule (Permit) → **Deny**. With the set's
`DenyOverride` inheritance this also yields DENY. Slightly less clean
conceptually (you are flipping a rule, not removing the grant), but the
visible effect is identical.

Do NOT delete the policy — restore is a toggle back.

## Timing expectation

- AM propagates policy changes to the PEP either via the notification
  WebSocket (fast, ~instant) or cache expiry. IG's decision cache TTL
  applies if a CachePolicyDecisionFilter is in the route — **our route
  has none**, so expect the change within **~10 seconds** (Headless
  measured ~10 s replica propagation for policy edits).
- If nothing changes after 60 s: check the IG debug log
  (`Policy decision: ... allowed=false` should appear at the next call)
  and the AM access log for the evaluation. Then suspect the notification
  channel, not the policy.

## The demo sequence

1. **Baseline**: `docker logs bxhealth-fhir-mcp-ig-1 -f` running; ask
   Claude (gateway registration) a question →
   `Policy decision: resource=tool/fhir_search_resources, allowed=true`.
2. **Flip**: console → `read-tools-allow` → set Inactive (option 1) → Save.
   Record the time.
3. **Ask the same question again** → fails at the gateway
   (`allowed=false`, HTTP 403 empty body; the MCP server is never
   reached). The client shows a tool error; the answer changes from data
   to denial.
4. **Restore**: set the policy back Active → Save. Ask again → permitted.
5. Evidence: the paired `allowed=true / allowed=false / allowed=true`
   decision lines bracketing the flip timestamps, from the IG debug log.

## Client-side caching gotcha (observed 2026-12-30)

After the flip, Claude kept "answering questions" — from **conversation
memory**, not new tool calls. The IG log showed zero policy decisions
after the flip; direct AM evaluation confirmed the DENY was live. Policy
enforcement operates on *tool calls*; a chatbot that already fetched data
in-session will reuse it. For a clean V4: ask for data NOT yet fetched in
that conversation, or start a fresh conversation, so the answer genuinely
requires a tool call. (This is itself a nice zero-trust talking point:
enforcement is at the call boundary, and agent caching is why.)

## Restore checklist

After the flip, Claude kept "answering questions" — from **conversation
memory**, not new tool calls. The IG log showed zero policy decisions
after the flip; direct AM evaluation confirmed the DENY was live. Policy
enforcement operates on *tool calls*; a chatbot that already fetched data
in-session will reuse it. For a clean V4: ask for data NOT yet fetched in
that conversation, or start a fresh conversation, so the answer genuinely
requires a tool call. (This is itself a nice zero-trust talking point:
enforcement is at the call boundary, and agent caching is why.)

- Policy `read-tools-allow` back to **Active** (verify: ask again,
  expect `allowed=true`).
- No other object touched.
- Note: the deny window is auditable after the fact in the IG debug log
  and (for AM-side decisions) in the AM access log — useful for the
  "authorization is auditable" beat of the demo.

## Console-path cheat sheet (alpha realm objects used by this demo)

| Object | Console path | Live state |
| --- | --- | --- |
| Policy set `bxhealth-mcp` | REALMS > alpha > Authorization > Policy Sets > bxhealth-mcp | `DenyOverride`; subjects include `JwtClaim` |
| Policy `read-tools-allow` | ... > Policy Sets > bxhealth-mcp > Policies > read-tools-allow | Active; permits `tools/call` on `tool/*` + `tools` (10 read tools) |
| Policy `list-tools-allow` | same list | Active; permits `tools/list` |
| Resource type `bxhealth-mcp-tools` | REALMS > alpha > Authorization > Resource Types | actions `tools/call`, `tools/list`; patterns `tool/*`, `tools` |
| IG agent `bxhealth-mcp-ig` | REALMS > alpha > Agents > Identity Gateway | evaluation-only REST rights |

Live state verified 2026-12-30 by direct evaluation (agent token,
tenant cookie header): `tool/fhir_search_resources` →
`"tools/call": true`.
