/** Вкладка настроек: подключение, расписание и язык интерфейса. */
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { t } from "./i18n";
import type QuickSyncPlugin from "./main";
import { JournalModal, PairModal } from "./ui";

export class QuickSyncSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: QuickSyncPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const settings = this.plugin.settings;

    // Язык — первым: остальные подписи перерисуются после смены.
    new Setting(containerEl)
      .setName(t("settings.language"))
      .setDesc(t("settings.languageDesc"))
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({
            auto: t("settings.langAuto"),
            ru: t("settings.langRu"),
            en: t("settings.langEn"),
            zh: t("settings.langZh"),
          })
          .setValue(settings.language || "auto")
          .onChange(async (value) => {
            settings.language = value;
            await this.plugin.saveSettings();
            this.plugin.applyLanguage();
            this.display();
            this.plugin.notifyUI();
          }),
      );

    if (!settings.deviceToken) {
      containerEl.createEl("p", { text: t("settings.notPaired") });
      new Setting(containerEl).addButton((button) =>
        button
          .setButtonText(t("settings.pair"))
          .setCta()
          .onClick(() => new PairModal(this.app, this.plugin).open()),
      );
      return;
    }

    const info = containerEl.createEl("div", { cls: "qs-info" });
    info.createEl("div", { text: `${t("settings.server")}: ${settings.serverUrl}` });
    info.createEl("div", { text: `${t("settings.vault")}: ${settings.vaultName || settings.vaultId}` });
    info.createEl("div", { text: `${t("settings.device")}: ${settings.deviceName}` });
    info.createEl("div", {
      text: settings.lastSync
        ? `${t("settings.lastSync")}: ${new Date(settings.lastSync).toLocaleString()}`
        : t("settings.neverSynced"),
    });
    if (settings.lastError) {
      info.createEl("div", { cls: "qs-error", text: `${t("settings.error")}: ${settings.lastError}` });
    }

    new Setting(containerEl)
      .setName(t("settings.syncNow"))
      .setDesc(t("settings.syncNowDesc"))
      .addButton((button) =>
        button.setButtonText(t("settings.sync")).setCta().onClick(() => {
          void this.plugin.engine.run("manual");
        }),
      )
      .addButton((button) =>
        button.setButtonText(t("settings.journal")).onClick(() => new JournalModal(this.app, this.plugin).open()),
      );

    new Setting(containerEl)
      .setName(t("settings.syncOnStart"))
      .setDesc(t("settings.syncOnStartDesc"))
      .addToggle((toggle) =>
        toggle.setValue(settings.syncOnStart).onChange(async (value) => {
          settings.syncOnStart = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(t("settings.poll"))
      .setDesc(t("settings.pollDesc"))
      .addToggle((toggle) =>
        toggle.setValue(settings.autoPoll).onChange(async (value) => {
          settings.autoPoll = value;
          await this.plugin.saveSettings();
          if (value) this.plugin.engine.startPolling();
        }),
      );

    new Setting(containerEl)
      .setName(t("settings.interval"))
      .setDesc(t("settings.intervalDesc"))
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.addClass("qs-interval-input");
        text
          .setPlaceholder("0")
          .setValue(String(settings.intervalValue))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            settings.intervalValue = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
            await this.plugin.saveSettings();
            this.plugin.engine.applyInterval();
          });
      })
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({
            seconds: t("settings.unitSeconds"),
            minutes: t("settings.unitMinutes"),
            hours: t("settings.unitHours"),
          })
          .setValue(settings.intervalUnit)
          .onChange(async (value) => {
            settings.intervalUnit = value as "seconds" | "minutes" | "hours";
            await this.plugin.saveSettings();
            this.plugin.engine.applyInterval();
          }),
      );

    new Setting(containerEl)
      .setName(t("settings.excludes"))
      .setDesc(t("settings.excludesDesc"))
      .addTextArea((area) =>
        area
          .setPlaceholder(t("settings.excludesPlaceholder"))
          .setValue(settings.excludes)
          .onChange(async (value) => {
            settings.excludes = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("settings.unpair"))
      .setDesc(t("settings.unpairDesc"))
      .addButton((button) =>
        button
          .setButtonText(t("settings.unpairButton"))
          .setClass("mod-warning")
          .onClick(async () => {
            if (!window.confirm(t("settings.unpairConfirm"))) return;
            settings.deviceToken = "";
            settings.deviceId = "";
            settings.vaultId = "";
            settings.vaultName = "";
            settings.serverUrl = "";
            settings.masterKey = "";
            settings.baseCommit = "";
            settings.baseManifest = null;
            settings.cache = {};
            await this.plugin.saveSettings();
            this.plugin.setStatus(t("status.notPaired"));
            this.plugin.engine.applyInterval();
            this.plugin.notifyUI();
            new Notice(t("settings.unpaired"));
            this.display();
          }),
      );
  }
}
