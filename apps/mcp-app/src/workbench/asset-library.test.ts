import { describe, expect, it } from "vitest";

import {
  filterAssetLibraryCards,
  renderAssetLibraryPanel,
  type AssetLibraryCardView,
  type AssetLibraryInstallStatus,
  type AssetLibraryVerificationStatus,
} from "./asset-library.js";

const SAMPLE_ITEMS: readonly AssetLibraryCardView[] = [
  {
    id: "char-presenter-v1",
    version: "1.0.0",
    digest: `sha256:${"a".repeat(64)}`,
    kind: "character",
    title: "讲解员角色 (Wave/Point/Explain)",
    description: "单 rig 确定性讲解人物包",
    license: "MIT",
    scopeLabel: "global",
    installed: true,
    visualQaPassed: true,
    installStatus: "ready",
    verificationStatus: "verified",
  },
  {
    id: "static-open-peeps-desk",
    version: "1.0.0",
    digest: `sha256:${"b".repeat(64)}`,
    kind: "static-asset",
    title: "Open Peeps 静态插画包",
    description: "CC0 SVG 源件 + 编译 PNG 派生物",
    license: "CC0-1.0",
    scopeLabel: "project",
    installed: false,
    visualQaPassed: false,
    installStatus: "discovered",
    verificationStatus: "unverified",
  },
];

function card(
  id: string,
  installStatus: AssetLibraryInstallStatus,
  verificationStatus: AssetLibraryVerificationStatus,
  overrides: Partial<AssetLibraryCardView> = {},
): AssetLibraryCardView {
  return {
    id,
    version: "1.0.0",
    digest: `sha256:${"c".repeat(64)}`,
    kind: "recipe",
    title: `Asset ${id}`,
    description: "lifecycle projection",
    license: "MIT",
    scopeLabel: "global",
    installed: installStatus === "ready" || installStatus === "review-pending",
    visualQaPassed: verificationStatus === "verified",
    installStatus,
    verificationStatus,
    ...overrides,
  };
}

describe("M3 — MCP App Asset Library (资源库) Panel", () => {
  it("filters catalog items by category and query deterministically", () => {
    expect(filterAssetLibraryCards(SAMPLE_ITEMS, "character", "")).toHaveLength(1);
    expect(filterAssetLibraryCards(SAMPLE_ITEMS, "all", "CC0")).toHaveLength(1);
    expect(filterAssetLibraryCards(SAMPLE_ITEMS, "recipe", "")).toHaveLength(0);
  });

  it("renders escaped cards, scope/QA badges, apply/install buttons, and three-axis run archive", () => {
    const html = renderAssetLibraryPanel({
      activeCategory: "all",
      searchQuery: "",
      selectedShotId: "shot-hero",
      items: SAMPLE_ITEMS,
      recentRuns: [
        {
          runId: "run_abc123",
          operation: "shot_export",
          executionStatus: "succeeded",
          archiveStatus: "durable",
          reuseStatus: "candidate",
          createdAt: "2026-11-27T10:00:00.000Z",
          canPromoteToRecipe: true,
        },
      ],
    });

    expect(html).toContain('data-panel="asset-library"');
    expect(html).toContain("char-presenter-v1@1.0.0");
    expect(html).toContain("Visual QA ✓");
    expect(html).toContain("本项目私有");
    expect(html).toContain('data-action="applyLibraryItem"');
    expect(html).toContain('data-action="installLibraryItem"');
    expect(html).toContain("已完整保留");
    expect(html).toContain('data-action="promoteRunToLibrary"');
  });

  it("projects every persisted lifecycle status and only shows Visual QA for verified evidence (RA-24)", () => {
    const items: readonly AssetLibraryCardView[] = [
      card("st-discovered", "discovered", "unverified"),
      card("st-downloaded", "downloaded", "unverified"),
      card("st-verifying", "verifying", "declared"),
      card("st-ready", "ready", "verified"),
      card("st-missing", "missing-dependency", "declared"),
      card("st-incompatible", "incompatible", "declared"),
      card("st-review", "review-pending", "legacy-boolean"),
      card("st-failed", "failed", "invalid"),
      card("st-deprecated", "deprecated", "verified", { deprecated: true }),
    ];
    const html = renderAssetLibraryPanel({
      activeCategory: "all",
      searchQuery: "",
      selectedShotId: "shot-1",
      items,
      recentRuns: [
        {
          runId: "run_recovery",
          operation: "shot_export",
          executionStatus: "succeeded",
          archiveStatus: "pending-recovery",
          reuseStatus: "none",
          createdAt: "2026-11-28T00:00:00.000Z",
          canPromoteToRecipe: false,
          archiveRecoveryPending: true,
        },
        {
          runId: "run_candidate",
          operation: "shot_export",
          executionStatus: "succeeded",
          archiveStatus: "durable",
          reuseStatus: "candidate",
          createdAt: "2026-11-28T00:01:00.000Z",
          canPromoteToRecipe: true,
          candidatePendingValidation: true,
        },
        {
          runId: "run_published",
          operation: "sequence_export",
          executionStatus: "succeeded",
          archiveStatus: "durable",
          reuseStatus: "published",
          createdAt: "2026-11-28T00:02:00.000Z",
          canPromoteToRecipe: false,
          publishedReusable: true,
        },
      ],
    });

    for (const label of [
      "未安装",
      "已下载",
      "校验中",
      "已就绪",
      "缺依赖",
      "不兼容",
      "待复核",
      "失败",
      "已弃用",
    ]) {
      expect(html).toContain(label);
    }
    for (const status of [
      "discovered",
      "downloaded",
      "verifying",
      "ready",
      "missing-dependency",
      "incompatible",
      "review-pending",
      "failed",
      "deprecated",
    ]) {
      expect(html).toContain(`data-install-status="${status}"`);
    }

    // Honest proof projection: only the `verified` card may show a pass badge.
    expect((html.match(/Visual QA ✓/g) ?? []).length).toBe(2);
    expect(html).toContain('data-verification-status="legacy-boolean"');
    expect(html).toContain('data-verification-status="declared"');
    expect(html).toContain('data-verification-status="unverified"');
    expect(html).toContain('data-verification-status="invalid"');
    expect(html).toContain('data-verification-status="legacy-boolean">旧版声明');
    expect(html).toContain('data-verification-status="declared">仅声明');
    expect(html).toContain('data-verification-status="unverified">未验证');
    expect(html).toContain('data-verification-status="invalid">验证无效');

    // Three independent run axes, projected honestly.
    expect(html).toContain("归档待恢复");
    expect(html).toContain("候选待验证");
    expect(html).toContain("已发布可用");
    expect(html).toContain('data-archive-recovery="pending"');
    expect(html).toContain('data-candidate-pending="true"');
    expect(html).toContain('data-published-reusable="true"');
  });
});
