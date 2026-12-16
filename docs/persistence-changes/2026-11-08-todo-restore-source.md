---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-08-todo-restore-source

English | [中文](2026-11-08-todo-restore-source.zh.md)

## Summary

Adds the todo-restore message source for the todo list that tool-todo re-enters after compaction hides it.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-08-todo-restore-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "2a86e2cbb8f65a4e712087bc9bf529d98b4bbb3c5c76be4f74432e3ca53101a4"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "c2c0b0363b8728208bb487f9f191588cf35025fb4240cd1a805f3bc50b15aa45"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "372e7aebe854b782f3a69317ff7586ebae7a4a3b5c8da322eebf3358341b062e"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "38b70dcdb8f716d629e19e70d2bea5b24939c4a022a918093ef187b5065c9d60"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. The kind is qualified as attribution: readers preserve the message content and metadata without tool-todo, and only its own projection inspects the kind. The Session format remains unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/todo/tool-todo: 5 files and 40 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
