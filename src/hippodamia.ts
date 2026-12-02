import { BaseLogger, Bot } from "@hippodamia/bot";
import { Context } from "cordis";

import { I18n } from "@/utils/I18n";
import ServerSettingsManager from "./managers/ServerSettingsManager";
import { packageDirectorySync } from "pkg-dir";

import { createLogger } from "bunyan";
import { wrapLogger, createNanoLogger } from "./utils";

import { rootCtx } from "./cordis";
export { rootCtx };

const pretty = require('@mechanicalhuman/bunyan-pretty')

declare module 'cordis' {
    interface Context {
        hippodamia?: Hippodamia
        bot?: Bot
        i18n?: I18n & { [key: string]: string }
    }
}

export class Hippodamia {

    static get instance(): Hippodamia {
        return rootCtx.get('hippodamia')!
    }

    logger!: BaseLogger;

    i18n!: I18n & { [key: string]: string; }

    bot!: Bot

    /**
     * Hippodamia 核心类
     * @returns {Hippodamia} 
     */
    constructor() {
        const existing = rootCtx.get('hippodamia')
        if (existing)
            return existing

        const logger_level = ServerSettingsManager.instance.settings.logging.level;

        const bunyanLogger = (sevice: string) => {
            return wrapLogger(logger_level, createLogger({
                name: sevice,
                level: logger_level,
                stream: pretty(process.stdout, { timeStamps: false }),
            }))
        }

        if (process.platform === 'linux')
            //this.logger = bunyanLogger("hippodamia")
            this.logger = createNanoLogger("hippodamia", logger_level)
        else
            this.logger = createNanoLogger("hippodamia", logger_level)


        this.bot = new Bot({
            //logger: process.platform === 'linux' ? bunyanLogger("bot") : createNanoLogger("bot", logger_level)
            logger: createNanoLogger("bot", logger_level)
        })

        this.i18n = new I18n('zh_cn', packageDirectorySync() + '/config/languages', this.logger).build() as any
        rootCtx.set('hippodamia', this)
        rootCtx.set('bot', this.bot)
        rootCtx.set('i18n', this.i18n)
    }
}