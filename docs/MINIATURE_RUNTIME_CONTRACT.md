# Miniature runtime frame contract

Status: pure-codec implementation candidate; independent Astra review is required before
Task3 acceptance. This contract adds no endpoint, scheduler, database producer, store or
scene adapter. Server admission and physical qualification remain separate obligations.

## Wire boundary and authority

SceneFrameV1 is a strict object with exactly six required members:

| Member | Contract |
| --- | --- |
| `schema_version` | Integer literal `1` |
| `world` | Existing operational schema3 `FactoryWorld` |
| `layout` | Existing spatial factory-world-v2 in meters, Y-up, +X forward |
| `authorizations` | Existing `MotionEnvelope` records |
| `asset_bindings` | Scene provenance selections containing unchanged motion bindings |
| `qualification` | Required mode and explicit blocked records |

`world.run` alone owns run ID, bundle ID/hash, revision and confirmed simulation time
(`elapsed_ms`). There is no independent frame clock. The snapshot used by motion is
this world with **only** `kpis` removed; the layout becomes `MotionContext.world`.
Consumers must not join independent `/world` responses into a frame.

The new wire boundary requires every serialized world collection, every run member,
every material dimension member (nullable members must be present), and every KPI
member. It does not change old Python constructor defaults or old schema2/schema3
readers. Sparse EventContext and omitted event payload retain their existing defaults
and canonical UTC normalization. Optional spatial sections retain the existing layout
reader's semantics.

Frame and operational-world integer tokens reject decimal/exponent spellings, unsafe
numbers, booleans and strings. This includes world schema version and all KPI integers.
Spatial layout keeps its existing mathematical-integer and floating-coordinate rules:
an integral decimal layout capacity is still accepted. The new frame's three closed ID/hash patterns use strict end-of-input anchors. Old
schemas retain their original patterns, scopes, evaluator behavior and scalar defaults.

## Asset selections and qualification

A scene asset row requires `entity_id`, `variant_id`, `placement_id`, `source_hash`,
`bundle_id`, `bundle_hash` and nested `binding: AssetBinding`. IDs are nonempty and
hashes are lowercase 64-hex. Entity must equal binding owner; entity and placement
selections are unique. Every selection's bundle identity matches the run. The old bare
motion AssetBinding is unchanged. Independent executions may share one owner/binding;
authorization execution IDs must be unique.

The codec checks structure and cross references, not byte authenticity. An attacker can
supply matching JSON hashes. Task17 must verify actual admitted DB-pinned manifest and
artifact bytes and match source, variant and placement to that admitted selection.
Static inventory and unqualified assets belong in layout plus explicit blocked records;
they must never be stripped or relabelled into qualified motion bindings.

Qualification mode is exactly `canonical` or `pre_admission`. Each strict blocked row
requires `owner_id`, nullable but present `execution_id`, and one code:
`asset_unqualified`, `motion_unqualified`, `projection_unavailable`. Identical duplicate
rows reject. Owners resolve in layout; execution-specific blocks resolve to that owner's
actual process/job. An authorization and applicable block cannot cover the same work.

Canonical requires an empty blocked list. Pure pre-admission parsing requires profile
`v3_contract_test`. Neither mode authenticates server admission or capability ownership.
Task17 must require its owned dependency-injection scene-proof capability; query
parameters and a JSON mode string cannot grant it. Ordinary fixtures without that
capability remain unavailable at the endpoint.

## Required motion coverage

Define `started(row)` as non-null `start_ms <= world.run.elapsed_ms`. The physical owner
is process equipment or transport fleet/equipment; `blocked_resource_id` is not an owner.
Coverage is independent of `run.playing`, and has **no end-time cutoff**: only an
actual authoritative transition can complete work.

| Execution state | Required authority |
| --- | --- |
| Process RUNNING | Required, including inconsistent future/incomplete projections |
| Process BLOCKED | Required iff started; null/future start is legitimate business waiting |
| Process QUEUED / COMPLETED | Not inferred as moving work |
| Transport EMPTY_APPROACH / LOADING / MOVING / UNLOADING / RETURNING | Required |
| Transport BLOCKED / STRUCTURAL_BLOCKED | Required iff started |
| Transport ASSIGNED / QUEUED / IDLE / COMPLETED | Not inferred as moving work |
| Ordinary static attachment | Does not itself create a logistics motion phase |

Every required owner/execution needs a valid server authorization or an applicable
explicit pre-admission qualification block. A block may be execution-specific or
owner-wide; one sibling execution's block cannot excuse another. Missing known-owner
projection data can be explicitly `projection_unavailable` in pre-admission. A started
phase with no owner rejects; no fabricated owner, window, material or pose is allowed.
Business BLOCKED/STRUCTURAL_BLOCKED alone is not qualification failure.

