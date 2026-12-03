/** Панель статуса Quick Sync в правой боковой колонке. */
import { ItemView, type WorkspaceLeaf } from "obsidian";
import { t } from "./i18n";
import type QuickSyncPlugin from "./main";
import { intervalLabel, type CommitDTO } from "./types";
import { JournalModal, PairModal } from "./ui";

export const VIEW_TYPE = "quick-sync-status";

/** Компактная дата для узкой панели: «03.12, 11:25». */
function formatShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Размер в человекочитаемом виде: 1.3 MB, 240 KB. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const rounded = value < 10 && unit > 0 ? value.toFixed(1) : String(Math.round(value));
  return `${rounded} ${units[unit]}`;
}

export class SyncView extends ItemView {
  private commits: CommitDTO[] | null = null;
  private usage: { used: number; total: number; quota: number } | null = null;
  private loadError = "";
  private loading = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: QuickSyncPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Quick Sync";
  }

  getIcon(): string {
    return "refresh-cw";
  }

  async onOpen(): Promise<void> {
    this.render();
    void this.loadJournal();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  /** Обновить панель (вызывается плагином после синхронизации). */
  refresh(): void {
    this.render();
    void this.loadJournal();
  }

  private async loadJournal(): Promise<void> {
    const settings = this.plugin.settings;
    if (!settings.deviceToken) {
      this.commits = null;
      this.render();
      return;
    }
    if (this.loading) return;
    this.loading = true;
    try {
      const api = this.plugin.api();
      this.commits = await api.journal(settings.vaultId, 5);
      const usage = await api.usage(settings.vaultId);
      this.usage = {
        used: usage.used_bytes,
        total: usage.owner_used_bytes,
        quota: usage.quota_bytes,
      };
      this.loadError = "";
    } catch (error) {
      this.loadError = error instanceof Error ? error.message : String(error);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private statusTitle(): string {
    const settings = this.plugin.settings;
    if (!settings.deviceToken) return t("view.notPaired");
    if (settings.lastError) return t("view.error");
    if (settings.lastSync) return t("view.synced");
    return t("view.ready");
  }

  private statusDetail(): string {
    const settings = this.plugin.settings;
    if (!settings.deviceToken) return t("view.notPairedHint");
    if (settings.lastError) return settings.lastError;
    if (settings.lastSync) return new Date(settings.lastSync).toLocaleString();
    return t("view.readyHint");
  }

  private statusClass(): string {
    const settings = this.plugin.settings;
    if (!settings.deviceToken) return "qs-dot-idle";
    if (settings.lastError) return "qs-dot-error";
    if (settings.lastSync) return "qs-dot-ok";
    return "qs-dot-idle";
  }

  private row(root: HTMLElement, label: string, value: string): void {
    const line = root.createDiv({ cls: "qs-view-row" });
    line.createSpan({ cls: "qs-view-label", text: label });
    line.createSpan({ cls: "qs-view-value", text: value });
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("qs-view");
    const settings = this.plugin.settings;

    const head = root.createDiv({ cls: "qs-view-head" });
    head.createSpan({ cls: `qs-dot ${this.statusClass()}` });
    const headText = head.createDiv({ cls: "qs-view-head-text" });
    headText.createEl("b", { text: this.statusTitle() });
    headText.createDiv({ cls: "qs-view-sub", text: this.statusDetail() });

    if (!settings.deviceToken) {
      const pair = root.createEl("button", { text: t("view.connect"), cls: "mod-cta qs-block" });
      pair.onclick = () => new PairModal(this.app, this.plugin).open();
      return;
    }

    const actions = root.createDiv({ cls: "qs-view-actions" });
    const sync = actions.createEl("button", { text: t("view.sync"), cls: "mod-cta" });
    sync.onclick = async () => {
      sync.disabled = true;
      sync.setText(t("view.syncing"));
      await this.plugin.engine.run("panel");
      this.refresh();
    };
    const journal = actions.createEl("button", { text: t("view.journal") });
    journal.onclick = () => new JournalModal(this.app, this.plugin).open();

    root.createDiv({ cls: "qs-view-section", text: t("view.connection") });
    this.row(root, t("view.server"), settings.serverUrl.replace(/^https?:\/\//, ""));
    this.row(root, t("view.vault"), settings.vaultName || settings.vaultId.slice(0, 8));
    this.row(root, t("view.device"), settings.deviceName);
    this.row(root, t("view.autoSync"), intervalLabel(settings));
    this.row(
      root,
      t("view.head"),
      settings.baseCommit ? settings.baseCommit.slice(0, 8) : t("view.noCommits"),
    );

    root.createDiv({ cls: "qs-view-section", text: t("view.cloud") });
    if (this.loading && this.commits === null) {
      root.createDiv({ cls: "qs-view-sub", text: t("common.loading") });
      return;
    }
    if (this.loadError) {
      root.createDiv({ cls: "qs-view-error", text: this.loadError });
      return;
    }
    if (!this.commits || this.commits.length === 0) {
      root.createDiv({ cls: "qs-view-sub", text: t("view.emptyHistory") });
      return;
    }

    const latest = this.commits[0];
    const stats = latest.stats ?? {};
    this.row(root, t("view.lastCommit"), formatShort(latest.created_at));
    this.row(root, t("view.author"), latest.device);
    this.row(
      root,
      t("view.files"),
      String(stats.files ?? 0) +
        ` · +${stats.added ?? 0} ~${stats.modified ?? 0} −${stats.deleted ?? 0}`,
    );
    if (this.usage) {
      this.row(root, t("view.usedVault"), formatBytes(this.usage.used));
      this.row(
        root,
        t("view.usedTotal"),
        `${formatBytes(this.usage.total)} / ${formatBytes(this.usage.quota)}`,
      );
    }
    if (latest.parents.length > 1) {
      this.row(root, t("view.type"), t("view.merge"));
    }
    if (stats.conflicts) {
      root.createDiv({ cls: "qs-view-warn", text: t("view.conflicts", { count: stats.conflicts }) });
    }
  }
}
