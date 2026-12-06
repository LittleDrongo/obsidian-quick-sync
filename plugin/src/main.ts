/** Плагин Quick Sync: настройки, события vault, запуск движка. */
import { Notice, Plugin } from "obsidian";
import { Api } from "./api";
import { fromB64 } from "./crypto";
import { resolveLang, setLang, t } from "./i18n";
import { QuickSyncSettingTab } from "./settings";
import { SyncEngine } from "./sync";
import { DEFAULT_SETTINGS, type QuickSyncSettings, type SyncReport } from "./types";
import { JournalModal } from "./ui";
import { SyncView, VIEW_TYPE } from "./view";

export default class QuickSyncPlugin extends Plugin {
  settings: QuickSyncSettings = { ...DEFAULT_SETTINGS };
  engine!: SyncEngine;
  private settingTab: QuickSyncSettingTab | null = null;

  private statusEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.applyLanguage();
    this.engine = new SyncEngine(this);

    this.settingTab = new QuickSyncSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);
    this.registerView(VIEW_TYPE, (leaf) => new SyncView(leaf, this));
    this.addRibbonIcon("refresh-cw", t("ribbon.title"), () => void this.activateView());
    this.addCommand({
      id: "open-panel",
      name: t("command.openPanel"),
      callback: () => void this.activateView(),
    });
    this.statusEl = this.addStatusBarItem();
    this.setStatus(this.settings.deviceToken ? t("status.idle") : t("status.notPaired"));
    this.engine.applyInterval();

    this.addCommand({
      id: "sync-now",
      name: t("command.syncNow"),
      callback: () => void this.engine.run("manual"),
    });
    this.addCommand({
      id: "show-journal",
      name: t("journal.title"),
      callback: () => new JournalModal(this.app, this).open(),
    });

    this.registerEvent(this.app.vault.on("modify", (file) => this.onVaultChange(file.path)));
    this.registerEvent(this.app.vault.on("create", (file) => this.onVaultChange(file.path)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.onVaultChange(file.path)));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        this.onVaultChange(oldPath);
        this.onVaultChange(file.path);
      }),
    );

    // Возврат к приложению после сворачивания: догоняем изменения.
    this.registerDomEvent(window, "focus", () => {
      if (this.settings.deviceToken) this.engine.schedule("focus", 800);
    });
    this.registerDomEvent(activeDocument, "visibilitychange", () => {
      if (activeDocument.visibilityState === "visible" && this.settings.deviceToken) {
        this.engine.schedule("visible", 800);
        this.engine.startPolling();
      }
    });

    this.app.workspace.onLayoutReady(() => {
      if (!this.settings.deviceToken) return;
      if (this.settings.syncOnStart) void this.engine.run("start");
      if (this.settings.autoPoll) this.engine.startPolling();
    });
  }

  onunload(): void {
    // Вкладки намеренно не отсоединяем: Obsidian сам переинициализирует их
    // при обновлении плагина, а ручной detach ломает позицию панели.
    this.engine?.stop();
  }

  /** Открыть (или показать) панель в правой колонке. */
  async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE);
    if (existing.length > 0) {
      await workspace.revealLeaf(existing[0]);
      const view = existing[0].view;
      if (view instanceof SyncView) view.refresh();
      return;
    }
    const leaf = workspace.getRightLeaf(false);
    if (!leaf) {
      new Notice(t("notice.panelFailed"));
      return;
    }
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    await workspace.revealLeaf(leaf);
  }

  /** Применить язык из настроек (auto — как в Obsidian). */
  applyLanguage(): void {
    setLang(resolveLang(this.settings.language));
  }

  /**
   * Перерисовать вкладку настроек. Состояние подключения меняется и снаружи
   * вкладки (модалка «Связать с хранилищем»), а открытая вкладка об этом сама
   * не узнаёт и продолжает показывать «не подключено».
   */
  refreshSettings(): void {
    const tab = this.settingTab;
    if (!tab) return;
    // Obsidian 1.13+ строит вкладку из getSettingDefinitions: хватает update().
    // На старых версиях вкладка рисуется вручную через display().
    if (typeof tab.update === "function") tab.update();
    else tab.display();
  }

  /** Обновить открытые панели. */
  notifyUI(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof SyncView) view.refresh();
    }
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<QuickSyncSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, stored ?? {});
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Клиент к серверу с текущим токеном устройства. */
  api(): Api {
    return new Api(this.settings.serverUrl, this.settings.deviceToken);
  }

  /** Мастер-ключ хранилища из настроек. */
  masterKeyBytes(): Uint8Array | null {
    if (!this.settings.masterKey) return null;
    try {
      return fromB64(this.settings.masterKey);
    } catch {
      return null;
    }
  }

  /** Текст в статус-баре. */
  setStatus(text: string, isError = false): void {
    if (!this.statusEl) return;
    this.statusEl.setText("QS · " + text);
    this.statusEl.toggleClass("qs-error", isError);
    this.notifyUI();
  }

  /** Итог цикла синхронизации. */
  reportSync(report: SyncReport): void {
    if (report.warnings > 0) {
      new Notice(t("notice.blobWarnings", { count: report.warnings }), 12000);
    }
    const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (!report.changed) {
      this.setStatus(t("status.synced", { time }));
      return;
    }
    this.setStatus(t("status.syncedFiles", { time, count: report.files }));
    if (report.conflicts > 0) {
      new Notice(t("notice.conflicts", { count: report.conflicts }), 8000);
    }
  }

  private onVaultChange(path: string): void {
    if (this.engine.suppress) return;
    if (!this.settings.deviceToken) return;
    const configDir = this.app.vault.configDir;
    if (path === configDir || path.startsWith(configDir + "/")) return;
    this.engine.schedule("vault-change");
  }
}
