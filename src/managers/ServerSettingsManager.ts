import { One } from 'drizzle-orm';
import fs from 'node:fs';
import { OneBotConfig } from '../adapters/OnebotAdapter';
import { packageDirectorySync } from 'pkg-dir';
import { QQGroupConfig } from '@/adapters/QQGroupAdapter';
import { Context } from 'cordis';
import { rootCtx } from '../cordis';

declare module 'cordis' {
    interface Context { serverSettings?: ServerSettingsManager }
}


interface HippodamiaAPISettings {
    api: {
        port: number,
    }
}

type OnebotServerSettings = {
    mode: 'onebot',
    onebot: OneBotConfig
}
type TestServerSettings = {
    mode: 'test',
    test: OneBotConfig
}

type QQGroupServerSettings = {
    mode: 'qq-group',
    bot: QQGroupConfig
}

type LoggingSettings = {
    level: 'info' | 'debug' | 'warn' | 'error' | 'fatal' | 'trace' 
}

export type ServerSettings = HippodamiaAPISettings & (OnebotServerSettings | TestServerSettings | QQGroupServerSettings) & {
    logging: LoggingSettings
};

export default class ServerSettingsManager {
    static get instance(): ServerSettingsManager {
        return rootCtx.get('serverSettings')!
    }


    settings!: ServerSettings;

    path!: string

    constructor(path?: string, ctx: Context = rootCtx) {
        const existing = ctx.get('serverSettings')
        if (existing)
            return existing
        if (!path)
            this.path = `${packageDirectorySync()}/config/settings.json`
        else
            this.path = path
        this.settings = this.defaultSetttings()
        ctx.set('serverSettings', this)

        this.load()

    }

    /**
     * 读取settings.json下关于赛马服务器的配置信息
     */
    load() {
        try {
            this.settings = JSON.parse(fs.readFileSync(this.path, 'utf-8').toString()) as ServerSettings;
            return true;
        } catch (e) {
            console.error(e);
            return false;
        }
    }



    /**
     * 获取默认的服务配置
     * @returns 默认的设置
     */
    defaultSetttings(): ServerSettings {
        return {
            api: {
                port: 3001
            },
            mode: 'onebot',
            onebot: {
                mode: 'null'
            },
            logging: {
                level: 'info'
            }
        }
    }
}