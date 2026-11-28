// M3 (VM-REQ-PRODUCTION-ASSETS-001 P3) / S7 (VM-REQ-RUNTIME-ASSET-SEPARATION-001
// A16) — MCP App "Asset Library (资源库)" panel.
//
// Pure, CSP-safe HTML projection module (zero inline eval, zero external network
// URLs, all user text escaped) designed to sit alongside Director and Scene Studio
// in the MCP App Workbench. Displays:
//   1. Category & scope filtered library catalog cards (`id@version`, license,
//      honest persisted install/verification status, Install / Apply actions);
//   2. Production run archive strip with three independent status axes
//      (`execution / archive / reuse`) and one-click "Save as Reusable Recipe".

/** The persisted activation lifecycle exposed by `listLibrary` (A05/RA-24). */
export const ASSET_LIBRARY_INSTALL_STATUSES = [
  "discovered",
  "downloaded",
  "verifying",
  "ready",
  "missing-dependency",
  "incompatible",
  "review-pending",
  "failed",
  "deprecated",
] as const;

export type AssetLibraryInstallStatus = (typeof ASSET_LIBRARY_INSTALL_STATUSES)[number];

/** The independent proof verdict exposed by `listLibrary` (A08/RA-24). */
export const ASSET_LIBRARY_VERIFICATION_STATUSES = [
  "verified",
  "legacy-boolean",
  "declared",
  "unverified",
  "invalid",
] as const;

export type AssetLibraryVerificationStatus = (typeof ASSET_LIBRARY_VERIFICATION_STATUSES)[number];

export interface AssetLibraryCardView {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly kind: "character" | "motion" | "static-asset" | "recipe" | "style-pack";
  readonly title: string;
  readonly description: string;
  readonly license: string;
  readonly scopeLabel: "global" | "workspace" | "project";
  readonly installed: boolean;
  /** True ONLY when the persisted verification verdict is `verified`. */
  readonly visualQaPassed: boolean;
  readonly installStatus: AssetLibraryInstallStatus;
  readonly verificationStatus: AssetLibraryVerificationStatus;
  readonly deprecated?: boolean;
}

export interface ProductionRunArchiveView {
  readonly runId: string;
  readonly operation: "shot_export" | "sequence_export";
  readonly executionStatus: string;
  readonly archiveStatus: string;
  readonly reuseStatus: string;
  readonly createdAt: string;
  readonly canPromoteToRecipe: boolean;
  /** Execution succeeded but the archive still needs recovery (A14/RA-17). */
  readonly archiveRecoveryPending?: boolean;
  /** A candidate exists but has not completed verification/publication (A15). */
  readonly candidatePendingValidation?: boolean;
  /** The candidate was published and is now reusable by another project (A15). */
  readonly publishedReusable?: boolean;
}

export interface AssetLibraryPanelState {
  readonly activeCategory: "all" | AssetLibraryCardView["kind"];
  readonly searchQuery: string;
  readonly selectedShotId: string | null;
  readonly items: readonly AssetLibraryCardView[];
  readonly recentRuns: readonly ProductionRunArchiveView[];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const KIND_LABELS: Readonly<Record<AssetLibraryPanelState["activeCategory"], string>> =
  Object.freeze({
    all: "全部",
    character: "角色",
    motion: "动作",
    "static-asset": "静态素材",
    recipe: "场景配方",
    "style-pack": "风格包",
  });

/** Honest persisted activation badges (never inferred from a download). */
const INSTALL_STATUS_LABELS: Readonly<Record<AssetLibraryInstallStatus, string>> = Object.freeze({
  discovered: "未安装",
  downloaded: "已下载",
  verifying: "校验中",
  ready: "已就绪",
  "missing-dependency": "缺依赖",
  incompatible: "不兼容",
  "review-pending": "待复核",
  failed: "失败",
  deprecated: "已弃用",
});

const INSTALL_STATUS_CLASSES: Readonly<Record<AssetLibraryInstallStatus, string>> = Object.freeze({
  discovered: "",
  downloaded: "",
  verifying: "vm-badge-warn",
  ready: "vm-badge-pass",
  "missing-dependency": "vm-badge-warn",
  incompatible: "vm-badge-warn",
  "review-pending": "vm-badge-warn",
  failed: "vm-badge-danger",
  deprecated: "vm-badge-warn",
});

/** Proof verdict labels. Only `verified` may display `Visual QA ✓`. */
const VERIFICATION_STATUS_LABELS: Readonly<Record<AssetLibraryVerificationStatus, string>> =
  Object.freeze({
    verified: "Visual QA ✓",
    "legacy-boolean": "旧版声明",
    declared: "仅声明",
    unverified: "未验证",
    invalid: "验证无效",
  });

const ARCHIVE_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  durable: "已完整保留",
  "pending-recovery": "归档待恢复",
  recoverable: "归档待恢复",
  prepared: "归档准备中",
  pending: "归档待处理",
  failed: "归档失败",
});

