// 占位测试（N01-03-test-harness-bootstrap）：验证 Vitest 能在本包内发现并执行测试。
// 本包当前无业务逻辑可测；真实测试由后续节点在其自身节点文档的 Acceptance Criteria 中补充。
import { describe, expect, it } from "vitest";

describe("@motion/capability-runtime test harness placeholder", () => {
  it("runs a minimal assertion", () => {
    expect(true).toBe(true);
  });
});