A supplied envelope is always validated, even when coverage would not require it.
Existing checks enforce exact stored phase window, current material/version/custody,
owner/socket, registry recipe/policy/functions and contact continuity. Started business
holds require blocked clock and frozen progress. Endpoints remain held until real
completion, including when confirmed time equals or exceeds stored phase end.

## Parsing and rejection order

The parser completes JSON syntax, then selects the first repeated decoded key in
serialized encounter order, then checks integer lexical tokens before the whole-frame
structural barrier. This ordered duplicate rule is frame-only; old readers are unchanged. It then parses actual world/layout semantics,
envelopes/bindings, cross-component identity/qualification/coverage, external layout
references, motion context and each actual evaluator. No partial frame or pose is
returned on failure.

Structural errors use `invalid_contract` with `frame` or `world` reference. Cross-component
errors use `frame_mismatch` and a deterministic reference: `run`, `bundle`, `revision`,
`confirmed_time`, `kpis`, `layout`, `asset`, `authority`, `qualification`. KPI identity and
values are checked against the same snapshot's existing projection rules. After envelope
run/bundle/revision/time checks, its attachment ID must resolve to its material; a wrong
cross edge rejects `frame_mismatch: authority`. Current/released/socket custody details
remain with the existing evaluator.

Raw syntax failures retain `json` with public reference `frame`; decoded duplicates
retain `duplicate` with the decoded key. Frame lexical errors expose
`invalid_contract: frame` while retaining the actual path, such as
`world.run.elapsed_ms`, in the original cause. Syntax, duplicates, lexical checks and
structure keep that ordering.

Existing typed motion causes remain failures, including raw `future_time`, trusted typed
`stale_time`, stale identity checks, contact errors and `bath_unqualified`. Unqualified
bath bindings cannot create a successful static frame: with authorizations the existing
evaluator guard owns ordering; with none, after actual context parsing the first bath
binding fails `bath_unqualified` using its owner ID. Descriptors are never stripped.

Only an actual evaluator's `unknown_function` rejection may have its public diagnostic
reference normalized: first unexpected channel ID in serialized order, otherwise recipe
ID for missing-only channels. The original exception remains the cause. When channel
sets match, or the error arose during binding/context parsing, it is unchanged. This
happens after rejection and cannot preempt custody, anchor or other earlier guards.

## Downstream runtime obligations

The scheduler interface is immutable `before + target_ms` to a validated transition,
events and authorizations. Play and step share one deterministic core, ordered
release/completion, ready, dispatch. Mass, custody, events, time and phase commit
atomically. Client interpolation cannot complete a process.

Task17 owns the actual SQLite read snapshot, cross-connection tick/reset consistency,
DB-pinned byte admission and GET domain/event writes=0 proof. A process-local lock and
these pure fixture tests do not prove those claims. Existing canonical unavailable stays
HTTP503 `canonical_bundle_unavailable`; schema2 scene reads are HTTP409
`scene_schema_unsupported`; invalid/unavailable projection is HTTP503
`scene_frame_unavailable` retaining its cause. Later clients freeze the last complete
confirmed frame on error, refresh after command receipts and reject retired/reordered
responses; they must not fall back automatically to `/world` or merge partial responses.

## Inspectable evidence and limits

The shared corpus `shared/fixtures/scene-frame-v1-cases.json` contains exact serialized
inputs consumed by both actual parsers, including byte-encoded UTF8/BOM cases. Its active
happy frames carry real existing motion fixture authorizations. Explicit idle and
pre-start blocked cases distinguish static work from missing active authority. Source
IDs are synthetic contract fixtures and their binding-content hashes are not admission.
Tests compare normalized full roundtrips, public errors and retained causes. The
TypeScript cross-language run writes its actual parity artifact inside managed evidence.

The initial 87-case attempt exposed unrelated malformed fixture preconditions: no-owner
jobs still referenced a moving vehicle, and isolated bath layouts omitted other
materials' static custody slots. Repairs preserve intended assertions and existing
physical guards; both world/layout parsers separately validate those preconditions.
The original failure and input hash remain in managed evidence.

The whole-project regression attempt was stopped by storage monitoring when pytest
created automatic `current` convenience symlinks. Exactly two owned links were manually
unlinked after metadata/target hashes were retained; target SQLite files, failed logs and
markers were preserved. The policy was not changed. Existing bath byte-backing tests
also expose an unchanged cross-realm TypeError diagnostic issue; visual-matrix baseline
failures are outside this codec batch. These are recorded limits, not passing tests.