const REUSE_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  none: "未复用",
  queued: "复用排队",
  candidate: "候选待验证",
  validated: "已验证候选",
  published: "已发布可用",
  rejected: "已拒绝",
  "no-change": "无变化",
});

/** Filter catalog cards deterministically by active category and search query. */
export function filterAssetLibraryCards(
  items: readonly AssetLibraryCardView[],
  category: AssetLibraryPanelState["activeCategory"],
  query: string,
): readonly AssetLibraryCardView[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (category !== "all" && item.kind !== category) return false;
    if (q.length > 0) {
      const hay = `${item.id} ${item.title} ${item.description} ${item.license}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Render the MCP App Asset Library (资源库) panel markup. */
export function renderAssetLibraryPanel(state: AssetLibraryPanelState): string {
  const filtered = filterAssetLibraryCards(state.items, state.activeCategory, state.searchQuery);
  const shotLabel = state.selectedShotId ? escapeHtml(state.selectedShotId) : "未选择镜头";

  const chips = (Object.keys(KIND_LABELS) as AssetLibraryPanelState["activeCategory"][])
    .map((key) => {
      const active = key === state.activeCategory ? ' data-active="true"' : "";
      return `<button type="button" class="vm-lib-chip" data-lib-category="${key}"${active}>${KIND_LABELS[key]}</button>`;
    })
    .join("");

  const cardsHtml =
    filtered.length === 0
      ? `<div class="vm-lib-empty">当前筛选条件下暂无可用资产包。</div>`
      : filtered
          .map((item) => {
            // Only real, verified evidence may display the pass badge. A legacy
            // boolean or an unverified sync stays visibly unverified.
            const qaBadge =
              item.verificationStatus === "verified"
                ? `<span class="vm-badge vm-badge-pass" data-verification-status="verified">${VERIFICATION_STATUS_LABELS.verified}</span>`
                : `<span class="vm-badge vm-badge-warn" data-verification-status="${escapeHtml(item.verificationStatus)}">${escapeHtml(VERIFICATION_STATUS_LABELS[item.verificationStatus])}</span>`;
            const installBadge = `<span class="vm-badge ${INSTALL_STATUS_CLASSES[item.installStatus]}" data-install-status="${escapeHtml(item.installStatus)}">${escapeHtml(INSTALL_STATUS_LABELS[item.installStatus])}</span>`;
            const scopeBadge =
              item.scopeLabel === "project"
                ? `<span class="vm-badge vm-badge-private">本项目私有</span>`
                : `<span class="vm-badge vm-badge-public">${item.scopeLabel === "workspace" ? "工作区" : "公共库"}</span>`;
            const deprecatedBadge = item.deprecated
              ? `<span class="vm-badge vm-badge-warn" data-deprecated="true">已弃用</span>`
              : "";
            const actionBtn = item.installed
              ? `<button type="button" class="vm-btn-primary" data-action="applyLibraryItem" data-pin="${escapeHtml(`${item.id}@${item.version}@${item.digest}`)}" ${state.selectedShotId ? "" : "disabled"}>应用到镜头</button>`
              : `<button type="button" class="vm-btn-secondary" data-action="installLibraryItem" data-pin="${escapeHtml(`${item.id}@${item.version}@${item.digest}`)}">安装到本地库</button>`;
            return [
              `<article class="vm-lib-card" data-item-id="${escapeHtml(item.id)}" data-version="${escapeHtml(item.version)}" data-install-status="${escapeHtml(item.installStatus)}" data-verification-status="${escapeHtml(item.verificationStatus)}">`,
              `  <header class="vm-lib-card-head">`,
              `    <strong>${escapeHtml(item.title)}</strong>`,
              `    <code class="vm-lib-ver">${escapeHtml(item.id)}@${escapeHtml(item.version)}</code>`,
              `  </header>`,
              `  <p class="vm-lib-desc">${escapeHtml(item.description)}</p>`,
              `  <div class="vm-lib-meta">${scopeBadge}${installBadge}${qaBadge}${deprecatedBadge}<span class="vm-badge">${escapeHtml(item.license)}</span></div>`,
              `  <footer class="vm-lib-actions">${actionBtn}</footer>`,
              `</article>`,
            ].join("\n");
          })
          .join("\n");

  const runsHtml =
    state.recentRuns.length === 0
      ? `<div class="vm-lib-empty">暂无正式生产归档记录。</div>`
      : state.recentRuns
          .map((run) => {
            const archiveText =
              ARCHIVE_STATUS_LABELS[run.archiveStatus] ?? escapeHtml(run.archiveStatus);
            const reuseText = REUSE_STATUS_LABELS[run.reuseStatus] ?? escapeHtml(run.reuseStatus);
            const recoveryBadge =
              run.archiveRecoveryPending === true
                ? `<span class="vm-badge vm-badge-warn" data-archive-recovery="pending">归档待恢复</span>`
                : "";
            const candidateBadge =
              run.candidatePendingValidation === true
                ? `<span class="vm-badge vm-badge-warn" data-candidate-pending="true">候选待验证</span>`
                : "";
            const publishedBadge =
              run.publishedReusable === true
                ? `<span class="vm-badge vm-badge-pass" data-published-reusable="true">已发布可用</span>`
                : "";
            const promoteBtn = run.canPromoteToRecipe
              ? `<button type="button" class="vm-btn-secondary" data-action="promoteRunToLibrary" data-run-id="${escapeHtml(run.runId)}">保存为可复用配方</button>`
              : "";
            return [
              `<div class="vm-run-row" data-run-id="${escapeHtml(run.runId)}" data-execution-status="${escapeHtml(run.executionStatus)}" data-archive-status="${escapeHtml(run.archiveStatus)}" data-reuse-status="${escapeHtml(run.reuseStatus)}">`,
              `  <code>${escapeHtml(run.runId)}</code>`,
              `  <span class="vm-badge">执行:${escapeHtml(run.executionStatus)}</span>`,
              `  <span class="vm-badge" data-archive-label="${escapeHtml(run.archiveStatus)}">归档:${archiveText}</span>`,
              `  <span class="vm-badge" data-reuse-label="${escapeHtml(run.reuseStatus)}">复用:${reuseText}</span>`,
              `  ${recoveryBadge}${candidateBadge}${publishedBadge}`,
              `  ${promoteBtn}`,
              `</div>`,
            ].join("");
          })
          .join("\n");

  return [
    `<section class="vm-asset-library" data-panel="asset-library" data-target-shot="${shotLabel}">`,
    `  <header class="vm-lib-toolbar">`,
    `    <h2>资源库 (Asset Library)</h2>`,
    `    <input type="search" class="vm-lib-search" data-lib-search value="${escapeHtml(state.searchQuery)}" placeholder="搜索角色、动作、静态素材或配方..." />`,
    `    <div class="vm-lib-chips">${chips}</div>`,
    `  </header>`,
    `  <div class="vm-lib-grid">${cardsHtml}</div>`,
    `  <section class="vm-lib-remote">`,
    `    <h3>订阅远程 GitHub 素材库（一键同步更新并写入 find_recipe）</h3>`,
    `    <div class="vm-lib-import-row">`,
    `      <input type="url" id="lib-remote-index-url" class="director-input" value="https://raw.githubusercontent.com/Beritwu/kinelume-assets/main/index.json" placeholder="远程 index.json HTTPS 地址" />`,
    `      <input type="text" id="lib-remote-category" class="director-input" placeholder="分类筛选（可选，如：ai-models / storybook）" maxlength="64" />`,
    `      <button type="button" class="director-btn director-btn-primary" data-action="sync-remote-library">同步远程素材库</button>`,
    `    </div>`,
    `  </section>`,
    `  <section class="vm-lib-import">`,
    `    <h3>导入外部 SVG / Fable 矢量资产（自动清洗入库）</h3>`,
    `    <div class="vm-lib-import-row">`,
    `      <input type="file" id="lib-svg-file" accept=".svg,image/svg+xml" />`,
    `      <input type="text" id="lib-svg-title" class="director-input" placeholder="资产名称（如：月光小狐狸）" maxlength="120" />`,
    `      <input type="text" id="lib-svg-license" class="director-input" placeholder="许可证（如：CC0-1.0 / MIT）" value="MIT" maxlength="60" />`,
    `      <input type="text" id="lib-svg-tags" class="director-input" placeholder="标签（逗号分隔，如：storybook,kids）" value="storybook,vector-scene" maxlength="160" />`,
    `      <button type="button" class="director-btn director-btn-primary" data-action="import-library-svg">清洗并入库</button>`,
    `    </div>`,
    `  </section>`,
    `  <section class="vm-lib-flow">`,
    `    <h3>StudioWright 外部 AI 生成（Google Flow 图片 / 视频 &amp; Flow Music 配乐）</h3>`,
    `    <p class="director-muted">通过本机 StudioWright（<code>sw</code>）直接驱动你已登录的 Chrome 谷歌会员账号生成并自动入库 CAS（首次使用请先执行 <code>sw auth login</code>）：</p>`,
    `    <div class="vm-lib-import-row">`,
    `      <select id="lib-sw-kind" class="director-input">`,
    `        <option value="image">图片 (Flow / Nano Banana)</option>`,
    `        <option value="video">视频 (Flow / Omni / Veo)</option>`,
    `        <option value="audio">配乐 (Flow Music / Lyria)</option>`,
    `      </select>`,
    `      <input type="text" id="lib-sw-prompt" class="director-input" placeholder="输入提示词（如：a red fox under moonlight, flat 2D storybook）" maxlength="1000" />`,
    `      <select id="lib-sw-aspect" class="director-input">`,
    `        <option value="16:9">16:9</option>`,
    `        <option value="1:1">1:1</option>`,
    `        <option value="9:16">9:16</option>`,
    `      </select>`,
    `      <input type="number" id="lib-sw-max-credits" class="director-input" placeholder="最大积分上限（可选）" min="0" max="1000" />`,
    `      <button type="button" class="director-btn" data-action="sw-generate-dry-run">预估积分</button>`,
    `      <button type="button" class="director-btn director-btn-primary" data-action="sw-generate-media">StudioWright 一键生成并入库</button>`,
    `    </div>`,
    `    <div class="vm-lib-import-row">`,
    `      <input type="file" id="lib-flow-file" accept=".png,.jpg,.jpeg,.webp,.wav,.mp3,.mp4" />`,
    `      <input type="text" id="lib-flow-license" class="director-input" placeholder="许可证（如：own-work）" value="own-work" maxlength="60" />`,
    `      <button type="button" class="director-btn" data-action="import-flow-media">或手动导入本地文件</button>`,
    `    </div>`,
    `  </section>`,
    `  <section class="vm-lib-runs">`,
    `    <h3>生产归档与沉淀回流</h3>`,
    `    ${runsHtml}`,
    `  </section>`,
    `</section>`,
  ].join("\n");
}
