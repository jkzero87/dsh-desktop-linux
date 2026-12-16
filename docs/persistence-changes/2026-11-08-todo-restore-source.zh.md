---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-08-todo-restore-source

[English](2026-11-08-todo-restore-source.md) | 中文

## 概述

新增 todo-restore 消息来源，用于 tool-todo 在压缩隐藏待办列表后重新注入该列表。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有记录仍然有效。该类型被声明为归属信息：读取方无需 tool-todo 也会保留消息内容和元数据，只有它自己的投影会检查该类型。Session 格式不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/todo/tool-todo：5 个文件、40 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
