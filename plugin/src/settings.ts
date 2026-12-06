/** Вкладка настроек: подключение, расписание и язык интерфейса. */
import { App, Notice, PluginSettingTab, Setting, type SettingDefinitionItem } from "obsidian";
import { t } from "./i18n";
import type QuickSyncPlugin from "./main";
import { JournalModal, ConfirmModal, PairModal, ShareModal } from "./ui";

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

    const info = containerEl.createDiv({ cls: "qs-info" });
    info.createDiv({ text: `${t("settings.server")}: ${settings.serverUrl}` });
    info.createDiv({ text: `${t("settings.vault")}: ${settings.vaultName || settings.vaultId}` });
    info.createDiv({ text: `${t("settings.device")}: ${settings.deviceName}` });
    info.createDiv({
      text: settings.lastSync
        ? `${t("settings.lastSync")}: ${new Date(settings.lastSync).toLocaleString()}`
        : t("settings.neverSynced"),
    });
    if (settings.lastError) {
      info.createDiv({ cls: "qs-error", text: `${t("settings.error")}: ${settings.lastError}` });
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
      .setName(t("settings.share"))
      .setDesc(t("settings.shareDesc"))
      .addButton((button) =>
        button.setButtonText(t("settings.shareButton")).setCta().onClick(() => {
          new ShareModal(this.app, this.plugin).open();
        }),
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
          .onClick(() => {
            new ConfirmModal(this.app, t("settings.unpairConfirm"), () => {
              void this.unpair();
            }).open();
          }),
      );
  }

  /**
   * Декларативное описание настроек: Obsidian 1.13+ строит вкладку из него и
   * индексирует её в поиске. display() остаётся для более старых версий.
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    const settings = this.plugin.settings;
    const items: SettingDefinitionItem[] = [
      {
        name: t("settings.language"),
        desc: t("settings.languageDesc"),
        control: {
          type: "dropdown",
          key: "language",
          options: {
            auto: t("settings.langAuto"),
            ru: t("settings.langRu"),
            en: t("settings.langEn"),
            zh: t("settings.langZh"),
          },
        },
      },
    ];

    if (!settings.deviceToken) {
      items.push({
        name: t("settings.pair"),
        desc: t("settings.notPaired"),
        action: () => new PairModal(this.app, this.plugin).open(),
      });
      return items;
    }

    items.push(
      {
        name: t("settings.syncNow"),
        desc: t("settings.syncNowDesc"),
        action: () => void this.plugin.engine.run("manual"),
      },
      {
        name: t("settings.journal"),
        action: () => new JournalModal(this.app, this.plugin).open(),
      },
      {
        name: t("settings.share"),
        desc: t("settings.shareDesc"),
        action: () => new ShareModal(this.app, this.plugin).open(),
      },
      {
        name: t("settings.syncOnStart"),
        desc: t("settings.syncOnStartDesc"),
        control: { type: "toggle", key: "syncOnStart" },
      },
      {
        name: t("settings.poll"),
        desc: t("settings.pollDesc"),
        control: { type: "toggle", key: "autoPoll" },
      },
      {
        name: t("settings.interval"),
        desc: t("settings.intervalDesc"),
        control: { type: "number", key: "intervalValue", defaultValue: 0 },
      },
      {
        name: t("settings.intervalUnit"),
        control: {
          type: "dropdown",
          key: "intervalUnit",
          options: {
            seconds: t("settings.unitSeconds"),
            minutes: t("settings.unitMinutes"),
            hours: t("settings.unitHours"),
          },
        },
      },
      {
        name: t("settings.excludes"),
        desc: t("settings.excludesDesc"),
        control: {
          type: "textarea",
          key: "excludes",
          placeholder: t("settings.excludesPlaceholder"),
          rows: 3,
        },
      },
      {
        name: t("settings.unpair"),
        desc: t("settings.unpairDesc"),
        action: () =>
          new ConfirmModal(this.app, t("settings.unpairConfirm"), () => {
            void this.unpair();
          }).open(),
      },
    );
    return items;
  }

  /** Сохраняет значение и дёргает побочные эффекты настроек. */
  async setControlValue(key: string, value: unknown): Promise<void> {
    await super.setControlValue(key, value);
    if (key === "intervalValue" || key === "intervalUnit") {
      this.plugin.engine.applyInterval();
    }
    if (key === "autoPoll" && value === true) {
      this.plugin.engine.startPolling();
    }
    if (key === "language") {
      this.plugin.applyLanguage();
      this.update();
    }
    this.plugin.notifyUI();
  }

  private async unpair(): Promise<void> {
    const settings = this.plugin.settings;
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
    this.plugin.refreshSettings();
  }
}
