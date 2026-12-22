---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-project-history-source

English | [中文](2026-12-12-project-history-source.zh.md)

## Summary

Adds the project-history source to logged model context, on top of the fork's record of the same roots.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-project-history-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-01-wasdengine-sources"
    after: "8455c6a52bb1e1304b5a706c69d42ab94c4d6659cafd3cb69f720abe13ad737f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-01-wasdengine-sources"
    after: "2903646f84ec14583cf22909252e508c8e4b042da05ba66c1d0f1145c29a6271"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-01-wasdengine-sources"
    after: "4cd6019f89baf7b9cfccf2d789ff018b5f1582e6e71e3ce967c42fc54c96f073"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-01-wasdengine-sources"
    after: "f3a2f550c5fe14ba401f0707388650b680abec21e495f28fee6507975c9347d9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing messages and records are unchanged. After the user restores a game project's version or some of its files, undoes a turn, or a version from another computer replaces or combines with the files, the project-history plugin injects a note into the next request of each live top-level agent whose folder is in the project, as an ordinary user message whose source is the new project-history kind in the notice form, with a one-line summary; the first conversation in a game downloaded from the account gets a hand-off note the same way. Readers without the plugin preserve the source kind and its JSON metadata, present the message as a notice row or as opaque context, and derive the recorded text as ordinary model context. Only the producer writes the source; it grants no authority and does not change replay interpretation.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/gamedev/project-history: 11 files, 83 tests passed, including tests/loader-composition.spec.ts, which boots the plugin through the Loader with the real Agent loop and checks that the logged undo note and hand-off note, each with the project-history notice source, reach the next request, and tests/notes.spec.ts, which checks both notes' text and source.

<a id="dev-note"></a>
## Dev Note

None.
